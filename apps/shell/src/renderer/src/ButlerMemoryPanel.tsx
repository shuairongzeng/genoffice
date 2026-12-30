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

import type { ButlerMemoryEntry, ButlerMemoryKind } from '../../shared/butler-orchestrator-api'
import {
  BUTLER_ACTIVE_CONTEXT_MAX_EXCERPT_CHARS,
  BUTLER_ACTIVE_CONTEXT_MIN_EXCERPT_CHARS,
  BUTLER_AUTOPILOT_ALLOWED_INTERVALS,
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
import './butler-v2-panel.css'

export type ButlerV2Tab = 'memory' | 'autopilot' | 'context'

export interface ButlerV2DrawerProps {
  readonly open: boolean
  readonly initialTab?: ButlerV2Tab
  readonly onClose: () => void
  readonly onMemoryCountChanged?: (count: number) => void
  readonly onOpenFile?: (filePath: string) => void
}

function getApi(): Partial<HomeApi> | undefined {
  if (typeof window === 'undefined') return undefined
  return window.aiOffice as Partial<HomeApi> | undefined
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

  const loadList = useCallback(
    async (opts?: { readonly q?: string; readonly filter?: ButlerMemoryKind | 'all' | 'pinned' }) => {
      const api = getApi()
      if (typeof api?.butlerMemoryList !== 'function') {
        setNotice({ kind: 'warn', text: 'Memory manager API is unavailable.' })
        return
      }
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
        if (!res.ok) {
          setNotice({ kind: 'error', text: res.error || 'Failed to load memories.' })
          return
        }
        setMemories(res.memories)
        setStats(res.stats)
        setQueryTruncated(res.queryTruncated === true)
        onMemoryCountChanged?.(res.stats.total)
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to load memories.',
        })
      } finally {
        setLoading(false)
      }
    },
    [kindFilter, onMemoryCountChanged, query],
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
        setNotice({ kind: 'error', text: res.error || 'Failed to toggle pin.' })
        return
      }
      await loadList()
    } finally {
      setSavingId(null)
    }
  }

  const handleSaveEdit = async (): Promise<void> => {
    if (!editingId) return
    const api = getApi()
    if (typeof api?.butlerMemoryUpdate !== 'function') return
    if (!editTitle.trim() || !editSummary.trim()) {
      setNotice({ kind: 'error', text: 'Title and summary cannot be empty.' })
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
        setNotice({ kind: 'error', text: res.error || 'Failed to update memory.' })
        return
      }
      setEditingId(null)
      setNotice({ kind: 'ok', text: 'Memory saved.' })
      await loadList()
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
        setNotice({ kind: 'error', text: res.error || 'Failed to delete memory.' })
        return
      }
      setConfirmDeleteId(null)
      if (editingId === id) setEditingId(null)
      setNotice({ kind: 'ok', text: 'Memory deleted.' })
      await loadList()
    } finally {
      setSavingId(null)
    }
  }

  const handleExport = async (): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerMemoryExport !== 'function') return
    const res = await api.butlerMemoryExport()
    if (!res.ok || !res.json) {
      setNotice({ kind: 'error', text: res.error || 'Export failed.' })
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
    setNotice({ kind: 'ok', text: `Exported ${res.count} memories (${res.byteLength} B).` })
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
        setNotice({ kind: 'error', text: res.error || 'Import failed.' })
        return
      }
      setImportOpen(false)
      setImportJson('')
      setNotice({
        kind: res.rejected > 0 ? 'warn' : 'ok',
        text: `Imported ${res.imported}, updated ${res.updated}, skipped ${res.skipped}, rejected ${res.rejected}. Total: ${res.total}.`,
      })
      await loadList()
    } finally {
      setImporting(false)
    }
  }

  const handleImportFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    const text = await file.text()
    setImportJson(text)
    setImportOpen(true)
  }

  return (
    <div data-testid="butler-memory-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="bv2-toolbar">
        <input
          type="search"
          className="bv2-search"
          data-testid="bv2-memory-search"
          value={query}
          placeholder="Search memories (title, summary, keyword)..."
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="bv2-btn"
          data-testid="bv2-memory-export-btn"
          onClick={() => void handleExport()}
        >
          Export JSON
        </button>
        <button
          type="button"
          className="bv2-btn is-primary"
          data-testid="bv2-memory-import-toggle"
          onClick={() => setImportOpen((prev) => !prev)}
        >
          Import JSON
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
            ['all', `All (${stats.total})`],
            ['pinned', `Pinned (${stats.pinned})`],
            ['mission', `Mission (${stats.mission})`],
            ['conversation', `Chat (${stats.conversation})`],
            ['fact', `Fact (${stats.fact})`],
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
        <div className="bv2-notice is-warn">
          Search query truncated to {BUTLER_MEMORY_MAX_QUERY_LEN} characters.
        </div>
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
            <strong>Import Memory Backup (JSON)</strong>
            <button
              type="button"
              className="bv2-btn is-compact"
              onClick={() => fileInputRef.current?.click()}
            >
              Choose file…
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
            <span>Overwrite existing entries with same sourceKey</span>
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
              {importing ? 'Importing…' : 'Validate & Import'}
            </button>
            <button
              type="button"
              className="bv2-btn"
              onClick={() => setImportOpen(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {loading && memories.length === 0 ? (
        <p className="bv2-empty">Loading memories…</p>
      ) : memories.length === 0 ? (
        <p className="bv2-empty" data-testid="bv2-memory-empty">
          No matching memories yet.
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
                    <span>Title</span>
                    <input
                      className="bv2-input"
                      data-testid="bv2-memory-edit-title"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                    />
                  </label>
                  <label className="bv2-field">
                    <span>Summary</span>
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
                      <option value="fact">fact</option>
                      <option value="mission">mission</option>
                      <option value="conversation">conversation</option>
                    </select>
                    <input
                      className="bv2-input"
                      style={{ flex: 1 }}
                      placeholder="Keywords (comma separated)"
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
                      Save
                    </button>
                    <button
                      type="button"
                      className="bv2-btn is-compact"
                      onClick={() => setEditingId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="bv2-card-head">
                    <h3 className="bv2-card-title">{entry.title}</h3>
                    <span className="bv2-badge">{entry.kind}</span>
                  </div>
                  <p className="bv2-card-summary">{entry.summary}</p>
                  <div className="bv2-card-meta">
                    {entry.pinned && <span className="bv2-badge is-accent">Pinned</span>}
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
                      {entry.pinned ? 'Unpin' : 'Pin'}
                    </button>
                    <button
                      type="button"
                      className="bv2-btn is-compact"
                      data-testid={`bv2-memory-edit-${entry.id}`}
                      disabled={isBusy}
                      onClick={() => startEdit(entry)}
                    >
                      Edit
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
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          className="bv2-btn is-compact"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          Cancel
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
                        Delete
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
      void api.butlerAutopilotState().then((loaded) => {
        if (!active) return
        setState(loaded)
        setMorningDraft(loaded.config.morningTime)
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
  }, [])

  const savePatch = async (patch: Record<string, unknown>): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerAutopilotSave !== 'function') return
    try {
      const next = await api.butlerAutopilotSave(patch)
      setState(next)
      setMorningDraft(next.config.morningTime)
      setNotice({ kind: 'ok', text: 'Schedule saved.' })
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save schedule.',
      })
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
        setNotice({ kind: 'warn', text: 'A briefing run is already in progress.' })
      } else if (res.cancelled) {
        setNotice({ kind: 'warn', text: 'Briefing run cancelled.' })
      } else if (res.ok) {
        setNotice({ kind: 'ok', text: res.record?.summaryText || 'Briefing generated.' })
      } else {
        setNotice({ kind: 'error', text: res.error || 'Briefing run failed.' })
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const handleCancel = useCallback(async (): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerAutopilotCancel !== 'function') return
    const res = await api.butlerAutopilotCancel()
    setState(res.state)
    if (res.cancelled) {
      setNotice({ kind: 'warn', text: 'Cancelling active briefing run…' })
    }
  }, [])

  useEffect(() => {
    if (!state.running) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        void handleCancel()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [handleCancel, state.running])

  const renderRecordRefs = (record: ButlerAutopilotRunRecord): React.JSX.Element | null => {
    const items = record.briefing?.items ?? []
    if (items.length === 0) return null
    return (
      <div className="bv2-card-meta">
        {items.map((item) =>
          item.refs.map((ref) =>
            ref.type === 'file' && onOpenFile ? (
              <button
                key={`${item.kind}-${ref.path}`}
                type="button"
                className="bv2-btn is-compact"
                onClick={() => onOpenFile(ref.path)}
              >
                {ref.label}
              </button>
            ) : (
              <span key={`${item.kind}-${ref.label}`} className="bv2-badge">
                {ref.label}
              </span>
            ),
          ),
        )}
      </div>
    )
  }

  return (
    <div data-testid="butler-autopilot-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="bv2-card">
        <div className="bv2-row">
          <strong>Enable Autopilot Scheduler</strong>
          <input
            type="checkbox"
            data-testid="bv2-autopilot-enabled"
            checked={state.config.enabled}
            onChange={(e) => void savePatch({ enabled: e.target.checked })}
          />
        </div>
        <div className="bv2-toolbar">
          <label className="bv2-field" style={{ width: 130 }}>
            <span>Morning briefing</span>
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
            <span>Periodic summary</span>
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
                  {min === 0 ? 'Disabled' : `Every ${min} min`}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="bv2-row">
          <span>Include Desktop Todos</span>
          <input
            type="checkbox"
            checked={state.config.includeTodos}
            onChange={(e) => void savePatch({ includeTodos: e.target.checked })}
          />
        </label>
        <label className="bv2-row">
          <span>Include Recent Documents</span>
          <input
            type="checkbox"
            checked={state.config.includeRecentDocs}
            onChange={(e) => void savePatch({ includeRecentDocs: e.target.checked })}
          />
        </label>
        <label className="bv2-row">
          <span>Include Memory Highlights</span>
          <input
            type="checkbox"
            checked={state.config.includeMemoryStats}
            onChange={(e) => void savePatch({ includeMemoryStats: e.target.checked })}
          />
        </label>

        <div className="bv2-card-meta">
          <span>Next morning: {formatTime(state.nextMorningAt)}</span>
          <span>Next periodic: {formatTime(state.nextPeriodicAt)}</span>
        </div>

        <div className="bv2-actions">
          <button
            type="button"
            className="bv2-btn is-primary"
            data-testid="bv2-autopilot-run-now"
            disabled={state.running || submitting}
            onClick={() => void handleRunNow()}
          >
            {state.running || submitting ? 'Running…' : 'Run Now'}
          </button>
          {state.running && (
            <button
              type="button"
              className="bv2-btn is-danger"
              data-testid="bv2-autopilot-cancel"
              onClick={() => void handleCancel()}
            >
              Cancel (Esc)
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
        <strong style={{ fontSize: 12.5 }}>Recent Briefing Runs</strong>
        {state.history.length === 0 ? (
          <p className="bv2-empty" data-testid="bv2-autopilot-empty">
            No briefing runs recorded yet.
          </p>
        ) : (
          state.history.map((record) => (
            <article key={record.id} className="bv2-card" data-testid={`bv2-autopilot-run-${record.id}`}>
              <div className="bv2-card-head">
                <span className="bv2-card-title">{record.summaryText}</span>
                <span
                  className={`bv2-badge ${
                    record.status === 'done'
                      ? 'is-ok'
                      : record.status === 'error'
                        ? 'is-danger'
                        : 'is-warn'
                  }`}
                >
                  {record.status}
                </span>
              </div>
              <div className="bv2-card-meta">
                <span>{record.trigger}</span>
                <span>{formatTime(record.startedAt)}</span>
                <span>Todos: {record.openTodoCount}/{record.todoCount}</span>
                <span>Docs: {record.recentDocCount}</span>
                <span>Memories: {record.memoryCount}</span>
              </div>
              {record.error && <div className="bv2-notice is-error">{record.error}</div>}
              {renderRecordRefs(record)}
            </article>
          ))
        )}
      </div>
    </div>
  )
}

export function ButlerActiveContextPanel(): React.JSX.Element {
  const [state, setState] = useState<ButlerActiveContextState>({
    config: DEFAULT_BUTLER_ACTIVE_CONTEXT_CONFIG,
    preview: null,
  })
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const refresh = useCallback(async () => {
    const api = getApi()
    if (typeof api?.butlerActiveContextGet !== 'function') return
    setRefreshing(true)
    try {
      const next = await api.butlerActiveContextGet()
      setState(next)
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const savePatch = async (patch: Record<string, unknown>): Promise<void> => {
    const api = getApi()
    if (typeof api?.butlerActiveContextSet !== 'function') return
    const next = await api.butlerActiveContextSet(patch)
    setState(next)
    setNotice('Context bridge setting updated.')
  }

  return (
    <div data-testid="butler-active-context-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="bv2-card">
        <div className="bv2-row">
          <strong>Share Active Tab Context (Opt-in)</strong>
          <input
            type="checkbox"
            data-testid="bv2-context-enabled"
            checked={state.config.enabled}
            onChange={(e) => void savePatch({ enabled: e.target.checked })}
          />
        </div>
        <p className="bv2-card-summary">
          When enabled, Chief Butler receives a size-capped, secret-redacted snapshot of your active
          editor tab. Ungranted file paths are never leaked or read from disk.
        </p>
        <label className="bv2-row">
          <span>Include bounded text excerpt</span>
          <input
            type="checkbox"
            data-testid="bv2-context-excerpt-toggle"
            checked={state.config.includeExcerpt}
            onChange={(e) => void savePatch({ includeExcerpt: e.target.checked })}
          />
        </label>
        <label className="bv2-field">
          <span>Excerpt cap ({state.config.maxExcerptChars} chars)</span>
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
            {refreshing ? 'Refreshing…' : 'Refresh Preview'}
          </button>
        </div>
      </div>

      {notice && <div className="bv2-notice is-ok">{notice}</div>}

      <div className="bv2-card" data-testid="bv2-context-preview">
        <div className="bv2-card-head">
          <strong className="bv2-card-title">Live Redacted Preview</strong>
          <span className={`bv2-badge ${state.config.enabled ? 'is-ok' : ''}`}>
            {state.config.enabled ? 'Enabled' : 'Off'}
          </span>
        </div>
        {!state.config.enabled ? (
          <p className="bv2-card-summary">Active document context sharing is currently disabled.</p>
        ) : !state.preview ? (
          <p className="bv2-card-summary">No eligible editor tab is active right now.</p>
        ) : (
          <>
            <div className="bv2-card-meta">
              <span className="bv2-badge">{state.preview.kind}</span>
              <span className={`bv2-badge ${state.preview.pathGranted ? 'is-ok' : 'is-warn'}`}>
                {state.preview.pathGranted ? 'Path granted' : 'Path redacted'}
              </span>
              {state.preview.redactedCount > 0 && (
                <span className="bv2-badge is-warn">
                  {state.preview.redactedCount} secret(s) redacted
                </span>
              )}
              {state.preview.stale && (
                <span className="bv2-badge is-danger">Stale tab switch detected</span>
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
  onOpenFile,
}: ButlerV2DrawerProps): React.JSX.Element | null {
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
        aria-label="Butler 2.0 Console"
        data-testid="butler-v2-drawer"
      >
        <div className="bv2-header">
          <h2 className="bv2-title">Butler 2.0 · Memory, Autopilot & Context</h2>
          <button
            type="button"
            className="bv2-btn is-compact"
            data-testid="bv2-drawer-close"
            onClick={onClose}
          >
            Close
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
            Memory
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'autopilot'}
            className={`bv2-tab${tab === 'autopilot' ? ' is-active' : ''}`}
            data-testid="bv2-tab-autopilot"
            onClick={() => setTab('autopilot')}
          >
            Autopilot
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'context'}
            className={`bv2-tab${tab === 'context' ? ' is-active' : ''}`}
            data-testid="bv2-tab-context"
            onClick={() => setTab('context')}
          >
            Context
          </button>
        </div>
        <div className="bv2-body">
          {tab === 'memory' && (
            <ButlerMemoryPanel onMemoryCountChanged={onMemoryCountChanged} />
          )}
          {tab === 'autopilot' && <ButlerAutopilotPanel onOpenFile={onOpenFile} />}
          {tab === 'context' && <ButlerActiveContextPanel />}
        </div>
      </div>
    </div>
  )
}
