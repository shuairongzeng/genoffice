/**
 * Opt-in Active Document / Window Context Bridge for AI Butler 2.0.
 *
 * Captures a strictly size-capped, secret-redacted snapshot of the currently
 * active editor tab (title, granted path, and optional excerpt) for injection
 * into Chief Butler turns. Never leaks ungranted file paths, never reads binary
 * or oversized files, sanitizes prompt-fence breakouts, and detects stale
 * mid-turn active-tab switches.
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'

import {
  DEFAULT_BUTLER_ACTIVE_CONTEXT_CONFIG,
  normalizeButlerActiveContextConfig,
  type ButlerActiveContextConfig,
  type ButlerActiveContextConfigPatch,
  type ButlerActiveContextSnapshot,
  type ButlerActiveContextState,
} from '../../shared/butler-v2-api'
import { redactTelemetrySecrets } from '../../shared/butler-worker-telemetry'
import { atomicWriteSecureFile } from './butler-secure-write'

const BUTLER_ACTIVE_CONTEXT_FILENAME = 'butler-active-context.json'
const MAX_TITLE_LEN = 120
const MAX_PATH_LEN = 260
const MAX_KIND_LEN = 32
const MAX_READ_BYTES = 16 * 1024
const MAX_BLOCK_CHARS = 4800

const TEXT_EXCERPT_EXTS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.csv',
  '.tsv',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.rs',
  '.go',
  '.log',
])

const EXTRA_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g,
  /\b(?:AIza[0-9A-Za-z\-_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z\-]{10,}|gh[pousr]_[0-9A-Za-z]{20,}|glpat-[0-9A-Za-z\-_]{16,})\b/g,
  /\b(?:OPENAI|ANTHROPIC|GEMINI|GOOGLE|AZURE|AWS|GITHUB|API)[_-]?(?:API[_-]?)?(?:KEY|TOKEN|SECRET)\s*[:=]\s*["']?[^\s"'`;,]{6,}["']?/gi,
  /\b(?:password|passwd|secret|client_secret|access_token|refresh_token)\s*[:=]\s*["']?[^\s"'`;,]{4,}["']?/gi,
]

const SKIPPED_TAB_KINDS = new Set(['home', 'help', 'butler-desk', 'terminal', 'compare'])

export interface ActiveTabCandidate {
  readonly id: string
  readonly kind: string
  readonly title: string
  readonly filePath?: string
  readonly excerpt?: string
}

export interface ButlerActiveContextDeps {
  readonly statePath: string
  readonly now?: () => number
  readonly getActiveTab: () => ActiveTabCandidate | null
  readonly getSplitTabs?: () => readonly ActiveTabCandidate[]
  readonly isPathGranted: (filePath: string) => boolean
  readonly readExcerptOverride?: (tab: ActiveTabCandidate, maxChars: number) => Promise<string | undefined> | string | undefined
}

export interface ButlerActiveContextBridge {
  getConfig(): ButlerActiveContextConfig
  setConfig(patch: ButlerActiveContextConfigPatch): Promise<ButlerActiveContextConfig>
  captureSnapshot(opts?: { readonly force?: boolean }): Promise<ButlerActiveContextSnapshot | null>
  getState(): Promise<ButlerActiveContextState>
  buildPromptBlock(opts?: {
    readonly snapshot?: ButlerActiveContextSnapshot | null
    readonly currentTabId?: string | null
    readonly discardIfStale?: boolean
  }): Promise<string>
}

/** Resolve the persisted active-context bridge config file inside `userDataDir`. */
export function butlerActiveContextPath(userDataDir: string): string {
  return join(userDataDir, BUTLER_ACTIVE_CONTEXT_FILENAME)
}

/** Clip text cleanly to `maxChars` without splitting UTF-16 surrogate pairs. */
export function clipCodePointSafe(text: string, maxChars: number): {
  readonly text: string
  readonly truncated: boolean
} {
  if (maxChars <= 0 || !text) return { text: '', truncated: text.length > 0 }
  if (text.length <= maxChars) return { text, truncated: false }
  const codePoints = Array.from(text)
  if (codePoints.length <= maxChars) return { text, truncated: false }
  const head = codePoints.slice(0, Math.max(0, maxChars - 1)).join('').trimEnd()
  return { text: `${head}…`, truncated: true }
}

/** Redact credentials, tokens, private keys, and `.env` secrets, returning the redaction count. */
export function redactActiveContextSecrets(raw: string): {
  readonly text: string
  readonly redactedCount: number
} {
  if (!raw) return { text: '', redactedCount: 0 }
  let count = 0
  let current = raw

  for (const pattern of EXTRA_SECRET_PATTERNS) {
    pattern.lastIndex = 0
    current = current.replace(pattern, (match) => {
      count += 1
      const kvIdx = match.search(/[:=]/)
      if (kvIdx > 0 && !match.startsWith('-----BEGIN')) {
        return `${match.slice(0, kvIdx + 1)}[REDACTED]`
      }
      return '[REDACTED]'
    })
  }

  const telemetryRedacted = redactTelemetrySecrets(current)
  if (telemetryRedacted !== current) {
    const beforeHits = (current.match(/\[REDACTED\]/g) ?? []).length
    const afterHits = (telemetryRedacted.match(/\[REDACTED\]/g) ?? []).length
    count += Math.max(1, afterHits - beforeHits)
    current = telemetryRedacted
  }

  return { text: current, redactedCount: count }
}

