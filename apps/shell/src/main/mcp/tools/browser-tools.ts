import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import { isIP } from 'node:net'
import { z } from 'zod'
import {
  fetchWithSsrfGuard,
  isBlockedAddress,
  readBodyCapped,
} from '@genoffice/electron-utils'
import { resolveSafeRemoteTarget } from '../../../../../../packages/electron-utils/src/safe-remote-url'
import { redactStringSecrets } from '../mcp-audit-log'
import type { McpToolDefinition } from '../mcp-server'

/**
 * Local-only MCP tools for @genoffice/browser.
 *
 * Enforces strict http/https allowlist and SSRF blocking (blocking file:,
 * javascript:, data:, embedded credentials, private/loopback/metadata IPs, and
 * cross-hop redirect bounces), HTML sanitization for docs/sheets/KB ingestion,
 * bounded screenshot capture with atomic temp cleanup, per-URL locking,
 * AbortSignal cancellation, and requestId idempotency.
 */

export const MAX_BROWSER_URL_CHARS = 2048
export const MAX_BROWSER_HTML_BYTES = 2 * 1024 * 1024
export const MAX_BROWSER_HTML_BYTES_LIMIT = 5 * 1024 * 1024
export const MAX_BROWSER_TEXT_CHARS = 80_000
export const MAX_BROWSER_TABLES = 50
export const MAX_BROWSER_TABLE_ROWS = 500
export const MAX_BROWSER_TABLE_COLS = 50
export const MAX_BROWSER_CELL_CHARS = 500
export const MAX_BROWSER_LINKS = 200
export const MAX_BROWSER_HEADINGS = 100
export const MAX_BROWSER_PAGES_CACHE = 30
export const MAX_BROWSER_SCREENSHOT_BYTES = 20 * 1024 * 1024
export const MAX_BROWSER_SCREENSHOT_SIDE = 4096
const DEFAULT_FETCH_TIMEOUT_MS = 10_000
const MAX_FETCH_TIMEOUT_MS = 30_000
const MAX_IDEMPOTENCY_KEYS = 300
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal'] as const
const WIN_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i
const ALLOWED_CONTENT_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'application/json',
  'application/xml',
  'text/xml',
] as const

export interface SanitizedTable {
  readonly caption?: string
  readonly headers: readonly string[]
  readonly rows: readonly (readonly string[])[]
  readonly truncated: boolean
}

export interface SanitizedLink {
  readonly text: string
  readonly href: string
}

export interface SanitizedHeading {
  readonly level: number
  readonly text: string
}

export interface ExtractedWebContent {
  readonly title: string
  readonly text: string
  readonly headings: readonly SanitizedHeading[]
  readonly tables: readonly SanitizedTable[]
  readonly links: readonly SanitizedLink[]
  readonly truncated: boolean
}

export interface CachedBrowserPage {
  readonly url: string
  readonly finalUrl: string
  readonly status: number
  readonly contentType: string
  readonly bytes: number
  readonly fetchedAt: number
  readonly extracted: ExtractedWebContent
}

export interface BrowserFetchResult {
  readonly finalUrl: string
  readonly status: number
  readonly contentType: string
  readonly body: string
  readonly bytes: number
}

export interface BrowserScreenshotOptions {
  readonly url: string
  readonly width?: number
  readonly height?: number
  readonly fullPage?: boolean
  readonly signal?: AbortSignal
}

export interface BrowserToolsDeps {
  /** Base folder for screenshots saved into workspace/KB. */
  readonly defaultSaveDir: () => string
  /** Optional allowlist of safe root directories; defaults to [defaultSaveDir()]. */
  readonly allowedRoots?: () => readonly string[]
  /** Optional injectable safe page fetcher (production uses fetchWithSsrfGuard). */
  readonly fetchPage?: (url: string, opts: { signal: AbortSignal; maxBytes: number }) => Promise<BrowserFetchResult>
  /** Optional injectable host validator for tests (production uses resolveSafeRemoteTarget + strict IP check). */
  readonly validateHost?: (url: URL) => Promise<boolean>
  /** Optional screenshot capturer (wired to Electron page view in shell runtime). */
  readonly captureScreenshot?: (opts: BrowserScreenshotOptions) => Promise<Buffer>
  /** Optional page cache store. */
  readonly store?: BrowserStore
}

