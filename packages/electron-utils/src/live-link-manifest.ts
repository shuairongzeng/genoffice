/**
 * Shared protocol, constants, and strict validation for Cross-Document Live
 * Linked Blocks (Sheets `.xlsx` ranges and charts linked into Docs, Slides,
 * and Whiteboard).
 *
 * This module has zero Electron or Node dependencies so main, preload,
 * renderer, and standalone tests can all share the exact same contract.
 */

export const LIVE_LINK_SCHEMA_VERSION = 1 as const

/** Hard cell-count ceiling per linked range snapshot (rows * cols). */
export const LIVE_LINK_MAX_CELLS = 50_000
/** Maximum rows allowed in a single linked range snapshot. */
export const LIVE_LINK_MAX_ROWS = 50_000
/** Maximum columns allowed in a single linked range snapshot (Excel XFD). */
export const LIVE_LINK_MAX_COLS = 16_384
/** Maximum Excel row number (1-based). */
export const LIVE_LINK_EXCEL_MAX_ROW = 1_048_576
/** Maximum characters stored per cached cell string. */
export const LIVE_LINK_MAX_CELL_CHARS = 32_768
/** Maximum number of live links tracked for a single host document. */
export const LIVE_LINK_MAX_LINKS_PER_DOC = 200
/** Maximum `.xlsx` / `.xlsm` source file size read into memory (100 MB). */
export const LIVE_LINK_MAX_FILE_BYTES = 100 * 1024 * 1024
/** Maximum allowed source file path length. */
export const LIVE_LINK_MAX_PATH_CHARS = 4_096
/** Maximum allowed worksheet name length. */
export const LIVE_LINK_MAX_SHEET_NAME_CHARS = 255
/** Maximum allowed chart identifier length. */
export const LIVE_LINK_MAX_CHART_ID_CHARS = 128
/** Maximum allowed link ID or document key length. */
export const LIVE_LINK_MAX_ID_CHARS = 256
/** Maximum allowed human-readable label length. */
export const LIVE_LINK_MAX_LABEL_CHARS = 256
/** Maximum allowed stored error message length on a link entry. */
export const LIVE_LINK_MAX_ERROR_MESSAGE_CHARS = 2_048

export const LIVE_LINK_SUPPORTED_EXTENSIONS = ['.xlsx', '.xlsm'] as const

export const LIVE_LINK_HOST_KINDS = ['docs', 'slides', 'whiteboard'] as const
export type LiveLinkHostKind = (typeof LIVE_LINK_HOST_KINDS)[number]

export const LIVE_LINK_TARGET_TYPES = ['range', 'chart'] as const
export type LiveLinkTargetType = (typeof LIVE_LINK_TARGET_TYPES)[number]

export const LIVE_LINK_STATUSES = [
  'fresh',
  'stale',
  'missing',
  'invalid',
  'refreshing',
  'error',
] as const
export type LiveLinkStatus = (typeof LIVE_LINK_STATUSES)[number]

export const LIVE_LINK_ERROR_CODES = [
  'INVALID_MANIFEST',
  'INVALID_RANGE',
  'INVALID_CHART_ID',
  'INVALID_PATH',
  'PATH_TRAVERSAL',
  'PATH_DENIED',
  'FILE_MISSING',
  'FILE_TOO_LARGE',
  'ENCRYPTED_WORKBOOK',
  'CORRUPT_WORKBOOK',
  'SHEET_NOT_FOUND',
  'CHART_NOT_FOUND',
  'RANGE_TOO_LARGE',
  'ABORTED',
  'IO_ERROR',
] as const

export type LiveLinkErrorCode = (typeof LIVE_LINK_ERROR_CODES)[number]

export interface LiveLinkCellRange {
  readonly startRow: number
  readonly startCol: number
  readonly endRow: number
  readonly endCol: number
  readonly rowCount: number
  readonly colCount: number
  readonly cellCount: number
  readonly normalized: string
}

