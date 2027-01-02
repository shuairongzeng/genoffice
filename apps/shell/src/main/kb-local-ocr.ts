/**
 * Offline local OCR service for Knowledge Base indexing.
 *
 * Detects image files (.png/.jpg/.jpeg/.webp) and textless scanned PDF pages,
 * validates binary signatures to reject corrupt inputs cheaply, and runs the
 * bundled Windows.Media.Ocr helper (packages/pdf2docx/ocr-helper/win-ocr.exe)
 * via child_process.execFile with shell:false and stdin piping.
 *
 * Safety invariants:
 * - Never constructs shell command strings (filenames with spaces, Unicode,
 *   '#', '&', or '$(id)' are never passed to a shell or even as CLI args).
 * - Enforces timeout, AbortSignal cancellation, and explicit child process
 *   termination so aborted or timed-out batches leave zero zombie processes.
 * - Gracefully degrades to status='ocr-unavailable' when win-ocr.exe is absent
 *   (dev checkouts, Linux, or Windows SKUs without OCR language packs).
 */
import { execFile, type ChildProcess, type ExecFileException } from 'node:child_process'
import { existsSync } from 'node:fs'
import { lstat, open, readFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const KB_OCR_IMAGE_EXTS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'webp'])
export const KB_OCR_DEFAULT_TIMEOUT_MS = 30_000
export const KB_OCR_MIN_TIMEOUT_MS = 50
export const KB_OCR_DEFAULT_CONCURRENCY = 2
export const KB_OCR_MAX_CONCURRENCY = 8
export const KB_OCR_MAX_IMAGE_BYTES = 25 * 1024 * 1024
export const KB_OCR_MAX_BUFFER_BYTES = 32 * 1024 * 1024
export const KB_OCR_TEXTLESS_MIN_CHARS = 20

const BCP47_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/
const PAGE_MARKER_RE = /(?:^|\n)\[Page (\d+)\](?:\n|$)/g
const HASH_PAGE_MARKER_RE = /(?:^|\n)#page=(\d+)(?:\n|$)/g

export type KbOcrStatus =
  | 'ok'
  | 'empty'
  | 'ocr-unavailable'
  | 'corrupt-image'
  | 'corrupt-pdf'
  | 'too-large'
  | 'timeout'
  | 'aborted'
  | 'error'

export interface KbOcrLine {
  t: string
  c: number
  b: [number, number, number, number]
}

export interface KbOcrResult {
  ok: boolean
  status: KbOcrStatus
  text: string
  lines: KbOcrLine[]
  paperShare?: number
  error?: string
  durationMs: number
}

export interface KbOcrPageChunk {
  page: number
  text: string
  source: 'text' | 'ocr' | 'empty'
}

export interface KbPdfOcrResult {
  ok: boolean
  status: KbOcrStatus
  text: string
  textlessPages: number[]
  ocrPages: number[]
  fallbackPages: number[]
  chunks: KbOcrPageChunk[]
  error?: string
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: {
    shell: false
    windowsHide: boolean
    timeout: number
    maxBuffer: number
    encoding: 'buffer'
  },
  callback: (error: ExecFileException | null, stdout: Buffer, stderr: Buffer) => void,
) => ChildProcess

export type PdfPageRasterizer = (
  pdfPath: string,
  pageNumber: number,
  signal: AbortSignal,
) => Promise<Uint8Array | null>

export interface KbLocalOcrOptions {
  /** Explicit path to win-ocr.exe (overrides packaged/dev discovery). */
  helperPath?: string
  /** Disable auto-discovery when null is passed (useful for fallback tests). */
  disableAutoDiscovery?: boolean
  /** Maximum concurrent OCR helper processes (clamped 1..8). */
  concurrency?: number
  /** Per-invocation timeout in milliseconds. */
  timeoutMs?: number
  /** Optional BCP-47 language hints (validated strictly). */
  languages?: readonly string[]
  /** Optional PDF page rasterizer for OCR on textless scanned pages. */
  pdfRasterizer?: PdfPageRasterizer
  /** Optional execFile implementation for tests. */
  execFileImpl?: ExecFileLike
  /** Platform override for tests. */
  platform?: NodeJS.Platform
}

