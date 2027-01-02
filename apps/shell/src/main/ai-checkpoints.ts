import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  AI_CHECKPOINT_DEFAULT_CONTEXT_LINES,
  AI_CHECKPOINT_DEFAULT_MAX_COUNT,
  AI_CHECKPOINT_DEFAULT_MAX_TOTAL_BYTES,
  AI_CHECKPOINT_MAX_DIFF_BYTES,
  AI_CHECKPOINT_MAX_DIFF_LINES,
  AI_CHECKPOINT_MAX_FILE_BYTES,
  isValidCheckpointId,
  isValidSha256,
  type AiCheckpointDiffHunk,
  type AiCheckpointDiffLine,
  type AiCheckpointDiffResult,
  type AiCheckpointEntry,
  type AiCheckpointListResult,
  type AiCheckpointRollbackRequest,
  type AiCheckpointRollbackResult,
  type AiCheckpointSnapshotRequest,
  type AiCheckpointSnapshotResult,
  type AiCheckpointStats,
} from '../shared/ai-checkpoint-api'

const INDEX_VERSION = 1
const INDEX_FILENAME = 'index.json'
const BLOBS_DIRNAME = 'blobs'
const BACKUPS_DIRNAME = 'backups'
const FILE_MODE = 0o600
const DIR_MODE = 0o700
const RENAME_RETRIES = 4
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const TOLERATED_SYNC_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EINVAL', 'ENOSYS'])
const MAX_LCS_CELLS = 1_500_000
const MAX_DIFF_LINE_DISPLAY_CHARS = 2_000
const READ_CHUNK_BYTES = 256 * 1024

interface PersistedIndex {
  version: number
  entries: AiCheckpointEntry[]
}

export interface AiCheckpointStoreOptions {
  readonly storeDir: string
  readonly maxCount?: number
  readonly maxTotalBytes?: number
  readonly maxFileBytes?: number
  readonly maxDiffLines?: number
  readonly maxDiffBytes?: number
  readonly now?: () => number
  /** Optional test seam invoked while staging temporary files before rename. */
  readonly beforeCommitHook?: (phase: 'snapshot' | 'blob' | 'index' | 'rollback' | 'backup') => void | Promise<void>
}

export interface DiffOptions {
  readonly contextLines?: number
  readonly maxLines?: number
  readonly maxBytes?: number
  readonly signal?: AbortSignal
}

export interface FinalizeCheckpointOptions {
  readonly signal?: AbortSignal
  readonly summary?: string
}

export interface AiCheckpointStore {
  list(filter?: { tabId?: string; filePath?: string }): Promise<AiCheckpointListResult>
  snapshot(
    req: AiCheckpointSnapshotRequest & { signal?: AbortSignal },
  ): Promise<AiCheckpointSnapshotResult>
  finalize(
    checkpointId: string,
    opts?: FinalizeCheckpointOptions,
  ): Promise<{ ok: boolean; checkpoint?: AiCheckpointEntry; aborted?: boolean; error?: string }>
  diff(checkpointId: string, opts?: DiffOptions): Promise<AiCheckpointDiffResult>
  rollback(
    req: AiCheckpointRollbackRequest & { signal?: AbortSignal },
  ): Promise<AiCheckpointRollbackResult>
  remove(checkpointId: string): Promise<{ ok: boolean; error?: string }>
  /** Returns active locked canonical paths (useful for diagnostics and tests). */
  activeLocks(): readonly string[]
  /** Returns blob files currently present in the store (for GC / dedup tests). */
  listBlobHashes(): Promise<string[]>
}

class AbortError extends Error {
  constructor(message = 'Operation aborted') {
    super(message)
    this.name = 'AbortError'
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const reason = signal.reason
    const message =
      reason instanceof Error ? reason.message : typeof reason === 'string' && reason ? reason : 'Operation aborted'
    throw new AbortError(message)
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof AbortError || (error instanceof Error && error.name === 'AbortError')
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function sanitizeSummary(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\u0000/g, '').trim()
  return cleaned ? cleaned.slice(0, 160) : undefined
}

function isSafePathInput(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim()) return false
  if (raw.includes('\u0000')) return false
  return isAbsolute(raw)
}

function normalizeCanonicalPath(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function ensureContained(baseDir: string, candidatePath: string): string {
  const base = resolve(baseDir)
  const target = resolve(candidatePath)
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`
  const cmpBase = process.platform === 'win32' ? prefix.toLowerCase() : prefix
  const cmpTarget = process.platform === 'win32' ? target.toLowerCase() : target
  if (!cmpTarget.startsWith(cmpBase)) {
    throw new Error('Resolved path escapes checkpoint store directory')
  }
  return target
}

async function ensureDirSecure(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true, mode: DIR_MODE })
  if (process.platform !== 'win32') {
    await chmod(dirPath, DIR_MODE).catch(() => {})
  }
}

async function fsyncBestEffort(targetPath: string, tolerateAll = false): Promise<void> {
  const tolerated = (error: unknown): boolean =>
    tolerateAll || TOLERATED_SYNC_CODES.has((error as NodeJS.ErrnoException).code ?? '')
  let handle
  try {
    handle = await open(targetPath, 'r')
  } catch (error) {
    if (tolerated(error)) return
    throw error
  }
  try {
    await handle.sync()
  } catch (error) {
    if (!tolerated(error)) throw error
  } finally {
    await handle.close()
  }
}

/**
 * Atomically write bytes with 0o600 permissions, fsync, retryable rename,
 * and strict temp-file cleanup on any error or AbortSignal cancellation.
 */
async function atomicWriteSecure(
  filePath: string,
  data: Uint8Array,
  opts?: {
    signal?: AbortSignal
    beforeCommit?: () => void | Promise<void>
  },
): Promise<void> {
  const dir = dirname(filePath)
  await ensureDirSecure(dir)
  throwIfAborted(opts?.signal)
  const tmp = join(dir, `.${basename(filePath)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    await writeFile(tmp, data, { mode: FILE_MODE })
    if (process.platform !== 'win32') {
      await chmod(tmp, FILE_MODE).catch(() => {})
    }
    throwIfAborted(opts?.signal)
    await fsyncBestEffort(tmp)
    if (opts?.beforeCommit) {
      await opts.beforeCommit()
    }
    throwIfAborted(opts?.signal)
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(tmp, filePath)
        if (process.platform !== 'win32') {
          await chmod(filePath, FILE_MODE).catch(() => {})
          await fsyncBestEffort(dir, true)
        }
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? ''
        if (!RETRYABLE_RENAME_CODES.has(code) || attempt >= RENAME_RETRIES) throw error
        throwIfAborted(opts?.signal)
        await sleep(30 * 2 ** attempt)
      }
    }
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

/**
 * Read a regular file with strict size enforcement during streaming so a
 * growing file cannot bypass the configured byte cap, checking AbortSignal
 * on every chunk.
 */
async function readRegularFileBounded(
  filePath: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{ data: Buffer; mtimeMs: number; size: number }> {
  throwIfAborted(signal)
  const ls = await lstat(filePath)
  if (
    ls.isSymbolicLink() ||
    ls.isDirectory() ||
    ls.isFIFO() ||
    ls.isSocket() ||
    ls.isBlockDevice() ||
    ls.isCharacterDevice() ||
    !ls.isFile()
  ) {
    const err = new Error('Target path is not a regular file') as NodeJS.ErrnoException
    err.code = 'ENOTREG'
    throw err
  }
  const st = ls
  if (st.size > maxBytes) {
    const err = new Error(`File exceeds snapshot size cap (${st.size} > ${maxBytes} bytes)`) as NodeJS.ErrnoException
    err.code = 'EFBIG'
    throw err
  }

  const handle = await open(filePath, 'r')
  try {
    const chunks: Buffer[] = []
    let total = 0
    while (true) {
      throwIfAborted(signal)
      const remaining = maxBytes - total + 1
      const toRead = Math.min(READ_CHUNK_BYTES, Math.max(1, remaining))
      const buf = Buffer.allocUnsafe(toRead)
      const { bytesRead } = await handle.read(buf, 0, toRead, total)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > maxBytes) {
        const err = new Error(`File exceeds snapshot size cap (> ${maxBytes} bytes)`) as NodeJS.ErrnoException
        err.code = 'EFBIG'
        throw err
      }
      chunks.push(bytesRead === toRead ? buf : buf.subarray(0, bytesRead))
    }
    return {
      data: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total),
      mtimeMs: st.mtimeMs,
      size: total,
    }
  } finally {
    await handle.close()
  }
}

