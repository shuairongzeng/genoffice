/**
 * Headless main-process service for Cross-Document Live Linked Blocks.
 *
 * Reads linked `.xlsx` ranges and charts safely (reusing `@genoffice/file-parse`,
 * `@genoffice/xlsx-gateway`, and `@genoffice/electron-utils`), computes SHA-256
 * snapshot hashes, enforces path grants and 50k-cell limits, neutralizes
 * CSV/formula injection payloads, preserves cached snapshots across failures
 * and mid-refresh aborts, and coalesces concurrent refreshes idempotently.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import {
  LIVE_LINK_MAX_CELLS,
  LIVE_LINK_MAX_CELL_CHARS,
  LIVE_LINK_MAX_ERROR_MESSAGE_CHARS,
  LIVE_LINK_MAX_FILE_BYTES,
  LIVE_LINK_MAX_LINKS_PER_DOC,
  LIVE_LINK_SCHEMA_VERSION,
  canonicalizeSnapshotRows,
  hasLiveLinkPathTraversal,
  isBesideDocument,
  isEncryptedOoxml,
  isSupportedXlsxPath,
  isValidChartId,
  summarizeLiveLinkStates,
  validateLiveLinkManifest,
  validateLiveLinkRange,
  writeJsonAtomic,
  type LiveLinkEntry,
  type LiveLinkErrorCode,
  type LiveLinkHostKind,
  type LiveLinkManifest,
  type LiveLinkStatus,
} from '@genoffice/electron-utils'
import {
  XlsxRangeReadError,
  readXlsxChartSnapshot,
  readXlsxRange,
} from '@genoffice/file-parse'
import {
  neutralizeCsvFormulaField,
  startsLikeSpreadsheetFormula,
} from '@genoffice/xlsx-gateway/domain/csv-formula-guard'
import type {
  LiveLinkCheckAllResult,
  LiveLinkCheckItem,
  LiveLinkListResult,
  LiveLinkRefreshAllResult,
  LiveLinkRefreshItem,
  LiveLinkRefreshOneResult,
  LiveLinkRegisterRequest,
  LiveLinkRegisterResult,
} from '../shared/live-link-api'

const READ_CHUNK_BYTES = 256 * 1024

export interface LiveLinkPathPolicy {
  /** Returns true when `resolvedPath` is allowed to be read for the caller/document. */
  canRead(args: {
    readonly resolvedPath: string
    readonly documentPath?: string
    readonly wcId?: number
  }): boolean
}

export interface LiveLinkServiceOptions {
  /** Path to the JSON manifest store on disk. */
  readonly storePath: string
  /** Optional access-control policy (defaults to path-grant / beside-doc check when wcId or documentPath is given). */
  readonly pathPolicy?: LiveLinkPathPolicy
  /** Optional clock override for deterministic unit tests. */
  readonly now?: () => string
  /** Optional custom workbook reader hook (used in tests to inject latency or simulate faults). */
  readonly readFileBytes?: (filePath: string, signal?: AbortSignal) => Promise<Buffer>
  /** Optional test hook invoked immediately before each link read inside refresh/check. */
  readonly beforeReadLink?: (entry: LiveLinkEntry, signal?: AbortSignal) => Promise<void> | void
  /** Callback fired whenever a manifest's observable state changes. */
  readonly onManifestChanged?: (manifest: LiveLinkManifest) => void
  /** Optional override for maximum cell count (defaults to 50,000). */
  readonly maxCells?: number
  /** Optional override for maximum source file size (defaults to 100 MB). */
  readonly maxFileBytes?: number
}

interface PersistedStore {
  readonly version: 1
  readonly manifests: Record<string, LiveLinkManifest>
}

interface InFlightBatch {
  readonly controller: AbortController
  readonly promise: Promise<LiveLinkRefreshAllResult>
  waiters: number
}

interface InFlightSingle {
  readonly controller: AbortController
  readonly promise: Promise<LiveLinkRefreshOneResult>
  waiters: number
}

interface SnapshotExtractSuccess {
  readonly ok: true
  readonly rows: string[][]
  readonly contentHash: string
  readonly formulaRiskCount: number
  readonly truncatedCells: number
}

interface SnapshotExtractFailure {
  readonly ok: false
  readonly code: LiveLinkErrorCode
  readonly status: LiveLinkStatus
  readonly message: string
}

type SnapshotExtractResult = SnapshotExtractSuccess | SnapshotExtractFailure

class LiveLinkAbortError extends Error {
  constructor(message = 'Live link operation aborted') {
    super(message)
    this.name = 'LiveLinkAbortError'
  }
}

function isAbortError(error: unknown): boolean {
  if (error instanceof LiveLinkAbortError) return true
  if (error instanceof XlsxRangeReadError && error.code === 'ABORTED') return true
  if (error instanceof Error && error.name === 'AbortError') return true
  return false
}

