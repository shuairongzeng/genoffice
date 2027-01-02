/**
 * Shared types, limits, and pure input validators for Desktop Widgets 2.0
 * (Briefing Card, Quick Workflow Tiles, Drop Shelf, and Widgets Hub).
 *
 * Kept free of Node and Electron imports so main, preload, and renderer
 * processes share a single validation contract.
 */

export const DROP_SHELF_MAX_ITEMS = 100
export const DROP_SHELF_MAX_SNIPPET_BYTES = 500 * 1024 // 500 KB strict cap
export const DROP_SHELF_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const DROP_SHELF_MIN_TTL_MS = 60 * 1000
export const DROP_SHELF_MAX_TTL_MS = 90 * 24 * 60 * 60 * 1000
export const DROP_SHELF_MAX_PATH_CHARS = 4096
export const DROP_SHELF_MAX_LABEL_CHARS = 120

export const DESKTOP_WIDGET_IDS = ['briefing', 'workflows', 'shelf'] as const
export type DesktopWidgetId = (typeof DESKTOP_WIDGET_IDS)[number]

export type DropShelfItemKind = 'text' | 'url' | 'file'

export interface DropShelfItem {
  readonly id: string
  readonly kind: DropShelfItemKind
  readonly content: string
  readonly label: string
  readonly hash: string
  readonly bytes: number
  readonly createdAt: number
  readonly expiresAt: number
  readonly missing?: boolean
}

export interface DropShelfAddInput {
  readonly kind?: DropShelfItemKind
  readonly content: string
  readonly label?: string
  readonly ttlMs?: number
}

export type DropShelfErrorCode =
  | 'empty'
  | 'too_large'
  | 'unsafe_url'
  | 'unsafe_path'
  | 'missing_path'
  | 'cap_reached'
  | 'invalid'

export interface DropShelfAddResult {
  readonly ok: boolean
  readonly item?: DropShelfItem
  readonly deduped?: boolean
  readonly items: readonly DropShelfItem[]
  readonly code?: DropShelfErrorCode
  readonly error?: string
}

export interface DropShelfClearOptions {
  readonly expiredOnly?: boolean
}

export interface DropShelfActionResult {
  readonly ok: boolean
  readonly items: readonly DropShelfItem[]
  readonly removedCount?: number
  readonly error?: string
}

export interface DropShelfOpenResult {
  readonly ok: boolean
  readonly error?: string
}

export interface QuickWorkflowSummary {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly stepCount: number
}

export type QuickWorkflowRunStatus = 'idle' | 'running' | 'ok' | 'cancelled' | 'error'

export interface QuickWorkflowRunResult {
  readonly ok: boolean
  readonly recipeId: string
  readonly status: 'running' | 'ok' | 'cancelled' | 'error'
  readonly deduped?: boolean
  readonly durationMs: number
  readonly outputCount: number
  readonly error?: string
}

export interface QuickWorkflowCancelResult {
  readonly ok: boolean
  readonly recipeId: string
  readonly cancelled: boolean
}

/** Dangerous URI schemes rejected even when obfuscated with case or whitespace. */
const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|data|file|filesystem|blob|chrome|about|ms-appx):/i
const CONTROL_AND_SPACE_RE = /[\u0000-\u0020\u007f]+/g
// eslint-disable-next-line no-control-regex -- explicitly rejecting ASCII control characters in paths
const PATH_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const WINDOWS_ABS_RE = /^[a-zA-Z]:[\\/]/
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i
const WINDOWS_ADS_OR_BAD_CHAR_RE = /[<>:"|?*]/
const ANY_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/

/** Return true if a trimmed string starts with a dangerous URI scheme after de-obfuscation. */
export function hasDangerousUriScheme(raw: string): boolean {
  const collapsed = raw.replace(CONTROL_AND_SPACE_RE, '')
  return DANGEROUS_SCHEME_RE.test(collapsed)
}

/**
 * Validate a URL for the Drop Shelf. Only `http:` and `https:` URLs pass;
 * `javascript:`, `vbscript:`, `data:`, `file:`, and malformed URLs return null.
 */
export function sanitizeDropUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || hasDangerousUriScheme(trimmed)) return null
  // Reject raw control characters embedded inside URLs.
  if (PATH_CONTROL_CHAR_RE.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  return parsed.href
}

/**
 * Validate file path syntax for the Drop Shelf without touching the filesystem.
 * Rejects relative paths, null/control bytes, UNC shares, device paths,
 * Windows reserved names (including trailing spaces/dots), and ADS colons.
 */
export function isValidShelfFilePathSyntax(raw: string): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > DROP_SHELF_MAX_PATH_CHARS) return false
  if (PATH_CONTROL_CHAR_RE.test(trimmed)) return false
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return false

  const isWinAbs = WINDOWS_ABS_RE.test(trimmed)
  if (!trimmed.startsWith('/') && !isWinAbs) return false

  const body = isWinAbs ? trimmed.slice(2) : trimmed
  if (WINDOWS_ADS_OR_BAD_CHAR_RE.test(body)) return false

  const segments = body.split(/[\\/]+/).filter(Boolean)
  for (const segment of segments) {
    if (segment === '..') return false
    const cleaned = segment.replace(/[ .]+$/, '')
    const dotIdx = cleaned.indexOf('.')
    const stem = (dotIdx === -1 ? cleaned : cleaned.slice(0, dotIdx)).replace(/[ .]+$/, '')
    if (WINDOWS_RESERVED_NAME_RE.test(stem)) return false
  }
  return true
}