/** Detect binary or archive formats without misclassifying valid UTF-8 CJK/emoji/RTL text. */
export function detectBinaryFormat(buf: Uint8Array): { isBinary: boolean; formatHint?: string } {
  if (buf.length === 0) return { isBinary: false }

  // Magic header checks for common binary and OOXML/zip archive formats.
  if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07) && (buf[3] === 0x04 || buf[3] === 0x06 || buf[3] === 0x08)) {
    return { isBinary: true, formatHint: 'zip/archive' }
  }
  if (buf.length >= 5 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46 && buf[4] === 0x2d) {
    return { isBinary: true, formatHint: 'pdf' }
  }
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { isBinary: true, formatHint: 'png' }
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { isBinary: true, formatHint: 'jpeg' }
  }
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return { isBinary: true, formatHint: 'gzip' }
  }
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
    return { isBinary: true, formatHint: 'gif' }
  }
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return { isBinary: true, formatHint: 'elf' }
  }
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) {
    return { isBinary: true, formatHint: 'pe/binary' }
  }
  if (buf.length >= 15 && Buffer.from(buf.subarray(0, 15)).toString('ascii') === 'SQLite format 3') {
    return { isBinary: true, formatHint: 'sqlite' }
  }

  // Scan the entire buffer for NUL bytes so binary tails past 8 KiB are never misclassified as text.
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0) return { isBinary: true, formatHint: 'binary-null-bytes' }
  }

  const sampleLen = Math.min(buf.length, 8192)
  let suspicious = 0
  for (let i = 0; i < sampleLen; i += 1) {
    const b = buf[i]!
    if (b < 0x09 || (b > 0x0d && b < 0x20 && b !== 0x1b)) {
      suspicious += 1
    }
  }
  if (suspicious / sampleLen > 0.1) {
    return { isBinary: true, formatHint: 'binary' }
  }

  // Validate UTF-8 decoding on the sample (trimming a trailing incomplete multibyte sequence).
  const sample = buf.subarray(0, sampleLen)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    decoder.decode(sample)
  } catch {
    // Allow trailing partial sequence only at sample boundary when buffer is longer.
    if (buf.length > sampleLen && sampleLen > 4) {
      let ok = false
      for (let trim = 1; trim <= 3; trim += 1) {
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, sampleLen - trim))
          ok = true
          break
        } catch {
          // keep trimming
        }
      }
      if (!ok) return { isBinary: true, formatHint: 'non-utf8-binary' }
    } else {
      return { isBinary: true, formatHint: 'non-utf8-binary' }
    }
  }

  return { isBinary: false }
}

function splitLinesForDiff(text: string): string[] {
  if (text.length === 0) return []
  return text.replace(/\r\n?/g, '\n').split('\n')
}

function clipDisplayLine(line: string): { text: string; clipped: boolean } {
  if (line.length <= MAX_DIFF_LINE_DISPLAY_CHARS) return { text: line, clipped: false }
  return { text: `${line.slice(0, MAX_DIFF_LINE_DISPLAY_CHARS)} ...`, clipped: true }
}