export interface BrowserStore {
  getPage(url: string): CachedBrowserPage | undefined
  setPage(page: CachedBrowserPage): void
  getIdempotent(key: string): unknown | undefined
  setIdempotent(key: string, value: unknown): void
  withLock<T>(key: string, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T>
  hasActiveLock(key: string): boolean
}

function throwIfAborted(signal?: AbortSignal, stage = 'operation'): void {
  if (signal?.aborted) {
    const err = new Error(`Browser ${stage} aborted`)
    err.name = 'AbortError'
    throw err
  }
}

function makeAbortError(stage: string): Error {
  const err = new Error(`Browser ${stage} aborted`)
  err.name = 'AbortError'
  return err
}

function rememberBounded<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function createBrowserStore(): BrowserStore {
  const pages = new Map<string, CachedBrowserPage>()
  const idempotency = new Map<string, unknown>()
  const locks = new Map<string, Promise<void>>()
  const activeLockCount = new Map<string, number>()

  return {
    getPage: (url) => pages.get(url),
    setPage: (page) => {
      rememberBounded(pages, page.url, page, MAX_BROWSER_PAGES_CACHE)
      if (page.finalUrl !== page.url) {
        rememberBounded(pages, page.finalUrl, page, MAX_BROWSER_PAGES_CACHE)
      }
    },
    getIdempotent: (key) => idempotency.get(key),
    setIdempotent: (key, value) => rememberBounded(idempotency, key, value, MAX_IDEMPOTENCY_KEYS),
    hasActiveLock: (key) => (activeLockCount.get(key) ?? 0) > 0,
    async withLock<T>(key: string, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
      throwIfAborted(signal, 'lock acquisition')
      const prev = locks.get(key) ?? Promise.resolve()
      let release!: () => void
      const next = new Promise<void>((resolve) => {
        release = resolve
      })
      locks.set(key, next)
      activeLockCount.set(key, (activeLockCount.get(key) ?? 0) + 1)

      let acquired = false
      try {
        await new Promise<void>((resolve, reject) => {
          if (!signal) {
            void prev.then(resolve)
            return
          }
          const onAbort = () => reject(makeAbortError('lock wait'))
          signal.addEventListener('abort', onAbort, { once: true })
          void prev.then(() => {
            signal.removeEventListener('abort', onAbort)
            resolve()
          })
        })
        acquired = true
        throwIfAborted(signal, 'execution')
        return await fn()
      } finally {
        const remaining = (activeLockCount.get(key) ?? 1) - 1
        if (remaining <= 0) {
          activeLockCount.delete(key)
          if (locks.get(key) === next) locks.delete(key)
        } else {
          activeLockCount.set(key, remaining)
        }
        if (acquired) release()
        else void prev.then(() => release())
      }
    },
  }
}

// ── strict URL & SSRF guard ─────────────────────────────────────────────────

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function normalizeHostname(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, '')
    .toLowerCase()
    .replace(/\.+$/, '')
}

/**
 * Validate URL syntax, strict http/https allowlist, absence of credentials,
 * control chars, and blocked IP literals / local suffixes synchronously.
 */
export function parseSafeHttpUrl(raw: unknown): URL {
  if (typeof raw !== 'string') throw new Error('url must be a string')
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('url must not be empty')
  if (trimmed.length > MAX_BROWSER_URL_CHARS) {
    throw new Error(`url exceeds maximum length (${MAX_BROWSER_URL_CHARS} chars)`)
  }
  if (hasControlChars(trimmed)) {
    throw new Error('url must not contain control characters or NUL bytes')
  }
  // Reject leading/embedded backslashes which confuse some parsers vs WHATWG.
  if (trimmed.includes('\\')) {
    throw new Error('url must not contain backslashes')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('url is malformed')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`blocked URL scheme "${parsed.protocol}" — only http: and https: are allowed`)
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('url must not contain embedded credentials')
  }
  // Reject IPv6 zone identifiers (e.g. [fe80::1%25eth0]) which bypass isIP literal checks.
  if (parsed.hostname.startsWith('[') && parsed.hostname.includes('%')) {
    throw new Error('url must not contain IPv6 zone identifiers')
  }
  const host = normalizeHostname(parsed.hostname)
  if (!host) throw new Error('url must contain a valid hostname')
  if (host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new Error(`blocked internal/loopback host "${host}"`)
  }
  if (isIP(host) !== 0 && isBlockedAddress(host)) {
    throw new Error(`blocked private/loopback/reserved IP "${host}"`)
  }
  return parsed
}