export interface KbOcrRunOptions {
  signal?: AbortSignal
  timeoutMs?: number
  languages?: readonly string[]
}

export interface KbOcrServiceSnapshot {
  available: boolean
  helperPath: string | null
  active: number
  queued: number
  livePids: number[]
  completed: number
  fallbacks: number
  errors: number
}

export function isOcrImagePath(filePath: string): boolean {
  return KB_OCR_IMAGE_EXTS.has(extname(filePath).slice(1).toLowerCase())
}

export function isPdfPath(filePath: string): boolean {
  return extname(filePath).slice(1).toLowerCase() === 'pdf'
}

export function clampOcrConcurrency(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return KB_OCR_DEFAULT_CONCURRENCY
  return Math.max(1, Math.min(KB_OCR_MAX_CONCURRENCY, Math.floor(raw)))
}

export function clampOcrTimeoutMs(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return KB_OCR_DEFAULT_TIMEOUT_MS
  return Math.max(KB_OCR_MIN_TIMEOUT_MS, Math.floor(raw))
}

/** Validate BCP-47 tags so untrusted settings can never pass bogus flags. */
export function sanitizeLanguageHints(hints?: readonly string[]): string[] {
  if (!Array.isArray(hints)) return []
  const out: string[] = []
  for (const raw of hints) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim()
    if (tag.length === 0 || tag.length > 35) continue
    if (!BCP47_RE.test(tag)) continue
    if (!out.includes(tag)) out.push(tag)
  }
  return out
}

/**
 * Resolve win-ocr.exe path:
 * 1) Explicit override (if provided and exists).
 * 2) Packaged Electron resources (`Resources/ocr/win-ocr.exe`).
 * 3) Dev checkout (`packages/pdf2docx/ocr-helper/win-ocr.exe`).
 */
export function resolveWinOcrHelperPath(opts?: {
  helperPath?: string
  disableAutoDiscovery?: boolean
  platform?: NodeJS.Platform
}): string | null {
  if (opts?.helperPath !== undefined) {
    return opts.helperPath.length > 0 && existsSync(opts.helperPath) ? opts.helperPath : null
  }
  if (opts?.disableAutoDiscovery) return null
  const platform = opts?.platform ?? process.platform
  if (platform !== 'win32') return null
  const candidates: string[] = []
  if (typeof process.resourcesPath === 'string' && process.resourcesPath.length > 0) {
    candidates.push(join(process.resourcesPath, 'ocr', 'win-ocr.exe'))
  }
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    candidates.push(join(here, '../../../../packages/pdf2docx/ocr-helper/win-ocr.exe'))
  } catch {
    // Ignore import.meta resolution failures in synthetic contexts.
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/**
 * Quick magic-byte validation for supported raster images so truncated or
 * disguised files are rejected before spawning a helper process.
 */
export function detectImageFormat(bytes: Uint8Array): 'png' | 'jpeg' | 'webp' | null {
  if (bytes.byteLength < 12) return null
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A plus minimal IHDR chunk marker
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    return 'png'
  }
  // JPEG SOI marker: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg'
  }
  // WEBP RIFF header: "RIFF" <4-byte size> "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp'
  }
  return null
}

/** Validate basic PDF signature (%PDF-) within the first 1024 bytes. */
export function validatePdfHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false
  const limit = Math.min(bytes.byteLength - 5, 1024)
  for (let i = 0; i <= limit; i++) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return true
    }
  }
  return false
}

function clampTextlessMinChars(minChars: number | undefined): number {
  if (minChars === undefined || !Number.isFinite(minChars)) return KB_OCR_TEXTLESS_MIN_CHARS
  return Math.max(1, Math.floor(minChars))
}