function computeRowsSha256(rows: readonly (readonly string[])[]): string {
  const canonical = canonicalizeSnapshotRows(rows)
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

const SIGNED_FORMULA_RE =
  /^[+-](?:\s*\(|\s*[A-Za-z$]{1,3}\$?[1-9]\d*\s*[+\-*/^&<>=]|\s*\d+(?:\.\d+)?\s*[+\-*/^&<>=])/
const BARE_DDE_RE = /^[A-Za-z0-9_.-]+\|.*!/
const LEADING_UNSAFE_WHITESPACE_RE = /^[\s\u00a0\ufeff]+/

function isFormulaInjectionPayload(value: string): boolean {
  if (startsLikeSpreadsheetFormula(value)) return true
  if (/^[\t\r\n]/.test(value)) return true
  const stripped = value.replace(LEADING_UNSAFE_WHITESPACE_RE, '')
  if (!stripped) return false
  if (startsLikeSpreadsheetFormula(stripped)) return true
  if (BARE_DDE_RE.test(stripped)) return true
  if (SIGNED_FORMULA_RE.test(stripped)) return true
  return false
}

function capErrorMessage(msg: string): string {
  return msg.length > LIVE_LINK_MAX_ERROR_MESSAGE_CHARS
    ? msg.slice(0, LIVE_LINK_MAX_ERROR_MESSAGE_CHARS)
    : msg
}

/**
 * Neutralize spreadsheet formula / DDE payloads (`=CMD|...`, `+cmd|' /C calc'!A0`,
 * bare `cmd|...!...`, `+1+1`, `-1+2`, `\u00A0=1+1`, `\r`/`\n`/`\t` prefixes, etc.)
 * and cap individual cell lengths while leaving ordinary literals intact.
 */
export function sanitizeSnapshotRows(rawRows: readonly (readonly string[])[]): {
  readonly rows: string[][]
  readonly formulaRiskCount: number
  readonly truncatedCells: number
} {
  let formulaRiskCount = 0
  let truncatedCells = 0
  const rows: string[][] = rawRows.map((row) =>
    row.map((cell) => {
      const value = typeof cell === 'string' ? cell : String(cell ?? '')
      let safe = value
      if (isFormulaInjectionPayload(value)) {
        formulaRiskCount += 1
        safe = startsLikeSpreadsheetFormula(value) ? neutralizeCsvFormulaField(value) : `'${value}`
      }
      if (safe.length > LIVE_LINK_MAX_CELL_CHARS) {
        truncatedCells += 1
        safe = safe.slice(0, LIVE_LINK_MAX_CELL_CHARS)
      }
      return safe
    }),
  )
  return { rows, formulaRiskCount, truncatedCells }
}

/**
 * Read a file in bounded chunks using an explicit FileHandle so `AbortSignal`
 * stops I/O immediately and the handle is always closed in `finally` (avoiding
 * lingering Windows file locks).
 */
export async function readFileBytesAbortable(
  filePath: string,
  maxBytes: number = LIVE_LINK_MAX_FILE_BYTES,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (signal?.aborted) throw new LiveLinkAbortError()
  const handle = await open(filePath, 'r')
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      const err = new Error(`Target is not a regular file: ${filePath}`) as NodeJS.ErrnoException
      err.code = 'EISDIR'
      throw err
    }
    if (stats.size > maxBytes) {
      const err = new Error(
        `Source workbook size (${stats.size} bytes) exceeds limit (${maxBytes} bytes)`,
      ) as NodeJS.ErrnoException
      err.code = 'EFBIG'
      throw err
    }
    const chunks: Buffer[] = []
    let totalRead = 0
    while (totalRead < stats.size) {
      if (signal?.aborted) throw new LiveLinkAbortError()
      const toRead = Math.min(READ_CHUNK_BYTES, stats.size - totalRead)
      const buf = Buffer.allocUnsafe(toRead)
      const { bytesRead } = await handle.read(buf, 0, toRead, totalRead)
      if (bytesRead === 0) break
      totalRead += bytesRead
      if (totalRead > maxBytes) {
        const err = new Error(
          `Source workbook grew past limit (${maxBytes} bytes) during read`,
        ) as NodeJS.ErrnoException
        err.code = 'EFBIG'
        throw err
      }
      chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead))
    }
    if (signal?.aborted) throw new LiveLinkAbortError()
    return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, totalRead)
  } finally {
    await handle.close()
  }
}

function waitWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined, onAbort: () => void): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    onAbort()
    return Promise.reject(new LiveLinkAbortError())
  }
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const handleAbort = () => {
      onAbort()
      rejectPromise(new LiveLinkAbortError())
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', handleAbort)
        resolvePromise(value)
      },
      (err) => {
        signal.removeEventListener('abort', handleAbort)
        rejectPromise(err)
      },
    )
  })
}

function mapFsError(error: unknown): SnapshotExtractFailure {
  if (isAbortError(error)) {
    return {
      ok: false,
      code: 'ABORTED',
      status: 'stale',
      message: 'Refresh aborted; cached snapshot preserved',
    }
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? ''
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return {
      ok: false,
      code: 'FILE_MISSING',
      status: 'missing',
      message: 'Source workbook not found; cached snapshot preserved',
    }
  }
  if (code === 'EFBIG') {
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      status: 'invalid',
      message: (error as Error).message,
    }
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'EISDIR') {
    return {
      ok: false,
      code: 'IO_ERROR',
      status: 'error',
      message: `Cannot read source workbook (${code}); cached snapshot preserved`,
    }
  }
  if (error instanceof XlsxRangeReadError) {
    const status: LiveLinkStatus =
      error.code === 'SHEET_NOT_FOUND' || error.code === 'CHART_NOT_FOUND' || error.code === 'RANGE_TOO_LARGE'
        ? 'invalid'
        : 'error'
    return {
      ok: false,
      code: error.code,
      status,
      message: error.message,
    }
  }
  return {
    ok: false,
    code: 'IO_ERROR',
    status: 'error',
    message: String((error as Error)?.message ?? error),
  }
}

function isSameResolvedPath(a: string, b: string): boolean {
  if (process.platform === 'win32') return a.toLowerCase() === b.toLowerCase()
  return a === b
}

export class LiveLinkService {
  private readonly storePath: string
  private readonly pathPolicy?: LiveLinkPathPolicy
  private readonly now: () => string
  private readonly readFileBytes: (filePath: string, signal?: AbortSignal) => Promise<Buffer>
  private readonly beforeReadLink?: (entry: LiveLinkEntry, signal?: AbortSignal) => Promise<void> | void
  private readonly onManifestChanged?: (manifest: LiveLinkManifest) => void
  private readonly maxCells: number
  private readonly maxFileBytes: number

  private readonly manifests = new Map<string, LiveLinkManifest>()
  private readonly linkRevisions = new Map<string, number>()
  private readonly inFlightBatches = new Map<string, InFlightBatch>()
  private readonly inFlightSingles = new Map<string, InFlightSingle>()
  private writeCount = 0