const SECTION_HEADING_RE =
  /^(?:#{1,6}\s+.+|<h[1-6][^>]*>.*|<section\b|"(?:[^"\\]|\\.)+"\s*:\s*[\{\[]|\[[^\]]+\]\s*$)/i

function countChangedSections(
  hunks: readonly AiCheckpointDiffHunk[],
  beforeLines: readonly string[],
  afterLines: readonly string[],
): number {
  const seen = new Set<string>()
  const findHeadingBefore = (lines: readonly string[], oneBasedLine: number): string | null => {
    const startIdx = Math.min(Math.max(0, oneBasedLine - 1), lines.length - 1)
    for (let i = startIdx; i >= 0; i -= 1) {
      const candidate = lines[i]!.trim()
      if (SECTION_HEADING_RE.test(candidate)) {
        return `${candidate.slice(0, 80)}`
      }
    }
    return null
  }
  for (const hunk of hunks) {
    let hunkHasChange = false
    let hunkHeading: string | null = null
    for (const line of hunk.lines) {
      if (line.kind !== 'add' && line.kind !== 'delete') continue
      hunkHasChange = true
      const trimmed = line.text.trim()
      if (SECTION_HEADING_RE.test(trimmed)) {
        seen.add(trimmed.slice(0, 80))
        hunkHeading = trimmed.slice(0, 80)
        continue
      }
      const found =
        (line.oldLine !== undefined ? findHeadingBefore(beforeLines, line.oldLine) : null) ??
        (line.newLine !== undefined ? findHeadingBefore(afterLines, line.newLine) : null)
      if (found) {
        seen.add(found)
        hunkHeading = found
      }
    }
    if (hunkHasChange && !hunkHeading) {
      seen.add(`hunk:${hunk.oldStart}-${hunk.newStart}`)
    }
  }
  return seen.size
}

interface RawEditOp {
  readonly kind: 'equal' | 'delete' | 'add'
  readonly text: string
  readonly oldLine?: number
  readonly newLine?: number
}

function buildLineEditOps(
  before: readonly string[],
  after: readonly string[],
  signal?: AbortSignal,
): RawEditOp[] {
  throwIfAborted(signal)
  let prefix = 0
  const minLen = Math.min(before.length, after.length)
  while (prefix < minLen && before[prefix] === after[prefix]) prefix += 1

  let suffix = 0
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const ops: RawEditOp[] = []
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: 'equal', text: before[i]!, oldLine: i + 1, newLine: i + 1 })
  }

  const midA = before.slice(prefix, before.length - suffix)
  const midB = after.slice(prefix, after.length - suffix)
  const m = midA.length
  const n = midB.length

  if (m === 0) {
    for (let j = 0; j < n; j += 1) {
      ops.push({ kind: 'add', text: midB[j]!, newLine: prefix + j + 1 })
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i += 1) {
      ops.push({ kind: 'delete', text: midA[i]!, oldLine: prefix + i + 1 })
    }
  } else if (m * n <= MAX_LCS_CELLS) {
    // Classic DP LCS over bounded middle window (deterministic and fast under 1.5M cells).
    const cols = n + 1
    const dp = new Int32Array((m + 1) * cols)
    for (let i = m - 1; i >= 0; i -= 1) {
      if ((i & 63) === 0) throwIfAborted(signal)
      const rowOffset = i * cols
      const nextRowOffset = (i + 1) * cols
      const lineA = midA[i]!
      for (let j = n - 1; j >= 0; j -= 1) {
        if (lineA === midB[j]!) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1]! + 1
        } else {
          const down = dp[nextRowOffset + j]!
          const right = dp[rowOffset + j + 1]!
          dp[rowOffset + j] = down >= right ? down : right
        }
      }
    }

    let i = 0
    let j = 0
    while (i < m || j < n) {
      if (((i + j) & 255) === 0) throwIfAborted(signal)
      if (i < m && j < n && midA[i] === midB[j]) {
        ops.push({
          kind: 'equal',
          text: midA[i]!,
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
        })
        i += 1
        j += 1
      } else if (
        i < m &&
        (j === n || dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!)
      ) {
        ops.push({ kind: 'delete', text: midA[i]!, oldLine: prefix + i + 1 })
        i += 1
      } else {
        ops.push({ kind: 'add', text: midB[j]!, newLine: prefix + j + 1 })
        j += 1
      }
    }
  } else {
    // Huge file fallback: emit changed middle span in O(m+n) without blowing memory.
    for (let i = 0; i < m; i += 1) {
      if ((i & 255) === 0) throwIfAborted(signal)
      ops.push({ kind: 'delete', text: midA[i]!, oldLine: prefix + i + 1 })
    }
    for (let j = 0; j < n; j += 1) {
      if ((j & 255) === 0) throwIfAborted(signal)
      ops.push({ kind: 'add', text: midB[j]!, newLine: prefix + j + 1 })
    }
  }

  for (let k = 0; k < suffix; k += 1) {
    const oldIdx = before.length - suffix + k
    const newIdx = after.length - suffix + k
    ops.push({ kind: 'equal', text: before[oldIdx]!, oldLine: oldIdx + 1, newLine: newIdx + 1 })
  }

  return ops
}

/**
 * Generate structured stats and a bounded unified diff preview between two raw buffers.
 * Handles binary/zip archives, CRLF/LF normalization for display, Unicode/RTL, and
 * strict line/byte output caps with AbortSignal support.
 */