/** Strip page marker chrome and decide whether a PDF page lacks a real text layer. */
export function isTextlessPdfPage(
  pageText: string,
  minChars: number = KB_OCR_TEXTLESS_MIN_CHARS,
): boolean {
  const cleaned = pageText
    .replace(/^\s*\[Page\s+\d+\]\s*/i, '')
    .replace(/^\s*#page=\d+\s*/i, '')
    .replace(/\s+/g, '')
  return cleaned.length < clampTextlessMinChars(minChars)
}

/** Return 1-based page indices whose extracted text is empty or below threshold. */
export function detectTextlessPdfPages(
  pages: readonly string[],
  minChars: number = KB_OCR_TEXTLESS_MIN_CHARS,
): number[] {
  const out: number[] = []
  for (let i = 0; i < pages.length; i++) {
    if (isTextlessPdfPage(pages[i] ?? '', minChars)) out.push(i + 1)
  }
  return out
}

/**
 * Split text produced by parseFileToText(path, { pdfPageMarkers: true }) or
 * formatOcrPageChunks() back into ordered per-page sections.
 */
export function splitPdfPageTexts(fullText: string): Array<{ page: number; text: string }> {
  const text = fullText.replace(/\r\n/g, '\n')
  const re = PAGE_MARKER_RE.test(text)
    ? new RegExp(PAGE_MARKER_RE.source, 'g')
    : new RegExp(HASH_PAGE_MARKER_RE.source, 'g')
  PAGE_MARKER_RE.lastIndex = 0
  HASH_PAGE_MARKER_RE.lastIndex = 0

  const matches: Array<{ page: number; bodyStart: number; markerStart: number }> = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    matches.push({
      page: Number(m[1]),
      markerStart: m.index,
      bodyStart: m.index + m[0].length,
    })
  }
  if (matches.length === 0) {
    return [{ page: 1, text: text.trim() }]
  }
  const pages: Array<{ page: number; text: string }> = []
  const leading = text.slice(0, matches[0]!.markerStart).trim()
  if (leading.length > 0 && matches[0]!.page > 1) {
    pages.push({ page: 1, text: leading })
  }
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]!
    const end = i + 1 < matches.length ? matches[i + 1]!.markerStart : text.length
    const body = text.slice(cur.bodyStart, end).trim()
    const merged = i === 0 && leading.length > 0 && cur.page <= 1 ? `${leading}\n${body}`.trim() : body
    pages.push({ page: cur.page, text: merged })
  }
  return pages
}

/**
 * Format page segments into `#page=N` chunks suitable for FTS5 indexing and
 * page-targeted KB citations. Empty pages are omitted cleanly.
 */
export function formatOcrPageChunks(chunks: readonly KbOcrPageChunk[]): string {
  const out: string[] = []
  for (const chunk of chunks) {
    const trimmed = chunk.text.trim()
    if (!trimmed) continue
    const pageNum = Number.isFinite(chunk.page) && chunk.page >= 1 ? Math.floor(chunk.page) : 1
    out.push(`#page=${pageNum}\n${trimmed}`)
  }
  return out.join('\n\n')
}

/** Parse and validate win-ocr.exe JSON stdout (defensively stripping UTF-8 BOM). */
export function parseWinOcrJson(
  raw: string,
): { lines: KbOcrLine[]; paperShare?: number } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as { lines?: unknown; paper?: unknown }
  if (!Array.isArray(record.lines)) return null
  const lines: KbOcrLine[] = []
  for (const entry of record.lines) {
    if (!entry || typeof entry !== 'object') continue
    const line = entry as { t?: unknown; c?: unknown; b?: unknown }
    if (typeof line.t !== 'string') continue
    const text = line.t.trim()
    if (!text) continue
    const c = typeof line.c === 'number' && Number.isFinite(line.c) ? line.c : 1
    const rawBox = Array.isArray(line.b) && line.b.length === 4 ? line.b : [0, 0, 0, 0]
    const b: [number, number, number, number] = [
      Number.isFinite(rawBox[0]) ? Number(rawBox[0]) : 0,
      Number.isFinite(rawBox[1]) ? Number(rawBox[1]) : 0,
      Number.isFinite(rawBox[2]) ? Number(rawBox[2]) : 0,
      Number.isFinite(rawBox[3]) ? Number(rawBox[3]) : 0,
    ]
    lines.push({ t: text, c, b })
  }
  const paperShare =
    typeof record.paper === 'number' && Number.isFinite(record.paper)
      ? Math.max(0, Math.min(1, record.paper))
      : undefined
  return paperShare !== undefined ? { lines, paperShare } : { lines }
}

