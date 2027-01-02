/**
 * Shared IPC contracts and validation helpers for the AI Edit Safety Net:
 * unified content-addressed checkpoints, bounded unified diff previews,
 * conflict-guarded atomic rollback, and cancellation.
 */

export const AI_CHECKPOINT_CHANNELS = {
  list: 'ai-checkpoint:list',
  snapshot: 'ai-checkpoint:snapshot',
  diff: 'ai-checkpoint:diff',
  rollback: 'ai-checkpoint:rollback',
  remove: 'ai-checkpoint:remove',
  cancel: 'ai-checkpoint:cancel',
  changed: 'ai-checkpoint:changed',
} as const

export const AI_CHECKPOINT_MAX_FILE_BYTES = 50 * 1024 * 1024 // 50 MiB hard cap
export const AI_CHECKPOINT_DEFAULT_MAX_COUNT = 200
export const AI_CHECKPOINT_DEFAULT_MAX_TOTAL_BYTES = 256 * 1024 * 1024 // 256 MiB LRU cap
export const AI_CHECKPOINT_MAX_DIFF_LINES = 500
export const AI_CHECKPOINT_MAX_DIFF_BYTES = 128 * 1024 // 128 KiB preview cap
export const AI_CHECKPOINT_DEFAULT_CONTEXT_LINES = 3

const CHECKPOINT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/
const SHA256_RE = /^[a-f0-9]{64}$/

export function isValidCheckpointId(id: unknown): id is string {
  return typeof id === 'string' && CHECKPOINT_ID_RE.test(id)
}

export function isValidSha256(hash: unknown): hash is string {
  return typeof hash === 'string' && SHA256_RE.test(hash)
}

export type AiCheckpointStatus = 'pending' | 'active' | 'rolled_back'

export interface AiCheckpointStats {
  readonly bytesBefore: number
  readonly bytesAfter: number
  readonly bytesDelta: number
  readonly linesAdded: number
  readonly linesRemoved: number
  readonly linesChanged: number
  readonly sectionsChanged: number
  readonly isBinary: boolean
  readonly formatHint?: string
  readonly truncated: boolean
}

export interface AiCheckpointEntry {
  readonly id: string
  readonly filePath: string
  readonly canonicalPath: string
  readonly fileName: string
  readonly tabId?: string
  readonly kind?: string
  readonly turnId?: string
  readonly summary?: string
  readonly beforeHash: string
  readonly beforeBytes: number
  readonly beforeMtimeMs: number
  readonly afterHash?: string
  readonly afterBytes?: number
  readonly afterMtimeMs?: number
  readonly isBinary: boolean
  readonly formatHint?: string
  readonly status: AiCheckpointStatus
  readonly stats?: AiCheckpointStats
  readonly safetyBackupPath?: string
  readonly createdAt: number
  readonly finalizedAt?: number
  readonly rolledBackAt?: number
  readonly lastAccessedAt: number
}

export type AiCheckpointDiffLineKind = 'context' | 'add' | 'delete'

export interface AiCheckpointDiffLine {
  readonly kind: AiCheckpointDiffLineKind
  readonly oldLine?: number
  readonly newLine?: number
  readonly text: string
}

export interface AiCheckpointDiffHunk {
  readonly header: string
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
  readonly lines: readonly AiCheckpointDiffLine[]
}

export interface AiCheckpointDiffResult {
  readonly ok: boolean
  readonly checkpointId: string
  readonly filePath: string
  readonly unifiedText: string
  readonly hunks: readonly AiCheckpointDiffHunk[]
  readonly stats: AiCheckpointStats
  readonly externalChangeDetected: boolean
  readonly source: 'recorded_after' | 'live_disk' | 'before_only'
  readonly aborted?: boolean
  readonly error?: string
  readonly reason?: string
}

export interface AiCheckpointSnapshotRequest {
  readonly filePath: string
  readonly tabId?: string
  readonly kind?: string
  readonly turnId?: string
  readonly summary?: string
  readonly opId?: string
  readonly deduplicate?: boolean
}

export interface AiCheckpointSnapshotResult {
  readonly ok: boolean
  readonly checkpoint?: AiCheckpointEntry
  readonly deduplicated?: boolean
  readonly blobReused?: boolean
  readonly aborted?: boolean
  readonly error?: string
  readonly reason?:
    | 'invalid_path'
    | 'not_found'
    | 'not_regular_file'
    | 'file_too_large'
    | 'path_locked'
    | 'aborted'
    | 'io_error'
}

export interface AiCheckpointRollbackRequest {
  readonly checkpointId: string
  readonly createSafetyBackup?: boolean
  readonly force?: boolean
  readonly opId?: string
}

export interface AiCheckpointRollbackResult {
  readonly ok: boolean
  readonly checkpoint?: AiCheckpointEntry
  readonly alreadyRestored?: boolean
  readonly conflict?: boolean
  readonly reason?:
    | 'invalid_id'
    | 'not_found'
    | 'external_modification'
    | 'oversized_cannot_backup'
    | 'target_missing'
    | 'blob_corrupt'
    | 'blob_missing'
    | 'path_locked'
    | 'aborted'
    | 'io_error'
  readonly currentHash?: string | null
  readonly expectedHash?: string
  readonly currentBytes?: number
  readonly safetyBackupPath?: string
  readonly aborted?: boolean
  readonly error?: string
}

export interface AiCheckpointListResult {
  readonly ok: boolean
  readonly entries: readonly AiCheckpointEntry[]
  readonly totalBytes: number
  readonly totalCount: number
  readonly recoveredFromCorruption: boolean
  readonly recoveryNotice?: string
}

export interface AiCheckpointChangeEvent {
  readonly kind: 'snapshot' | 'finalized' | 'rollback' | 'removed' | 'recovered'
  readonly checkpointId?: string
  readonly tabId?: string
}

export interface AiCheckpointBridgeApi {
  list(filter?: { tabId?: string; filePath?: string }): Promise<AiCheckpointListResult>
  snapshot(req: AiCheckpointSnapshotRequest): Promise<AiCheckpointSnapshotResult>
  diff(
    checkpointId: string,
    opts?: { opId?: string; contextLines?: number; maxLines?: number },
  ): Promise<AiCheckpointDiffResult>
  rollback(req: AiCheckpointRollbackRequest): Promise<AiCheckpointRollbackResult>
  remove(checkpointId: string): Promise<{ ok: boolean; error?: string }>
  cancel(opId?: string): Promise<boolean>
  onChanged(listener: (event: AiCheckpointChangeEvent) => void): () => void
}