  private linkRevKey(documentKey: string, linkId: string): string {
    return `${documentKey}::${linkId}`
  }

  private getLinkRevision(documentKey: string, linkId: string): number {
    return this.linkRevisions.get(this.linkRevKey(documentKey, linkId)) ?? 0
  }

  private bumpLinkRevision(documentKey: string, linkId: string): void {
    const key = this.linkRevKey(documentKey, linkId)
    this.linkRevisions.set(key, (this.linkRevisions.get(key) ?? 0) + 1)
  }

  constructor(opts: LiveLinkServiceOptions) {
    this.storePath = opts.storePath
    this.pathPolicy = opts.pathPolicy
    this.now = opts.now ?? (() => new Date().toISOString())
    this.maxCells = opts.maxCells ?? LIVE_LINK_MAX_CELLS
    this.maxFileBytes = opts.maxFileBytes ?? LIVE_LINK_MAX_FILE_BYTES
    this.readFileBytes =
      opts.readFileBytes ?? ((filePath, signal) => readFileBytesAbortable(filePath, this.maxFileBytes, signal))
    this.beforeReadLink = opts.beforeReadLink
    this.onManifestChanged = opts.onManifestChanged
    this.loadStore()
  }

  /** Total number of atomic store writes performed by this instance (for idempotency assertions). */
  getWriteCount(): number {
    return this.writeCount
  }

  private loadStore(): void {
    if (!existsSync(this.storePath)) return
    try {
      const raw = JSON.parse(readFileSync(this.storePath, 'utf8')) as Partial<PersistedStore>
      if (!raw || typeof raw !== 'object' || !raw.manifests || typeof raw.manifests !== 'object') return
      for (const [docKey, candidate] of Object.entries(raw.manifests)) {
        const parsed = validateLiveLinkManifest(candidate)
        if (parsed.ok) {
          this.manifests.set(docKey, parsed.value)
        }
      }
    } catch {
      // A corrupt store file never crashes startup; treat as empty map.
    }
  }

  private persistStore(): void {
    const obj: Record<string, LiveLinkManifest> = {}
    for (const [key, manifest] of this.manifests.entries()) {
      obj[key] = manifest
    }
    const payload: PersistedStore = {
      version: 1,
      manifests: obj,
    }
    writeJsonAtomic(this.storePath, payload, 0o600)
    this.writeCount += 1
  }

  private getOrCreateEmptyManifest(documentKey: string, hostKind: LiveLinkHostKind = 'docs'): LiveLinkManifest {
    const existing = this.manifests.get(documentKey)
    if (existing) return existing
    return {
      schemaVersion: LIVE_LINK_SCHEMA_VERSION,
      documentKey,
      hostKind,
      updatedAt: this.now(),
      links: [],
    }
  }

  /** List all live links and aggregated status counts for a document. */
  list(documentKey: string, hostKind: LiveLinkHostKind = 'docs'): LiveLinkListResult {
    const manifest = this.getOrCreateEmptyManifest(documentKey, hostKind)
    return {
      documentKey: manifest.documentKey,
      hostKind: manifest.hostKind,
      links: manifest.links,
      summary: summarizeLiveLinkStates(manifest.links),
      updatedAt: manifest.updatedAt,
    }
  }

  /** Validate source path syntax, extension, traversal, symlink resolution, and path grant policy. */
  private async validateReadablePath(
    rawPath: string,
    opts?: { readonly documentPath?: string; readonly wcId?: number },
  ): Promise<
    | { readonly ok: true; readonly resolvedPath: string }
    | { readonly ok: false; readonly code: LiveLinkErrorCode; readonly status: LiveLinkStatus; readonly message: string }
  > {
    if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
      return { ok: false, code: 'INVALID_PATH', status: 'invalid', message: 'Source path is empty' }
    }
    const trimmed = rawPath.trim()
    if (hasLiveLinkPathTraversal(trimmed)) {
      return {
        ok: false,
        code: 'PATH_TRAVERSAL',
        status: 'invalid',
        message: 'Source path rejected due to traversal or invalid characters',
      }
    }
    if (!isSupportedXlsxPath(trimmed)) {
      return {
        ok: false,
        code: 'INVALID_PATH',
        status: 'invalid',
        message: 'Only .xlsx and .xlsm source workbooks are supported',
      }
    }
    if (!isAbsolute(trimmed)) {
      return {
        ok: false,
        code: 'INVALID_PATH',
        status: 'invalid',
        message: 'Source workbook path must be absolute',
      }
    }

    const candidateResolved = resolve(trimmed)

    // Pre-check grant policy before touching the filesystem whenever a policy is configured.
    if (this.pathPolicy && !this.pathPolicy.canRead({
      resolvedPath: candidateResolved,
      documentPath: opts?.documentPath,
      wcId: opts?.wcId,
    })) {
      return {
        ok: false,
        code: 'PATH_DENIED',
        status: 'invalid',
        message: 'Source workbook path has not been granted for this view',
      }
    }