export interface LiveLinkEntry {
  readonly id: string
  readonly hostKind: LiveLinkHostKind
  readonly label?: string
  readonly sourcePath: string
  readonly sheetName: string
  readonly targetType: LiveLinkTargetType
  /** Normalized A1 range (e.g. `A1:C10`) when `targetType === 'range'`. */
  readonly range?: string
  /** Validated chart part identifier (e.g. `chart1`) when `targetType === 'chart'`. */
  readonly chartId?: string
  /** Lowercase 64-char hex SHA-256 hash of the canonicalized cached rows. */
  readonly contentHash: string
  /** Cached snapshot rows (formula-injection neutralized). Never wiped on error. */
  readonly rows: readonly (readonly string[])[]
  /** ISO-8601 timestamp when `rows` and `contentHash` were last committed. */
  readonly updatedAt: string
  readonly status?: LiveLinkStatus
  readonly lastCheckedAt?: string
  readonly lastErrorCode?: LiveLinkErrorCode
  readonly lastErrorMessage?: string
  /** Count of cells whose raw text triggered spreadsheet formula/DDE neutralization. */
  readonly formulaRiskCount?: number
  /** True when one or more cells were truncated at `LIVE_LINK_MAX_CELL_CHARS`. */
  readonly truncatedCells?: number
}

export interface LiveLinkManifest {
  readonly schemaVersion: typeof LIVE_LINK_SCHEMA_VERSION
  readonly documentKey: string
  readonly hostKind: LiveLinkHostKind
  readonly updatedAt: string
  readonly links: readonly LiveLinkEntry[]
}

export interface LiveLinkSummary {
  readonly total: number
  readonly fresh: number
  readonly stale: number
  readonly missing: number
  readonly invalid: number
  readonly error: number
  readonly refreshing: number
  readonly hasFormulaRisks: boolean
  readonly formulaRiskCount: number
}

export type LiveLinkValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: LiveLinkErrorCode; readonly message: string }

const SHA256_HEX_RE = /^[0-9a-f]{64}$/
const CHART_ID_RE = /^[A-Za-z0-9._-]{1,128}$/
const A1_CELL_RE = /^\$?([A-Z]{1,3})\$?([1-9][0-9]*)$/
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const WIN_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

function isWindowsReservedSegment(segment: string): boolean {
  if (!segment) return false
  // Strip trailing dots/spaces first, then take stem before the first dot (Excel/Win32 device matching).
  const cleaned = segment.replace(/[ .]+$/, '')
  if (!cleaned) return false
  const dotIdx = cleaned.indexOf('.')
  const stem = (dotIdx >= 0 ? cleaned.slice(0, dotIdx) : cleaned).replace(/[ .]+$/, '')
  return WIN_RESERVED_DEVICE_RE.test(stem)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isLiveLinkHostKind(value: unknown): value is LiveLinkHostKind {
  return typeof value === 'string' && (LIVE_LINK_HOST_KINDS as readonly string[]).includes(value)
}

export function isLiveLinkTargetType(value: unknown): value is LiveLinkTargetType {
  return typeof value === 'string' && (LIVE_LINK_TARGET_TYPES as readonly string[]).includes(value)
}

export function isLiveLinkStatus(value: unknown): value is LiveLinkStatus {
  return typeof value === 'string' && (LIVE_LINK_STATUSES as readonly string[]).includes(value)
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value)
}

export function isValidChartId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > LIVE_LINK_MAX_CHART_ID_CHARS) return false
  if (value.includes('..') || value.includes('/') || value.includes('\\')) return false
  return CHART_ID_RE.test(value)
}

export function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false
  return Number.isFinite(Date.parse(value))
}

/**
 * Returns true when `rawPath` contains path traversal segments (`..`), null
 * bytes, control characters, or unsupported URI schemes (`file://`, `http://`,
 * `https://`, etc.). Windows drive roots like `C:\...` are permitted.
 */
export function hasLiveLinkPathTraversal(rawPath: string): boolean {
  if (rawPath.length === 0 || rawPath.length > LIVE_LINK_MAX_PATH_CHARS) return true
  if (CONTROL_CHAR_RE.test(rawPath)) return true
  if (SCHEME_RE.test(rawPath)) return true
  const segments = rawPath.split(/[\\/]/)
  return segments.some((seg) => seg === '..' || isWindowsReservedSegment(seg))
}

