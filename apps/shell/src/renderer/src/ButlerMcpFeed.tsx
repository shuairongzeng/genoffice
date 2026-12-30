import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  EMPTY_MCP_AUDIT_SNAPSHOT,
  normalizeMcpAuditSnapshot,
  type McpApprovalDecision,
  type McpAuditEntry,
  type McpAuditSnapshot,
} from '../../shared/mcp-audit-api'
import type { HomeApi } from '../../shared/home-api'
import { useI18n } from './locale'
import './butler-mcp-feed.css'

/**
 * Modular External Agent MCP Live Activity & Approval Feed panel.
 * Displays ring-buffered MCP tool invocations with secret-redacted arguments,
 * an optional fail-closed approval gate for high-impact mutating calls, and
 * Escape-to-deny keyboard handling that never wedges waiting callers.
 */

function getAiOfficeApi(): Partial<HomeApi> | undefined {
  if (typeof window === 'undefined') return undefined
  return window.aiOffice as Partial<HomeApi> | undefined
}

function formatArgsPreview(value: unknown): string {
  try {
    const text = JSON.stringify(value ?? {}, null, 2)
    return text.length > 600 ? `${text.slice(0, 600)}...` : text
  } catch {
    return '{}'
  }
}

export function ButlerMcpFeed(): React.JSX.Element {
  const { t } = useI18n()
  const [snapshot, setSnapshot] = useState<McpAuditSnapshot>(EMPTY_MCP_AUDIT_SNAPSHOT)
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [busyApprovalIds, setBusyApprovalIds] = useState<ReadonlySet<string>>(() => new Set())
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    const api = getAiOfficeApi()
    if (!api) return
    let active = true
    if (typeof api.getMcpAuditSnapshot === 'function') {
      void api
        .getMcpAuditSnapshot()
        .then((next) => {
          if (active) setSnapshot(normalizeMcpAuditSnapshot(next))
        })
        .catch(() => {
          // Keep empty snapshot if initial IPC fetch fails.
        })
    }
    const unsub =
      typeof api.onMcpAuditChanged === 'function'
        ? api.onMcpAuditChanged((next) => {
            if (active) setSnapshot(normalizeMcpAuditSnapshot(next))
          })
        : undefined
    return () => {
      active = false
      unsub?.()
    }
  }, [])

  const pendingApprovals = useMemo(
    () => snapshot.entries.filter((e) => e.status === 'pending_approval' && e.approvalId),
    [snapshot.entries],
  )

  const recentEntries = useMemo(
    () =>
      [...snapshot.entries]
        .filter((e) => e.status !== 'pending_approval')
        .reverse()
        .slice(0, 20),
    [snapshot.entries],
  )

  // Fail-closed Escape handling (capture phase): pressing Escape denies every pending approval immediately.
  useEffect(() => {
    if (pendingApprovals.length === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return
      const api = getAiOfficeApi()
      if (typeof api?.denyAllMcpApprovals === 'function') {
        void api.denyAllMcpApprovals('escape').catch(() => {
          // Main-process approval timeout guarantees fail-closed fallback.
        })
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [pendingApprovals.length])

  const handleToggleGate = useCallback(async () => {
    const api = getAiOfficeApi()
    if (typeof api?.setMcpApprovalMode !== 'function') return
    setActionError(null)
    try {
      const nextMode = snapshot.approvalMode === 'mutating' ? 'off' : 'mutating'
      const next = await api.setMcpApprovalMode(nextMode)
      setSnapshot(normalizeMcpAuditSnapshot(next))
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }, [snapshot.approvalMode])

  const handleClear = useCallback(async () => {
    const api = getAiOfficeApi()
    if (typeof api?.clearMcpAudit !== 'function') return
    setActionError(null)
    try {
      const next = await api.clearMcpAudit()
      setSnapshot(normalizeMcpAuditSnapshot(next))
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const handleResolve = useCallback(async (approvalId: string, decision: McpApprovalDecision) => {
    const api = getAiOfficeApi()
    if (typeof api?.resolveMcpApproval !== 'function') return
    setActionError(null)
    setBusyApprovalIds((prev) => new Set(prev).add(approvalId))
    try {
      await api.resolveMcpApproval(approvalId, decision)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyApprovalIds((prev) => {
        const next = new Set(prev)
        next.delete(approvalId)
        return next
      })
    }
  }, [])

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const renderStatusLabel = (entry: McpAuditEntry): string => {
    switch (entry.status) {
      case 'pending_approval':
        return t('butlerMcpStatusPending')
      case 'running':
        return t('butlerMcpStatusRunning')
      case 'ok':
        return t('butlerMcpStatusOk')
      case 'denied':
        return t('butlerMcpStatusDenied')
      case 'timeout':
        return t('butlerMcpStatusTimeout')
      default:
        return t('butlerMcpStatusError')
    }
  }

  return (
    <section
      className={`butler-cockpit-panel${pendingApprovals.length > 0 ? ' has-pending' : ''}`}
      data-testid="butler-mcp-feed-panel"
    >
      <div className="butler-cockpit-panel-head">
        <h2 className="butler-cockpit-panel-title">
          <span>{t('butlerMcpFeedTitle')}</span>
          {actionError && (
        <div className="butler-desk-error-banner" role="alert">
          <span>{actionError}</span>
        </div>
      )}

      {pendingApprovals.length > 0 && (
            <span className="butler-cockpit-count-badge">{pendingApprovals.length}</span>
          )}
        </h2>
        <div className="butler-mcp-feed-controls">
          <button
            type="button"
            className={`butler-mcp-gate-toggle${snapshot.approvalMode === 'mutating' ? ' is-active' : ''}`}
            data-testid="butler-mcp-gate-toggle"
            aria-pressed={snapshot.approvalMode === 'mutating'}
            onClick={() => void handleToggleGate()}
          >
            {snapshot.approvalMode === 'mutating'
              ? t('butlerMcpGateMutating')
              : t('butlerMcpGateOff')}
          </button>
          {snapshot.entries.length > 0 && (
            <button
              type="button"
              className="butler-mcp-clear-btn"
              data-testid="butler-mcp-clear-btn"
              onClick={() => void handleClear()}
            >
              {t('butlerMcpClear')}
            </button>
          )}
        </div>
      </div>

      {actionError && (
        <div className="butler-desk-error-banner" role="alert">
          <span>{actionError}</span>
        </div>
      )}

      {pendingApprovals.length > 0 && (
        <div className="butler-mcp-approval-list" data-testid="butler-mcp-approval-list">
          {pendingApprovals.map((entry) => {
            const approvalId = entry.approvalId!
            const busy = busyApprovalIds.has(approvalId)
            return (
              <div
                key={approvalId}
                className="butler-mcp-approval-card"
                data-testid={`butler-mcp-approval-${approvalId}`}
              >
                <div className="butler-mcp-approval-head">
                  <span>{entry.toolName}</span>
                  <span className="butler-mcp-approval-client">{entry.clientHint}</span>
                </div>
                <pre className="butler-mcp-args-pre">{formatArgsPreview(entry.redactedArgs)}</pre>
                <div className="butler-mcp-approval-actions">
                  <button
                    type="button"
                    className="butler-mcp-btn-approve"
                    data-testid="butler-mcp-approve-btn"
                    disabled={busy}
                    onClick={() => void handleResolve(approvalId, 'approve')}
                  >
                    {t('butlerMcpApprove')}
                  </button>
                  <button
                    type="button"
                    className="butler-mcp-btn-deny"
                    data-testid="butler-mcp-deny-btn"
                    disabled={busy}
                    onClick={() => void handleResolve(approvalId, 'deny')}
                  >
                    {t('butlerMcpDeny')}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {recentEntries.length === 0 ? (
        <p className="butler-cockpit-quiet">{t('butlerMcpFeedEmpty')}</p>
      ) : (
        <div className="butler-mcp-entry-list" data-testid="butler-mcp-entry-list">
          {recentEntries.map((entry) => {
            const expanded = expandedIds.has(entry.id)
            return (
              <div key={entry.id} className="butler-mcp-entry-row">
                <div className="butler-mcp-entry-head">
                  <span className="butler-mcp-entry-tool">{entry.toolName}</span>
                  <span className={`butler-mcp-status is-${entry.status}`}>
                    {renderStatusLabel(entry)}
                  </span>
                </div>
                <div className="butler-mcp-entry-meta">
                  <span>{entry.clientHint}</span>
                  {entry.durationMs !== undefined && <span>{entry.durationMs}ms</span>}
                </div>
                <button
                  type="button"
                  className="butler-mcp-expand-btn"
                  onClick={() => toggleExpand(entry.id)}
                >
                  {expanded ? t('butlerMcpHideArgs') : t('butlerMcpShowArgs')}
                </button>
                {expanded && (
                  <pre className="butler-mcp-args-pre">{formatArgsPreview(entry.redactedArgs)}</pre>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