export function computeChangeStatsAndDiff(
  beforeBuf: Buffer,
  afterBuf: Buffer,
  opts?: DiffOptions & { fileName?: string },
): { stats: AiCheckpointStats; hunks: AiCheckpointDiffHunk[]; unifiedText: string } {
  throwIfAborted(opts?.signal)
  const bytesBefore = beforeBuf.length
  const bytesAfter = afterBuf.length
  const bytesDelta = bytesAfter - bytesBefore
  const rawCtx = opts?.contextLines
  const contextLines =
    typeof rawCtx === 'number' && Number.isFinite(rawCtx)
      ? Math.max(0, Math.min(10, Math.floor(rawCtx)))
      : AI_CHECKPOINT_DEFAULT_CONTEXT_LINES
  const rawMaxLines = opts?.maxLines
  const maxLines =
    typeof rawMaxLines === 'number' && Number.isFinite(rawMaxLines)
      ? Math.max(10, Math.min(5_000, Math.floor(rawMaxLines)))
      : AI_CHECKPOINT_MAX_DIFF_LINES
  const rawMaxBytes = opts?.maxBytes
  const maxBytes =
    typeof rawMaxBytes === 'number' && Number.isFinite(rawMaxBytes)
      ? Math.max(1_024, Math.min(2 * 1024 * 1024, Math.floor(rawMaxBytes)))
      : AI_CHECKPOINT_MAX_DIFF_BYTES
  const fileName = opts?.fileName ?? 'document'

  const beforeBin = detectBinaryFormat(beforeBuf)
  const afterBin = detectBinaryFormat(afterBuf)
  if (beforeBin.isBinary || afterBin.isBinary) {
    const formatHint = afterBin.formatHint ?? beforeBin.formatHint ?? 'binary'
    const stats: AiCheckpointStats = {
      bytesBefore,
      bytesAfter,
      bytesDelta,
      linesAdded: 0,
      linesRemoved: 0,
      linesChanged: 0,
      sectionsChanged: bytesBefore === bytesAfter && beforeBuf.equals(afterBuf) ? 0 : 1,
      isBinary: true,
      formatHint,
      truncated: false,
    }
    const sign = bytesDelta >= 0 ? `+${bytesDelta}` : `${bytesDelta}`
    const unifiedText = beforeBuf.equals(afterBuf)
      ? `Binary file (${formatHint}): unchanged (${bytesBefore} bytes)`
      : `Binary file (${formatHint}) differs: ${bytesBefore} -> ${bytesAfter} bytes (${sign} bytes)`
    return { stats, hunks: [], unifiedText }
  }

  const beforeText = beforeBuf.toString('utf8')
  const afterText = afterBuf.toString('utf8')
  const beforeLines = splitLinesForDiff(beforeText)
  const afterLines = splitLinesForDiff(afterText)

  if (beforeBuf.equals(afterBuf)) {
    return {
      stats: {
        bytesBefore,
        bytesAfter,
        bytesDelta: 0,
        linesAdded: 0,
        linesRemoved: 0,
        linesChanged: 0,
        sectionsChanged: 0,
        isBinary: false,
        truncated: false,
      },
      hunks: [],
      unifiedText: '',
    }
  }

  const ops = buildLineEditOps(beforeLines, afterLines, opts?.signal)
  let linesAdded = 0
  let linesRemoved = 0
  const changeIndices: number[] = []
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]!
    if (op.kind === 'add') {
      linesAdded += 1
      changeIndices.push(i)
    } else if (op.kind === 'delete') {
      linesRemoved += 1
      changeIndices.push(i)
    }
  }

  // Group changed indices into unified hunks separated by > 2*contextLines equal lines.
  const ranges: Array<{ start: number; end: number }> = []
  for (const idx of changeIndices) {
    const s = Math.max(0, idx - contextLines)
    const e = Math.min(ops.length - 1, idx + contextLines)
    const last = ranges[ranges.length - 1]
    if (last && s <= last.end + 1) {
      last.end = Math.max(last.end, e)
    } else {
      ranges.push({ start: s, end: e })
    }
  }

  let truncated = false
  let emittedLines = 0
  let emittedBytes = 0
  const hunks: AiCheckpointDiffHunk[] = []
  const unifiedLines: string[] = [`--- a/${fileName}`, `+++ b/${fileName}`]
  emittedBytes += unifiedLines[0]!.length + unifiedLines[1]!.length + 2

  for (const range of ranges) {
    throwIfAborted(opts?.signal)
    if (emittedLines >= maxLines || emittedBytes >= maxBytes) {
      truncated = true
      break
    }
    const slice = ops.slice(range.start, range.end + 1)
    let oldCount = 0
    let newCount = 0
    let oldStart = 0
    let newStart = 0
    for (const op of slice) {
      if (op.kind !== 'add') {
        if (oldStart === 0 && op.oldLine !== undefined) oldStart = op.oldLine
        oldCount += 1
      }
      if (op.kind !== 'delete') {
        if (newStart === 0 && op.newLine !== undefined) newStart = op.newLine
        newCount += 1
      }
    }
    const header = `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`
    const hunkLines: AiCheckpointDiffLine[] = []
    unifiedLines.push(header)
    emittedBytes += header.length + 1
    emittedLines += 1

    for (const op of slice) {
      if (emittedLines >= maxLines || emittedBytes >= maxBytes) {
        truncated = true
        break
      }
      const clipped = clipDisplayLine(op.text)
      if (clipped.clipped) truncated = true
      const prefix = op.kind === 'add' ? '+' : op.kind === 'delete' ? '-' : ' '
      const rawLine = `${prefix}${clipped.text}`
      const lineBytes = Buffer.byteLength(rawLine, 'utf8') + 1
      if (emittedBytes + lineBytes > maxBytes && hunkLines.length > 0) {
        truncated = true
        break
      }
      hunkLines.push({
        kind: op.kind === 'equal' ? 'context' : op.kind,
        ...(op.oldLine !== undefined ? { oldLine: op.oldLine } : {}),
        ...(op.newLine !== undefined ? { newLine: op.newLine } : {}),
        text: clipped.text,
      })
      unifiedLines.push(rawLine)
      emittedLines += 1
      emittedBytes += lineBytes
    }

    hunks.push({ header, oldStart, oldCount, newStart, newCount, lines: hunkLines })
  }

  // Handle pure CRLF/LF ending change (including equal-byte EOL swaps) where normalized lines match.
  if (hunks.length === 0 && !beforeBuf.equals(afterBuf)) {
    unifiedLines.push(`@@ -1,${beforeLines.length} +1,${afterLines.length} @@`)
    unifiedLines.push(' (line endings changed; normalized text content is identical)')
  }

  const sectionsChanged =
    hunks.length > 0 ? countChangedSections(hunks, beforeLines, afterLines) : !beforeBuf.equals(afterBuf) ? 1 : 0

  if (truncated) {
    unifiedLines.push('... (diff preview truncated)')
  }

  const stats: AiCheckpointStats = {
    bytesBefore,
    bytesAfter,
    bytesDelta,
    linesAdded,
    linesRemoved,
    linesChanged: linesAdded + linesRemoved,
    sectionsChanged,
    isBinary: false,
    truncated,
  }

  return { stats, hunks, unifiedText: unifiedLines.join('\n') }
}

function isValidEntryShape(raw: unknown): raw is AiCheckpointEntry {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const e = raw as Record<string, unknown>
  if (!isValidCheckpointId(e.id)) return false
  if (!isSafePathInput(e.filePath)) return false
  if (typeof e.canonicalPath !== 'string' || !e.canonicalPath.trim() || e.canonicalPath.includes('\u0000')) return false
  if (typeof e.fileName !== 'string') return false
  if (!isValidSha256(e.beforeHash)) return false
  if (typeof e.beforeBytes !== 'number' || !Number.isSafeInteger(e.beforeBytes) || e.beforeBytes < 0) return false
  if (e.afterBytes !== undefined && (typeof e.afterBytes !== 'number' || !Number.isSafeInteger(e.afterBytes) || e.afterBytes < 0)) return false
  if (typeof e.createdAt !== 'number' || !Number.isFinite(e.createdAt)) return false
  if (e.lastAccessedAt !== undefined && (typeof e.lastAccessedAt !== 'number' || !Number.isFinite(e.lastAccessedAt))) return false
  if (e.finalizedAt !== undefined && (typeof e.finalizedAt !== 'number' || !Number.isFinite(e.finalizedAt))) return false
  if (e.rolledBackAt !== undefined && (typeof e.rolledBackAt !== 'number' || !Number.isFinite(e.rolledBackAt))) return false
  if (e.afterHash !== undefined && !isValidSha256(e.afterHash)) return false
  if (e.status !== 'pending' && e.status !== 'active' && e.status !== 'rolled_back') return false
  return true
}