function makeAbortError(startMs: number): KbOcrResult {
  return {
    ok: false,
    status: 'aborted',
    text: '',
    lines: [],
    error: 'OCR canceled',
    durationMs: Date.now() - startMs,
  }
}

function killChildSafely(child: ChildProcess): void {
  try {
    if (child.exitCode === null && !child.killed) {
      child.kill('SIGTERM')
    }
  } catch {
    // Process may already have exited between the check and kill.
  }
}

/**
 * Bounded offline OCR runner backed by win-ocr.exe (execFile, shell:false).
 * Manages a semaphore queue, tracks every live child process, and kills all
 * active processes immediately on AbortSignal or dispose().
 */
export class KbLocalOcrService {
  private readonly helperPathOverride?: string
  private readonly disableAutoDiscovery: boolean
  private readonly platform: NodeJS.Platform
  private readonly concurrency: number
  private readonly defaultTimeoutMs: number
  private readonly defaultLanguages: string[]
  private readonly pdfRasterizer?: PdfPageRasterizer
  private readonly execFileImpl: ExecFileLike
  private readonly disposeController = new AbortController()
  private readonly liveChildren = new Set<ChildProcess>()
  private readonly waitQueue: Array<{ start: () => void; cancel: () => void }> = []
  private activeCount = 0
  private completedCount = 0
  private fallbackCount = 0
  private errorCount = 0
  private noLanguageDetected = false
  private lastKnownHelperPath: string | null = null
  private disposed = false

  constructor(opts: KbLocalOcrOptions = {}) {
    this.helperPathOverride = opts.helperPath
    this.disableAutoDiscovery = opts.disableAutoDiscovery ?? false
    this.platform = opts.platform ?? process.platform
    this.concurrency = clampOcrConcurrency(opts.concurrency)
    this.defaultTimeoutMs = clampOcrTimeoutMs(opts.timeoutMs)
    this.defaultLanguages = sanitizeLanguageHints(opts.languages)
    this.pdfRasterizer = opts.pdfRasterizer
    this.execFileImpl = opts.execFileImpl ?? (execFile as unknown as ExecFileLike)
  }

  getHelperPath(): string | null {
    const resolved = resolveWinOcrHelperPath({
      helperPath: this.helperPathOverride,
      disableAutoDiscovery: this.disableAutoDiscovery,
      platform: this.platform,
    })
    if (resolved !== this.lastKnownHelperPath) {
      this.lastKnownHelperPath = resolved
      this.noLanguageDetected = false
    }
    return resolved
  }

  isAvailable(): boolean {
    return this.getHelperPath() !== null && !this.noLanguageDetected
  }

  /** Clear cached no-language detection so the next call re-probes win-ocr.exe. */
  resetAvailability(): void {
    this.noLanguageDetected = false
  }

  getActiveChildPids(): number[] {
    const pids: number[] = []
    for (const child of this.liveChildren) {
      if (typeof child.pid === 'number' && child.exitCode === null) {
        pids.push(child.pid)
      }
    }
    return pids
  }

  snapshot(): KbOcrServiceSnapshot {
    const helperPath = this.getHelperPath()
    return {
      available: helperPath !== null && !this.noLanguageDetected,
      helperPath,
      active: this.activeCount,
      queued: this.waitQueue.length,
      livePids: this.getActiveChildPids(),
      completed: this.completedCount,
      fallbacks: this.fallbackCount,
      errors: this.errorCount,
    }
  }