export function isSupportedXlsxPath(rawPath: string): boolean {
  const lower = rawPath.trim().toLowerCase()
  return LIVE_LINK_SUPPORTED_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

/** Convert zero-based column index to Excel column letters (0 -> A, 25 -> Z, 26 -> AA). */
export function formatLiveLinkColumnLabel(col: number): string {
  if (!Number.isInteger(col) || col < 0 || col >= LIVE_LINK_MAX_COLS) {
    throw new RangeError(`Column index out of range: ${col}`)
  }
  let label = ''
  let remaining = col + 1
  while (remaining > 0) {
    remaining -= 1
    label = String.fromCharCode(65 + (remaining % 26)) + label
    remaining = Math.floor(remaining / 26)
  }
  return label
}

/**
 * Strictly parse a single A1 cell coordinate (uppercase letters, optional `$`,
 * positive 1-based row within Excel bounds). Rejects lowercase, `A0`, `A-1`,
 * and coordinates beyond `XFD1048576`.
 */
export function parseA1CellRef(
  raw: string,
): LiveLinkValidationResult<{ readonly row: number; readonly col: number }> {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'INVALID_RANGE', message: 'Cell reference must be a string' }
  }
  const trimmed = raw.trim()
  const match = A1_CELL_RE.exec(trimmed)
  if (!match?.[1] || !match[2]) {
    return {
      ok: false,
      code: 'INVALID_RANGE',
      message: `Invalid cell reference: ${trimmed || '(empty)'}`,
    }
  }
  let col = 0
  for (const ch of match[1]) {
    col = col * 26 + ch.charCodeAt(0) - 64
  }
  col -= 1
  const rowNum = Number(match[2])
  if (!Number.isSafeInteger(rowNum) || rowNum < 1 || rowNum > LIVE_LINK_EXCEL_MAX_ROW) {
    return { ok: false, code: 'INVALID_RANGE', message: `Row out of Excel bounds: ${trimmed}` }
  }
  if (col < 0 || col >= LIVE_LINK_MAX_COLS) {
    return { ok: false, code: 'INVALID_RANGE', message: `Column out of Excel bounds: ${trimmed}` }
  }
  return { ok: true, value: { row: rowNum - 1, col } }
}

/**
 * Validate and normalize an A1 range string (e.g. `A1:C10`, `$B$2`, `C5:A1`).
 * Enforces `LIVE_LINK_MAX_CELLS` (50,000 cells) and rejects malformed tokens
 * such as `Z99999:A-1`.
 */
export function validateLiveLinkRange(
  raw: string,
  maxCells: number = LIVE_LINK_MAX_CELLS,
): LiveLinkValidationResult<LiveLinkCellRange> {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'INVALID_RANGE', message: 'Range must be a string' }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'INVALID_RANGE', message: 'Range cannot be empty' }
  }
  if (trimmed.includes('!') || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, code: 'INVALID_RANGE', message: `Invalid range syntax: ${trimmed}` }
  }
  const parts = trimmed.split(':')
  if (parts.length > 2) {
    return { ok: false, code: 'INVALID_RANGE', message: `Invalid range syntax: ${trimmed}` }
  }
  const firstPart = parts[0]?.trim() ?? ''
  const secondPart = parts.length === 2 ? (parts[1]?.trim() ?? '') : firstPart
  if (!firstPart || (parts.length === 2 && !secondPart)) {
    return { ok: false, code: 'INVALID_RANGE', message: `Invalid range syntax: ${trimmed}` }
  }

  const start = parseA1CellRef(firstPart)
  if (!start.ok) return start
  const end = parseA1CellRef(secondPart)
  if (!end.ok) return end

  const startRow = Math.min(start.value.row, end.value.row)
  const endRow = Math.max(start.value.row, end.value.row)
  const startCol = Math.min(start.value.col, end.value.col)
  const endCol = Math.max(start.value.col, end.value.col)
  const rowCount = endRow - startRow + 1
  const colCount = endCol - startCol + 1
  const cellCount = rowCount * colCount

  if (!Number.isSafeInteger(cellCount) || cellCount > maxCells) {
    return {
      ok: false,
      code: 'RANGE_TOO_LARGE',
      message: `Range ${trimmed} has ${cellCount} cells, exceeding the limit of ${maxCells}`,
    }
  }
  const normalized =
    startRow === endRow && startCol === endCol
      ? `${formatLiveLinkColumnLabel(startCol)}${startRow + 1}`
      : `${formatLiveLinkColumnLabel(startCol)}${startRow + 1}:${formatLiveLinkColumnLabel(endCol)}${endRow + 1}`

  return {
    ok: true,
    value: {
      startRow,
      startCol,
      endRow,
      endCol,
      rowCount,
      colCount,
      cellCount,
      normalized,
    },
  }
}

