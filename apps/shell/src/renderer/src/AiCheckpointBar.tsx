import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AiCheckpointBridgeApi,
  AiCheckpointDiffResult,
  AiCheckpointEntry,
  AiCheckpointRollbackResult,
} from '../../shared/ai-checkpoint-api'
import { getAiCheckpointStrings } from './ai-checkpoint-strings'
import './ai-checkpoint.css'

export interface AiCheckpointBarProps {
  readonly lang?: string
  readonly tabId?: string
  readonly filePath?: string
  /** Optional controlled data for tests or standalone previews. */
  readonly initialEntries?: readonly AiCheckpointEntry[]
  readonly initialRecoveryNotice?: string
  readonly apiOverride?: AiCheckpointBridgeApi
  readonly onChanged?: () => void
}

interface ConflictPromptState {
  readonly checkpointId: string
  readonly reason: 'external_modification' | 'target_missing'
  readonly currentBytes?: number
}

function formatByteDelta(delta: number): string {
  const abs = Math.abs(delta)
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : ''
  if (abs >= 1024 * 1024) return `${sign}${(abs / (1024 * 1024)).toFixed(1)} MB`
  if (abs >= 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`
  return `${sign}${abs} B`
}

function getBridgeApi(override?: AiCheckpointBridgeApi): AiCheckpointBridgeApi | undefined {
  if (override) return override
  const win = typeof window !== 'undefined' ? (window as { aiOffice?: { aiCheckpoints?: AiCheckpointBridgeApi } }) : undefined
  return win?.aiOffice?.aiCheckpoints
}

/**
 * Compact AI Edit Safety Net bar showing unified checkpoints, change stats,
 * bounded inline unified diff previews, conflict-guarded rollback, and
 * Escape-key cancellation for in-flight actions.
 */
export function AiCheckpointBar({
  lang,
  tabId,
  filePath,
  initialEntries,
  initialRecoveryNotice,
  apiOverride,
  onChanged,
}: AiCheckpointBarProps): React.JSX.Element | null {
  const s = useMemo(() => getAiCheckpointStrings(lang), [lang])
  const api = getBridgeApi(apiOverride)

  const [entries, setEntries] = useState<readonly AiCheckpointEntry[]>(initialEntries ?? [])
  const [expanded, setExpanded] = useState<boolean>(true)
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(initialRecoveryNotice ?? null)
  const [statusNotice, setStatusNotice] = useState<{ kind: 'success' | 'danger'; text: string } | null>(null)
  const [openDiffId, setOpenDiffId] = useState<string | null>(null)
  const [diffById, setDiffById] = useState<Record<string, AiCheckpointDiffResult>>({})
  const [diffLoadingId, setDiffLoadingId] = useState<string | null>(null)
  const [busyRollbackId, setBusyRollbackId] = useState<string | null>(null)
  const [conflictPrompt, setConflictPrompt] = useState<ConflictPromptState | null>(null)
  const activeDiffOpIdRef = useRef<string | null>(null)
  const activeRollbackOpIdRef = useRef<string | null>(null)
  const rollbackInFlightRef = useRef<boolean>(false)
  const opSeqRef = useRef<number>(0)

  const nextOpId = useCallback((prefix: 'diff' | 'rb'): string => {
    opSeqRef.current += 1
    const id = `${prefix}-${Date.now()}-${opSeqRef.current}`
    if (prefix === 'diff') activeDiffOpIdRef.current = id
    else activeRollbackOpIdRef.current = id
    return id
  }, [])

  const refresh = useCallback(async () => {
    if (!api) return
    try {
      const res = await api.list({
        ...(tabId ? { tabId } : {}),
        ...(filePath ? { filePath } : {}),
      })
      if (res.ok) {
        setEntries(res.entries)
        if (res.recoveredFromCorruption && res.recoveryNotice) {
          setRecoveryNotice(res.recoveryNotice)
        }
      }
    } catch {
      // Fail quietly when backend is unavailable during boot.
    }
  }, [api, tabId, filePath])

  useEffect(() => {
    if (initialEntries) setEntries(initialEntries)
  }, [initialEntries])

  useEffect(() => {
    if (!api) return
    if (!initialEntries) {
      void refresh()
    }
    const off = api.onChanged(() => {
      void refresh()
      onChanged?.()
    })
    return () => {
      off?.()
    }
  }, [api, initialEntries, refresh, onChanged])

  const cancelActive = useCallback(() => {
    let cancelled = false
    const diffOp = activeDiffOpIdRef.current
    const rbOp = activeRollbackOpIdRef.current
    if (diffOp && api) {
      activeDiffOpIdRef.current = null
      setDiffLoadingId(null)
      void api.cancel(diffOp).catch(() => {})
      cancelled = true
    }
    if (rbOp && api) {
      activeRollbackOpIdRef.current = null
      rollbackInFlightRef.current = false
      setBusyRollbackId(null)
      void api.cancel(rbOp).catch(() => {})
      cancelled = true
    }
    return cancelled
  }, [api])

  // Escape cancels an in-flight diff/rollback or closes the active preview/prompt.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      if (busyRollbackId || diffLoadingId) {
        event.preventDefault()
        cancelActive()
        return
      }
      if (conflictPrompt) {
        event.preventDefault()
        setConflictPrompt(null)
        return
      }
      if (openDiffId) {
        event.preventDefault()
        setOpenDiffId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [busyRollbackId, diffLoadingId, conflictPrompt, openDiffId, cancelActive])

  const toggleDiff = useCallback(
    async (checkpointId: string) => {
      if (openDiffId === checkpointId) {
        setOpenDiffId(null)
        return
      }
      setOpenDiffId(checkpointId)
      if (!api || diffById[checkpointId]?.ok) return
      const opId = nextOpId('diff')
      setDiffLoadingId(checkpointId)
      setStatusNotice(null)
      try {
        const res = await api.diff(checkpointId, { opId })
        if (activeDiffOpIdRef.current !== opId || res.aborted) return
        setDiffById((prev) => ({ ...prev, [checkpointId]: res }))
      } catch (error) {
        if (activeDiffOpIdRef.current !== opId) return
        setStatusNotice({
          kind: 'danger',
          text: error instanceof Error ? error.message : s.fallbackError,
        })
      } finally {
        if (activeDiffOpIdRef.current === opId) {
          activeDiffOpIdRef.current = null
          setDiffLoadingId((cur) => (cur === checkpointId ? null : cur))
        }
      }
    },
    [api, openDiffId, diffById, nextOpId, s.fallbackError],
  )

  const executeRollback = useCallback(
    async (checkpointId: string, createSafetyBackup: boolean) => {
      if (!api || rollbackInFlightRef.current || busyRollbackId) return
      rollbackInFlightRef.current = true
      const opId = nextOpId('rb')
      setBusyRollbackId(checkpointId)
      setStatusNotice(null)
      try {
        const res: AiCheckpointRollbackResult = await api.rollback({
          checkpointId,
          createSafetyBackup,
          opId,
        })
        if (activeRollbackOpIdRef.current !== opId || res.aborted) {
          return
        }
        if (res.conflict && (res.reason === 'external_modification' || res.reason === 'target_missing')) {
          setConflictPrompt({
            checkpointId,
            reason: res.reason,
            currentBytes: res.currentBytes,
          })
          return
        }
        if (!res.ok) {
          setStatusNotice({ kind: 'danger', text: res.error ?? s.fallbackError })
          return
        }
        setConflictPrompt(null)
        if (res.checkpoint) {
          setEntries((prev) =>
            prev.map((item) => (item.id === res.checkpoint!.id ? res.checkpoint! : item)),
          )
        }
        if (res.safetyBackupPath) {
          setStatusNotice({ kind: 'success', text: `${s.backupSaved} (${res.safetyBackupPath})` })
        }
        await refresh()
        onChanged?.()
      } catch (error) {
        if (activeRollbackOpIdRef.current !== opId) return
        setStatusNotice({
          kind: 'danger',
          text: error instanceof Error ? error.message : s.fallbackError,
        })
      } finally {
        if (activeRollbackOpIdRef.current === opId) {
          activeRollbackOpIdRef.current = null
          rollbackInFlightRef.current = false
          setBusyRollbackId((cur) => (cur === checkpointId ? null : cur))
        }
      }
    },
    [api, busyRollbackId, nextOpId, refresh, onChanged, s.backupSaved, s.fallbackError],
  )

  const totals = useMemo(() => {
    let added = 0
    let removed = 0
    for (const e of entries) {
      if (e.stats) {
        added += e.stats.linesAdded
        removed += e.stats.linesRemoved
      }
    }
    return { added, removed }
  }, [entries])

  if (entries.length === 0 && !recoveryNotice) return null

  return (
    <section
      className="ai-cp-bar"
      aria-label={s.regionLabel}
      data-testid="ai-checkpoint-bar"
    >
      {recoveryNotice && (
        <div className="ai-cp-notice is-danger" role="alert" data-testid="ai-checkpoint-recovery">
          <span>{s.recoveryBanner}</span>
          <button type="button" className="ai-cp-btn" onClick={() => setRecoveryNotice(null)}>
            {s.dismissBtn}
          </button>
        </div>
      )}

      {statusNotice && (
        <div
          className={`ai-cp-notice ${statusNotice.kind === 'danger' ? 'is-danger' : 'is-success'}`}
          role="status"
          aria-live="polite"
          data-testid="ai-checkpoint-status"
        >
          <span>{statusNotice.text}</span>
          <button type="button" className="ai-cp-btn" onClick={() => setStatusNotice(null)}>
            {s.dismissBtn}
          </button>
        </div>
      )}

      {entries.length > 0 && (
        <div className="ai-cp-header">
          <div className="ai-cp-summary-group">
            <button
              type="button"
              className="ai-cp-title-btn"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
              data-testid="ai-checkpoint-toggle"
            >
              <span>{expanded ? '▾' : '▸'}</span>
              <span>{s.barTitle(entries.length)}</span>
            </button>
            {(totals.added > 0 || totals.removed > 0) && (
              <span className="ai-cp-stats-chip">
                <span className="ai-cp-stat-add">+{totals.added}</span>
                <span className="ai-cp-stat-del">-{totals.removed}</span>
              </span>
            )}
          </div>
          {(busyRollbackId || diffLoadingId) && (
            <button type="button" className="ai-cp-btn" onClick={cancelActive}>
              {s.cancelBtn} ({s.escapeHint})
            </button>
          )}
        </div>
      )}

      {expanded && entries.length > 0 && (
        <div className="ai-cp-list" role="list">
          {entries.map((entry) => {
            const isDiffOpen = openDiffId === entry.id
            const isBusy = busyRollbackId === entry.id
            const isRestored = entry.status === 'rolled_back'
            const isConflictHere = conflictPrompt?.checkpointId === entry.id
            const diffResult = diffById[entry.id]

            return (
              <div
                key={entry.id}
                className="ai-cp-item"
                role="listitem"
                data-testid={`ai-checkpoint-item-${entry.id}`}
              >
                <div className="ai-cp-item-row">
                  <div className="ai-cp-item-meta">
                    <div className="ai-cp-file-line">
                      <span className="ai-cp-file-name" title={entry.filePath}>
                        {entry.fileName}
                      </span>
                      {entry.isBinary && <span className="ai-cp-badge">{s.binaryBadge}</span>}
                      {isRestored && (
                        <span className="ai-cp-badge is-restored" data-testid={`ai-cp-restored-${entry.id}`}>
                          {s.restoredBadge}
                        </span>
                      )}
                      {isConflictHere && (
                        <span className="ai-cp-badge is-conflict">{s.conflictBadge}</span>
                      )}
                      {!isRestored && entry.status === 'pending' && (
                        <span className="ai-cp-badge">{s.pendingBadge}</span>
                      )}
                    </div>
                    <div className="ai-cp-sub">
                      {entry.stats && !entry.isBinary && (
                        <>
                          <span className="ai-cp-stat-add">+{entry.stats.linesAdded}</span>
                          <span className="ai-cp-stat-del">-{entry.stats.linesRemoved}</span>
                          {entry.stats.sectionsChanged > 0 && (
                            <span>{s.sectionsLabel(entry.stats.sectionsChanged)}</span>
                          )}
                        </>
                      )}
                      {entry.stats && <span>{formatByteDelta(entry.stats.bytesDelta)}</span>}
                      {entry.summary && <span title={entry.summary}>{entry.summary}</span>}
                    </div>
                  </div>
                  <div className="ai-cp-actions">
                    <button
                      type="button"
                      className="ai-cp-btn"
                      aria-expanded={isDiffOpen}
                      disabled={diffLoadingId === entry.id}
                      onClick={() => void toggleDiff(entry.id)}
                      data-testid={`ai-cp-diff-btn-${entry.id}`}
                    >
                      {isDiffOpen ? s.hideDiffBtn : s.diffBtn}
                    </button>
                    <button
                      type="button"
                      className="ai-cp-btn is-danger"
                      disabled={isBusy || Boolean(busyRollbackId)}
                      onClick={() => void executeRollback(entry.id, false)}
                      data-testid={`ai-cp-rollback-btn-${entry.id}`}
                    >
                      {isBusy ? s.rollingBack : s.rollbackBtn}
                    </button>
                  </div>
                </div>

                {isConflictHere && conflictPrompt && (
                  <div
                    className="ai-cp-conflict-card"
                    role="alertdialog"
                    aria-label={s.conflictTitle}
                    data-testid={`ai-cp-conflict-${entry.id}`}
                  >
                    <div className="ai-cp-conflict-title">{s.conflictTitle}</div>
                    <div>
                      {conflictPrompt.reason === 'target_missing'
                        ? s.targetMissingDesc
                        : s.conflictDesc}
                    </div>
                    <div className="ai-cp-conflict-actions">
                      <button
                        type="button"
                        className="ai-cp-btn is-danger"
                        disabled={isBusy}
                        onClick={() => void executeRollback(entry.id, true)}
                        data-testid={`ai-cp-backup-rollback-${entry.id}`}
                      >
                        {s.backupAndRollbackBtn}
                      </button>
                      <button
                        type="button"
                        className="ai-cp-btn"
                        onClick={() => setConflictPrompt(null)}
                        data-testid={`ai-cp-conflict-cancel-${entry.id}`}
                      >
                        {s.cancelBtn}
                      </button>
                    </div>
                  </div>
                )}

                {isDiffOpen && (
                  <div className="ai-cp-diff-panel" data-testid={`ai-cp-diff-panel-${entry.id}`}>
                    <div className="ai-cp-diff-header">
                      <span>
                        {diffResult?.externalChangeDetected
                          ? s.externalChangeNotice
                          : diffResult?.stats.truncated
                            ? s.truncatedNotice
                            : entry.fileName}
                      </span>
                      <button
                        type="button"
                        className="ai-cp-btn"
                        aria-label={s.diffCloseLabel}
                        onClick={() => setOpenDiffId(null)}
                      >
                        ×
                      </button>
                    </div>
                    {diffLoadingId === entry.id ? (
                      <div className="ai-cp-diff-empty">{s.diffLoading}</div>
                    ) : !diffResult ? (
                      <div className="ai-cp-diff-empty">{s.noChanges}</div>
                    ) : !diffResult.ok ? (
                      <div className="ai-cp-diff-empty">{diffResult.error ?? s.fallbackError}</div>
                    ) : diffResult.stats.isBinary || diffResult.hunks.length === 0 ? (
                      <div className="ai-cp-diff-empty">
                        {diffResult.unifiedText || s.noChanges}
                      </div>
                    ) : (
                      <div className="ai-cp-diff-scroll">
                        <div className="ai-cp-diff-inner">
                          {diffResult.hunks.map((hunk, hIdx) => (
                            <div key={`${hunk.header}-${hIdx}`}>
                              <div className="ai-cp-diff-line is-hunk">{hunk.header}</div>
                              {hunk.lines.map((line, lIdx) => (
                                <div
                                  key={`${hIdx}-${lIdx}`}
                                  className={`ai-cp-diff-line is-${line.kind}`}
                                >
                                  <span className="ai-cp-line-no">
                                    {line.oldLine ?? ''}
                                  </span>
                                  <span className="ai-cp-line-no">
                                    {line.newLine ?? ''}
                                  </span>
                                  <span className="ai-cp-diff-sign">
                                    {line.kind === 'add' ? '+' : line.kind === 'delete' ? '-' : ' '}
                                  </span>
                                  <span>{line.text}</span>
                                </div>
                              ))}
                            </div>
                          ))}
                          {diffResult.stats.truncated && (
                            <div className="ai-cp-diff-empty">{s.truncatedNotice}</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