/** Return true when `raw` looks like a local absolute path rather than plain prose. */
export function looksLikeAbsolutePath(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) return false
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return true
  if (WINDOWS_ABS_RE.test(trimmed)) return true
  if (trimmed.startsWith('/') && !trimmed.startsWith('/*') && !trimmed.startsWith('//')) {
    return true
  }
  return false
}

/** Compute UTF-8 byte length without relying on Node Buffer globals. */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** Build a clean, single-line display label bounded to `DROP_SHELF_MAX_LABEL_CHARS`. */
export function deriveDropShelfLabel(
  kind: DropShelfItemKind,
  content: string,
  explicitLabel?: string,
): string {
  const cleanExplicit =
    typeof explicitLabel === 'string'
      ? explicitLabel.replace(/\s+/g, ' ').trim()
      : ''
  if (cleanExplicit) {
    return cleanExplicit.slice(0, DROP_SHELF_MAX_LABEL_CHARS)
  }
  if (kind === 'file') {
    const parts = content.split(/[\\/]/).filter(Boolean)
    const base = parts[parts.length - 1] ?? content
    return base.slice(0, DROP_SHELF_MAX_LABEL_CHARS)
  }
  const singleLine = content.replace(/\s+/g, ' ').trim()
  return singleLine.slice(0, DROP_SHELF_MAX_LABEL_CHARS)
}

/**
 * Classify raw dropped/pasted text into `'text'`, `'url'`, or `'file'`.
 * Rejects dangerous URI schemes even when submitted without an explicit kind.
 */
export function classifyDropInput(
  rawContent: string,
  explicitKind?: DropShelfItemKind,
):
  | { readonly ok: true; readonly kind: DropShelfItemKind; readonly normalized: string }
  | { readonly ok: false; readonly code: DropShelfErrorCode; readonly error: string } {
  if (typeof rawContent !== 'string') {
    return { ok: false, code: 'invalid', error: 'Shelf item content must be a string.' }
  }
  const trimmed = rawContent.trim()
  if (!trimmed) {
    return { ok: false, code: 'empty', error: 'Cannot add an empty item to the Drop Shelf.' }
  }

  // Always block dangerous URI schemes (including mixed-case or whitespace-obfuscated payloads).
  if (hasDangerousUriScheme(trimmed)) {
    return {
      ok: false,
      code: 'unsafe_url',
      error: 'Unsafe URL scheme is not allowed on the Drop Shelf.',
    }
  }

  if (explicitKind === 'url') {
    const safeUrl = sanitizeDropUrl(trimmed)
    if (!safeUrl) {
      return {
        ok: false,
        code: 'unsafe_url',
        error: 'Only valid http:// and https:// links are allowed on the Drop Shelf.',
      }
    }
    return { ok: true, kind: 'url', normalized: safeUrl }
  }

  if (explicitKind === 'file') {
    if (!isValidShelfFilePathSyntax(trimmed)) {
      return {
        ok: false,
        code: 'unsafe_path',
        error: 'File path must be a safe absolute local path.',
      }
    }
    return { ok: true, kind: 'file', normalized: trimmed }
  }

  if (explicitKind === 'text') {
    if (utf8ByteLength(rawContent) > DROP_SHELF_MAX_SNIPPET_BYTES) {
      return {
        ok: false,
        code: 'too_large',
        error: `Snippet exceeds maximum size of ${DROP_SHELF_MAX_SNIPPET_BYTES} bytes.`,
      }
    }
    return { ok: true, kind: 'text', normalized: trimmed }
  }

  // Auto-detect mode: single-line URLs, absolute paths, then plain text snippets.
  if (!trimmed.includes('\n') && !trimmed.includes('\r')) {
    if (ANY_SCHEME_RE.test(trimmed) && !WINDOWS_ABS_RE.test(trimmed)) {
      const safeUrl = sanitizeDropUrl(trimmed)
      if (safeUrl) {
        return { ok: true, kind: 'url', normalized: safeUrl }
      }
    }
    if (looksLikeAbsolutePath(trimmed)) {
      if (!isValidShelfFilePathSyntax(trimmed)) {
        return {
          ok: false,
          code: 'unsafe_path',
          error: 'File path must be a safe absolute local path.',
        }
      }
      return { ok: true, kind: 'file', normalized: trimmed }
    }
  }

  if (utf8ByteLength(rawContent) > DROP_SHELF_MAX_SNIPPET_BYTES) {
    return {
      ok: false,
      code: 'too_large',
      error: `Snippet exceeds maximum size of ${DROP_SHELF_MAX_SNIPPET_BYTES} bytes.`,
    }
  }
  return { ok: true, kind: 'text', normalized: trimmed }
}
