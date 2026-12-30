/**
 * Shared contracts for the External Agent MCP Live Audit & Approval Feed.
 * Both main-process IPC handlers and the modular ButlerMcpFeed renderer view
 * import these types and normalizers so neither side duplicates validation.
 */

export type McpAuditStatus =
  'pending_approval' | 'running' | 'ok' | 'error' | 'denied' | 'timeout'

export type McpApprovalMode = 'off' | 'mutating'

export type McpApprovalDecision = 'approve' | 'deny'

export interface McpAuditEntry {
  readonly id: string
  readonly seq: number
  readonly timestamp: number
  readonly clientHint: string
  readonly toolName: string
  readonly redactedArgs: unknown
  readonly status: McpAuditStatus
  readonly durationMs?: number
  readonly summary?: string
  readonly error?: string
  readonly approvalId?: string
  readonly approvalRequired?: boolean
  readonly approvalReason?: string
  readonly expiresAt?: number
  readonly resolvedBy?: string
}

export interface McpAuditSnapshot {
  readonly approvalMode: McpApprovalMode
  readonly approvalTimeoutMs: number
  readonly pendingCount: number
  readonly totalRecorded: number
  readonly entries: readonly McpAuditEntry[]
}

export interface McpApprovalResolveResult {
  readonly ok: boolean
  readonly approvalId: string
  readonly decision?: McpApprovalDecision
  readonly reason?: 'not_found' | 'already_resolved' | 'invalid_decision'
}

export const EMPTY_MCP_AUDIT_SNAPSHOT: McpAuditSnapshot = {
  approvalMode: 'off',
  approvalTimeoutMs: 60_000,
  pendingCount: 0,
  totalRecorded: 0,
  entries: [],
}

const VALID_STATUSES = new Set<McpAuditStatus>([
  'pending_approval',
  'running',
  'ok',
  'error',
  'denied',
  'timeout',
])

export function normalizeMcpApprovalMode(value: unknown): McpApprovalMode {
  return value === 'mutating' ? 'mutating' : 'off'
}

export function normalizeMcpAuditSnapshot(value: unknown): McpAuditSnapshot {
  if (!value || typeof value !== 'object') return EMPTY_MCP_AUDIT_SNAPSHOT
  const raw = value as Partial<McpAuditSnapshot>
  const entries: McpAuditEntry[] = []
  if (Array.isArray(raw.entries)) {
    for (const item of raw.entries) {
      if (!item || typeof item !== 'object') continue
      const e = item as Partial<McpAuditEntry>
      if (typeof e.id !== 'string' || typeof e.toolName !== 'string') continue
      const status: McpAuditStatus =
        typeof e.status === 'string' && VALID_STATUSES.has(e.status as McpAuditStatus)
          ? (e.status as McpAuditStatus)
          : 'error'
      entries.push({
        id: e.id,
        seq: typeof e.seq === 'number' && Number.isFinite(e.seq) ? e.seq : 0,
        timestamp:
          typeof e.timestamp === 'number' && Number.isFinite(e.timestamp) ? e.timestamp : 0,
        clientHint: typeof e.clientHint === 'string' ? e.clientHint : 'unknown',
        toolName: e.toolName,
        redactedArgs: e.redactedArgs ?? {},
        status,
        ...(typeof e.durationMs === 'number' && Number.isFinite(e.durationMs)
          ? { durationMs: e.durationMs }
          : {}),
        ...(typeof e.summary === 'string' ? { summary: e.summary } : {}),
        ...(typeof e.error === 'string' ? { error: e.error } : {}),
        ...(typeof e.approvalId === 'string' ? { approvalId: e.approvalId } : {}),
        ...(e.approvalRequired === true ? { approvalRequired: true } : {}),
        ...(typeof e.approvalReason === 'string' ? { approvalReason: e.approvalReason } : {}),
        ...(typeof e.expiresAt === 'number' && Number.isFinite(e.expiresAt)
          ? { expiresAt: e.expiresAt }
          : {}),
        ...(typeof e.resolvedBy === 'string' ? { resolvedBy: e.resolvedBy } : {}),
      })
    }
  }
  const pendingCount = entries.filter((e) => e.status === 'pending_approval').length
  return {
    approvalMode: normalizeMcpApprovalMode(raw.approvalMode),
    approvalTimeoutMs:
      typeof raw.approvalTimeoutMs === 'number' &&
      Number.isFinite(raw.approvalTimeoutMs) &&
      raw.approvalTimeoutMs > 0
        ? raw.approvalTimeoutMs
        : 60_000,
    pendingCount,
    totalRecorded:
      typeof raw.totalRecorded === 'number' && Number.isFinite(raw.totalRecorded)
        ? Math.max(raw.totalRecorded, entries.length)
        : entries.length,
    entries,
  }
}