async function assertSafeRemoteUrl(
  raw: unknown,
  validateHost?: (url: URL) => Promise<boolean>,
): Promise<URL> {
  const url = parseSafeHttpUrl(raw)
  if (validateHost) {
    const ok = await validateHost(url)
    if (!ok) throw new Error(`blocked unsafe or unresolvable host "${url.hostname}"`)
    return url
  }
  const target = await resolveSafeRemoteTarget(url.toString())
  if (!target) {
    throw new Error(`blocked SSRF or unresolvable host "${url.hostname}"`)
  }
  // Reject even VPN fake-ip placeholder ranges (198.18.0.0/15) for strict local-only MCP fetches.
  if (!target.addresses.every((addr) => !isBlockedAddress(addr.address))) {
    throw new Error(`blocked non-public resolved address for "${url.hostname}"`)
  }
  return new URL(target.url)
}

function isAllowedContentType(header: string): boolean {
  const mime = header.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (!mime) return true
  return ALLOWED_CONTENT_TYPES.some((allowed) => mime === allowed)
}

function combineSignals(parent: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal
  cleanup: () => void
} {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`request timed out after ${timeoutMs}ms`)), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()
  const onParentAbort = () => controller.abort(parent?.reason ?? new Error('aborted'))
  if (parent) {
    if (parent.aborted) {
      clearTimeout(timer)
      controller.abort(parent.reason ?? new Error('aborted'))
    } else {
      parent.addEventListener('abort', onParentAbort, { once: true })
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    },
  }
}

async function defaultFetchPage(
  url: string,
  opts: { signal: AbortSignal; maxBytes: number },
): Promise<BrowserFetchResult> {
  const resp = await fetchWithSsrfGuard(url, {
    maxRedirects: 5,
    signal: opts.signal,
    headers: {
      'User-Agent': 'GenOffice-MCP-Browser/1.0 (+local-only)',
      Accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.1',
    },
  })
  if (!resp) {
    throw new Error('blocked by SSRF policy, invalid redirect hop, or redirect limit exceeded')
  }
  const finalUrl = resp.url || url
  // Re-check finalUrl synchronously in case a redirect normalized into a blocked shape.
  parseSafeHttpUrl(finalUrl)
  const contentType = resp.headers.get('content-type') ?? ''
  if (!isAllowedContentType(contentType)) {
    try {
      await resp.body?.cancel()
    } catch {
      // ignore stream cancel error
    }
    throw new Error(`unsupported content-type "${contentType.slice(0, 80)}"`)
  }
  const declaredLen = Number(resp.headers.get('content-length') ?? '0')
  if (Number.isFinite(declaredLen) && declaredLen > opts.maxBytes) {
    try {
      await resp.body?.cancel()
    } catch {
      // ignore stream cancel error
    }
    throw new Error(`response exceeds maximum size (${declaredLen} > ${opts.maxBytes} bytes)`)
  }
  const rawBytes = await readBodyCapped(resp, opts.maxBytes)
  if (!rawBytes) {
    throw new Error(`response body exceeds maximum size (${opts.maxBytes} bytes)`)
  }
  const body = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes)
  return {
    finalUrl,
    status: resp.status,
    contentType,
    body,
    bytes: rawBytes.byteLength,
  }
}

// ── safe path & atomic file write ───────────────────────────────────────────

function isInsideRoot(candidate: string, root: string): boolean {
  const normCandidate = process.platform === 'win32' ? candidate.toLowerCase() : candidate
  const normRoot = process.platform === 'win32' ? root.toLowerCase() : root
  const rel = relative(normRoot, normCandidate)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function nearestExistingRealpath(target: string): string {
  let current = resolve(target)
  const suffix: string[] = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    suffix.unshift(relative(parent, current))
    current = parent
  }
  let base = current
  try {
    base = realpathSync.native(current)
  } catch {
    base = resolve(current)
  }
  return suffix.length > 0 ? resolve(base, ...suffix) : base
}