  private mergeSignal(external?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
    if (!external) return { signal: this.disposeController.signal, cleanup: () => undefined }
    const combined = new AbortController()
    const onAbort = () => combined.abort()
    if (this.disposeController.signal.aborted || external.aborted) {
      combined.abort()
      return { signal: combined.signal, cleanup: () => undefined }
    }
    this.disposeController.signal.addEventListener('abort', onAbort, { once: true })
    external.addEventListener('abort', onAbort, { once: true })
    return {
      signal: combined.signal,
      cleanup: () => {
        this.disposeController.signal.removeEventListener('abort', onAbort)
        external.removeEventListener('abort', onAbort)
      },
    }
  }

  private async runWithSlot<T>(
    signal: AbortSignal,
    task: () => Promise<T>,
    onAbort: () => T,
  ): Promise<T> {
    if (signal.aborted || this.disposed) return onAbort()
    if (this.activeCount >= this.concurrency) {
      const acquired = await new Promise<boolean>((resolve) => {
        let settled = false
        const entry = {
          start: () => {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', abortHandler)
            resolve(true)
          },
          cancel: () => {
            if (settled) return
            settled = true
            signal.removeEventListener('abort', abortHandler)
            resolve(false)
          },
        }
        const abortHandler = () => {
          const idx = this.waitQueue.indexOf(entry)
          if (idx !== -1) this.waitQueue.splice(idx, 1)
          entry.cancel()
        }
        signal.addEventListener('abort', abortHandler, { once: true })
        this.waitQueue.push(entry)
      })
      if (!acquired || signal.aborted || this.disposed) return onAbort()
    }
    this.activeCount += 1
    try {
      return await task()
    } finally {
      this.activeCount -= 1
      const next = this.waitQueue.shift()
      if (next) next.start()
    }
  }

  async ocrBuffer(bytes: Uint8Array, opts: KbOcrRunOptions = {}): Promise<KbOcrResult> {
    const startMs = Date.now()
    const { signal, cleanup } = this.mergeSignal(opts.signal)
    try {
      if (signal.aborted || this.disposed) return makeAbortError(startMs)
      if (bytes.byteLength === 0) {
        this.errorCount += 1
        return {
          ok: false,
          status: 'corrupt-image',
          text: '',
          lines: [],
          error: 'empty image input',
          durationMs: Date.now() - startMs,
        }
      }
      if (bytes.byteLength > KB_OCR_MAX_IMAGE_BYTES) {
        this.errorCount += 1
        return {
          ok: false,
          status: 'too-large',
          text: '',
          lines: [],
          error: `image exceeds ${KB_OCR_MAX_IMAGE_BYTES} byte limit`,
          durationMs: Date.now() - startMs,
        }
      }
      if (!detectImageFormat(bytes)) {
        this.errorCount += 1
        return {
          ok: false,
          status: 'corrupt-image',
          text: '',
          lines: [],
          error: 'invalid or unsupported image header',
          durationMs: Date.now() - startMs,
        }
      }
      const helperPath = this.getHelperPath()
      if (!helperPath || this.noLanguageDetected) {
        this.fallbackCount += 1
        return {
          ok: false,
          status: 'ocr-unavailable',
          text: '',
          lines: [],
          error: this.noLanguageDetected
            ? 'no OCR language installed'
            : 'local OCR helper binary not found',
          durationMs: Date.now() - startMs,
        }
      }
      const timeoutMs = clampOcrTimeoutMs(opts.timeoutMs ?? this.defaultTimeoutMs)
      const langs = sanitizeLanguageHints(opts.languages ?? this.defaultLanguages)
      const args = langs.length > 0 ? [langs.join(',')] : []

      return await this.runWithSlot(
        signal,
        () => this.execHelper(helperPath, args, bytes, timeoutMs, signal, startMs),
        () => makeAbortError(startMs),
      )
    } finally {
      cleanup()
    }
  }