export function createAiCheckpointStore(options: AiCheckpointStoreOptions): AiCheckpointStore {
  const storeDir = resolve(options.storeDir)
  const blobsDir = join(storeDir, BLOBS_DIRNAME)
  const backupsDir = join(storeDir, BACKUPS_DIRNAME)
  const indexPath = join(storeDir, INDEX_FILENAME)
  const safePosInt = (raw: number | undefined, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number =>
    typeof raw === 'number' && Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.floor(raw))) : fallback
  const maxCount = safePosInt(options.maxCount, AI_CHECKPOINT_DEFAULT_MAX_COUNT, 1)
  const maxTotalBytes = safePosInt(options.maxTotalBytes, AI_CHECKPOINT_DEFAULT_MAX_TOTAL_BYTES, 1_024)
  const maxFileBytes = safePosInt(options.maxFileBytes, AI_CHECKPOINT_MAX_FILE_BYTES, 1_024, AI_CHECKPOINT_MAX_FILE_BYTES)
  const maxDiffLines = safePosInt(options.maxDiffLines, AI_CHECKPOINT_MAX_DIFF_LINES, 10, 5_000)
  const maxDiffBytes = safePosInt(options.maxDiffBytes, AI_CHECKPOINT_MAX_DIFF_BYTES, 1_024, 2 * 1024 * 1024)
  const now = options.now ?? (() => Date.now())

  // Serialize index mutations cleanly so concurrent ops never clobber updates.
  let mutexTail: Promise<unknown> = Promise.resolve()
  const activePathLocks = new Set<string>()
  const activeEntryLocks = new Set<string>()
  let recoveredFromCorruption = false
  let recoveryNotice: string | undefined

  const withIndexMutex = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = mutexTail.then(fn, fn)
    mutexTail = next.catch(() => undefined)
    return next
  }

  const blobPathFor = (hash: string): string => {
    if (!isValidSha256(hash)) {
      throw new Error('Invalid SHA-256 blob hash')
    }
    const prefix = hash.slice(0, 2)
    return ensureContained(blobsDir, join(blobsDir, prefix, hash))
  }

  const readIndexInternal = async (): Promise<PersistedIndex> => {
    let raw: string
    try {
      raw = await readFile(indexPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { version: INDEX_VERSION, entries: [] }
      }
      throw error
    }

    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Index root is not an object')
      }
      const obj = parsed as { version?: unknown; entries?: unknown }
      if (!Array.isArray(obj.entries)) {
        throw new Error('Index entries field is not an array')
      }
      const validEntries = obj.entries.filter(isValidEntryShape)
      if (validEntries.length !== obj.entries.length) {
        recoveredFromCorruption = true
        recoveryNotice = `Dropped ${obj.entries.length - validEntries.length} corrupt checkpoint record(s) during index recovery.`
        // Persist cleaned index immediately so corrupt records do not remain on disk.
        await writeIndexInternal({ version: INDEX_VERSION, entries: validEntries }).catch(() => {})
      }
      return { version: INDEX_VERSION, entries: validEntries }
    } catch (error) {
      // Quarantine corrupt index with 0o600 before resetting cleanly.
      const quarantine = join(storeDir, `${INDEX_FILENAME}.corrupt-${now()}-${randomBytes(3).toString('hex')}`)
      try {
        await rename(indexPath, quarantine)
        if (process.platform !== 'win32') await chmod(quarantine, FILE_MODE).catch(() => {})
      } catch {
        // Fallback: overwrite corrupt file atomically after recording notice.
      }
      recoveredFromCorruption = true
      recoveryNotice = `Recovered from corrupt checkpoint index (${error instanceof Error ? error.message : 'parse error'}).`
      return { version: INDEX_VERSION, entries: [] }
    }
  }

  const writeIndexInternal = async (index: PersistedIndex, signal?: AbortSignal): Promise<void> => {
    const payload = Buffer.from(JSON.stringify(index, null, 2), 'utf8')
    await atomicWriteSecure(indexPath, payload, {
      signal,
      beforeCommit: options.beforeCommitHook ? () => options.beforeCommitHook!('index') : undefined,
    })
  }

  const writeBlobIfMissing = async (
    hash: string,
    data: Uint8Array,
    signal?: AbortSignal,
  ): Promise<{ reused: boolean }> => {
    const path = blobPathFor(hash)
    try {
      const existing = await readFile(path)
      if (existing.byteLength === data.byteLength && sha256Hex(existing) === hash) {
        return { reused: true }
      }
    } catch {
      // Blob absent or unreadable; rewrite it atomically below.
    }
    await atomicWriteSecure(path, data, {
      signal,
      beforeCommit: options.beforeCommitHook ? () => options.beforeCommitHook!('blob') : undefined,
    })
    return { reused: false }
  }

  const readBlobVerified = async (
    hash: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; data: Buffer } | { ok: false; reason: 'blob_missing' | 'blob_corrupt'; error: string }> => {
    throwIfAborted(signal)
    if (!isValidSha256(hash)) {
      return { ok: false, reason: 'blob_corrupt', error: 'Invalid blob hash' }
    }
    const path = blobPathFor(hash)
    let data: Buffer
    try {
      data = await readFile(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ok: false, reason: 'blob_missing', error: 'Snapshot blob is missing' }
      }
      return {
        ok: false,
        reason: 'blob_corrupt',
        error: error instanceof Error ? error.message : 'Failed to read snapshot blob',
      }
    }
    throwIfAborted(signal)
    const actualHash = sha256Hex(data)
    if (actualHash !== hash) {
      return { ok: false, reason: 'blob_corrupt', error: 'Snapshot blob failed SHA-256 integrity verification' }
    }
    return { ok: true, data }
  }

  const referencedHashes = (entries: readonly AiCheckpointEntry[]): Set<string> => {
    const set = new Set<string>()
    for (const e of entries) {
      set.add(e.beforeHash)
      if (e.afterHash) set.add(e.afterHash)
    }
    return set
  }

  const listAllBlobFiles = async (): Promise<Array<{ hash: string; path: string; size: number }>> => {
    const out: Array<{ hash: string; path: string; size: number }> = []
    let prefixes: string[]
    try {
      prefixes = await readdir(blobsDir)
    } catch {
      return out
    }
    for (const prefix of prefixes) {
      if (!/^[a-f0-9]{2}$/.test(prefix)) continue
      const subDir = join(blobsDir, prefix)
      let files: string[]
      try {
        files = await readdir(subDir)
      } catch {
        continue
      }
      for (const file of files) {
        if (!isValidSha256(file)) continue
        const full = join(subDir, file)
        try {
          const st = await stat(full)
          if (st.isFile()) out.push({ hash: file, path: full, size: st.size })
        } catch {
          // Skip vanishing file.
        }
      }
    }
    return out
  }

  const enforceLruInMemory = (index: PersistedIndex): void => {
    const computeTotalBlobBytes = (entries: readonly AiCheckpointEntry[]): number => {
      const seen = new Map<string, number>()
      for (const e of entries) {
        if (!seen.has(e.beforeHash)) seen.set(e.beforeHash, e.beforeBytes)
        if (e.afterHash && e.afterBytes !== undefined && !seen.has(e.afterHash)) {
          seen.set(e.afterHash, e.afterBytes)
        }
      }
      let sum = 0
      for (const size of seen.values()) sum += size
      return sum
    }

    // Evict least-recently-used unlocked entries until both count & total byte caps hold.
    while (
      index.entries.length > 0 &&
      (index.entries.length > maxCount || computeTotalBlobBytes(index.entries) > maxTotalBytes)
    ) {
      let evictIdx = -1
      let oldest = Number.POSITIVE_INFINITY
      for (let i = 0; i < index.entries.length; i += 1) {
        const entry = index.entries[i]!
        if (activeEntryLocks.has(entry.id) || activePathLocks.has(entry.canonicalPath)) continue
        const ts = entry.lastAccessedAt ?? entry.createdAt
        if (ts < oldest) {
          oldest = ts
          evictIdx = i
        }
      }
      if (evictIdx < 0) break
      index.entries.splice(evictIdx, 1)
    }
  }

  // Delete unreferenced blobs ONLY after the updated index has been durably committed.
  const gcUnreferencedBlobs = async (index: PersistedIndex): Promise<void> => {
    const keep = referencedHashes(index.entries)
    const blobs = await listAllBlobFiles()
    for (const blob of blobs) {
      if (!keep.has(blob.hash)) {
        await rm(blob.path, { force: true }).catch(() => {})
      }
    }
  }

  const computeTotalBytesFromIndex = (entries: readonly AiCheckpointEntry[]): number => {
    const seen = new Map<string, number>()
    for (const e of entries) {
      if (!seen.has(e.beforeHash)) seen.set(e.beforeHash, e.beforeBytes)
      if (e.afterHash && e.afterBytes !== undefined && !seen.has(e.afterHash)) {
        seen.set(e.afterHash, e.afterBytes)
      }
    }
    let sum = 0
    for (const size of seen.values()) sum += size
    return sum
  }

  return {
    async list(filter) {
      return withIndexMutex(async () => {
        const index = await readIndexInternal()
        let entries = [...index.entries]
        if (filter?.tabId) {
          entries = entries.filter((e) => e.tabId === filter.tabId)
        }
        if (filter?.filePath && isSafePathInput(filter.filePath)) {
          const wanted = normalizeCanonicalPath(filter.filePath)
          entries = entries.filter((e) => e.canonicalPath === wanted)
        }
        entries.sort((a, b) => b.createdAt - a.createdAt)
        return {
          ok: true,
          entries,
          totalBytes: computeTotalBytesFromIndex(index.entries),
          totalCount: index.entries.length,
          recoveredFromCorruption,
          ...(recoveryNotice ? { recoveryNotice } : {}),
        }
      })
    },

    async snapshot(req) {
      const signal = req.signal
      try {
        throwIfAborted(signal)
      } catch (error) {
        return { ok: false, aborted: true, reason: 'aborted', error: error instanceof Error ? error.message : 'aborted' }
      }

      if (!isSafePathInput(req.filePath)) {
        return { ok: false, reason: 'invalid_path', error: 'Snapshot target must be a valid absolute file path' }
      }
      const absPath = resolve(req.filePath)
      const canonical = normalizeCanonicalPath(absPath)

      if (activePathLocks.has(canonical)) {
        return { ok: false, reason: 'path_locked', error: 'Another checkpoint operation is in progress for this file' }
      }
      activePathLocks.add(canonical)
      let currentEntryId: string | undefined
      try {
        const { data, mtimeMs, size } = await readRegularFileBounded(absPath, maxFileBytes, signal)
        const beforeHash = sha256Hex(data)
        const binaryInfo = detectBinaryFormat(data)

        // Check idempotency before writing a duplicate blob or history entry.
        const deduplicate = req.deduplicate !== false
        const existingMatch = deduplicate
          ? await withIndexMutex(async () => {
              const index = await readIndexInternal()
              const hit = index.entries.find(
                (e) =>
                  e.canonicalPath === canonical &&
                  e.beforeHash === beforeHash &&
                  e.status !== 'rolled_back' &&
                  ((req.turnId !== undefined && e.turnId === req.turnId) ||
                    (req.turnId === undefined && e.status === 'pending')),
              )
              if (hit) {
                const updated: AiCheckpointEntry = { ...hit, lastAccessedAt: now() }
                const pos = index.entries.indexOf(hit)
                index.entries[pos] = updated
                await writeIndexInternal(index, signal)
                return updated
              }
              return null
            })
          : null

        if (existingMatch) {
          return { ok: true, checkpoint: existingMatch, deduplicated: true, blobReused: true }
        }

        if (options.beforeCommitHook) {
          await options.beforeCommitHook('snapshot')
        }
        throwIfAborted(signal)

        const { reused: blobReused } = await writeBlobIfMissing(beforeHash, data, signal)
        const ts = now()
        const id = `cp-${ts.toString(36)}-${randomUUID().replace(/-/g, '').slice(0, 12)}`
        currentEntryId = id
        activeEntryLocks.add(id)
        const summary = sanitizeSummary(req.summary)
        const entry: AiCheckpointEntry = {
          id,
          filePath: absPath,
          canonicalPath: canonical,
          fileName: basename(absPath),
          ...(typeof req.tabId === 'string' && req.tabId.trim() ? { tabId: req.tabId.trim().slice(0, 120) } : {}),
          ...(typeof req.kind === 'string' && req.kind.trim() ? { kind: req.kind.trim().slice(0, 40) } : {}),
          ...(typeof req.turnId === 'string' && req.turnId.trim() ? { turnId: req.turnId.trim().slice(0, 120) } : {}),
          ...(summary ? { summary } : {}),
          beforeHash,
          beforeBytes: size,
          beforeMtimeMs: mtimeMs,
          isBinary: binaryInfo.isBinary,
          ...(binaryInfo.formatHint ? { formatHint: binaryInfo.formatHint } : {}),
          status: 'pending',
          createdAt: ts,
          lastAccessedAt: ts,
        }

        await withIndexMutex(async () => {
          throwIfAborted(signal)
          const index = await readIndexInternal()
          index.entries.push(entry)
          enforceLruInMemory(index)
          await writeIndexInternal(index, signal)
          await gcUnreferencedBlobs(index)
        })

        return { ok: true, checkpoint: entry, deduplicated: false, blobReused }
      } catch (error) {
        if (isAbortError(error)) {
          return { ok: false, aborted: true, reason: 'aborted', error: error instanceof Error ? error.message : 'aborted' }
        }
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT') {
          return { ok: false, reason: 'not_found', error: 'Target file does not exist' }
        }
        if (code === 'ENOTREG') {
          return { ok: false, reason: 'not_regular_file', error: 'Target path is not a regular file' }
        }
        if (code === 'EFBIG') {
          return { ok: false, reason: 'file_too_large', error: error instanceof Error ? error.message : 'File exceeds 50 MiB limit' }
        }
        return {
          ok: false,
          reason: 'io_error',
          error: error instanceof Error ? error.message : 'Failed to create checkpoint snapshot',
        }
      } finally {
        if (currentEntryId) activeEntryLocks.delete(currentEntryId)
        activePathLocks.delete(canonical)
      }
    },

    async finalize(checkpointId, opts) {
      const signal = opts?.signal
      if (!isValidCheckpointId(checkpointId)) {
        return { ok: false, error: 'Invalid checkpoint ID' }
      }
      const entry = await withIndexMutex(async () => {
        const index = await readIndexInternal()
        return index.entries.find((e) => e.id === checkpointId) ?? null
      })
      if (!entry) return { ok: false, error: 'Checkpoint not found' }

      if (activePathLocks.has(entry.canonicalPath)) {
        return { ok: false, error: 'File is currently locked by another checkpoint operation' }
      }
      activePathLocks.add(entry.canonicalPath)
      activeEntryLocks.add(entry.id)
      try {
        throwIfAborted(signal)
        const beforeRes = await readBlobVerified(entry.beforeHash, signal)
        if (!beforeRes.ok) return { ok: false, error: beforeRes.error }

        const afterFile = await readRegularFileBounded(entry.filePath, maxFileBytes, signal)
        const afterHash = sha256Hex(afterFile.data)
        await writeBlobIfMissing(afterHash, afterFile.data, signal)

        const { stats } = computeChangeStatsAndDiff(beforeRes.data, afterFile.data, {
          fileName: entry.fileName,
          maxLines: maxDiffLines,
          maxBytes: maxDiffBytes,
          signal,
        })

        const updated = await withIndexMutex(async () => {
          throwIfAborted(signal)
          const index = await readIndexInternal()
          const idx = index.entries.findIndex((e) => e.id === checkpointId)
          if (idx < 0) return null
          const current = index.entries[idx]!
          const summary = sanitizeSummary(opts?.summary) ?? current.summary
          const next: AiCheckpointEntry = {
            ...current,
            afterHash,
            afterBytes: afterFile.size,
            afterMtimeMs: afterFile.mtimeMs,
            status: 'active',
            stats,
            finalizedAt: now(),
            lastAccessedAt: now(),
            ...(summary ? { summary } : {}),
          }
          index.entries[idx] = next
          enforceLruInMemory(index)
          await writeIndexInternal(index, signal)
          await gcUnreferencedBlobs(index)
          return next
        })

        if (!updated) return { ok: false, error: 'Checkpoint was removed before finalization' }
        return { ok: true, checkpoint: updated }
      } catch (error) {
        if (isAbortError(error)) {
          return { ok: false, aborted: true, error: error instanceof Error ? error.message : 'aborted' }
        }
        return { ok: false, error: error instanceof Error ? error.message : 'Failed to finalize checkpoint' }
      } finally {
        activeEntryLocks.delete(entry.id)
        activePathLocks.delete(entry.canonicalPath)
      }
    },

    async diff(checkpointId, opts) {
      const signal = opts?.signal
      if (!isValidCheckpointId(checkpointId)) {
        return {
          ok: false,
          checkpointId: typeof (checkpointId as unknown) === 'string' ? String(checkpointId).slice(0, 60) : '',
          filePath: '',
          unifiedText: '',
          hunks: [],
          stats: {
            bytesBefore: 0,
            bytesAfter: 0,
            bytesDelta: 0,
            linesAdded: 0,
            linesRemoved: 0,
            linesChanged: 0,
            sectionsChanged: 0,
            isBinary: false,
            truncated: false,
          },
          externalChangeDetected: false,
          source: 'before_only',
          reason: 'invalid_id',
          error: 'Invalid checkpoint ID',
        }
      }

      try {
        throwIfAborted(signal)
        const entry = await withIndexMutex(async () => {
          const index = await readIndexInternal()
          const hit = index.entries.find((e) => e.id === checkpointId)
          if (!hit) return null
          const updated: AiCheckpointEntry = { ...hit, lastAccessedAt: now() }
          index.entries[index.entries.indexOf(hit)] = updated
          await writeIndexInternal(index, signal)
          return updated
        })
        if (!entry) {
          return {
            ok: false,
            checkpointId,
            filePath: '',
            unifiedText: '',
            hunks: [],
            stats: {
              bytesBefore: 0,
              bytesAfter: 0,
              bytesDelta: 0,
              linesAdded: 0,
              linesRemoved: 0,
              linesChanged: 0,
              sectionsChanged: 0,
              isBinary: false,
              truncated: false,
            },
            externalChangeDetected: false,
            source: 'before_only',
            reason: 'not_found',
            error: 'Checkpoint not found',
          }
        }

        const beforeRes = await readBlobVerified(entry.beforeHash, signal)
        if (!beforeRes.ok) {
          return {
            ok: false,
            checkpointId,
            filePath: entry.filePath,
            unifiedText: '',
            hunks: [],
            stats: {
              bytesBefore: entry.beforeBytes,
              bytesAfter: entry.afterBytes ?? 0,
              bytesDelta: (entry.afterBytes ?? 0) - entry.beforeBytes,
              linesAdded: 0,
              linesRemoved: 0,
              linesChanged: 0,
              sectionsChanged: 0,
              isBinary: entry.isBinary,
              truncated: false,
            },
            externalChangeDetected: false,
            source: 'before_only',
            reason: beforeRes.reason,
            error: beforeRes.error,
          }
        }

        let liveHash: string | null = null
        let liveData: Buffer | null = null
        try {
          const live = await readRegularFileBounded(entry.filePath, maxFileBytes, signal)
          liveData = live.data
          liveHash = sha256Hex(live.data)
        } catch (error) {
          if (isAbortError(error)) throw error
        }

        const externalChangeDetected = Boolean(
          entry.afterHash &&
            liveHash !== null &&
            liveHash !== entry.afterHash &&
            liveHash !== entry.beforeHash,
        )

        let afterData: Buffer
        let source: AiCheckpointDiffResult['source'] = 'before_only'
        if (entry.afterHash && !(entry.afterHash === entry.beforeHash && liveData && liveHash !== entry.beforeHash)) {
          const afterRes = await readBlobVerified(entry.afterHash, signal)
          if (afterRes.ok) {
            afterData = afterRes.data
            source = 'recorded_after'
          } else if (liveData) {
            afterData = liveData
            source = 'live_disk'
          } else {
            afterData = beforeRes.data
            source = 'before_only'
          }
        } else if (liveData) {
          afterData = liveData
          source = 'live_disk'
        } else {
          afterData = beforeRes.data
          source = 'before_only'
        }

        const computed = computeChangeStatsAndDiff(beforeRes.data, afterData, {
          fileName: entry.fileName,
          contextLines: opts?.contextLines,
          maxLines: opts?.maxLines ?? maxDiffLines,
          maxBytes: opts?.maxBytes ?? maxDiffBytes,
          signal,
        })

        return {
          ok: true,
          checkpointId,
          filePath: entry.filePath,
          unifiedText: computed.unifiedText,
          hunks: computed.hunks,
          stats: computed.stats,
          externalChangeDetected,
          source,
        }
      } catch (error) {
        if (isAbortError(error)) {
          return {
            ok: false,
            checkpointId,
            filePath: '',
            unifiedText: '',
            hunks: [],
            stats: {
              bytesBefore: 0,
              bytesAfter: 0,
              bytesDelta: 0,
              linesAdded: 0,
              linesRemoved: 0,
              linesChanged: 0,
              sectionsChanged: 0,
              isBinary: false,
              truncated: false,
            },
            externalChangeDetected: false,
            source: 'before_only',
            aborted: true,
            reason: 'aborted',
            error: error instanceof Error ? error.message : 'aborted',
          }
        }
        return {
          ok: false,
          checkpointId,
          filePath: '',
          unifiedText: '',
          hunks: [],
          stats: {
            bytesBefore: 0,
            bytesAfter: 0,
            bytesDelta: 0,
            linesAdded: 0,
            linesRemoved: 0,
            linesChanged: 0,
            sectionsChanged: 0,
            isBinary: false,
            truncated: false,
          },
          externalChangeDetected: false,
          source: 'before_only',
          reason: 'io_error',
          error: error instanceof Error ? error.message : 'Failed to compute diff preview',
        }
      }
    },

    async rollback(req) {
      const signal = req.signal
      if (!isValidCheckpointId(req.checkpointId)) {
        return { ok: false, reason: 'invalid_id', error: 'Invalid checkpoint ID' }
      }
      try {
        throwIfAborted(signal)
      } catch (error) {
        return { ok: false, aborted: true, reason: 'aborted', error: error instanceof Error ? error.message : 'aborted' }
      }

      const entry = await withIndexMutex(async () => {
        const index = await readIndexInternal()
        return index.entries.find((e) => e.id === req.checkpointId) ?? null
      })
      if (!entry) {
        return { ok: false, reason: 'not_found', error: 'Checkpoint not found' }
      }

      if (activePathLocks.has(entry.canonicalPath)) {
        return { ok: false, reason: 'path_locked', error: 'Another checkpoint operation is in progress for this file' }
      }
      activePathLocks.add(entry.canonicalPath)
      activeEntryLocks.add(entry.id)
      try {
        const beforeRes = await readBlobVerified(entry.beforeHash, signal)
        if (!beforeRes.ok) {
          return { ok: false, reason: beforeRes.reason, error: beforeRes.error }
        }

        let currentHash: string | null = null
        let currentData: Buffer | null = null
        let currentBytes = 0
        try {
          const live = await readRegularFileBounded(entry.filePath, maxFileBytes, signal)
          currentData = live.data
          currentBytes = live.size
          currentHash = sha256Hex(live.data)
        } catch (error) {
          if (isAbortError(error)) throw error
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'EFBIG') {
            if (!req.force) {
              return {
                ok: false,
                conflict: false,
                reason: 'oversized_cannot_backup',
                currentHash: null,
                expectedHash: entry.afterHash,
                checkpoint: entry,
                error:
                  'Target file grew past the 50 MiB safety backup cap after this AI turn. Cannot create a safety backup automatically; back it up manually before forcing rollback.',
              }
            }
          } else if (code !== 'ENOENT') {
            throw error
          }
        }

        // Idempotent double-rollback: target already matches snapshot bytes cleanly.
        if (currentHash === entry.beforeHash) {
          const stableEntry = await withIndexMutex(async () => {
            const index = await readIndexInternal()
            const idx = index.entries.findIndex((e) => e.id === entry.id)
            if (idx < 0) return entry
            const cur = index.entries[idx]!
            if (cur.status === 'rolled_back') return cur
            const next: AiCheckpointEntry = {
              ...cur,
              status: 'rolled_back',
              rolledBackAt: cur.rolledBackAt ?? now(),
              lastAccessedAt: now(),
            }
            index.entries[idx] = next
            await writeIndexInternal(index, signal)
            return next
          })
          return {
            ok: true,
            checkpoint: stableEntry,
            alreadyRestored: true,
            conflict: false,
          }
        }

        // Conflict guard: warn when file changed externally after the AI turn.
        const externallyModified =
          entry.afterHash !== undefined &&
          currentHash !== null &&
          currentHash !== entry.afterHash &&
          currentHash !== entry.beforeHash

        if (externallyModified && !req.createSafetyBackup && !req.force) {
          return {
            ok: false,
            conflict: true,
            reason: 'external_modification',
            currentHash,
            expectedHash: entry.afterHash,
            currentBytes,
            checkpoint: entry,
            error:
              'File was modified externally after this AI turn. Create a safety backup before rolling back to avoid losing edits.',
          }
        }

        const missingAfterAiTurn =
          entry.afterHash !== undefined && currentHash === null && !req.force && !req.createSafetyBackup

        if (missingAfterAiTurn) {
          return {
            ok: false,
            conflict: true,
            reason: 'target_missing',
            currentHash: null,
            expectedHash: entry.afterHash,
            checkpoint: entry,
            error: 'Target file was deleted or moved after this AI turn. Confirm rollback to recreate it.',
          }
        }

        let safetyBackupPath: string | undefined
        if (req.createSafetyBackup && currentData !== null) {
          const backupFile = ensureContained(
            backupsDir,
            join(backupsDir, `${entry.id}-${now()}-${randomBytes(3).toString('hex')}.bak`),
          )
          await atomicWriteSecure(backupFile, currentData, {
            signal,
            beforeCommit: options.beforeCommitHook ? () => options.beforeCommitHook!('backup') : undefined,
          })
          safetyBackupPath = backupFile
        }

        throwIfAborted(signal)
        await atomicWriteSecure(entry.filePath, beforeRes.data, {
          signal,
          beforeCommit: options.beforeCommitHook ? () => options.beforeCommitHook!('rollback') : undefined,
        })

        const updated = await withIndexMutex(async () => {
          const index = await readIndexInternal()
          const idx = index.entries.findIndex((e) => e.id === entry.id)
          if (idx < 0) return entry
          const next: AiCheckpointEntry = {
            ...index.entries[idx]!,
            status: 'rolled_back',
            rolledBackAt: now(),
            lastAccessedAt: now(),
            ...(safetyBackupPath ? { safetyBackupPath } : {}),
          }
          index.entries[idx] = next
          await writeIndexInternal(index)
          return next
        })

        return {
          ok: true,
          checkpoint: updated,
          alreadyRestored: false,
          conflict: false,
          ...(safetyBackupPath ? { safetyBackupPath } : {}),
        }
      } catch (error) {
        if (isAbortError(error)) {
          return { ok: false, aborted: true, reason: 'aborted', error: error instanceof Error ? error.message : 'aborted' }
        }
        return {
          ok: false,
          reason: 'io_error',
          error: error instanceof Error ? error.message : 'Rollback failed',
        }
      } finally {
        activeEntryLocks.delete(entry.id)
        activePathLocks.delete(entry.canonicalPath)
      }
    },

    async remove(checkpointId) {
      if (!isValidCheckpointId(checkpointId)) {
        return { ok: false, error: 'Invalid checkpoint ID' }
      }
      return withIndexMutex(async () => {
        const index = await readIndexInternal()
        const idx = index.entries.findIndex((e) => e.id === checkpointId)
        if (idx < 0) return { ok: true }
        const target = index.entries[idx]!
        if (activeEntryLocks.has(target.id) || activePathLocks.has(target.canonicalPath)) {
          return { ok: false, error: 'Checkpoint is locked by an active operation' }
        }
        index.entries.splice(idx, 1)
        enforceLruInMemory(index)
        await writeIndexInternal(index)
        await gcUnreferencedBlobs(index)
        return { ok: true }
      })
    },

    activeLocks() {
      return [...activePathLocks]
    },

    async listBlobHashes() {
      const blobs = await listAllBlobFiles()
      return blobs.map((b) => b.hash).sort()
    },
  }
}