export function resolveSafeScreenshotPath(opts: {
  readonly requestedPath?: string
  readonly defaultSaveDir: () => string
  readonly allowedRoots?: () => readonly string[]
  readonly url: URL
  readonly overwrite: boolean
}): string {
  const rootsRaw = opts.allowedRoots ? opts.allowedRoots() : [opts.defaultSaveDir()]
  if (rootsRaw.length === 0) throw new Error('No allowed workspace directory is configured')
  const roots = rootsRaw.map((r) => nearestExistingRealpath(r))
  const defaultRoot = resolve(opts.defaultSaveDir())

  const raw = opts.requestedPath?.trim()
  if (raw !== undefined && raw !== '') {
    if (hasControlChars(raw)) throw new Error('path must not contain control characters or NUL bytes')
    if (raw.length > 512) throw new Error('path exceeds maximum length (512 chars)')
    const colonCheck = process.platform === 'win32' ? raw.replace(/^[A-Za-z]:/, '') : raw
    if (colonCheck.includes(':')) throw new Error('path must not contain alternate data stream syntax')
    if (raw.split(/[/\\]+/).includes('..')) throw new Error('path traversal ("..") is not allowed')
    const baseName = raw.split(/[/\\]+/).pop() ?? ''
    if (WIN_RESERVED_NAME_RE.test(baseName)) {
      throw new Error(`path uses reserved Windows device name "${baseName}"`)
    }
  }

  const hostStem = opts.url.hostname.replace(/[^A-Za-z0-9.-]/g, '_').slice(0, 48) || 'page'
  const hash = createHash('sha256').update(opts.url.toString()).digest('hex').slice(0, 10)
  const defaultFile = `screenshot-${hostStem}-${hash}.png`
  const candidate = raw && raw.length > 0 ? (isAbsolute(raw) ? resolve(raw) : resolve(defaultRoot, raw)) : resolve(defaultRoot, defaultFile)
  if (extname(candidate).toLowerCase() !== '.png') {
    throw new Error('screenshot path must end with ".png"')
  }
  const realTarget = nearestExistingRealpath(candidate)
  if (!roots.some((root) => isInsideRoot(realTarget, root))) {
    throw new Error('screenshot path escapes the allowed workspace directory')
  }
  if (existsSync(realTarget) && !opts.overwrite) {
    throw new Error(`file already exists: ${realTarget} (pass overwrite:true to replace it)`)
  }
  return realTarget
}

function validatePngBuffer(bytes: Buffer): { width: number; height: number } {
  if (bytes.byteLength < 24) throw new Error('invalid PNG screenshot: buffer too small')
  if (bytes.byteLength > MAX_BROWSER_SCREENSHOT_BYTES) {
    throw new Error(`PNG screenshot exceeds maximum size (${MAX_BROWSER_SCREENSHOT_BYTES} bytes)`)
  }
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('invalid PNG screenshot: bad signature')
  }
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error('invalid PNG screenshot: missing IHDR chunk')
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (
    width < 1 ||
    height < 1 ||
    width > MAX_BROWSER_SCREENSHOT_SIDE ||
    height > MAX_BROWSER_SCREENSHOT_SIDE
  ) {
    throw new Error(`invalid PNG screenshot dimensions (${width}x${height})`)
  }
  return { width, height }
}

function writeAtomicPng(targetPath: string, bytes: Buffer, signal?: AbortSignal): void {
  const tmp = `${targetPath}.${process.pid}.${randomBytes(4).toString('hex')}.part`
  try {
    throwIfAborted(signal, 'screenshot write')
    mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 })
    writeFileSync(tmp, bytes, { mode: 0o600 })
    throwIfAborted(signal, 'screenshot commit')
    renameSync(tmp, targetPath)
    try {
      chmodSync(targetPath, 0o600)
    } catch {
      // Windows NTFS ignores POSIX chmod.
    }
  } catch (error) {
    try {
      if (existsSync(tmp)) unlinkSync(tmp)
    } catch {
      // best-effort temp cleanup
    }
    throw error
  }
}

// ── HTML sanitization & structured extraction ───────────────────────────────

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d{1,7});/g, (_m, dec: string) => {
      const code = Number(dec)
      if (code >= 0x20 && code <= 0x10ffff && code !== 0x7f) {
        try {
          return String.fromCodePoint(code)
        } catch {
          return ''
        }
      }
      return ''
    })
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      if (code >= 0x20 && code <= 0x10ffff && code !== 0x7f) {
        try {
          return String.fromCodePoint(code)
        } catch {
          return ''
        }
      }
      return ''
    })
}