  private execHelper(
    helperPath: string,
    args: readonly string[],
    bytes: Uint8Array,
    timeoutMs: number,
    signal: AbortSignal,
    startMs: number,
  ): Promise<KbOcrResult> {
    if (signal.aborted || this.disposed) return Promise.resolve(makeAbortError(startMs))
    return new Promise<KbOcrResult>((resolve) => {
      let settled = false
      let aborted = false
      let timedOut = false
      let child: ChildProcess | null = null

      const finish = (res: KbOcrResult) => {
        if (settled) return
        settled = true
        clearTimeout(killTimer)
        signal.removeEventListener('abort', onAbort)
        if (child) this.liveChildren.delete(child)
        resolve(res)
      }

      const onAbort = () => {
        aborted = true
        if (child) killChildSafely(child)
        finish(makeAbortError(startMs))
      }

      // Hard watchdog timer slightly past execFile's own timeout guarantees we
      // never hang if a stub or OS call ignores the initial timeout.
      const killTimer = setTimeout(() => {
        timedOut = true
        if (child) killChildSafely(child)
        this.errorCount += 1
        finish({
          ok: false,
          status: 'timeout',
          text: '',
          lines: [],
          error: `OCR timed out after ${timeoutMs}ms`,
          durationMs: Date.now() - startMs,
        })
      }, timeoutMs + 250)
      killTimer.unref?.()

      signal.addEventListener('abort', onAbort, { once: true })

      try {
        // Strictly shell:false via execFile; image bytes flow over stdin so
        // arbitrary filenames/paths never enter command parsing.
        child = this.execFileImpl(
          helperPath,
          args,
          {
            shell: false,
            windowsHide: true,
            timeout: timeoutMs,
            maxBuffer: KB_OCR_MAX_BUFFER_BYTES,
            encoding: 'buffer',
          },
          (err, stdout, stderr) => {
            if (aborted) {
              finish(makeAbortError(startMs))
              return
            }
            if (timedOut || (err && err.killed && err.signal !== null)) {
              this.errorCount += 1
              finish({
                ok: false,
                status: 'timeout',
                text: '',
                lines: [],
                error: `OCR timed out after ${timeoutMs}ms`,
                durationMs: Date.now() - startMs,
              })
              return
            }
            if (err) {
              const code = (err as { code?: number | string }).code
              const errMsg = stderr?.toString('utf8').trim() || err.message
              if (code === 4) {
                this.noLanguageDetected = true
                this.fallbackCount += 1
                finish({
                  ok: false,
                  status: 'ocr-unavailable',
                  text: '',
                  lines: [],
                  error: errMsg || 'no OCR language installed',
                  durationMs: Date.now() - startMs,
                })
                return
              }
              if (code === 2) {
                this.errorCount += 1
                finish({
                  ok: false,
                  status: 'corrupt-image',
                  text: '',
                  lines: [],
                  error: errMsg || 'cannot decode image',
                  durationMs: Date.now() - startMs,
                })
                return
              }
              if (code === 'ENOENT') {
                this.fallbackCount += 1
                finish({
                  ok: false,
                  status: 'ocr-unavailable',
                  text: '',
                  lines: [],
                  error: errMsg || 'OCR helper missing',
                  durationMs: Date.now() - startMs,
                })
                return
              }
              this.errorCount += 1
              finish({
                ok: false,
                status: 'error',
                text: '',
                lines: [],
                error: errMsg || 'OCR execution failed',
                durationMs: Date.now() - startMs,
              })
              return
            }
            const parsed = parseWinOcrJson(stdout.toString('utf8'))
            if (!parsed) {
              this.errorCount += 1
              finish({
                ok: false,
                status: 'error',
                text: '',
                lines: [],
                error: 'malformed OCR JSON output',
                durationMs: Date.now() - startMs,
              })
              return
            }
            const text = parsed.lines.map((l) => l.t).join('\n').trim()
            this.completedCount += 1
            finish({
              ok: true,
              status: text.length > 0 ? 'ok' : 'empty',
              text,
              lines: parsed.lines,
              ...(parsed.paperShare !== undefined ? { paperShare: parsed.paperShare } : {}),
              durationMs: Date.now() - startMs,
            })
          },
        )
        this.liveChildren.add(child)
        child.once('exit', () => {
          if (child) this.liveChildren.delete(child)
        })
        if (child.stdin) {
          // Ignore EPIPE when win-ocr.exe rejects malformed input immediately.
          child.stdin.on('error', () => undefined)
          child.stdin.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
        }
      } catch (e) {
        this.errorCount += 1
        finish({
          ok: false,
          status: 'error',
          text: '',
          lines: [],
          error: e instanceof Error ? e.message : String(e),
          durationMs: Date.now() - startMs,
        })
      }
    })
  }