/**
 * Unambiguous canonical string encoding of snapshot rows for SHA-256 hashing.
 * Distinguishes row boundaries and empty strings strictly (`[["a",""]]` !=
 * `[["a"],[" "]]`).
 */
export function canonicalizeSnapshotRows(rows: readonly (readonly string[])[]): string {
  return JSON.stringify(rows.map((row) => row.map((cell) => String(cell))))
}

function validateSourcePathField(raw: unknown): LiveLinkValidationResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'INVALID_PATH', message: 'sourcePath must be a string' }
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'INVALID_PATH', message: 'sourcePath cannot be empty' }
  }
  if (hasLiveLinkPathTraversal(trimmed)) {
    return {
      ok: false,
      code: 'PATH_TRAVERSAL',
      message: `sourcePath rejected due to traversal or invalid characters`,
    }
  }
  if (!isSupportedXlsxPath(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_PATH',
      message: `Unsupported source workbook extension (expected .xlsx or .xlsm)`,
    }
  }
  return { ok: true, value: trimmed }
}

function validateSnapshotRows(
  raw: unknown,
  maxCells: number = LIVE_LINK_MAX_CELLS,
): LiveLinkValidationResult<string[][]> {
  if (!Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'rows must be a 2D array of strings' }
  }
  if (raw.length > LIVE_LINK_MAX_ROWS) {
    return {
      ok: false,
      code: 'RANGE_TOO_LARGE',
      message: `rows length ${raw.length} exceeds limit of ${LIVE_LINK_MAX_ROWS}`,
    }
  }
  const out: string[][] = []
  let totalCells = 0
  for (const row of raw) {
    if (!Array.isArray(row)) {
      return { ok: false, code: 'INVALID_MANIFEST', message: 'Each row must be an array of strings' }
    }
    if (row.length > LIVE_LINK_MAX_COLS) {
      return {
        ok: false,
        code: 'RANGE_TOO_LARGE',
        message: `row width ${row.length} exceeds limit of ${LIVE_LINK_MAX_COLS}`,
      }
    }
    totalCells += row.length
    if (totalCells > maxCells) {
      return {
        ok: false,
        code: 'RANGE_TOO_LARGE',
        message: `Cached snapshot exceeds the ${maxCells}-cell limit`,
      }
    }
    const cleanRow: string[] = []
    for (const cell of row) {
      if (typeof cell !== 'string') {
        return { ok: false, code: 'INVALID_MANIFEST', message: 'Every cell value must be a string' }
      }
      if (cell.length > LIVE_LINK_MAX_CELL_CHARS) {
        return {
          ok: false,
          code: 'INVALID_MANIFEST',
          message: `Cell value exceeds maximum length of ${LIVE_LINK_MAX_CELL_CHARS} characters`,
        }
      }
      cleanRow.push(cell)
    }
    out.push(cleanRow)
  }
  return { ok: true, value: out }
}

