import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  McpApprovalDecision,
  McpApprovalMode,
  McpApprovalResolveResult,
  McpAuditEntry,
  McpAuditSnapshot,
  McpAuditStatus,
} from '../../shared/mcp-audit-api'

/**
 * Ring-buffered live audit stream and fail-closed approval gate for external
 * MCP tool calls. Guarantees:
 * - Secret values and sensitive keys are deeply redacted before storage or
 *   persistence (never persisted raw).
 * - Optional approval gate for high-impact mutating actions fails closed on
 *   timeout, Escape, AbortSignal, or server shutdown.
 * - Concurrent approve/deny/timeout races settle exactly once.
 * - Snapshots persist atomically with mode 0o600 when a file path is provided.
 */

export const MCP_AUDIT_MAX_ENTRIES = 200
export const MCP_AUDIT_DEFAULT_APPROVAL_TIMEOUT_MS = 60_000
const REDACTED = '[REDACTED]'
const MAX_REDACT_DEPTH = 8
const MAX_REDACT_ITEMS = 24
const MAX_STRING_LEN = 480

/** Key names whose values are always redacted regardless of content. */
const SENSITIVE_KEY_RE =
  /(?:api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|auth(?:orization)?|token|secret|password|passwd|pwd|private[-_]?key|client[-_]?secret|credential|cookie|session[-_]?key|bearer|x[-_]?api[-_]?key)/i