  async ocrImageFile(filePath: string, opts: KbOcrRunOptions = {}): Promise<KbOcrResult> {
    const startMs = Date.now()
    if (opts.signal?.aborted || this.disposed) return makeAbortError(startMs)
    if (!isOcrImagePath(filePath)) {
      this.errorCount += 1
      return {
        ok: false,
        status: 'corrupt-image',
        text: '',
        lines: [],
        error: `unsupported image extension: ${extname(filePath)}`,
        durationMs: Date.now() - startMs,
      }
    }
    try {
      // Use lstat so symlinks and non-regular files are rejected before reading.
      const st = await lstat(filePath)
      if (st.isSymbolicLink() || !st.isFile()) {
        this.errorCount += 1
        return {
          ok: false,
          status: 'corrupt-image',
          text: '',
          lines: [],
          error: st.isSymbolicLink()
            ? 'symlinks are not allowed for OCR'
            : 'path is not a regular file',
          durationMs: Date.now() - startMs,
        }
      }
      if (st.size > KB_OCR_MAX_IMAGE_BYTES) {
        this.errorCount += 1
        return {
          ok: false,
          status: 'too-large',
          text: '',
          lines: [],
          error: `image exceeds ${KB_OCR_MAX_IMAGE_BYTES} byte limit`,
          durationMs: Date.now() - startMs,
        }
      }
      const raw = await readFile(filePath)
      return await this.ocrBuffer(
        new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
        opts,
      )
    } catch (e) {
      this.errorCount += 1
      return {
        ok: false,
        status: 'error',
        text: '',
        lines: [],
        error: e instanceof Error ? e.message : String(e),
        durationMs: Date.now() - startMs,
      }
    }
  }

