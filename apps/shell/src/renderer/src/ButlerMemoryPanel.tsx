/**
 * Modular AI Butler 2.0 drawer hosting:
 *  1. Visual Long-Term Memory Manager (search/filter/pin/edit/delete/export/import)
 *  2. Autopilot / Daily Briefing Scheduler (schedule/Run Now/Cancel/Escape/history)
 *  3. Active Document Context Bridge (opt-in toggle, excerpt limit, redacted preview)
 *
 * All user-supplied text (including potential XSS payloads in memories or
 * document excerpts) is rendered exclusively through standard React text nodes.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import type { ButlerBriefingItem, ButlerBriefingRef } from '../../shared/butler-api'
import type { ButlerMemoryEntry, ButlerMemoryKind } from '../../shared/butler-orchestrator-api'
import {
  BUTLER_ACTIVE_CONTEXT_MAX_EXCERPT_CHARS,
  BUTLER_ACTIVE_CONTEXT_MIN_EXCERPT_CHARS,
  BUTLER_AUTOPILOT_ALLOWED_INTERVALS,
  BUTLER_MEMORY_MAX_IMPORT_BYTES,
  BUTLER_MEMORY_MAX_QUERY_LEN,
  DEFAULT_BUTLER_ACTIVE_CONTEXT_CONFIG,
  DEFAULT_BUTLER_AUTOPILOT_CONFIG,
  EMPTY_BUTLER_MEMORY_STATS,
  isValidMorningTime,
  type ButlerActiveContextState,
  type ButlerAutopilotRunRecord,
  type ButlerAutopilotState,
  type ButlerMemoryStats,
} from '../../shared/butler-v2-api'
import type { HomeApi } from '../../shared/home-api'
import { getButlerV2Strings } from './butler-v2-strings'
import { useI18n } from './locale'
import './butler-v2-panel.css'

export type ButlerV2Tab = 'memory' | 'autopilot' | 'context'

export interface ButlerV2DrawerProps {
  readonly open: boolean
  readonly initialTab?: ButlerV2Tab
  readonly onClose: () => void
  readonly onMemoryCountChanged?: (count: number) => void
  readonly onContextEnabledChanged?: (enabled: boolean) => void
  readonly onOpenFile?: (filePath: string) => void
}

function getApi(): Partial<HomeApi> | undefined {
  if (typeof window === 'undefined') return undefined
  return window.aiOffice as Partial<HomeApi> | undefined
}

function formatError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) return err.message
  if (typeof err === 'string' && err.trim().length > 0) return err
  return fallback
}

function formatTime(ts: number | null): string {
  if (ts === null || !Number.isFinite(ts)) return '—'
  try {
    return new Date(ts).toLocaleString([], {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return '—'
  }
}

export function ButlerMemoryPanel({
  onMemoryCountChanged,
}: {
  readonly onMemoryCountChanged?: (count: number) => void
}): React.JSX.Element {
  const { lang } = useI18n()
  const s = getButlerV2Strings(lang)

  const [memories, setMemories] = useState<readonly ButlerMemoryEntry[]>([])
  const [stats, setStats] = useState<ButlerMemoryStats>(EMPTY_BUTLER_MEMORY_STATS)
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<ButlerMemoryKind | 'all' | 'pinned'>('all')
  const [loading, setLoading] = useState(false)
  const [queryTruncated, setQueryTruncated] = useState(false)
  const [notice, setNotice] = useState<{ readonly kind: 'ok' | 'error' | 'warn'; readonly text: string } | null>(null)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editSummary, setEditSummary] = useState('')
  const [editKind, setEditKind] = useState<ButlerMemoryKind>('fact')
  const [editKeywords, setEditKeywords] = useState('')
  const [savingId, setSavingId] = useState<string | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)

  const [importOpen, setImportOpen] = useState(false)
  const [importJson, setImportJson] = useState('')
  const [importOverwrite, setImportOverwrite] = useState(false)
  const [importing, setImporting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const listRequestSeqRef = useRef(0)

  const loadList = useCallback(
    async (opts?: { readonly q?: string; readonly filter?: ButlerMemoryKind | 'all' | 'pinned' }) => {
      const api = getApi()
      if (typeof api?.butlerMemoryList !== 'function') {
        setNotice({ kind: 'warn', text: s.memoryApiUnavailable })
        return
      }
      const seq = (listRequestSeqRef.current += 1)
      const activeQuery = (opts?.q ?? query).slice(0, BUTLER_MEMORY_MAX_QUERY_LEN + 20)
      const activeFilter = opts?.filter ?? kindFilter
      setLoading(true)
      try {
        const res = await api.butlerMemoryList({
          ...(activeQuery.trim() ? { query: activeQuery } : {}),
          ...(activeFilter === 'pinned'
            ? { pinnedOnly: true }
            : activeFilter !== 'all'
              ? { kind: activeFilter }
              : {}),
        })
        // Ignore stale out-of-order responses from earlier search queries.
        if (seq !== listRequestSeqRef.current) return
        if (!res.ok) {
          setNotice({ kind: 'error', text: res.error || s.fallbackLoadError })
          return
        }
        setMemories(res.memories)
        setStats(res.stats)
        setQueryTruncated(res.queryTruncated === true)
        onMemoryCountChanged?.(res.stats.total)
      } catch (err) {
        if (seq !== listRequestSeqRef.current) return
        setNotice({ kind: 'error', text: formatError(err, s.fallbackLoadError) })
      } finally {
        if (seq === listRequestSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [kindFilter, onMemoryCountChanged, query, s.fallbackLoadError, s.memoryApiUnavailable],
  )

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadList()
    }, 120)
    return () => window.clearTimeout(timer)
  }, [loadList])

  const startEdit = (entry: ButlerMemoryEntry): void => {
    setEditingId(entry.id)
    setEditTitle(entry.title)
    setEditSummary(entry.summary)
    setEditKind(entry.kind)
    setEditKeywords(entry.keywords.join(', '))
    setConfirmDeleteId(null)
    setNotice(null)
  }

  const handleTogglePin = async (entry: ButlerMemoryEntry): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerMemoryUpdate !== 'function') return
    setSavingId(entry.id)
    try {
      const res = await api.butlerMemoryUpdate({ id: entry.id, pinned: !entry.pinned })
      if (!res.ok) {
        setNotice({ kind: 'error', text: res.error || s.fallbackPinError })
        return
      }
      await loadList()
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.fallbackPinError) })
    } finally {
      setSavingId(null)
    }
  }

  const handleSaveEdit = async (): Promise<void> => {
    if (!editingId) return
    const api = getApi()
    if (typeof api?.butlerMemoryUpdate !== 'function') return
    if (!editTitle.trim() || !editSummary.trim()) {
      setNotice({ kind: 'error', text: s.memoryEmptyError })
      return
    }
    setSavingId(editingId)
    try {
      const keywords = editKeywords
        .split(/[,，]+/)
        .map((k) => k.trim())
        .filter(Boolean)
      const res = await api.butlerMemoryUpdate({
        id: editingId,
        title: editTitle.trim(),
        summary: editSummary.trim(),
        kind: editKind,
        keywords,
      })
      if (!res.ok) {
        setNotice({ kind: 'error', text: res.error || s.fallbackSaveError })
        return
      }
      setEditingId(null)
      setNotice({ kind: 'ok', text: s.memorySaved })
      await loadList()
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.fallbackSaveError) })
    } finally {
      setSavingId(null)
    }
  }

  const handleDelete = async (id: string): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerMemoryDelete !== 'function') return
    setSavingId(id)
    try {
      const res = await api.butlerMemoryDelete(id)
      if (!res.ok) {
        setNotice({ kind: 'error', text: res.error || s.fallbackDeleteError })
        return
      }
      setConfirmDeleteId(null)
      if (editingId === id) setEditingId(null)
      setNotice({ kind: 'ok', text: s.memoryDeleted })
      await loadList()
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.fallbackDeleteError) })
    } finally {
      setSavingId(null)
    }
  }

  const handleExport = async (): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerMemoryExport !== 'function') return
    try {
      const res = await api.butlerMemoryExport()
      if (!res.ok || !res.json) {
        setNotice({ kind: 'error', text: res.error || s.fallbackExportError })
        return
      }
      const blob = new Blob([res.json], { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `butler-memories-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      URL.revokeObjectURL(url)
      setNotice({ kind: 'ok', text: s.exportDone(res.count, res.byteLength) })
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.fallbackExportError) })
    }
  }

  const handleImportSubmit = async (): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerMemoryImport !== 'function' || importing) return
    setImporting(true)
    setNotice(null)
    try {
      const res = await api.butlerMemoryImport({
        json: importJson,
        overwrite: importOverwrite,
      })
      if (!res.ok) {
        setNotice({ kind: 'error', text: res.error || s.fallbackImportError })
        return
      }
      setImportOpen(false)
      setImportJson('')
      setNotice({
        kind: res.rejected > 0 ? 'warn' : 'ok',
        text: s.importDone(res),
      })
      await loadList()
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.fallbackImportError) })
    } finally {
      setImporting(false)
    }
  }

  const handleImportFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    if (file.size > BUTLER_MEMORY_MAX_IMPORT_BYTES) {
      setNotice({ kind: 'error', text: s.memoryFileTooLarge })
      return
    }
    try {
      const text = await file.text()
      setImportJson(text)
      setImportOpen(true)
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.fallbackReadFileError) })
    }
  }

  return (
    <div data-testid="butler-memory-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="bv2-toolbar">
        <input
          type="search"
          className="bv2-search"
          data-testid="bv2-memory-search"
          value={query}
          placeholder={s.searchPlaceholder}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="bv2-btn"
          data-testid="bv2-memory-export-btn"
          onClick={() => void handleExport()}
        >
          {s.exportJson}
        </button>
        <button
          type="button"
          className="bv2-btn is-primary"
          data-testid="bv2-memory-import-toggle"
          onClick={() => setImportOpen((prev) => !prev)}
        >
          {s.importJson}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleImportFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>

      <div className="bv2-pills" role="tablist" aria-label="Memory filters">
        {(
          [
            ['all', `${s.filterAll} (${stats.total})`],
            ['pinned', `${s.filterPinned} (${stats.pinned})`],
            ['mission', `${s.filterMission} (${stats.mission})`],
            ['conversation', `${s.filterChat} (${stats.conversation})`],
            ['fact', `${s.filterFact} (${stats.fact})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            className={`bv2-pill${kindFilter === key ? ' is-active' : ''}`}
            data-testid={`bv2-memory-filter-${key}`}
            onClick={() => setKindFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {queryTruncated && (
        <div className="bv2-notice is-warn">{s.queryTruncated}</div>
      )}

      {notice && (
        <div
          className={`bv2-notice is-${notice.kind}`}
          data-testid="bv2-memory-notice"
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.text}
        </div>
      )}

      {importOpen && (
        <div className="bv2-card" data-testid="bv2-memory-import-box">
          <div className="bv2-row">
            <strong>{s.importTitle}</strong>
            <button
              type="button"
              className="bv2-btn is-compact"
              onClick={() => fileInputRef.current?.click()}
            >
              {s.chooseFile}
            </button>
          </div>
          <textarea
            className="bv2-textarea"
            data-testid="bv2-memory-import-textarea"
            rows={5}
            value={importJson}
            placeholder='{"version": 1, "memories": [...]}'
            onChange={(e) => setImportJson(e.target.value)}
          />
          <label className="bv2-row" style={{ fontSize: 12 }}>
            <span>{s.importOverwrite}</span>
            <input
              type="checkbox"
              checked={importOverwrite}
              onChange={(e) => setImportOverwrite(e.target.checked)}
            />
          </label>
          <div className="bv2-actions">
            <button
              type="button"
              className="bv2-btn is-primary"
              data-testid="bv2-memory-import-submit"
              disabled={importing || importJson.trim().length === 0}
              onClick={() => void handleImportSubmit()}
            >
              {importing ? s.importing : s.validateAndImport}
            </button>
            <button
              type="button"
              className="bv2-btn"
              onClick={() => setImportOpen(false)}
            >
              {s.cancel}
            </button>
          </div>
        </div>
      )}

      {loading && memories.length === 0 ? (
        <p className="bv2-empty">{s.loadingMemories}</p>
      ) : memories.length === 0 ? (
        <p className="bv2-empty" data-testid="bv2-memory-empty">
          {s.noMemories}
        </p>
      ) : (
        memories.map((entry) => {
          const isEditing = editingId === entry.id
          const isBusy = savingId === entry.id
          return (
            <article
              key={entry.id}
              className={`bv2-card${entry.pinned ? ' is-pinned' : ''}`}
              data-testid={`bv2-memory-item-${entry.id}`}
            >
              {isEditing ? (
                <>
                  <label className="bv2-field">
                    <span>{s.labelTitle}</span>
                    <input
                      className="bv2-input"
                      data-testid="bv2-memory-edit-title"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                  </label>
                  <label className="bv2-field">
                    <span>{s.labelSummary}</span>
                    <textarea
                      className="bv2-textarea"
                      data-testid="bv2-memory-edit-summary"
                      value={editSummary}
                      onChange={(e) => setEditSummary(e.target.value)}
                    />
                  </label>
                  <div className="bv2-toolbar">
                    <select
                      className="bv2-select"
                      style={{ maxWidth: 140 }}
                      value={editKind}
                      onChange={(e) => setEditKind(e.target.value as ButlerMemoryKind)}
                    >
                      <option value="fact">{s.kindLabel('fact')}</option>
                      <option value="mission">{s.kindLabel('mission')}</option>
                      <option value="conversation">{s.kindLabel('conversation')}</option>
                    </select>
                    <input
                      className="bv2-input"
                      style={{ flex: 1 }}
                      placeholder={s.keywordsPlaceholder}
                      value={editKeywords}
                      onChange={(e) => setEditKeywords(e.target.value)}
                    />
                  </div>
                  <div className="bv2-actions">
                    <button
                      type="button"
                      className="bv2-btn is-primary is-compact"
                      data-testid="bv2-memory-edit-save"
                      disabled={isBusy}
                      onClick={() => void handleSaveEdit()}
                    >
                      {s.save}
                    </button>
                    <button
                      type="button"
                      className="bv2-btn is-compact"
                      onClick={() => setEditingId(null)}
                    >
                      {s.cancel}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="bv2-card-head">
                    <h3 className="bv2-card-title">{entry.title}</h3>
                    <span className="bv2-badge">{s.kindLabel(entry.kind)}</span>
                  </div>
                  <p className="bv2-card-summary">{entry.summary}</p>
                  <div className="bv2-card-meta">
                    {entry.pinned && <span className="bv2-badge is-accent">{s.pinnedBadge}</span>}
                    <span>{formatTime(entry.updatedAt)}</span>
                    {entry.keywords.slice(0, 4).map((kw) => (
                      <span key={kw} className="bv2-badge">
                        {kw}
                      </span>
                    ))}
                  </div>
                  <div className="bv2-actions">
                    <button
                      type="button"
                      className={`bv2-btn is-compact${entry.pinned ? ' is-primary' : ''}`}
                      data-testid={`bv2-memory-pin-${entry.id}`}
                      disabled={isBusy}
                      onClick={() => void handleTogglePin(entry)}
                    >
                      {entry.pinned ? s.unpin : s.pin}
                    </button>
                    <button
                      type="button"
                      className="bv2-btn is-compact"
                      data-testid={`bv2-memory-edit-${entry.id}`}
                      disabled={isBusy}
                      onClick={() => startEdit(entry)}
                    >
                      {s.edit}
                    </button>
                    {confirmDeleteId === entry.id ? (
                      <>
                        <button
                          type="button"
                          className="bv2-btn is-compact is-danger"
                          data-testid={`bv2-memory-delete-confirm-${entry.id}`}
                          disabled={isBusy}
                          onClick={() => void handleDelete(entry.id)}
                        >
                          {s.confirmDelete}
                        </button>
                        <button
                          type="button"
                          className="bv2-btn is-compact"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          {s.cancel}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="bv2-btn is-compact is-danger"
                        data-testid={`bv2-memory-delete-${entry.id}`}
                        disabled={isBusy}
                        onClick={() => setConfirmDeleteId(entry.id)}
                      >
                        {s.del}
                      </button>
                    )}
                  </div>
                </>
              )}
            </article>
          )
        })
      )}
    </div>
  )
}

export function ButlerAutopilotPanel({
  onOpenFile,
}: {
  readonly onOpenFile?: (filePath: string) => void
}): React.JSX.Element {
  const { lang } = useI18n()
  const s = getButlerV2Strings(lang)

  const [state, setState] = useState<ButlerAutopilotState>({
    config: DEFAULT_BUTLER_AUTOPILOT_CONFIG,
    running: false,
    activeRunId: null,
    nextMorningAt: null,
    nextPeriodicAt: null,
    history: [],
  })
  const [morningDraft, setMorningDraft] = useState(DEFAULT_BUTLER_AUTOPILOT_CONFIG.morningTime)
  const [notice, setNotice] = useState<{ readonly kind: 'ok' | 'error' | 'warn'; readonly text: string } | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  useEffect(() => {
    const api = getApi()
    let active = true
    if (typeof api?.butlerAutopilotState === 'function') {
      void api
        .butlerAutopilotState()
        .then((loaded) => {
          if (!active) return
          setState(loaded)
          setMorningDraft(loaded.config.morningTime)
        })
        .catch((err: unknown) => {
          if (active) setNotice({ kind: 'error', text: formatError(err, s.runFailed) })
        })
    }
    const off =
      typeof api?.onButlerAutopilotUpdated === 'function'
        ? api.onButlerAutopilotUpdated((next) => {
            setState(next)
            setMorningDraft(next.config.morningTime)
          })
        : undefined
    return () => {
      active = false
      off?.()
    }
  }, [s.runFailed])

  const savePatch = async (patch: Record<string, unknown>): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerAutopilotSave !== 'function') return
    try {
      const next = await api.butlerAutopilotSave(patch)
      setState(next)
      setMorningDraft(next.config.morningTime)
      setNotice({ kind: 'ok', text: s.scheduleSaved })
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, 'Failed to save schedule.') })
    }
  }

  const handleRunNow = async (): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerAutopilotRunNow !== 'function' || submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setNotice(null)
    try {
      const res = await api.butlerAutopilotRunNow()
      setState(res.state)
      if (res.deduped) {
        setNotice({ kind: 'warn', text: s.runAlreadyInProgress })
      } else if (res.cancelled) {
        setNotice({ kind: 'warn', text: s.runCancelled })
      } else if (res.ok) {
        const displaySummary =
          res.record && res.record.summaryText.startsWith('Briefing ready:')
            ? s.formatDefaultBriefing(res.record)
            : res.record?.summaryText || s.runCompleted
        setNotice({ kind: 'ok', text: displaySummary })
      } else {
        setNotice({ kind: 'error', text: res.error || s.runFailed })
      }
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.runFailed) })
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const handleCancel = useCallback(async (): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerAutopilotCancel !== 'function') return
    try {
      const res = await api.butlerAutopilotCancel()
      setState(res.state)
      if (res.cancelled) {
        setNotice({ kind: 'warn', text: s.runCancelling })
      }
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.runFailed) })
    }
  }, [s.runCancelling, s.runFailed])

  useEffect(() => {
    if (!state.running && !submitting) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        void handleCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [handleCancel, state.running, submitting])

  const renderRecordRefs = (record: ButlerAutopilotRunRecord): React.JSX.Element | null => {
    const items: readonly ButlerBriefingItem[] = Array.isArray(record.briefing?.items)
      ? record.briefing.items
      : []
    if (items.length === 0) return null
    return (
      <div className="bv2-card-meta">
        {items.map((item, itemIdx) => {
          if (!item || !Array.isArray(item.refs)) return null
          return item.refs.map((ref: ButlerBriefingRef, refIdx: number) => {
            if (!ref || typeof ref.label !== 'string') return null
            const key = `${item.kind}-${itemIdx}-${refIdx}-${ref.type === 'file' ? ref.path : ref.label}`
            return ref.type === 'file' && typeof ref.path === 'string' && onOpenFile ? (
              <button
                key={key}
                type="button"
                className="bv2-btn is-compact"
                onClick={() => onOpenFile(ref.path)}
              >
                {ref.label}
              </button>
            ) : (
              <span key={key} className="bv2-badge">
                {ref.label}
              </span>
            )
          })
        })}
      </div>
    )
  }

  return (
    <div data-testid="butler-autopilot-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="bv2-card">
        <div className="bv2-row">
          <strong>{s.autopilotEnable}</strong>
          <input
            type="checkbox"
            data-testid="bv2-autopilot-enabled"
            checked={state.config.enabled}
            onChange={(e) => void savePatch({ enabled: e.target.checked })}
          />
        </div>
        <div className="bv2-toolbar">
          <label className="bv2-field" style={{ width: 130 }}>
            <span>{s.morningBriefing}</span>
            <input
              type="time"
              className="bv2-input"
              data-testid="bv2-autopilot-morning-time"
              value={morningDraft}
              onChange={(e) => {
                const v = e.target.value
                setMorningDraft(v)
                if (isValidMorningTime(v)) {
                  void savePatch({ morningTime: v })
                }
              }}
            />
          </label>
          <label className="bv2-field" style={{ flex: 1 }}>
            <span>{s.periodicSummary}</span>
            <select
              className="bv2-select"
              data-testid="bv2-autopilot-interval"
              value={state.config.periodicIntervalMinutes}
              onChange={(e) =>
                void savePatch({ periodicIntervalMinutes: Number(e.target.value) })
              }
            >
              {BUTLER_AUTOPILOT_ALLOWED_INTERVALS.map((min) => (
                <option key={min} value={min}>
                  {min === 0 ? s.disabled : s.everyMin(min)}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="bv2-row">
          <span>{s.includeTodos}</span>
          <input
            type="checkbox"
            checked={state.config.includeTodos}
            onChange={(e) => void savePatch({ includeTodos: e.target.checked })}
          />
        </label>
        <label className="bv2-row">
          <span>{s.includeRecentDocs}</span>
          <input
            type="checkbox"
            checked={state.config.includeRecentDocs}
            onChange={(e) => void savePatch({ includeRecentDocs: e.target.checked })}
          />
        </label>
        <label className="bv2-row">
          <span>{s.includeMemoryStats}</span>
          <input
            type="checkbox"
            checked={state.config.includeMemoryStats}
            onChange={(e) => void savePatch({ includeMemoryStats: e.target.checked })}
          />
        </label>

        <div className="bv2-card-meta">
          <span>
            {s.nextMorning}: {formatTime(state.nextMorningAt)}
          </span>
          <span>
            {s.nextPeriodic}: {formatTime(state.nextPeriodicAt)}
          </span>
        </div>

        <div className="bv2-actions">
          <button
            type="button"
            className="bv2-btn is-primary"
            data-testid="bv2-autopilot-run-now"
            disabled={state.running || submitting}
            onClick={() => void handleRunNow()}
          >
            {state.running || submitting ? s.running : s.runNow}
          </button>
          {(state.running || submitting) && (
            <button
              type="button"
              className="bv2-btn is-danger"
              data-testid="bv2-autopilot-cancel"
              onClick={() => void handleCancel()}
            >
              {s.cancelEsc}
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`bv2-notice is-${notice.kind}`}
          data-testid="bv2-autopilot-notice"
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.text}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <strong style={{ fontSize: 12.5 }}>{s.recentRuns}</strong>
        {state.history.length === 0 ? (
          <p className="bv2-empty" data-testid="bv2-autopilot-empty">
            {s.noRunsYet}
          </p>
        ) : (
          state.history.map((record) => {
            const displaySummary =
              record.status === 'done' && record.summaryText.startsWith('Briefing ready:')
                ? s.formatDefaultBriefing(record)
                : record.summaryText
            return (
              <article key={record.id} className="bv2-card" data-testid={`bv2-autopilot-run-${record.id}`}>
                <div className="bv2-card-head">
                  <span className="bv2-card-title">{displaySummary}</span>
                  <span
                    className={`bv2-badge ${
                      record.status === 'done'
                        ? 'is-ok'
                        : record.status === 'error'
                          ? 'is-danger'
                          : 'is-warn'
                    }`}
                  >
                    {s.statusLabel(record.status)}
                  </span>
                </div>
                <div className="bv2-card-meta">
                  <span>{s.triggerLabel(record.trigger)}</span>
                  <span>{formatTime(record.startedAt)}</span>
                  <span>
                    {s.todosLabel}: {record.openTodoCount}/{record.todoCount}
                  </span>
                  <span>
                    {s.docsLabel}: {record.recentDocCount}
                  </span>
                  <span>
                    {s.memoriesLabel}: {record.memoryCount}
                  </span>
                </div>
                {record.error && <div className="bv2-notice is-error">{record.error}</div>}
                {renderRecordRefs(record)}
              </article>
            )
          })
        )}
      </div>
    </div>
  )
}

export function ButlerActiveContextPanel({
  onContextEnabledChanged,
}: {
  readonly onContextEnabledChanged?: (enabled: boolean) => void
}): React.JSX.Element {
  const { lang } = useI18n()
  const s = getButlerV2Strings(lang)

  const [state, setState] = useState<ButlerActiveContextState>({
    config: DEFAULT_BUTLER_ACTIVE_CONTEXT_CONFIG,
    preview: null,
  })
  const [notice, setNotice] = useState<{ readonly kind: 'ok' | 'error'; readonly text: string } | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async () => {
    const api = getApi()
    if (typeof api?.butlerActiveContextGet !== 'function') return
    setRefreshing(true)
    try {
      const next = await api.butlerActiveContextGet()
      setState(next)
      onContextEnabledChanged?.(next.config.enabled)
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.fallbackContextLoadError) })
    } finally {
      setRefreshing(false)
    }
  }, [onContextEnabledChanged, s.fallbackContextLoadError])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const savePatch = async (patch: Record<string, unknown>): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerActiveContextSet !== 'function') return
    try {
      const next = await api.butlerActiveContextSet(patch)
      setState(next)
      onContextEnabledChanged?.(next.config.enabled)
      setNotice({ kind: 'ok', text: s.contextUpdated })
    } catch (err) {
      setNotice({ kind: 'error', text: formatError(err, s.fallbackContextSaveError) })
    }
  }

  return (
    <div data-testid="butler-active-context-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="bv2-card">
        <div className="bv2-row">
          <strong>{s.contextEnable}</strong>
          <input
            type="checkbox"
            data-testid="bv2-context-enabled"
            checked={state.config.enabled}
            onChange={(e) => void savePatch({ enabled: e.target.checked })}
          />
        </div>
        <p className="bv2-card-summary">{s.contextDesc}</p>
        <label className="bv2-row">
          <span>{s.contextIncludeExcerpt}</span>
          <input
            type="checkbox"
            data-testid="bv2-context-excerpt-toggle"
            checked={state.config.includeExcerpt}
            onChange={(e) => void savePatch({ includeExcerpt: e.target.checked })}
          />
        </label>
        <label className="bv2-field">
          <span>{s.contextExcerptCap(state.config.maxExcerptChars)}</span>
          <input
            type="range"
            min={BUTLER_ACTIVE_CONTEXT_MIN_EXCERPT_CHARS}
            max={BUTLER_ACTIVE_CONTEXT_MAX_EXCERPT_CHARS}
            step={200}
            value={state.config.maxExcerptChars}
            onChange={(e) => void savePatch({ maxExcerptChars: Number(e.target.value) })}
          />
        </label>
        <div className="bv2-actions">
          <button
            type="button"
            className="bv2-btn is-compact"
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            {refreshing ? s.refreshing : s.refreshPreview}
          </button>
        </div>
      </div>

      {notice && (
        <div className={`bv2-notice is-${notice.kind}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
          {notice.text}
        </div>
      )}

      <div className="bv2-card" data-testid="bv2-context-preview">
        <div className="bv2-card-head">
          <strong className="bv2-card-title">{s.livePreview}</strong>
          <span className={`bv2-badge ${state.config.enabled ? 'is-ok' : ''}`}>
            {state.config.enabled ? s.statusOn : s.statusOff}
          </span>
        </div>
        {!state.config.enabled ? (
          <p className="bv2-card-summary">{s.contextDisabledHint}</p>
        ) : !state.preview ? (
          <p className="bv2-card-summary">{s.contextNoTabHint}</p>
        ) : (
          <>
            <div className="bv2-card-meta">
              <span className="bv2-badge">{state.preview.kind}</span>
              <span className={`bv2-badge ${state.preview.pathGranted ? 'is-ok' : 'is-warn'}`}>
                {state.preview.pathGranted ? s.pathGranted : s.pathRedacted}
              </span>
              {state.preview.redactedCount > 0 && (
                <span className="bv2-badge is-warn">
                  {s.secretsRedacted(state.preview.redactedCount)}
                </span>
              )}
              {state.preview.stale && (
                <span className="bv2-badge is-danger">{s.staleSwitchBadge}</span>
              )}
            </div>
            <div className="bv2-card-summary">
              <strong>{state.preview.title}</strong>
              {state.preview.pathGranted && state.preview.filePath ? `\n${state.preview.filePath}` : ''}
            </div>
            {state.preview.excerpt && (
              <pre className="bv2-excerpt-box">{state.preview.excerpt}</pre>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function ButlerV2Drawer({
  open,
  initialTab = 'memory',
  onClose,
  onMemoryCountChanged,
  onContextEnabledChanged,
  onOpenFile,
}: ButlerV2DrawerProps): React.JSX.Element | null {
  const { lang } = useI18n()
  const s = getButlerV2Strings(lang)
  const [tab, setTab] = useState<ButlerV2Tab>(initialTab)

  useEffect(() => {
    if (open) {
      setTab(initialTab)
    }
  }, [initialTab, open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, open])

  if (!open) return null

  return (
    <div
      className="bv2-overlay"
      data-testid="butler-v2-drawer-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="bv2-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={s.drawerTitle}
        data-testid="butler-v2-drawer"
      >
        <div className="bv2-header">
          <h2 className="bv2-title">{s.drawerTitle}</h2>
          <button
            type="button"
            className="bv2-btn is-compact"
            data-testid="bv2-drawer-close"
            onClick={onClose}
          >
            {s.close}
          </button>
        </div>
        <div className="bv2-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'memory'}
            className={`bv2-tab${tab === 'memory' ? ' is-active' : ''}`}
            data-testid="bv2-tab-memory"
            onClick={() => setTab('memory')}
          >
            {s.tabMemory}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'autopilot'}
            className={`bv2-tab${tab === 'autopilot' ? ' is-active' : ''}`}
            data-testid="bv2-tab-autopilot"
            onClick={() => setTab('autopilot')}
          >
            {s.tabAutopilot}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'context'}
            className={`bv2-tab${tab === 'context' ? ' is-active' : ''}`}
            data-testid="bv2-tab-context"
            onClick={() => setTab('context')}
          >
            {s.tabContext}
          </button>
        </div>
        <div className="bv2-body">
          {tab === 'memory' && (
            <ButlerMemoryPanel onMemoryCountChanged={onMemoryCountChanged} />
          )}
          {tab === 'autopilot' && <ButlerAutopilotPanel onOpenFile={onOpenFile} />}
          {tab === 'context' && (
            <ButlerActiveContextPanel onContextEnabledChanged={onContextEnabledChanged} />
          )}
        </div>
      </div>
    </div>
  )
}