    let realTarget: string
    try {
      // Use realpathSync.native on Windows so 8.3 short paths and casing match realpathSync.native grants.
      realTarget = realpathSync.native(candidateResolved)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code ?? ''
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return {
          ok: false,
          code: 'FILE_MISSING',
          status: 'missing',
          message: 'Source workbook not found; cached snapshot preserved',
        }
      }
      return {
        ok: false,
        code: 'IO_ERROR',
        status: 'error',
        message: `Cannot resolve source workbook (${code || 'unknown error'})`,
      }
    }

    if (!isSupportedXlsxPath(realTarget)) {
      return {
        ok: false,
        code: 'INVALID_PATH',
        status: 'invalid',
        message: 'Resolved symlink target is not an .xlsx or .xlsm workbook',
      }
    }

    // Re-check policy on the canonical symlink target so symlinks cannot escape allowed roots.
    if (
      this.pathPolicy &&
      !isSameResolvedPath(realTarget, candidateResolved) &&
      !this.pathPolicy.canRead({
        resolvedPath: realTarget,
        documentPath: opts?.documentPath,
        wcId: opts?.wcId,
      })
    ) {
      return {
        ok: false,
        code: 'PATH_DENIED',
        status: 'invalid',
        message: 'Symlink target outside granted paths is denied',
      }
    }

    return { ok: true, resolvedPath: realTarget }
  }

  private async extractSnapshot(
    target: {
      readonly sourcePath: string
      readonly sheetName: string
      readonly targetType: 'range' | 'chart'
      readonly range?: string
      readonly chartId?: string
    },
    opts?: { readonly documentPath?: string; readonly wcId?: number; readonly signal?: AbortSignal },
  ): Promise<SnapshotExtractResult> {
    if (opts?.signal?.aborted) {
      return {
        ok: false,
        code: 'ABORTED',
        status: 'stale',
        message: 'Refresh aborted; cached snapshot preserved',
      }
    }

    let rangeBounds:
      | { readonly startRow: number; readonly startCol: number; readonly endRow: number; readonly endCol: number }
      | undefined
    if (target.targetType === 'range') {
      const parsed = validateLiveLinkRange(target.range ?? '', this.maxCells)
      if (!parsed.ok) {
        return {
          ok: false,
          code: parsed.code,
          status: 'invalid',
          message: parsed.message,
        }
      }
      rangeBounds = parsed.value
    } else if (!isValidChartId(target.chartId)) {
      return {
        ok: false,
        code: 'INVALID_CHART_ID',
        status: 'invalid',
        message: 'Invalid chartId',
      }
    }

    const pathResult = await this.validateReadablePath(target.sourcePath, opts)
    if (!pathResult.ok) return pathResult

    let buffer: Buffer
    try {
      buffer = await this.readFileBytes(pathResult.resolvedPath, opts?.signal)
    } catch (error) {
      return mapFsError(error)
    }

    if (opts?.signal?.aborted) {
      return {
        ok: false,
        code: 'ABORTED',
        status: 'stale',
        message: 'Refresh aborted; cached snapshot preserved',
      }
    }

    if (isEncryptedOoxml(buffer)) {
      return {
        ok: false,
        code: 'ENCRYPTED_WORKBOOK',
        status: 'invalid',
        message: 'Encrypted workbook cannot be refreshed headlessly; cached snapshot preserved',
      }
    }

    try {
      const extracted =
        target.targetType === 'range'
          ? await readXlsxRange(buffer, {
              sheetName: target.sheetName,
              startRow: rangeBounds!.startRow,
              startCol: rangeBounds!.startCol,
              endRow: rangeBounds!.endRow,
              endCol: rangeBounds!.endCol,
              maxCells: this.maxCells,
              signal: opts?.signal,
            })
          : await readXlsxChartSnapshot(buffer, {
              sheetName: target.sheetName,
              chartId: target.chartId!,
              maxCells: this.maxCells,
              signal: opts?.signal,
            })

      if (opts?.signal?.aborted) {
        return {
          ok: false,
          code: 'ABORTED',
          status: 'stale',
          message: 'Refresh aborted; cached snapshot preserved',
        }
      }

      const sanitized = sanitizeSnapshotRows(extracted.rows)
      const contentHash = computeRowsSha256(sanitized.rows)
      return {
        ok: true,
        rows: sanitized.rows,
        contentHash,
        formulaRiskCount: sanitized.formulaRiskCount,
        truncatedCells: sanitized.truncatedCells,
      }
    } catch (error) {
      return mapFsError(error)
    }
  }

  /** Register a new linked `.xlsx` range or chart and capture its initial snapshot atomically. */
  async register(
    req: LiveLinkRegisterRequest,
    opts?: { readonly wcId?: number; readonly signal?: AbortSignal },
  ): Promise<LiveLinkRegisterResult> {
    if (!req.documentKey || req.documentKey.trim().length === 0) {
      return { ok: false, errorCode: 'INVALID_MANIFEST', errorMessage: 'documentKey is required' }
    }
    const existing = this.getOrCreateEmptyManifest(req.documentKey, req.hostKind)
    if (existing.links.length >= LIVE_LINK_MAX_LINKS_PER_DOC) {
      return {
        ok: false,
        errorCode: 'INVALID_MANIFEST',
        errorMessage: `Maximum of ${LIVE_LINK_MAX_LINKS_PER_DOC} live links per document reached`,
      }
    }

    let normalizedRange: string | undefined
    let chartId: string | undefined
    if (req.targetType === 'range') {
      const rangeCheck = validateLiveLinkRange(req.range ?? '', this.maxCells)
      if (!rangeCheck.ok) {
        return { ok: false, errorCode: rangeCheck.code, errorMessage: rangeCheck.message }
      }
      normalizedRange = rangeCheck.value.normalized
    } else {
      if (!isValidChartId(req.chartId)) {
        return { ok: false, errorCode: 'INVALID_CHART_ID', errorMessage: 'Invalid chartId' }
      }
      chartId = req.chartId
    }

    const extracted = await this.extractSnapshot(
      {
        sourcePath: req.sourcePath,
        sheetName: req.sheetName,
        targetType: req.targetType,
        range: normalizedRange,
        chartId,
      },
      { documentPath: req.documentPath, wcId: opts?.wcId, signal: opts?.signal },
    )
    if (!extracted.ok) {
      return { ok: false, errorCode: extracted.code, errorMessage: extracted.message }
    }

    const now = this.now()
    const entry: LiveLinkEntry = {
      id: `ll-${randomUUID()}`,
      hostKind: req.hostKind,
      ...(req.label ? { label: req.label.trim().slice(0, 256) } : {}),
      sourcePath: req.sourcePath.trim(),
      sheetName: req.sheetName,
      targetType: req.targetType,
      ...(normalizedRange ? { range: normalizedRange } : {}),
      ...(chartId ? { chartId } : {}),
      contentHash: extracted.contentHash,
      rows: extracted.rows,
      updatedAt: now,
      status: 'fresh',
      lastCheckedAt: now,
      formulaRiskCount: extracted.formulaRiskCount,
      ...(extracted.truncatedCells > 0 ? { truncatedCells: extracted.truncatedCells } : {}),
    }

    const nextManifest: LiveLinkManifest = {
      schemaVersion: LIVE_LINK_SCHEMA_VERSION,
      documentKey: existing.documentKey,
      hostKind: req.hostKind,
      updatedAt: now,
      links: [...existing.links, entry],
    }
    this.manifests.set(existing.documentKey, nextManifest)
    this.persistStore()
    this.onManifestChanged?.(nextManifest)
    return { ok: true, entry, manifest: nextManifest }
  }

  /** Remove a link from a document manifest (idempotent when absent). */
  remove(documentKey: string, linkId: string): LiveLinkListResult {
    const manifest = this.getOrCreateEmptyManifest(documentKey)
    const nextLinks = manifest.links.filter((item) => item.id !== linkId)
    if (nextLinks.length !== manifest.links.length) {
      this.bumpLinkRevision(documentKey, linkId)
      const nextManifest: LiveLinkManifest = {
        ...manifest,
        updatedAt: this.now(),
        links: nextLinks,
      }
      this.manifests.set(documentKey, nextManifest)
      this.persistStore()
      this.onManifestChanged?.(nextManifest)
      return this.list(documentKey, nextManifest.hostKind)
    }
    return this.list(documentKey, manifest.hostKind)
  }

  /**
   * Batch staleness check for all links in a document without mutating cached
   * snapshot rows or hashes. Persists only when observable statuses change.
   */
  async checkAll(
    documentKey: string,
    opts?: { readonly documentPath?: string; readonly wcId?: number; readonly signal?: AbortSignal },
  ): Promise<LiveLinkCheckAllResult> {
    const manifest = this.getOrCreateEmptyManifest(documentKey)
    const startRevisions = new Map<string, number>()
    for (const item of manifest.links) {
      startRevisions.set(item.id, this.getLinkRevision(documentKey, item.id))
    }
    const items: LiveLinkCheckItem[] = []
    const stagedById = new Map<string, LiveLinkEntry>()
    let dirty = false
    let aborted = false
    const now = this.now()

    for (const entry of manifest.links) {
      if (opts?.signal?.aborted) {
        aborted = true
        break
      }

      if (this.beforeReadLink) {
        try {
          await this.beforeReadLink(entry, opts?.signal)
        } catch (error) {
          if (isAbortError(error)) {
            aborted = true
            break
          }
          throw error
        }
      }

      const extracted = await this.extractSnapshot(entry, opts)
      if (!extracted.ok) {
        if (extracted.code === 'ABORTED') {
          aborted = true
          break
        }
        const safeErrMsg = capErrorMessage(extracted.message)
        const statusChanged =
          entry.status !== extracted.status ||
          entry.lastErrorCode !== extracted.code ||
          entry.lastErrorMessage !== safeErrMsg
        if (statusChanged) dirty = true
        stagedById.set(entry.id, {
          ...entry,
          status: extracted.status,
          lastCheckedAt: now,
          lastErrorCode: extracted.code,
          lastErrorMessage: safeErrMsg,
        })
        items.push({
          linkId: entry.id,
          status: extracted.status,
          previousHash: entry.contentHash,
          changed: false,
          errorCode: extracted.code,
          errorMessage: safeErrMsg,
          checkedAt: now,
        })
        continue
      }

      const changed = extracted.contentHash !== entry.contentHash
      const nextStatus: LiveLinkStatus = changed ? 'stale' : 'fresh'
      const statusChanged =
        entry.status !== nextStatus ||
        entry.lastErrorCode !== undefined ||
        entry.lastErrorMessage !== undefined
      if (statusChanged) dirty = true

      const updatedEntry: LiveLinkEntry = {
        ...entry,
        status: nextStatus,
        lastCheckedAt: now,
      }
      if (updatedEntry.lastErrorCode !== undefined) {
        const { lastErrorCode: _c, lastErrorMessage: _m, ...clean } = updatedEntry
        stagedById.set(entry.id, clean)
      } else {
        stagedById.set(entry.id, updatedEntry)
      }

      items.push({
        linkId: entry.id,
        status: nextStatus,
        previousHash: entry.contentHash,
        nextHash: extracted.contentHash,
        changed,
        formulaRiskCount: extracted.formulaRiskCount,
        checkedAt: now,
      })
    }

    const latestManifest = this.manifests.get(documentKey) ?? manifest
    let finalManifest = latestManifest
    if (dirty && !aborted) {
      let applied = false
      const mergedLinks = latestManifest.links.map((current) => {
        const startRev = startRevisions.get(current.id)
        if (startRev === undefined) return current
        if (this.getLinkRevision(documentKey, current.id) !== startRev) return current
        const staged = stagedById.get(current.id)
        if (!staged) return current
        applied = true
        return staged
      })
      if (applied) {
        finalManifest = {
          ...latestManifest,
          links: mergedLinks,
        }
        this.manifests.set(documentKey, finalManifest)
        this.persistStore()
        this.onManifestChanged?.(finalManifest)
      }
    }

    return {
      documentKey,
      items,
      summary: summarizeLiveLinkStates(finalManifest.links),
      manifest: finalManifest,
      aborted,
    }
  }

  /**
   * Atomically refresh a single link.
   * - Concurrent calls for the same `(documentKey, linkId)` coalesce.
   * - Unchanged content hash performs zero disk writes.
   * - Failures and aborts preserve cached snapshot rows and hash intact.
   */
  async refreshOne(
    documentKey: string,
    linkId: string,
    opts?: { readonly documentPath?: string; readonly wcId?: number; readonly signal?: AbortSignal },
  ): Promise<LiveLinkRefreshOneResult> {
    const key = `${documentKey}::${linkId}`
    const active = this.inFlightSingles.get(key)
    if (active) {
      active.waiters += 1
      let released = false
      const release = () => {
        if (released) return
        released = true
        active.waiters -= 1
        if (active.waiters <= 0) active.controller.abort()
      }
      try {
        const res = await waitWithAbort(active.promise, opts?.signal, release)
        return { ...res, coalesced: true, writes: 0 }
      } finally {
        if (!released) active.waiters -= 1
      }
    }

    const controller = new AbortController()
    const run = this.executeRefreshOne(documentKey, linkId, {
      documentPath: opts?.documentPath,
      wcId: opts?.wcId,
      signal: controller.signal,
    }).finally(() => {
      this.inFlightSingles.delete(key)
    })

    const entry: InFlightSingle = { controller, promise: run, waiters: 1 }
    this.inFlightSingles.set(key, entry)

    let released = false
    const release = () => {
      if (released) return
      released = true
      entry.waiters -= 1
      if (entry.waiters <= 0) controller.abort()
    }
    try {
      return await waitWithAbort(run, opts?.signal, release)
    } finally {
      if (!released) entry.waiters -= 1
    }
  }

  private async executeRefreshOne(
    documentKey: string,
    linkId: string,
    opts: { readonly documentPath?: string; readonly wcId?: number; readonly signal: AbortSignal },
  ): Promise<LiveLinkRefreshOneResult> {
    const manifest = this.manifests.get(documentKey)
    if (!manifest) {
      throw new Error(`No live-link manifest found for document "${documentKey}"`)
    }
    const index = manifest.links.findIndex((item) => item.id === linkId)
    if (index < 0) {
      throw new Error(`Live link "${linkId}" not found in document "${documentKey}"`)
    }

    const current = manifest.links[index]!
    const writesBefore = this.writeCount
    if (this.beforeReadLink) {
      await this.beforeReadLink(current, opts.signal)
    }
    const extracted = await this.extractSnapshot(current, opts)
    const now = this.now()

    if (!extracted.ok) {
      if (extracted.code === 'ABORTED') {
        return {
          documentKey,
          linkId,
          ok: false,
          status: current.status ?? 'stale',
          changed: false,
          preservedSnapshot: true,
          previousHash: current.contentHash,
          nextHash: current.contentHash,
          errorCode: 'ABORTED',
          errorMessage: extracted.message,
          formulaRiskCount: current.formulaRiskCount ?? 0,
          entry: current,
          writes: 0,
          coalesced: false,
          manifest,
        }
      }

      const safeErrMsg = capErrorMessage(extracted.message)
      const latestManifest = this.manifests.get(documentKey) ?? manifest
      const latestIndex = latestManifest.links.findIndex((item) => item.id === linkId)
      if (latestIndex < 0) {
        return {
          documentKey,
          linkId,
          ok: false,
          status: 'invalid',
          changed: false,
          preservedSnapshot: true,
          previousHash: current.contentHash,
          nextHash: current.contentHash,
          errorCode: 'INVALID_MANIFEST',
          errorMessage: 'Link was removed while refresh was in progress',
          formulaRiskCount: current.formulaRiskCount ?? 0,
          entry: current,
          writes: 0,
          coalesced: false,
          manifest: latestManifest,
        }
      }
      const latestCurrent = latestManifest.links[latestIndex]!
      const errorEntry: LiveLinkEntry = {
        ...latestCurrent,
        status: extracted.status,
        lastCheckedAt: now,
        lastErrorCode: extracted.code,
        lastErrorMessage: safeErrMsg,
      }
      const needsWrite =
        latestCurrent.status !== extracted.status ||
        latestCurrent.lastErrorCode !== extracted.code ||
        latestCurrent.lastErrorMessage !== safeErrMsg

      let nextManifest = latestManifest
      if (needsWrite) {
        this.bumpLinkRevision(documentKey, linkId)
        const nextLinks = latestManifest.links.slice()
        nextLinks[latestIndex] = errorEntry
        nextManifest = { ...latestManifest, links: nextLinks }
        this.manifests.set(documentKey, nextManifest)
        this.persistStore()
        this.onManifestChanged?.(nextManifest)
      }

      return {
        documentKey,
        linkId,
        ok: false,
        status: extracted.status,
        changed: false,
        preservedSnapshot: true,
        previousHash: latestCurrent.contentHash,
        nextHash: latestCurrent.contentHash,
        errorCode: extracted.code,
        errorMessage: safeErrMsg,
        formulaRiskCount: latestCurrent.formulaRiskCount ?? 0,
        entry: errorEntry,
        writes: this.writeCount - writesBefore,
        coalesced: false,
        manifest: nextManifest,
      }
    }

    const latestManifest = this.manifests.get(documentKey) ?? manifest
    const latestIndex = latestManifest.links.findIndex((item) => item.id === linkId)
    if (latestIndex < 0) {
      return {
        documentKey,
        linkId,
        ok: false,
        status: 'invalid',
        changed: false,
        preservedSnapshot: true,
        previousHash: current.contentHash,
        nextHash: current.contentHash,
        errorCode: 'INVALID_MANIFEST',
        errorMessage: 'Link was removed while refresh was in progress',
        formulaRiskCount: current.formulaRiskCount ?? 0,
        entry: current,
        writes: 0,
        coalesced: false,
        manifest: latestManifest,
      }
    }
    const latestCurrent = latestManifest.links[latestIndex]!
    const contentChanged = extracted.contentHash !== latestCurrent.contentHash
    const metadataDirty =
      latestCurrent.status !== 'fresh' ||
      latestCurrent.lastErrorCode !== undefined ||
      latestCurrent.lastErrorMessage !== undefined ||
      (latestCurrent.formulaRiskCount ?? 0) !== extracted.formulaRiskCount ||
      (latestCurrent.truncatedCells ?? 0) !== extracted.truncatedCells

    if (!contentChanged && !metadataDirty) {
      // Idempotent path: identical hash and already fresh -> zero disk writes.
      return {
        documentKey,
        linkId,
        ok: true,
        status: 'fresh',
        changed: false,
        preservedSnapshot: true,
        previousHash: latestCurrent.contentHash,
        nextHash: extracted.contentHash,
        formulaRiskCount: extracted.formulaRiskCount,
        entry: latestCurrent,
        writes: 0,
        coalesced: false,
        manifest: latestManifest,
      }
    }

    const { lastErrorCode: _c, lastErrorMessage: _m, ...baseEntry } = latestCurrent
    const updatedEntry: LiveLinkEntry = {
      ...baseEntry,
      contentHash: extracted.contentHash,
      rows: contentChanged ? extracted.rows : latestCurrent.rows,
      updatedAt: contentChanged ? now : latestCurrent.updatedAt,
      status: 'fresh',
      lastCheckedAt: now,
      formulaRiskCount: extracted.formulaRiskCount,
      ...(extracted.truncatedCells > 0 ? { truncatedCells: extracted.truncatedCells } : {}),
    }

    this.bumpLinkRevision(documentKey, linkId)
    const nextLinks = latestManifest.links.slice()
    nextLinks[latestIndex] = updatedEntry
    const nextManifest: LiveLinkManifest = {
      ...latestManifest,
      updatedAt: contentChanged ? now : latestManifest.updatedAt,
      links: nextLinks,
    }
    this.manifests.set(documentKey, nextManifest)
    this.persistStore()
    this.onManifestChanged?.(nextManifest)

    return {
      documentKey,
      linkId,
      ok: true,
      status: 'fresh',
      changed: contentChanged,
      preservedSnapshot: !contentChanged,
      previousHash: latestCurrent.contentHash,
      nextHash: extracted.contentHash,
      formulaRiskCount: extracted.formulaRiskCount,
      entry: updatedEntry,
      writes: this.writeCount - writesBefore,
      coalesced: false,
      manifest: nextManifest,
    }
  }

  /**
   * Atomically refresh every link in a document manifest.
   * - Concurrent calls for the same `documentKey` coalesce onto one in-flight run.
   * - An abort mid-batch preserves the previous valid manifest snapshot intact.
   * - Unchanged runs produce zero disk writes.
   */
  async refreshAll(
    documentKey: string,
    opts?: { readonly documentPath?: string; readonly wcId?: number; readonly signal?: AbortSignal },
  ): Promise<LiveLinkRefreshAllResult> {
    const active = this.inFlightBatches.get(documentKey)
    if (active) {
      active.waiters += 1
      let released = false
      const release = () => {
        if (released) return
        released = true
        active.waiters -= 1
        if (active.waiters <= 0) active.controller.abort()
      }
      try {
        const res = await waitWithAbort(active.promise, opts?.signal, release)
        return { ...res, coalesced: true, writes: 0 }
      } finally {
        if (!released) active.waiters -= 1
      }
    }

    const controller = new AbortController()
    const run = this.executeRefreshAll(documentKey, {
      documentPath: opts?.documentPath,
      wcId: opts?.wcId,
      signal: controller.signal,
    }).finally(() => {
      this.inFlightBatches.delete(documentKey)
    })

    const batch: InFlightBatch = { controller, promise: run, waiters: 1 }
    this.inFlightBatches.set(documentKey, batch)

    let released = false
    const release = () => {
      if (released) return
      released = true
      batch.waiters -= 1
      if (batch.waiters <= 0) controller.abort()
    }
    try {
      return await waitWithAbort(run, opts?.signal, release)
    } finally {
      if (!released) batch.waiters -= 1
    }
  }

  private async executeRefreshAll(
    documentKey: string,
    opts: { readonly documentPath?: string; readonly wcId?: number; readonly signal: AbortSignal },
  ): Promise<LiveLinkRefreshAllResult> {
    const manifest = this.getOrCreateEmptyManifest(documentKey)
    const startRevisions = new Map<string, number>()
    for (const item of manifest.links) {
      startRevisions.set(item.id, this.getLinkRevision(documentKey, item.id))
    }
    const writesBefore = this.writeCount
    const now = this.now()
    const items: LiveLinkRefreshItem[] = []
    const stagedById = new Map<
      string,
      { readonly entry: LiveLinkEntry; readonly contentChanged: boolean; readonly dirty: boolean }
    >()

    let aborted = false

    for (const current of manifest.links) {
      if (opts.signal.aborted) {
        aborted = true
        break
      }

      if (this.beforeReadLink) {
        try {
          await this.beforeReadLink(current, opts.signal)
        } catch (error) {
          if (isAbortError(error)) {
            aborted = true
            break
          }
          throw error
        }
      }

      const extracted = await this.extractSnapshot(current, opts)
      if (!extracted.ok) {
        if (extracted.code === 'ABORTED') {
          aborted = true
          break
        }
        const safeErrMsg = capErrorMessage(extracted.message)
        const errorEntry: LiveLinkEntry = {
          ...current,
          status: extracted.status,
          lastCheckedAt: now,
          lastErrorCode: extracted.code,
          lastErrorMessage: safeErrMsg,
        }
        const dirty =
          current.status !== extracted.status ||
          current.lastErrorCode !== extracted.code ||
          current.lastErrorMessage !== safeErrMsg
        stagedById.set(current.id, { entry: errorEntry, contentChanged: false, dirty })
        items.push({
          linkId: current.id,
          ok: false,
          status: extracted.status,
          changed: false,
          preservedSnapshot: true,
          previousHash: current.contentHash,
          nextHash: current.contentHash,
          errorCode: extracted.code,
          errorMessage: safeErrMsg,
          formulaRiskCount: current.formulaRiskCount ?? 0,
          entry: errorEntry,
        })
        continue
      }

      const contentChanged = extracted.contentHash !== current.contentHash
      const metadataDirty =
        current.status !== 'fresh' ||
        current.lastErrorCode !== undefined ||
        current.lastErrorMessage !== undefined ||
        (current.formulaRiskCount ?? 0) !== extracted.formulaRiskCount ||
        (current.truncatedCells ?? 0) !== extracted.truncatedCells

      if (!contentChanged && !metadataDirty) {
        stagedById.set(current.id, { entry: current, contentChanged: false, dirty: false })
        items.push({
          linkId: current.id,
          ok: true,
          status: 'fresh',
          changed: false,
          preservedSnapshot: true,
          previousHash: current.contentHash,
          nextHash: extracted.contentHash,
          formulaRiskCount: extracted.formulaRiskCount,
          entry: current,
        })
        continue
      }

      const { lastErrorCode: _c, lastErrorMessage: _m, ...baseEntry } = current
      const updatedEntry: LiveLinkEntry = {
        ...baseEntry,
        contentHash: extracted.contentHash,
        rows: contentChanged ? extracted.rows : current.rows,
        updatedAt: contentChanged ? now : current.updatedAt,
        status: 'fresh',
        lastCheckedAt: now,
        formulaRiskCount: extracted.formulaRiskCount,
        ...(extracted.truncatedCells > 0 ? { truncatedCells: extracted.truncatedCells } : {}),
      }
      stagedById.set(current.id, { entry: updatedEntry, contentChanged, dirty: true })
      items.push({
        linkId: current.id,
        ok: true,
        status: 'fresh',
        changed: contentChanged,
        preservedSnapshot: !contentChanged,
        previousHash: current.contentHash,
        nextHash: extracted.contentHash,
        formulaRiskCount: extracted.formulaRiskCount,
        entry: updatedEntry,
      })
    }

    if (aborted) {
      // Atomic abort guarantee: preserve the latest committed manifest untouched.
      const latest = this.manifests.get(documentKey) ?? manifest
      return {
        documentKey,
        items,
        updatedCount: 0,
        unchangedCount: 0,
        failedCount: 0,
        aborted: true,
        writes: 0,
        coalesced: false,
        summary: summarizeLiveLinkStates(latest.links),
        manifest: latest,
      }
    }

    // Merge staged updates against the latest committed manifest so concurrent
    // refreshOne(), remove(), or register() calls are never lost or resurrected.
    const latestManifest = this.manifests.get(documentKey) ?? manifest
    let appliedDirty = false
    let appliedContentChanged = false
    const supersededIds = new Set<string>()
    const finalItems: LiveLinkRefreshItem[] = []
    const mergedLinks = latestManifest.links.map((latestCurrent) => {
      const startRev = startRevisions.get(latestCurrent.id)
      const staged = stagedById.get(latestCurrent.id)
      if (startRev === undefined || !staged) return latestCurrent
      if (this.getLinkRevision(documentKey, latestCurrent.id) !== startRev) {
        supersededIds.add(latestCurrent.id)
        return latestCurrent
      }
      if (staged.dirty) {
        appliedDirty = true
        if (staged.contentChanged) appliedContentChanged = true
        this.bumpLinkRevision(documentKey, latestCurrent.id)
        return staged.entry
      }
      return latestCurrent
    })

    const committedById = new Map(mergedLinks.map((item) => [item.id, item]))
    let updatedCount = 0
    let unchangedCount = 0
    let failedCount = 0
    for (const item of items) {
      const committed = committedById.get(item.linkId)
      if (!committed) continue
      const finalItem: LiveLinkRefreshItem = supersededIds.has(item.linkId)
        ? {
            ...item,
            ok: true,
            status: committed.status ?? 'fresh',
            changed: false,
            preservedSnapshot: true,
            nextHash: committed.contentHash,
            entry: committed,
          }
        : item
      if (!finalItem.ok) failedCount += 1
      else if (finalItem.changed) updatedCount += 1
      else unchangedCount += 1
      finalItems.push(finalItem)
    }

    let finalManifest = latestManifest
    if (appliedDirty) {
      finalManifest = {
        ...latestManifest,
        updatedAt: appliedContentChanged ? now : latestManifest.updatedAt,
        links: mergedLinks,
      }
      this.manifests.set(documentKey, finalManifest)
      this.persistStore()
      this.onManifestChanged?.(finalManifest)
    }

    return {
      documentKey,
      items: finalItems,
      updatedCount,
      unchangedCount,
      failedCount,
      aborted: false,
      writes: this.writeCount - writesBefore,
      coalesced: false,
      summary: summarizeLiveLinkStates(finalManifest.links),
      manifest: finalManifest,
    }
  }

  /** Cancel any in-flight refreshAll or refreshOne operations for a document. */
  cancel(documentKey: string): boolean {
    let cancelled = false
    const batch = this.inFlightBatches.get(documentKey)
    if (batch) {
      batch.controller.abort()
      cancelled = true
    }
    const prefix = `${documentKey}::`
    for (const [key, single] of this.inFlightSingles.entries()) {
      if (key.startsWith(prefix)) {
        single.controller.abort()
        cancelled = true
      }
    }
    return cancelled
  }
}

/**
 * Default path policy backed by `@genoffice/electron-utils` `sharedPathGrants()`
 * and `isBesideDocument()`.
 */
export function createGrantBasedPathPolicy(
  grants: { has(wcId: number, path: string): boolean },
): LiveLinkPathPolicy {
  return {
    canRead({ resolvedPath, documentPath, wcId }) {
      if (documentPath && isBesideDocument(documentPath, resolvedPath)) {
        return true
      }
      if (typeof wcId === 'number' && grants.has(wcId, resolvedPath)) {
        return true
      }
      return false
    },
  }
}