  /**
   * Detect textless scanned pages inside a PDF and run OCR over them using the
   * configured rasterizer, returning `#page=N`-formatted chunks ready for FTS5.
   */
  async ocrPdfPages(
    pdfPath: string,
    pageTexts: readonly string[],
    opts: { signal?: AbortSignal; minChars?: number; maxPages?: number } = {},
  ): Promise<KbPdfOcrResult> {
    const { signal, cleanup } = this.mergeSignal(opts.signal)
    try {
      if (signal.aborted || this.disposed) {
        return {
          ok: false,
          status: 'aborted',
          text: '',
          textlessPages: [],
          ocrPages: [],
          fallbackPages: [],
          chunks: [],
          error: 'OCR canceled',
        }
      }
      // Reject symlinks and non-regular files before opening the PDF descriptor.
      const pdfStat = await lstat(pdfPath)
      if (pdfStat.isSymbolicLink() || !pdfStat.isFile()) {
        this.errorCount += 1
        return {
          ok: false,
          status: 'corrupt-pdf',
          text: '',
          textlessPages: [],
          ocrPages: [],
          fallbackPages: [],
          chunks: [],
          error: pdfStat.isSymbolicLink()
            ? 'symlinks are not allowed for PDF OCR'
            : 'PDF path is not a regular file',
        }
      }
      // Read only the first 1024 bytes to validate %PDF- without loading large PDFs into RAM.
      const headBuf = Buffer.alloc(1024)
      let bytesRead = 0
      const fh = await open(pdfPath, 'r')
      try {
        const readRes = await fh.read(headBuf, 0, headBuf.length, 0)
        bytesRead = readRes.bytesRead
      } finally {
        await fh.close().catch(() => undefined)
      }
      if (!validatePdfHeader(new Uint8Array(headBuf.buffer, headBuf.byteOffset, bytesRead))) {
        this.errorCount += 1
        return {
          ok: false,
          status: 'corrupt-pdf',
          text: '',
          textlessPages: [],
          ocrPages: [],
          fallbackPages: [],
          chunks: [],
          error: 'invalid PDF header',
        }
      }
      const minChars = clampTextlessMinChars(opts.minChars)
      const maxPages =
        opts.maxPages !== undefined && Number.isFinite(opts.maxPages) && opts.maxPages > 0
          ? Math.floor(opts.maxPages)
          : pageTexts.length
      const chunks: KbOcrPageChunk[] = []
      const textlessPages: number[] = []
      const ocrPages: number[] = []
      const fallbackPages: number[] = []

      const toOcr: number[] = []
      for (let i = 0; i < pageTexts.length; i++) {
        const pageNum = i + 1
        const existing = (pageTexts[i] ?? '').replace(/^\s*\[Page\s+\d+\]\s*/i, '').trim()
        if (!isTextlessPdfPage(existing, minChars)) {
          chunks.push({ page: pageNum, text: existing, source: 'text' })
          continue
        }
        textlessPages.push(pageNum)
        chunks.push({ page: pageNum, text: existing, source: 'empty' })
        if (toOcr.length < maxPages) toOcr.push(pageNum)
      }

      if (toOcr.length === 0) {
        return {
          ok: true,
          status: 'ok',
          text: formatOcrPageChunks(chunks),
          textlessPages,
          ocrPages,
          fallbackPages,
          chunks,
        }
      }

      if (!this.isAvailable() || !this.pdfRasterizer) {
        this.fallbackCount += toOcr.length
        fallbackPages.push(...toOcr)
        return {
          ok: true,
          status: 'ocr-unavailable',
          text: formatOcrPageChunks(chunks),
          textlessPages,
          ocrPages,
          fallbackPages,
          chunks,
          error: !this.isAvailable()
            ? 'local OCR helper binary not found'
            : 'PDF page rasterizer not configured',
        }
      }

      await Promise.all(
        toOcr.map(async (pageNum) => {
          if (signal.aborted || this.disposed) {
            fallbackPages.push(pageNum)
            return
          }
          try {
            const png = await this.pdfRasterizer!(pdfPath, pageNum, signal)
            if (!png || signal.aborted || this.disposed) {
              fallbackPages.push(pageNum)
              return
            }
            const res = await this.ocrBuffer(png, { signal })
            if (res.ok && res.text.trim().length > 0) {
              const target = chunks.find((c) => c.page === pageNum)
              if (target) {
                target.text = res.text
                target.source = 'ocr'
              }
              ocrPages.push(pageNum)
            } else {
              fallbackPages.push(pageNum)
            }
          } catch {
            fallbackPages.push(pageNum)
          }
        }),
      )

      if (signal.aborted || this.disposed) {
        return {
          ok: false,
          status: 'aborted',
          text: formatOcrPageChunks(chunks),
          textlessPages,
          ocrPages: ocrPages.sort((a, b) => a - b),
          fallbackPages: fallbackPages.sort((a, b) => a - b),
          chunks,
          error: 'OCR canceled',
        }
      }

      return {
        ok: true,
        status: ocrPages.length > 0 ? 'ok' : 'ocr-unavailable',
        text: formatOcrPageChunks(chunks),
        textlessPages,
        ocrPages: ocrPages.sort((a, b) => a - b),
        fallbackPages: fallbackPages.sort((a, b) => a - b),
        chunks,
      }
    } catch (e) {
      this.errorCount += 1
      return {
        ok: false,
        status: 'error',
        text: '',
        textlessPages: [],
        ocrPages: [],
        fallbackPages: [],
        chunks: [],
        error: e instanceof Error ? e.message : String(e),
      }
    } finally {
      cleanup()
    }
  }

  /** Abort all queued and in-flight OCR calls and terminate live child PIDs. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.disposeController.abort()
    while (this.waitQueue.length > 0) {
      const entry = this.waitQueue.shift()
      entry?.cancel()
    }
    for (const child of [...this.liveChildren]) {
      killChildSafely(child)
    }
    this.liveChildren.clear()
  }
}