function safeSlice(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  let end = maxChars
  const last = value.charCodeAt(end - 1)
  // Avoid cutting right between a high surrogate and its low surrogate pair.
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return value.slice(0, end)
}

function stripDangerousBlocks(html: string): string {
  const tags = ['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'math']
  let clean = html.replace(/<!--[\s\S]*?-->/g, ' ')
  // Remove paired blocks to a fixed point first so nested smuggling (<scr<script></script>ipt>)
  // collapses and gets stripped with its inner payload before unclosed tags are cleaned.
  // Allow trailing whitespace/slash/attributes in closing tags (valid HTML5 like </script >).
  for (let pass = 0; pass < 32; pass += 1) {
    const before = clean
    for (const tag of tags) {
      clean = clean.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}(?:[\\s/][^>]*)?>`, 'gi'), '')
    }
    if (clean === before) break
  }
  for (const tag of tags) {
    clean = clean.replace(new RegExp(`<\\/?${tag}\\b[^>]*\\/?>`, 'gi'), '')
  }
  return clean
}

function cleanText(fragment: string): string {
  const withoutTags = fragment.replace(/<[^>]*>/g, ' ')
  return decodeEntities(withoutTags)
    .replace(/./g, (ch) => (ch < ' ' && ch !== '\n' && ch !== '\t' ? '' : ch === '\t' ? ' ' : ch))
    .replace(/[ \t\r]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractTitle(rawHtml: string): string {
  const match = rawHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  if (!match) return ''
  return cleanText(match[1] ?? '').slice(0, 300)
}

function extractHeadings(safeHtml: string): SanitizedHeading[] {
  const headings: SanitizedHeading[] = []
  const re = /<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(safeHtml)) !== null && headings.length < MAX_BROWSER_HEADINGS) {
    const level = Number(match[1]!.slice(1))
    const text = cleanText(match[2] ?? '').slice(0, 300)
    if (text) headings.push({ level, text })
  }
  return headings
}

function extractTables(safeHtml: string): SanitizedTable[] {
  const tables: SanitizedTable[] = []
  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table>/gi
  let tableMatch: RegExpExecArray | null
  while ((tableMatch = tableRe.exec(safeHtml)) !== null && tables.length < MAX_BROWSER_TABLES) {
    const inner = tableMatch[1] ?? ''
    const captionMatch = inner.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i)
    const caption = captionMatch ? cleanText(captionMatch[1] ?? '').slice(0, 200) : undefined
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi
    let headers: string[] = []
    const rows: string[][] = []
    let truncated = false
    let trMatch: RegExpExecArray | null
    let rowIndex = 0
    while ((trMatch = trRe.exec(inner)) !== null) {
      if (rows.length >= MAX_BROWSER_TABLE_ROWS) {
        truncated = true
        break
      }
      const trInner = trMatch[1] ?? ''
      const cellRe = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi
      const cells: string[] = []
      let allTh = true
      let cellMatch: RegExpExecArray | null
      while ((cellMatch = cellRe.exec(trInner)) !== null) {
        if (cells.length >= MAX_BROWSER_TABLE_COLS) {
          truncated = true
          break
        }
        if (cellMatch[1]!.toLowerCase() !== 'th') allTh = false
        cells.push(cleanText(cellMatch[2] ?? '').slice(0, MAX_BROWSER_CELL_CHARS))
      }
      if (cells.length === 0) continue
      if (rowIndex === 0 && allTh) {
        headers = cells
      } else {
        rows.push(cells)
      }
      rowIndex += 1
    }
    if (headers.length > 0 || rows.length > 0) {
      tables.push({ ...(caption ? { caption } : {}), headers, rows, truncated })
    }
  }
  return tables
}

function extractLinks(safeHtml: string, baseUrl: string): SanitizedLink[] {
  const links: SanitizedLink[] = []
  const seen = new Set<string>()
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = anchorRe.exec(safeHtml)) !== null && links.length < MAX_BROWSER_LINKS) {
    const attrs = match[1] ?? ''
    const hrefMatch = attrs.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i)
    const rawHref = decodeEntities((hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '').trim())
    if (!rawHref) continue
    let resolved: URL
    try {
      resolved = new URL(rawHref, baseUrl)
    } catch {
      continue
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue
    if (resolved.username !== '' || resolved.password !== '') continue
    const normalized = resolved.toString()
    if (seen.has(normalized)) continue
    seen.add(normalized)
    const text = cleanText(match[2] ?? '').slice(0, 200)
    links.push({ text, href: normalized })
  }
  return links
}

export function extractSanitizedWebContent(
  rawHtml: string,
  baseUrl: string,
  contentType = 'text/html',
  maxChars = MAX_BROWSER_TEXT_CHARS,
): ExtractedWebContent {
  const cap = Math.min(MAX_BROWSER_TEXT_CHARS, Math.max(100, Math.floor(maxChars)))
  const mime = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? 'text/html'

  if (mime === 'text/plain' || mime === 'application/json') {
    const clean = rawHtml.replace(/./g, (ch) =>
      ch < ' ' && ch !== '\n' && ch !== '\t' ? '' : ch,
    )
    return {
      title: '',
      text: safeSlice(clean, cap),
      headings: [],
      tables: [],
      links: [],
      truncated: clean.length > cap,
    }
  }

  const title = extractTitle(rawHtml)
  const stripped = stripDangerousBlocks(rawHtml).replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
  const headings = extractHeadings(stripped)
  const tables = extractTables(stripped)
  const links = extractLinks(stripped, baseUrl)

  const blockSeparated = stripped
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|main|blockquote|pre)>/gi, '\n')
  const fullText = cleanText(blockSeparated)
  return {
    title,
    text: safeSlice(fullText, cap),
    headings,
    tables,
    links,
    truncated: fullText.length > cap,
  }
}

export function createBrowserTools(deps: BrowserToolsDeps): McpToolDefinition[] {
  const store = deps.store ?? createBrowserStore()
  const fetchImpl = deps.fetchPage ?? defaultFetchPage

  const openAndCache = async (opts: {
    url: string
    maxBytes: number
    timeoutMs: number
    signal?: AbortSignal
  }): Promise<CachedBrowserPage> => {
    const safeUrl = await assertSafeRemoteUrl(opts.url, deps.validateHost)
    const { signal, cleanup } = combineSignals(opts.signal, opts.timeoutMs)
    try {
      throwIfAborted(signal, 'fetch')
      const fetched = await fetchImpl(safeUrl.toString(), { signal, maxBytes: opts.maxBytes })
      throwIfAborted(signal, 'sanitize')
      // Re-validate finalUrl after redirects to ensure no scheme/IP downgrade slipped through.
      const finalSafe = parseSafeHttpUrl(fetched.finalUrl)
      if (!isAllowedContentType(fetched.contentType)) {
        throw new Error(`unsupported content-type "${fetched.contentType.slice(0, 80)}"`)
      }
      if (fetched.bytes > opts.maxBytes || Buffer.byteLength(fetched.body, 'utf8') > opts.maxBytes) {
        throw new Error(`response exceeds maximum size (${opts.maxBytes} bytes)`)
      }
      const extracted = extractSanitizedWebContent(
        fetched.body,
        finalSafe.toString(),
        fetched.contentType,
      )
      const cached: CachedBrowserPage = {
        url: safeUrl.toString(),
        finalUrl: finalSafe.toString(),
        status: fetched.status,
        contentType: fetched.contentType,
        bytes: fetched.bytes,
        fetchedAt: Date.now(),
        extracted,
      }
      store.setPage(cached)
      return cached
    } finally {
      cleanup()
    }
  }

  const tools: McpToolDefinition[] = [
    {
      name: 'browser_open',
      description:
        'Fetch and sanitize an external web page under a strict http/https allowlist with SSRF ' +
        'blocking (blocks file:, javascript:, data:, embedded credentials, private/loopback/metadata ' +
        'IPs, and unsafe redirect hops). Caches the sanitized snapshot for extraction.',
      inputSchema: {
        url: z.string().min(1).max(MAX_BROWSER_URL_CHARS).describe('http or https URL to open'),
        maxBytes: z.number().int().min(1024).max(MAX_BROWSER_HTML_BYTES_LIMIT).optional(),
        timeoutMs: z.number().int().min(500).max(MAX_FETCH_TIMEOUT_MS).optional(),
        refresh: z.boolean().optional().describe('bypass cached snapshot and re-fetch'),
        requestId: z.string().min(1).max(100).optional().describe('optional idempotency key'),
      },
      handler: async (args, extra) => {
        throwIfAborted(extra?.signal, 'open')
        const rawUrl = typeof args.url === 'string' ? args.url : ''
        const validated = parseSafeHttpUrl(rawUrl)
        const key = validated.toString()
        const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : undefined
        const maxBytes =
          typeof args.maxBytes === 'number' && Number.isFinite(args.maxBytes)
            ? Math.min(MAX_BROWSER_HTML_BYTES_LIMIT, Math.max(1024, Math.floor(args.maxBytes)))
            : MAX_BROWSER_HTML_BYTES
        const timeoutMs =
          typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs)
            ? Math.min(MAX_FETCH_TIMEOUT_MS, Math.max(500, Math.floor(args.timeoutMs)))
            : DEFAULT_FETCH_TIMEOUT_MS

        return store.withLock(`url:${key}`, extra?.signal, async () => {
          if (requestId) {
            const seen = store.getIdempotent(`open:${requestId}`)
            if (seen) return { ...(seen as Record<string, unknown>), deduplicated: true }
          }
          const cached = args.refresh === true ? undefined : store.getPage(key)
          const page =
            cached ?? (await openAndCache({ url: key, maxBytes, timeoutMs, signal: extra?.signal }))
          const payload = {
            url: page.url,
            finalUrl: page.finalUrl,
            status: page.status,
            contentType: page.contentType,
            title: page.extracted.title,
            textPreview: page.extracted.text.slice(0, 1200),
            headingsCount: page.extracted.headings.length,
            tablesCount: page.extracted.tables.length,
            linksCount: page.extracted.links.length,
            bytes: page.bytes,
            fetchedAt: page.fetchedAt,
            cached: cached !== undefined,
            deduplicated: false,
          }
          if (requestId) store.setIdempotent(`open:${requestId}`, payload)
          return payload
        })
      },
    },
    {
      name: 'browser_extract',
      description:
        'Extract sanitized text, headings, structured HTML tables, and safe http/https links ' +
        'from a web page into a JSON shape ready for docs, sheets, or the knowledge base.',
      inputSchema: {
        url: z.string().min(1).max(MAX_BROWSER_URL_CHARS).describe('http or https URL to extract'),
        includeTables: z.boolean().optional().describe('include parsed HTML tables (default true)'),
        includeLinks: z.boolean().optional().describe('include sanitized http/https links (default true)'),
        maxChars: z.number().int().min(100).max(MAX_BROWSER_TEXT_CHARS).optional(),
        refresh: z.boolean().optional().describe('force re-fetch before extracting'),
        requestId: z.string().min(1).max(100).optional().describe('optional idempotency key'),
      },
      handler: async (args, extra) => {
        throwIfAborted(extra?.signal, 'extract')
        const rawUrl = typeof args.url === 'string' ? args.url : ''
        const validated = parseSafeHttpUrl(rawUrl)
        const key = validated.toString()
        const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : undefined
        const maxChars =
          typeof args.maxChars === 'number' && Number.isFinite(args.maxChars)
            ? Math.min(MAX_BROWSER_TEXT_CHARS, Math.max(100, Math.floor(args.maxChars)))
            : MAX_BROWSER_TEXT_CHARS

        return store.withLock(`url:${key}`, extra?.signal, async () => {
          if (requestId) {
            const seen = store.getIdempotent(`extract:${requestId}`)
            if (seen) return { ...(seen as Record<string, unknown>), deduplicated: true }
          }
          const page =
            (args.refresh === true ? undefined : store.getPage(key)) ??
            (await openAndCache({
              url: key,
              maxBytes: MAX_BROWSER_HTML_BYTES,
              timeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
              signal: extra?.signal,
            }))
          const textTruncated = page.extracted.truncated || page.extracted.text.length > maxChars
          const payload = {
            url: page.url,
            finalUrl: page.finalUrl,
            status: page.status,
            title: page.extracted.title,
            text: safeSlice(page.extracted.text, maxChars),
            headings: page.extracted.headings,
            ...(args.includeTables === false ? {} : { tables: page.extracted.tables }),
            ...(args.includeLinks === false ? {} : { links: page.extracted.links }),
            truncated: textTruncated,
            fetchedAt: page.fetchedAt,
            deduplicated: false,
          }
          if (requestId) store.setIdempotent(`extract:${requestId}`, payload)
          return payload
        })
      },
    },
    {
      name: 'browser_capture_screenshot',
      description:
        'Capture a PNG screenshot of a safe http/https page into the workspace or KB folder. ' +
        'Enforces the same strict SSRF allowlist, safe-path containment, PNG header/size validation, ' +
        'atomic temp-file writes, and AbortSignal cleanup.',
      inputSchema: {
        url: z.string().min(1).max(MAX_BROWSER_URL_CHARS).describe('http or https URL to capture'),
        path: z.string().optional().describe('optional .png path inside the workspace directory'),
        width: z.number().int().min(320).max(MAX_BROWSER_SCREENSHOT_SIDE).optional(),
        height: z.number().int().min(200).max(MAX_BROWSER_SCREENSHOT_SIDE).optional(),
        fullPage: z.boolean().optional(),
        overwrite: z.boolean().optional().describe('allow overwriting an existing .png file'),
        requestId: z.string().min(1).max(100).optional().describe('optional idempotency key'),
      },
      handler: async (args, extra) => {
        throwIfAborted(extra?.signal, 'screenshot')
        const rawUrl = typeof args.url === 'string' ? args.url : ''
        const safeUrl = await assertSafeRemoteUrl(rawUrl, deps.validateHost)
        const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : undefined

        const reqWidth =
          args.width === undefined
            ? undefined
            : typeof args.width === 'number' && Number.isFinite(args.width)
              ? Math.min(MAX_BROWSER_SCREENSHOT_SIDE, Math.max(320, Math.floor(args.width)))
              : (() => {
                  throw new Error(`width must be a finite number (320-${MAX_BROWSER_SCREENSHOT_SIDE})`)
                })()
        const reqHeight =
          args.height === undefined
            ? undefined
            : typeof args.height === 'number' && Number.isFinite(args.height)
              ? Math.min(MAX_BROWSER_SCREENSHOT_SIDE, Math.max(200, Math.floor(args.height)))
              : (() => {
                  throw new Error(`height must be a finite number (200-${MAX_BROWSER_SCREENSHOT_SIDE})`)
                })()
        const fullPage = args.fullPage === true

        return store.withLock(`shot:${safeUrl.toString()}`, extra?.signal, async () => {
          const requestedPath = typeof args.path === 'string' ? args.path.trim() : undefined
          const fingerprint = JSON.stringify({
            url: safeUrl.toString(),
            path: requestedPath ?? null,
            width: reqWidth ?? null,
            height: reqHeight ?? null,
            fullPage,
          })
          if (requestId) {
            const seen = store.getIdempotent(`shot:${requestId}`) as
              | { fingerprint: string; payload: Record<string, unknown> }
              | undefined
            if (seen) {
              if (seen.fingerprint !== fingerprint) {
                throw new Error(`requestId "${requestId}" was already used with different screenshot parameters`)
              }
              return { ...seen.payload, deduplicated: true }
            }
          }
          const targetPath = resolveSafeScreenshotPath({
            requestedPath,
            defaultSaveDir: deps.defaultSaveDir,
            allowedRoots: deps.allowedRoots,
            url: safeUrl,
            overwrite: args.overwrite === true,
          })
          if (!deps.captureScreenshot) {
            throw new Error('browser screenshot capture is unavailable in headless mode; wire captureScreenshot')
          }
          const png = await deps.captureScreenshot({
            url: safeUrl.toString(),
            ...(reqWidth !== undefined ? { width: reqWidth } : {}),
            ...(reqHeight !== undefined ? { height: reqHeight } : {}),
            ...(fullPage ? { fullPage: true } : {}),
            signal: extra?.signal,
          })
          throwIfAborted(extra?.signal, 'screenshot validation')
          const { width, height } = validatePngBuffer(png)
          writeAtomicPng(targetPath, png, extra?.signal)
          const sha256 = createHash('sha256').update(png).digest('hex')
          const payload = {
            url: safeUrl.toString(),
            path: targetPath,
            bytes: png.byteLength,
            width,
            height,
            sha256,
            deduplicated: false,
          }
          if (requestId) store.setIdempotent(`shot:${requestId}`, { fingerprint, payload })
          return payload
        })
      },
    },
  ]
  return tools.map((tool) => ({
    ...tool,
    handler: async (args, extra) => {
      try {
        return await tool.handler(args, extra)
      } catch (error) {
        const message = redactStringSecrets(error instanceof Error ? error.message : String(error))
        throw new Error(message, { cause: error })
      }
    },
  }))
}