/** Strictly validate a single `LiveLinkEntry`. */
export function validateLiveLinkEntry(raw: unknown): LiveLinkValidationResult<LiveLinkEntry> {
  if (!isPlainObject(raw)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Link entry must be an object' }
  }
  if (typeof raw.id !== 'string' || raw.id.trim().length === 0 || raw.id.length > LIVE_LINK_MAX_ID_CHARS) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid link id' }
  }
  if (!isLiveLinkHostKind(raw.hostKind)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid hostKind (docs|slides|whiteboard)' }
  }
  if (
    raw.label !== undefined &&
    (typeof raw.label !== 'string' || raw.label.length > LIVE_LINK_MAX_LABEL_CHARS || CONTROL_CHAR_RE.test(raw.label))
  ) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid link label' }
  }
  const sourcePathResult = validateSourcePathField(raw.sourcePath)
  if (!sourcePathResult.ok) return sourcePathResult

  if (
    typeof raw.sheetName !== 'string' ||
    raw.sheetName.length === 0 ||
    raw.sheetName.length > LIVE_LINK_MAX_SHEET_NAME_CHARS ||
    CONTROL_CHAR_RE.test(raw.sheetName)
  ) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid sheetName' }
  }
  if (!isLiveLinkTargetType(raw.targetType)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid targetType (range|chart)' }
  }

  let normalizedRange: string | undefined
  let chartId: string | undefined
  if (raw.targetType === 'range') {
    if (typeof raw.range !== 'string') {
      return { ok: false, code: 'INVALID_RANGE', message: 'Range link requires an A1 range' }
    }
    const rangeResult = validateLiveLinkRange(raw.range)
    if (!rangeResult.ok) return rangeResult
    normalizedRange = rangeResult.value.normalized
  } else {
    if (!isValidChartId(raw.chartId)) {
      return { ok: false, code: 'INVALID_CHART_ID', message: 'Invalid or missing chartId' }
    }
    chartId = raw.chartId
  }

  if (!isValidSha256Hex(raw.contentHash)) {
    return {
      ok: false,
      code: 'INVALID_MANIFEST',
      message: 'contentHash must be a 64-character lowercase hex SHA-256 string',
    }
  }
  const rowsResult = validateSnapshotRows(raw.rows)
  if (!rowsResult.ok) return rowsResult

  if (!isValidIsoTimestamp(raw.updatedAt)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'updatedAt must be a valid ISO-8601 timestamp' }
  }
  if (raw.status !== undefined && !isLiveLinkStatus(raw.status)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid status value' }
  }
  if (raw.lastCheckedAt !== undefined && !isValidIsoTimestamp(raw.lastCheckedAt)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'lastCheckedAt must be ISO-8601' }
  }
  if (
    raw.lastErrorCode !== undefined &&
    (typeof raw.lastErrorCode !== 'string' ||
      !(LIVE_LINK_ERROR_CODES as readonly string[]).includes(raw.lastErrorCode))
  ) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid lastErrorCode' }
  }
  if (
    raw.lastErrorMessage !== undefined &&
    (typeof raw.lastErrorMessage !== 'string' ||
      raw.lastErrorMessage.length > LIVE_LINK_MAX_ERROR_MESSAGE_CHARS)
  ) {
    return {
      ok: false,
      code: 'INVALID_MANIFEST',
      message: `lastErrorMessage must be a string up to ${LIVE_LINK_MAX_ERROR_MESSAGE_CHARS} characters`,
    }
  }
  if (
    raw.formulaRiskCount !== undefined &&
    (typeof raw.formulaRiskCount !== 'number' || !Number.isInteger(raw.formulaRiskCount) || raw.formulaRiskCount < 0)
  ) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid formulaRiskCount' }
  }
  if (
    raw.truncatedCells !== undefined &&
    (typeof raw.truncatedCells !== 'number' || !Number.isInteger(raw.truncatedCells) || raw.truncatedCells < 0)
  ) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid truncatedCells' }
  }

  const entry: LiveLinkEntry = {
    id: raw.id.trim(),
    hostKind: raw.hostKind,
    ...(raw.label !== undefined ? { label: raw.label } : {}),
    sourcePath: sourcePathResult.value,
    sheetName: raw.sheetName,
    targetType: raw.targetType,
    ...(normalizedRange !== undefined ? { range: normalizedRange } : {}),
    ...(chartId !== undefined ? { chartId } : {}),
    contentHash: raw.contentHash,
    rows: rowsResult.value,
    updatedAt: raw.updatedAt,
    ...(raw.status !== undefined ? { status: raw.status } : {}),
    ...(raw.lastCheckedAt !== undefined ? { lastCheckedAt: raw.lastCheckedAt } : {}),
    ...(raw.lastErrorCode !== undefined ? { lastErrorCode: raw.lastErrorCode as LiveLinkErrorCode } : {}),
    ...(raw.lastErrorMessage !== undefined ? { lastErrorMessage: raw.lastErrorMessage } : {}),
    ...(raw.formulaRiskCount !== undefined ? { formulaRiskCount: raw.formulaRiskCount } : {}),
    ...(raw.truncatedCells !== undefined ? { truncatedCells: raw.truncatedCells } : {}),
  }
  return { ok: true, value: entry }
}