/** Patterns redacted even when carried inside innocuous string fields. */
const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /(https?:\/\/[^:/\s@]+:)([^@\s]+)(@)/gi,
  /([?&](?:api[-_]?key|token|access[-_]?token|refresh[-_]?token|id[-_]?token|secret|password|key)=)([^&\s]+)/gi,
  /((?:api[-_]?key|password|passwd|secret|access[-_]?token|refresh[-_]?token|id[-_]?token|client[-_]?secret|authorization|token)\s*[:=]\s*["']?)([^\s"',;}{]+)/gi,
]

/** High-impact mutating tool names guarded when approvalMode === 'mutating'. */
const ALWAYS_MUTATING_TOOLS = new Set<string>([
  'apply_ops',
  'apply_slide_ops',
  'apply_sheet_ops',
  'create_docx',
  'create_pptx',
  'create_xlsx',
  'save_session',
  'workflow_run',
  'desktop_set_wallpaper',
  'desktop_arrange',
  'desktop_todo_add',
  'desktop_workflow_run',
  'whiteboard_create',
  'whiteboard_apply_ops',
  'whiteboard_export',
  'browser_capture_screenshot',
])

export function isHighImpactMutatingTool(toolName: string, args: Record<string, unknown>): boolean {
  if (toolName === 'workflow_run' || toolName === 'desktop_workflow_run') {
    return args.dryRun !== true && args.dry_run !== true
  }
  if (ALWAYS_MUTATING_TOOLS.has(toolName)) return true
  if (toolName === 'desktop') {
    const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : ''
    return action === 'set-wallpaper' || action === 'arrange' || action === 'todo-add'
  }
  if (toolName === 'open_documents') {
    const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : ''
    return action === 'save' || action === 'close'
  }
  return false
}

export function redactStringSecrets(input: string): string {
  let out = input
  for (const pattern of SECRET_VALUE_PATTERNS) {
    pattern.lastIndex = 0
    if (pattern.source.startsWith('(https?:')) {
      out = out.replace(pattern, `$1${REDACTED}$3`)
    } else if (pattern.source.startsWith('([?&]') || pattern.source.startsWith('((?:api')) {
      out = out.replace(pattern, `$1${REDACTED}`)
    } else if (/Bearer/i.test(pattern.source)) {
      out = out.replace(pattern, `Bearer ${REDACTED}`)
    } else if (/Basic/i.test(pattern.source)) {
      out = out.replace(pattern, `Basic ${REDACTED}`)
    } else {
      out = out.replace(pattern, REDACTED)
    }
  }
  if (out.length > MAX_STRING_LEN) {
    return `${out.slice(0, MAX_STRING_LEN)}...(+${out.length - MAX_STRING_LEN} chars)`
  }
  return out
}

export function redactAuditValue(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactStringSecrets(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return String(value)
  if (typeof value !== 'object') return String(value)
  if (seen.has(value)) return '[Circular]'
  if (depth >= MAX_REDACT_DEPTH) return '[Truncated]'
  seen.add(value)

  try {
    if (Array.isArray(value)) {
      const slice = value.slice(0, MAX_REDACT_ITEMS).map((item) => redactAuditValue(item, depth + 1, seen))
      if (value.length > MAX_REDACT_ITEMS) {
        slice.push(`[+${value.length - MAX_REDACT_ITEMS} more]`)
      }
      return slice
    }
    const result: Record<string, unknown> = {}
    const keys = Object.keys(value as Record<string, unknown>)
    let count = 0
    for (const key of keys) {
      if (count >= MAX_REDACT_ITEMS) {
        result._truncatedKeys = keys.length - MAX_REDACT_ITEMS
        break
      }
      count += 1
      if (SENSITIVE_KEY_RE.test(key)) {
        result[key] = REDACTED
      } else {
        result[key] = redactAuditValue((value as Record<string, unknown>)[key], depth + 1, seen)
      }
    }
    return result
  } finally {
    seen.delete(value)
  }
}

interface PendingApproval {
  readonly approvalId: string
  readonly entryId: string
  settled: boolean
  timer?: ReturnType<typeof setTimeout>
  cleanupAbort?: () => void
  readonly settle: (decision: McpApprovalDecision, resolvedBy: string, error?: string) => void
}

export interface McpAuditLogOptions {
  readonly maxEntries?: number
  readonly approvalMode?: McpApprovalMode
  readonly approvalTimeoutMs?: number
  readonly persistPath?: string
  readonly onChange?: (snapshot: McpAuditSnapshot) => void
}

export interface ApprovalGateOutcome {
  readonly allowed: boolean
  readonly approvalId?: string
  readonly resolvedBy?: string
  readonly reason?: string
}

export class McpAuditLog {
  private readonly maxEntries: number
  private readonly persistPath?: string
  private readonly onChange?: (snapshot: McpAuditSnapshot) => void
  private readonly entries: McpAuditEntry[] = []
  private readonly pending = new Map<string, PendingApproval>()
  private approvalMode: McpApprovalMode
  private approvalTimeoutMs: number
  private nextSeq = 1
  private totalRecorded = 0

  constructor(options: McpAuditLogOptions = {}) {
    this.maxEntries = Math.max(10, options.maxEntries ?? MCP_AUDIT_MAX_ENTRIES)
    this.approvalMode = options.approvalMode ?? 'off'
    this.approvalTimeoutMs = Math.max(
      100,
      options.approvalTimeoutMs ?? MCP_AUDIT_DEFAULT_APPROVAL_TIMEOUT_MS,
    )
    this.persistPath = options.persistPath
    this.onChange = options.onChange
    this.loadPersisted()
  }

  getApprovalMode(): McpApprovalMode {
    return this.approvalMode
  }

  getApprovalTimeoutMs(): number {
    return this.approvalTimeoutMs
  }

  setApprovalMode(mode: McpApprovalMode): McpAuditSnapshot {
    this.approvalMode = mode === 'mutating' ? 'mutating' : 'off'
    this.persistSafe()
    this.emitChange()
    return this.snapshot()
  }

  setApprovalTimeoutMs(ms: number): void {
    if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 100) {
      this.approvalTimeoutMs = Math.min(300_000, Math.floor(ms))
    }
  }

  snapshot(): McpAuditSnapshot {
    return {
      approvalMode: this.approvalMode,
      approvalTimeoutMs: this.approvalTimeoutMs,
      pendingCount: this.pending.size,
      totalRecorded: this.totalRecorded,
      entries: this.entries.map((e) => ({ ...e })),
    }
  }

  /** Record a tool call start entry with deeply redacted arguments. */
  recordStart(params: {
    readonly clientHint: string
    readonly toolName: string
    readonly args: Record<string, unknown>
    readonly approvalRequired?: boolean
    readonly approvalId?: string
    readonly expiresAt?: number
  }): McpAuditEntry {
    const seq = this.nextSeq++
    this.totalRecorded += 1
    const entry: McpAuditEntry = {
      id: `mcp-${seq}-${randomBytes(3).toString('hex')}`,
      seq,
      timestamp: Date.now(),
      clientHint: redactStringSecrets((params.clientHint || 'unknown').trim() || 'unknown').slice(
        0,
        120,
      ),
      toolName: params.toolName.slice(0, 120),
      redactedArgs: redactAuditValue(params.args),
      status: params.approvalRequired ? 'pending_approval' : 'running',
      ...(params.approvalRequired ? { approvalRequired: true } : {}),
      ...(params.approvalId ? { approvalId: params.approvalId } : {}),
      ...(params.expiresAt ? { expiresAt: params.expiresAt } : {}),
    }
    this.entries.push(entry)
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries)
    }
    this.persistSafe()
    this.emitChange()
    return entry
  }

  updateEntry(
    entryId: string,
    patch: Partial<{
      readonly status: McpAuditStatus
      readonly durationMs: number
      readonly summary: string
      readonly error: string
      readonly resolvedBy: string
      readonly approvalReason: string
    }>,
  ): void {
    const idx = this.entries.findIndex((e) => e.id === entryId)
    if (idx < 0) return
    const current = this.entries[idx]!
    this.entries[idx] = {
      ...current,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {}),
      ...(patch.summary !== undefined ? { summary: redactStringSecrets(patch.summary) } : {}),
      ...(patch.error !== undefined ? { error: redactStringSecrets(patch.error) } : {}),
      ...(patch.resolvedBy !== undefined ? { resolvedBy: patch.resolvedBy } : {}),
      ...(patch.approvalReason !== undefined
        ? { approvalReason: redactStringSecrets(patch.approvalReason) }
        : {}),
    }
    this.persistSafe()
    this.emitChange()
  }

  /**
   * Wait for human approval before running a high-impact mutating tool.
   * Always fails closed on timeout, Escape, AbortSignal, or shutdown.
   */
  requestApproval(
    entryId: string,
    approvalId: string,
    signal?: AbortSignal,
  ): Promise<ApprovalGateOutcome> {
    if (signal?.aborted) {
      this.updateEntry(entryId, {
        status: 'denied',
        durationMs: 0,
        resolvedBy: 'abort',
        error: 'Approval aborted before review',
      })
      return Promise.resolve({
        allowed: false,
        approvalId,
        resolvedBy: 'abort',
        reason: 'Approval aborted before review',
      })
    }

    return new Promise<ApprovalGateOutcome>((resolve) => {
      const startedAt = Date.now()
      const record: PendingApproval = {
        approvalId,
        entryId,
        settled: false,
        settle: (decision, resolvedBy, error) => {
          if (record.settled) return
          record.settled = true
          if (record.timer) clearTimeout(record.timer)
          record.cleanupAbort?.()
          this.pending.delete(approvalId)
          if (decision === 'approve') {
            this.updateEntry(entryId, {
              status: 'running',
              resolvedBy,
            })
            resolve({ allowed: true, approvalId, resolvedBy })
          } else {
            const status: McpAuditStatus = resolvedBy === 'timeout' ? 'timeout' : 'denied'
            const message = error ?? `Action ${status} by ${resolvedBy}`
            this.updateEntry(entryId, {
              status,
              durationMs: Math.max(0, Date.now() - startedAt),
              resolvedBy,
              error: message,
            })
            resolve({ allowed: false, approvalId, resolvedBy, reason: message })
          }
        },
      }

      record.timer = setTimeout(() => {
        record.settle('deny', 'timeout', `Approval timed out after ${this.approvalTimeoutMs}ms`)
      }, this.approvalTimeoutMs)
      if (typeof record.timer.unref === 'function') record.timer.unref()

      if (signal) {
        const onAbort = () => record.settle('deny', 'abort', 'Caller aborted while awaiting approval')
        signal.addEventListener('abort', onAbort, { once: true })
        record.cleanupAbort = () => signal.removeEventListener('abort', onAbort)
      }

      this.pending.set(approvalId, record)
    })
  }

  /**
   * Resolve a pending approval request. Concurrent calls are serialized by
   * the `settled` flag so only the first caller wins.
   */
  resolveApproval(
    approvalId: string,
    decision: McpApprovalDecision,
    resolvedBy = 'user',
  ): McpApprovalResolveResult {
    if (decision !== 'approve' && decision !== 'deny') {
      return { ok: false, approvalId, reason: 'invalid_decision' }
    }
    const record = this.pending.get(approvalId)
    if (!record) {
      const seen = this.entries.some((e) => e.approvalId === approvalId)
      return { ok: false, approvalId, reason: seen ? 'already_resolved' : 'not_found' }
    }
    if (record.settled) {
      return { ok: false, approvalId, reason: 'already_resolved' }
    }
    record.settle(
      decision,
      resolvedBy,
      decision === 'deny' ? `Denied by ${resolvedBy}` : undefined,
    )
    return { ok: true, approvalId, decision }
  }

  /**
   * Fail-closed cancel for all pending approvals (e.g., Escape key or shutdown).
   * Never leaves a caller promise hanging.
   */
  denyAllPending(reason: 'escape' | 'cancel' | 'shutdown' = 'escape'): number {
    const items = [...this.pending.values()]
    let count = 0
    for (const item of items) {
      if (item.settled) continue
      count += 1
      item.settle('deny', reason, `Pending approval denied (${reason})`)
    }
    return count
  }

  clear(): McpAuditSnapshot {
    this.entries.length = 0
    this.persistSafe()
    this.emitChange()
    return this.snapshot()
  }

  /** Create a new unique approval ID when gating a call. */
  createApprovalId(): string {
    return `apr-${Date.now()}-${randomBytes(4).toString('hex')}`
  }

  shouldRequireApproval(toolName: string, args: Record<string, unknown>): boolean {
    if (this.approvalMode !== 'mutating') return false
    return isHighImpactMutatingTool(toolName, args)
  }

  private emitChange(): void {
    this.onChange?.(this.snapshot())
  }

  private persistSafe(): void {
    if (!this.persistPath) return
    const target = this.persistPath
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.part`
    try {
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      // Never persist transient pending_approval entries as live gates on restart.
      const serialized = JSON.stringify(
        {
          schemaVersion: 1,
          savedAt: Date.now(),
          approvalMode: this.approvalMode,
          totalRecorded: this.totalRecorded,
          entries: this.entries.map((e) =>
            e.status === 'pending_approval' || e.status === 'running'
              ? { ...e, status: 'denied' as McpAuditStatus, resolvedBy: 'restart' }
              : e,
          ),
        },
        null,
        2,
      )
      writeFileSync(tmp, serialized, { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, target)
      try {
        chmodSync(target, 0o600)
      } catch {
        // Windows NTFS ignores POSIX chmod; directory ACLs isolate userData.
      }
    } catch {
      try {
        if (existsSync(tmp)) unlinkSync(tmp)
      } catch {
        // best-effort temp cleanup
      }
    }
  }

  private loadPersisted(): void {
    if (!this.persistPath || !existsSync(this.persistPath)) return
    try {
      const raw = JSON.parse(readFileSync(this.persistPath, 'utf8')) as {
        approvalMode?: unknown
        totalRecorded?: unknown
        entries?: unknown
      }
      if (raw.approvalMode === 'mutating' || raw.approvalMode === 'off') {
        this.approvalMode = raw.approvalMode
      }
      if (typeof raw.totalRecorded === 'number' && Number.isFinite(raw.totalRecorded)) {
        this.totalRecorded = Math.max(0, Math.floor(raw.totalRecorded))
      }
      if (Array.isArray(raw.entries)) {
        const sliced = raw.entries.slice(-this.maxEntries)
        for (const item of sliced) {
          if (!item || typeof item !== 'object') continue
          const e = item as Partial<McpAuditEntry>
          if (typeof e.id !== 'string' || typeof e.toolName !== 'string') continue
          const seq = typeof e.seq === 'number' && Number.isFinite(e.seq) ? e.seq : this.nextSeq
          if (seq >= this.nextSeq) this.nextSeq = seq + 1
          this.entries.push({
            id: e.id,
            seq,
            timestamp: typeof e.timestamp === 'number' ? e.timestamp : 0,
            clientHint: typeof e.clientHint === 'string' ? e.clientHint : 'unknown',
            toolName: e.toolName,
            redactedArgs: redactAuditValue(e.redactedArgs ?? {}),
            status:
              e.status === 'ok' ||
              e.status === 'error' ||
              e.status === 'denied' ||
              e.status === 'timeout'
                ? e.status
                : 'denied',
            ...(typeof e.durationMs === 'number' ? { durationMs: e.durationMs } : {}),
            ...(typeof e.summary === 'string' ? { summary: redactStringSecrets(e.summary) } : {}),
            ...(typeof e.error === 'string' ? { error: redactStringSecrets(e.error) } : {}),
            ...(typeof e.resolvedBy === 'string' ? { resolvedBy: e.resolvedBy } : {}),
          })
        }
      }
    } catch {
      // Corrupt persisted snapshots must never block MCP startup.
    }
  }
}