/** Strip control chars and neutralize closing/opening XML fence tags inside untrusted document text. */
function sanitizeFenceText(raw: string): string {
  return raw
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/<\/?\s*active_document_context\b[^>]*>/gi, '[fence]')
    .replace(/<\/?\s*butler_live_state\b[^>]*>/gi, '[fence]')
}

function safeJsonReviver(key: string, value: unknown): unknown {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    return undefined
  }
  return value
}

function loadConfig(filePath: string): ButlerActiveContextConfig {
  if (!existsSync(filePath)) return { ...DEFAULT_BUTLER_ACTIVE_CONTEXT_CONFIG }
  try {
    const rawText = readFileSync(filePath, 'utf8')
    const parsed: unknown = JSON.parse(rawText, safeJsonReviver)
    return normalizeButlerActiveContextConfig(parsed)
  } catch {
    return { ...DEFAULT_BUTLER_ACTIVE_CONTEXT_CONFIG }
  }
}

async function readBoundedTextPrefix(filePath: string): Promise<string | undefined> {
  if (filePath.includes('\0')) return undefined
  const ext = extname(filePath).toLowerCase()
  if (!TEXT_EXCERPT_EXTS.has(ext)) return undefined

  let handle
  try {
    const info = await stat(filePath)
    if (!info.isFile() || info.size === 0) return undefined
    handle = await open(filePath, 'r')
    const readLen = Math.min(info.size, MAX_READ_BYTES)
    const buf = Buffer.allocUnsafe(readLen)
    const { bytesRead } = await handle.read(buf, 0, readLen, 0)
    if (bytesRead <= 0) return undefined
    const slice = buf.subarray(0, bytesRead)
    // Reject likely binary content containing NUL bytes.
    if (slice.includes(0)) return undefined
    return slice.toString('utf8')
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Return true when the active tab changed after the snapshot was captured. */
export function isActiveContextSnapshotStale(
  snapshot: ButlerActiveContextSnapshot | null | undefined,
  currentTabId: string | null | undefined,
): boolean {
  if (!snapshot || !currentTabId) return false
  return snapshot.tabId !== currentTabId
}

/**
 * Format a captured active-document snapshot into a strictly capped prompt block.
 * Returns `''` when disabled, missing, or discarded due to a mid-turn tab switch.
 */
export function formatActiveContextPromptBlock(
  snapshot: ButlerActiveContextSnapshot | null | undefined,
  opts?: {
    readonly currentTabId?: string | null
    readonly discardIfStale?: boolean
  },
): string {
  if (!snapshot) return ''
  const stale = snapshot.stale || isActiveContextSnapshotStale(snapshot, opts?.currentTabId)
  if (stale && opts?.discardIfStale) {
    return ''
  }

  const lines: string[] = [
    `Tab: ${sanitizeFenceText(snapshot.title)} (${sanitizeFenceText(snapshot.kind)})`,
  ]
  if (stale) {
    lines.push('Note: Active tab switched mid-turn; this context reflects the tab active when the request began.')
  }
  if (snapshot.pathGranted && snapshot.filePath) {
    lines.push(`Path: ${sanitizeFenceText(snapshot.filePath)}`)
  } else {
    lines.push('Path: [not granted]')
  }
  if (snapshot.excerpt && snapshot.excerpt.length > 0) {
    lines.push(`Excerpt${snapshot.excerptTruncated ? ' (truncated)' : ''}:`)
    lines.push(sanitizeFenceText(snapshot.excerpt))
  }
  if (snapshot.splitTabs?.length) {
    lines.push('Split panes:', ...snapshot.splitTabs.map((p) => `- ${sanitizeFenceText(p.title)} (${sanitizeFenceText(p.kind)}) | ${p.pathGranted && p.filePath ? sanitizeFenceText(p.filePath) : '[not granted]'}`))
  }

  const inner = lines.join('\n')
  const openTag = '<active_document_context>\n'
  const closeTag = '\n</active_document_context>'
  const maxInner = MAX_BLOCK_CHARS - openTag.length - closeTag.length
  const clipped = clipCodePointSafe(inner, Math.max(0, maxInner))
  return `${openTag}${clipped.text}${closeTag}`
}

/** Create the opt-in Active Document / Window Context Bridge for Chief Butler. */
export function createButlerActiveContextBridge(
  deps: ButlerActiveContextDeps,
): ButlerActiveContextBridge {
  const nowFn = deps.now ?? (() => Date.now())
  let config: ButlerActiveContextConfig = loadConfig(deps.statePath)

  const captureSnapshot = async (opts?: {
    readonly force?: boolean
  }): Promise<ButlerActiveContextSnapshot | null> => {
    if (!opts?.force && !config.enabled) return null
    const tab = deps.getActiveTab()
    if (!tab || !tab.id || SKIPPED_TAB_KINDS.has(tab.kind)) return null

    const kindClip = clipCodePointSafe(sanitizeFenceText(tab.kind || 'unknown'), MAX_KIND_LEN)
    const rawTitleRedacted = redactActiveContextSecrets(sanitizeFenceText(tab.title || 'Untitled'))
    const titleClip = clipCodePointSafe(rawTitleRedacted.text || 'Untitled', MAX_TITLE_LEN)
    let redactedCount = rawTitleRedacted.redactedCount

    const rawPath = typeof tab.filePath === 'string' && tab.filePath.trim().length > 0
      ? tab.filePath.trim()
      : ''
    const pathGranted = Boolean(
      rawPath && !rawPath.includes('\0') && deps.isPathGranted(rawPath),
    )

    let safeFilePath: string | undefined
    if (pathGranted) {
      const pathRedacted = redactActiveContextSecrets(sanitizeFenceText(rawPath))
      redactedCount += pathRedacted.redactedCount
      safeFilePath = clipCodePointSafe(pathRedacted.text, MAX_PATH_LEN).text
    }

    let excerpt: string | undefined
    let excerptTruncated = false
    if (config.includeExcerpt) {
      let rawExcerpt: string | undefined
      if (typeof tab.excerpt === 'string' && tab.excerpt.length > 0) {
        rawExcerpt = tab.excerpt
      } else if (deps.readExcerptOverride) {
        // Only invoke override for granted paths or non-file tabs (e.g. browser title/selection).
        if (pathGranted || !rawPath) {
          rawExcerpt = await Promise.resolve(
            deps.readExcerptOverride(tab, config.maxExcerptChars),
          ).catch(() => undefined)
        }
      } else if (pathGranted && rawPath) {
        rawExcerpt = await readBoundedTextPrefix(rawPath)
      }

      if (rawExcerpt && rawExcerpt.length > 0) {
        const sanitized = sanitizeFenceText(rawExcerpt)
        const redacted = redactActiveContextSecrets(sanitized)
        redactedCount += redacted.redactedCount
        const clipped = clipCodePointSafe(redacted.text, config.maxExcerptChars)
        excerpt = clipped.text
        excerptTruncated = clipped.truncated
      }
    }

    // Re-check active tab after async read to flag mid-capture switches.
    const latestTab = deps.getActiveTab()
    const stale = Boolean(latestTab && latestTab.id !== tab.id)
    const seenSplitIds = new Set<string>()
    const splitTabs = (deps.getSplitTabs?.() ?? []).filter((p) => p?.id && !SKIPPED_TAB_KINDS.has(p.kind) && !seenSplitIds.has(p.id) && seenSplitIds.add(p.id)).slice(0, 2).map((p) => {
      const fp = typeof p.filePath === 'string' && !p.filePath.includes('\0') ? p.filePath.trim() : ''
      const granted = Boolean(fp && deps.isPathGranted(fp))
      const rt = redactActiveContextSecrets(sanitizeFenceText(p.title || 'Untitled')); const rp = granted ? redactActiveContextSecrets(sanitizeFenceText(fp)) : null; redactedCount += rt.redactedCount + (rp?.redactedCount ?? 0)
      return { id: p.id, kind: clipCodePointSafe(sanitizeFenceText(p.kind || 'unknown'), MAX_KIND_LEN).text, title: clipCodePointSafe(rt.text || 'Untitled', MAX_TITLE_LEN).text, pathGranted: granted, ...(rp ? { filePath: clipCodePointSafe(rp.text, MAX_PATH_LEN).text } : {}) }
    })

    return {
      captureId: `ctx-${randomBytes(4).toString('hex')}`,
      capturedAt: nowFn(),
      tabId: tab.id,
      kind: kindClip.text,
      title: titleClip.text,
      pathGranted,
      ...(safeFilePath ? { filePath: safeFilePath } : {}),
      ...(excerpt ? { excerpt } : {}),
      excerptTruncated,
      redactedCount,
      stale,
      ...(splitTabs.length >= 2 ? { splitTabs } : {}),
    }
  }

  return {
    getConfig(): ButlerActiveContextConfig {
      return { ...config }
    },

    async setConfig(patch: ButlerActiveContextConfigPatch): Promise<ButlerActiveContextConfig> {
      config = normalizeButlerActiveContextConfig(patch, config)
      await atomicWriteSecureFile(deps.statePath, `${JSON.stringify(config, null, 2)}\n`)
      return { ...config }
    },

    captureSnapshot,

    async getState(): Promise<ButlerActiveContextState> {
      const preview = config.enabled ? await captureSnapshot({ force: true }) : null
      return {
        config: { ...config },
        preview,
      }
    },

    async buildPromptBlock(opts): Promise<string> {
      if (!config.enabled) return ''
      const snapshot = opts?.snapshot ?? (await captureSnapshot())
      if (!snapshot) return ''
      const currentTabId = opts?.currentTabId ?? deps.getActiveTab()?.id ?? null
      return formatActiveContextPromptBlock(snapshot, {
        currentTabId,
        discardIfStale: opts?.discardIfStale,
      })
    },
  }
}