/** Strictly validate a full `LiveLinkManifest` document. */
export function validateLiveLinkManifest(raw: unknown): LiveLinkValidationResult<LiveLinkManifest> {
  if (!isPlainObject(raw)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Manifest must be an object' }
  }
  if (raw.schemaVersion !== LIVE_LINK_SCHEMA_VERSION) {
    return {
      ok: false,
      code: 'INVALID_MANIFEST',
      message: `Unsupported schemaVersion: ${String(raw.schemaVersion)}`,
    }
  }
  if (
    typeof raw.documentKey !== 'string' ||
    raw.documentKey.trim().length === 0 ||
    raw.documentKey.length > LIVE_LINK_MAX_ID_CHARS
  ) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid documentKey' }
  }
  if (!isLiveLinkHostKind(raw.hostKind)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'Invalid hostKind' }
  }
  if (!isValidIsoTimestamp(raw.updatedAt)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'updatedAt must be a valid ISO-8601 timestamp' }
  }
  if (!Array.isArray(raw.links)) {
    return { ok: false, code: 'INVALID_MANIFEST', message: 'links must be an array' }
  }
  if (raw.links.length > LIVE_LINK_MAX_LINKS_PER_DOC) {
    return {
      ok: false,
      code: 'INVALID_MANIFEST',
      message: `links count ${raw.links.length} exceeds limit of ${LIVE_LINK_MAX_LINKS_PER_DOC}`,
    }
  }
  const seenIds = new Set<string>()
  const links: LiveLinkEntry[] = []
  for (const item of raw.links) {
    const entry = validateLiveLinkEntry(item)
    if (!entry.ok) return entry
    if (seenIds.has(entry.value.id)) {
      return { ok: false, code: 'INVALID_MANIFEST', message: `Duplicate link id: ${entry.value.id}` }
    }
    seenIds.add(entry.value.id)
    links.push(entry.value)
  }
  return {
    ok: true,
    value: {
      schemaVersion: LIVE_LINK_SCHEMA_VERSION,
      documentKey: raw.documentKey.trim(),
      hostKind: raw.hostKind,
      updatedAt: raw.updatedAt,
      links,
    },
  }
}

/** Aggregate status counts for status bar banners and badges. */
export function summarizeLiveLinkStates(entries: readonly LiveLinkEntry[]): LiveLinkSummary {
  let fresh = 0
  let stale = 0
  let missing = 0
  let invalid = 0
  let error = 0
  let refreshing = 0
  let formulaRiskCount = 0

  for (const entry of entries) {
    const status = entry.status ?? 'fresh'
    if (status === 'fresh') fresh += 1
    else if (status === 'stale') stale += 1
    else if (status === 'missing') missing += 1
    else if (status === 'invalid') invalid += 1
    else if (status === 'refreshing') refreshing += 1
    else error += 1
    formulaRiskCount += entry.formulaRiskCount ?? 0
  }

  return {
    total: entries.length,
    fresh,
    stale,
    missing,
    invalid,
    error,
    refreshing,
    hasFormulaRisks: formulaRiskCount > 0,
    formulaRiskCount,
  }
}
