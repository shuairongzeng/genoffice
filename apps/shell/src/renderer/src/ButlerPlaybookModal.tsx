/**
 * Specialist Playbooks Roster modal for AI Butler.
 *
 * Allows users to browse the 6 built-in templates, create/edit custom
 * specialists, enforce fail-closed built-in tool allowlists, test task
 * auto-routing scores with abort support, and import/export JSON bundles.
 * All dynamic strings render via standard React text nodes.
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

import type { ButlerSubTask, ButlerWorkerRole } from '../../shared/butler-orchestrator-api'
import {
  BUTLER_KNOWN_BUILTIN_TOOLS,
  BUTLER_PLAYBOOK_DEFAULT_PRIORITY,
  BUTLER_PLAYBOOK_MAX_SYSTEM_PROMPT_LEN,
  detectPromptInjectionSignals,
  matchPlaybookForTask,
  type ButlerPlaybook,
  type ButlerPlaybookMatchEntry,
} from '../../shared/butler-playbook-api'
import { BUTLER_WORKER_ROLES } from '../../shared/butler-worker-telemetry'
import type { HomeApi } from '../../shared/home-api'
import { getButlerPlaybookStrings } from './butler-playbook-strings'
import { useI18n } from './locale'
import './butler-playbook.css'

export interface ButlerPlaybookModalProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly onPlaybooksChanged?: (playbooks: readonly ButlerPlaybook[]) => void
}

interface PlaybookDraft {
  readonly id?: string
  readonly name: string
  readonly description: string
  readonly role: ButlerWorkerRole
  readonly systemPrompt: string
  readonly keywordsText: string
  readonly allowedTools: readonly string[]
  readonly defaultWorkspaceHint: string
  readonly priority: number
  readonly enabled: boolean
  readonly isBuiltIn: boolean
  readonly customized: boolean
}

function getApi(): Partial<HomeApi> | undefined {
  if (typeof window === 'undefined') return undefined
  return window.aiOffice as Partial<HomeApi> | undefined
}

function toDraft(pb: ButlerPlaybook): PlaybookDraft {
  return {
    id: pb.id,
    name: pb.name,
    description: pb.description,
    role: pb.role,
    systemPrompt: pb.systemPrompt,
    keywordsText: pb.keywords.join(', '),
    allowedTools: [...pb.allowedTools],
    defaultWorkspaceHint: pb.defaultWorkspaceHint ?? '',
    priority: pb.priority,
    enabled: pb.enabled,
    isBuiltIn: pb.isBuiltIn,
    customized: pb.customized === true,
  }
}

function makeBlankDraft(): PlaybookDraft {
  return {
    name: '',
    description: '',
    role: 'general',
    systemPrompt: '',
    keywordsText: '',
    allowedTools: ['read', 'grep', 'find', 'ls'],
    defaultWorkspaceHint: '',
    priority: BUTLER_PLAYBOOK_DEFAULT_PRIORITY,
    enabled: true,
    isBuiltIn: false,
    customized: false,
  }
}

function draftsEqual(a: PlaybookDraft | null, b: PlaybookDraft | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.description === b.description &&
    a.role === b.role &&
    a.systemPrompt === b.systemPrompt &&
    a.keywordsText === b.keywordsText &&
    a.defaultWorkspaceHint === b.defaultWorkspaceHint &&
    a.priority === b.priority &&
    a.enabled === b.enabled &&
    a.allowedTools.length === b.allowedTools.length &&
    a.allowedTools.every((t, i) => t === b.allowedTools[i])
  )
}

function parseKeywords(raw: string): string[] {
  return raw
    .split(/[,，\n]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

export const ButlerPlaybooksContext = createContext<readonly ButlerPlaybook[]>([])

/** Render a compact specialist badge on dispatched task cards when a playbook matches. */
export function PlaybookTaskBadge({ task }: { readonly task: ButlerSubTask }): React.JSX.Element | null {
  const { lang } = useI18n()
  const playbooks = useContext(ButlerPlaybooksContext)
  const match = useMemo(
    () => matchPlaybookForTask(playbooks, { title: task.title, brief: task.brief, role: task.role }),
    [playbooks, task.title, task.brief, task.role],
  )
  if (!match) return null
  return (
    <span
      className="bpb-task-badge"
      data-testid="butler-subtask-playbook-badge"
      title={`${getButlerPlaybookStrings(lang).badgeTooltip}: ${match.playbook.name} (${match.score})`}
    >
      {match.playbook.name}
    </span>
  )
}

export function ButlerPlaybookModal({
  open,
  onClose,
  onPlaybooksChanged,
}: ButlerPlaybookModalProps): React.JSX.Element | null {
  const { lang } = useI18n()
  const s = getButlerPlaybookStrings(lang)

  const [playbooks, setPlaybooks] = useState<readonly ButlerPlaybook[]>([])
  const [filterText, setFilterText] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [baselineDraft, setBaselineDraft] = useState<PlaybookDraft | null>(null)
  const [draft, setDraft] = useState<PlaybookDraft | null>(null)
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null)

  const [testBrief, setTestBrief] = useState('')
  const [testRunning, setTestRunning] = useState(false)
  const [testResults, setTestResults] = useState<readonly ButlerPlaybookMatchEntry[] | null>(null)
  const [testStatus, setTestStatus] = useState<string | null>(null)
  const matchSeqRef = useRef(0)

  const [importOpen, setImportOpen] = useState(false)
  const [importJson, setImportJson] = useState('')
  const [importOverwrite, setImportOverwrite] = useState(false)

  const isDirty = useMemo(() => !draftsEqual(draft, baselineDraft), [draft, baselineDraft])

  const injectionSignals = useMemo(() => {
    if (!draft) return []
    return detectPromptInjectionSignals(
      `${draft.name}\n${draft.description}\n${draft.systemPrompt}\n${draft.defaultWorkspaceHint}`,
    )
  }, [draft])

  const abortActiveTestMatch = useCallback((announce = false) => {
    matchSeqRef.current += 1
    setTestRunning(false)
    if (announce) setTestStatus(s.testMatchAborted)
  }, [s.testMatchAborted])

  const loadRoster = useCallback(async (selectFirstIfEmpty: boolean) => {
    const api = getApi()
    if (!api?.butlerPlaybookList) {
      setErrorMsg(s.unavailable)
      return
    }
    try {
      const res = await api.butlerPlaybookList()
      if (!res.ok) {
        setErrorMsg(res.error ?? s.unavailable)
        return
      }
      setPlaybooks(res.playbooks)
      onPlaybooksChanged?.(res.playbooks)
      if (selectFirstIfEmpty && res.playbooks.length > 0) {
        const first = res.playbooks[0]
        setSelectedId(first.id)
        const next = toDraft(first)
        setBaselineDraft(next)
        setDraft(next)
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : s.unavailable)
    }
  }, [onPlaybooksChanged, s.unavailable])

  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    setErrorMsg(null)
    setNoticeMsg(null)
    void loadRoster(!selectedId && !draft)
  }, [draft, loadRoster, open, selectedId])

  const discardDirtyDraft = useCallback(() => {
    abortActiveTestMatch(false)
    setErrorMsg(null)
    if (baselineDraft) {
      setDraft(baselineDraft)
    } else if (playbooks.length > 0) {
      const fallback = playbooks.find((pb) => pb.id === selectedId) ?? playbooks[0]
      const next = toDraft(fallback)
      setSelectedId(fallback.id)
      setBaselineDraft(next)
      setDraft(next)
    } else {
      setDraft(null)
    }
    setNoticeMsg(s.draftDiscarded)
  }, [abortActiveTestMatch, baselineDraft, playbooks, s.draftDiscarded, selectedId])

  // Escape discards an active test-match, import panel, or dirty draft before closing.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (testRunning) {
        abortActiveTestMatch(true)
        return
      }
      if (importOpen) {
        setImportOpen(false)
        setImportJson('')
        setErrorMsg(null)
        return
      }
      if (isDirty) {
        discardDirtyDraft()
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [abortActiveTestMatch, discardDirtyDraft, importOpen, isDirty, onClose, open, testRunning])

  const filteredPlaybooks = useMemo(() => {
    const q = filterText.trim().toLowerCase()
    if (!q) return playbooks
    return playbooks.filter(
      (pb) =>
        pb.name.toLowerCase().includes(q) ||
        pb.description.toLowerCase().includes(q) ||
        pb.role.toLowerCase().includes(q) ||
        pb.keywords.some((k) => k.includes(q)),
    )
  }, [filterText, playbooks])

  const handleSelect = (pb: ButlerPlaybook) => {
    abortActiveTestMatch(false)
    setErrorMsg(null)
    setNoticeMsg(null)
    setSelectedId(pb.id)
    const next = toDraft(pb)
    setBaselineDraft(next)
    setDraft(next)
  }

  const handleNew = () => {
    abortActiveTestMatch(false)
    setErrorMsg(null)
    setNoticeMsg(null)
    setSelectedId(null)
    const blank = makeBlankDraft()
    setBaselineDraft(blank)
    setDraft(blank)
  }

  const handleToggleTool = (tool: string) => {
    if (!draft) return
    const exists = draft.allowedTools.includes(tool)
    const nextTools = exists
      ? draft.allowedTools.filter((t) => t !== tool)
      : [...draft.allowedTools, tool]
    setDraft({ ...draft, allowedTools: nextTools })
  }

  const handleSave = async () => {
    if (!draft || saving) return
    const api = getApi()
    if (!api?.butlerPlaybookSave) {
      setErrorMsg(s.unavailable)
      return
    }
    setSaving(true)
    setErrorMsg(null)
    setNoticeMsg(null)
    try {
      const res = await api.butlerPlaybookSave({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        description: draft.description,
        role: draft.role,
        systemPrompt: draft.systemPrompt,
        keywords: parseKeywords(draft.keywordsText),
        allowedTools: [...draft.allowedTools],
        ...(draft.defaultWorkspaceHint.trim()
          ? { defaultWorkspaceHint: draft.defaultWorkspaceHint.trim() }
          : {}),
        priority: draft.priority,
        enabled: draft.enabled,
      })
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Save failed')
        return
      }
      setPlaybooks(res.playbooks)
      onPlaybooksChanged?.(res.playbooks)
      if (res.playbook) {
        const synced = toDraft(res.playbook)
        setSelectedId(res.playbook.id)
        setBaselineDraft(synced)
        setDraft(synced)
      }
      setNoticeMsg(res.warnings && res.warnings.length > 0 ? `${s.savedMsg} ${res.warnings[0]}` : s.savedMsg)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteOrRevert = async () => {
    if (!draft?.id || saving) return
    const api = getApi()
    if (!api?.butlerPlaybookDelete) {
      setErrorMsg(s.unavailable)
      return
    }
    setSaving(true)
    setErrorMsg(null)
    setNoticeMsg(null)
    try {
      const res = await api.butlerPlaybookDelete(draft.id)
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Delete failed')
        return
      }
      setPlaybooks(res.playbooks)
      onPlaybooksChanged?.(res.playbooks)
      if (res.protected) {
        const target = res.playbooks.find((pb) => pb.id === draft.id)
        if (target) {
          const synced = toDraft(target)
          setBaselineDraft(synced)
          setDraft(synced)
        }
        setNoticeMsg(res.reverted ? s.revertedMsg : s.protectedHint)
      } else {
        setNoticeMsg(s.deletedMsg)
        const next = res.playbooks[0]
        if (next) {
          setSelectedId(next.id)
          const synced = toDraft(next)
          setBaselineDraft(synced)
          setDraft(synced)
        } else {
          setSelectedId(null)
          setBaselineDraft(null)
          setDraft(null)
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Delete failed')
    } finally {
      setSaving(false)
    }
  }

  const handleExport = async () => {
    const api = getApi()
    if (!api?.butlerPlaybookExport) {
      setErrorMsg(s.unavailable)
      return
    }
    setErrorMsg(null)
    try {
      const res = await api.butlerPlaybookExport()
      if (!res.ok || !res.json) {
        setErrorMsg(res.error ?? 'Export failed')
        return
      }
      setImportOpen(true)
      setImportJson(res.json)
      setNoticeMsg(`${s.exportedMsg} (${res.count}, ${res.byteLength} B)`)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Export failed')
    }
  }

  const handleImport = async () => {
    const api = getApi()
    if (!api?.butlerPlaybookImport) {
      setErrorMsg(s.unavailable)
      return
    }
    setErrorMsg(null)
    setNoticeMsg(null)
    try {
      const res = await api.butlerPlaybookImport({
        json: importJson,
        overwrite: importOverwrite,
      })
      if (!res.ok) {
        setErrorMsg(res.error ?? 'Import failed')
        return
      }
      setPlaybooks(res.playbooks)
      onPlaybooksChanged?.(res.playbooks)
      setImportOpen(false)
      setImportJson('')
      setNoticeMsg(
        `${s.importedMsg} (+${res.imported} / ~${res.updated} / =${res.skipped} / !${res.rejected})`,
      )
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Import failed')
    }
  }

  const handleRunTestMatch = async () => {
    const brief = testBrief.trim()
    if (!brief) return
    const api = getApi()
    if (!api?.butlerPlaybookMatch) {
      setErrorMsg(s.unavailable)
      return
    }
    const seq = ++matchSeqRef.current
    setTestRunning(true)
    setTestStatus(null)
    setTestResults(null)
    try {
      const res = await api.butlerPlaybookMatch({ brief, limit: 4 })
      if (seq !== matchSeqRef.current) return
      if (!res.ok) {
        setTestStatus(res.error ?? 'Match failed')
        return
      }
      setTestResults(res.candidates)
      if (res.candidates.length === 0) setTestStatus(s.testMatchEmpty)
    } catch (err) {
      if (seq !== matchSeqRef.current) return
      setTestStatus(err instanceof Error ? err.message : 'Match failed')
    } finally {
      if (seq === matchSeqRef.current) setTestRunning(false)
    }
  }

  if (!open) return null

  return (
    <div
      className="bpb-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={s.modalTitle}
      data-testid="butler-playbook-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isDirty && !testRunning) onClose()
      }}
    >
      <div className="bpb-modal">
        <header className="bpb-header">
          <h2 className="bpb-header-title">{s.modalTitle}</h2>
          <div className="bpb-header-actions">
            <button
              type="button"
              className="bpb-btn is-primary"
              data-testid="bpb-new-btn"
              onClick={handleNew}
            >
              {s.newPlaybook}
            </button>
            <button
              type="button"
              className="bpb-btn"
              data-testid="bpb-export-btn"
              onClick={() => void handleExport()}
            >
              {s.exportJson}
            </button>
            <button
              type="button"
              className="bpb-btn"
              data-testid="bpb-import-toggle-btn"
              onClick={() => setImportOpen((prev) => !prev)}
            >
              {s.importJson}
            </button>
            <button
              type="button"
              className="bpb-btn"
              data-testid="bpb-close-btn"
              onClick={() => (isDirty ? discardDirtyDraft() : onClose())}
            >
              {s.close}
            </button>
          </div>
        </header>

        <div className="bpb-body">
          <aside className="bpb-sidebar">
            <div className="bpb-sidebar-search">
              <input
                type="search"
                className="bpb-input"
                data-testid="bpb-filter-input"
                placeholder={s.searchPlaceholder}
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
              />
            </div>
            <div className="bpb-list" data-testid="bpb-roster-list">
              {filteredPlaybooks.length === 0 ? (
                <p className="bpb-hint">{s.emptyRoster}</p>
              ) : (
                filteredPlaybooks.map((pb) => (
                  <button
                    key={pb.id}
                    type="button"
                    className={`bpb-item${selectedId === pb.id ? ' is-selected' : ''}${!pb.enabled ? ' is-disabled' : ''}`}
                    data-testid={`bpb-item-${pb.id}`}
                    onClick={() => handleSelect(pb)}
                  >
                    <div className="bpb-item-top">
                      <span className="bpb-item-name">{pb.name}</span>
                      <span className="bpb-chip">{pb.priority}</span>
                    </div>
                    <div className="bpb-item-meta">
                      <span className={`bpb-chip ${pb.isBuiltIn ? 'is-builtin' : 'is-custom'}`}>
                        {pb.isBuiltIn
                          ? pb.customized
                            ? s.customizedBadge
                            : s.builtinBadge
                          : s.customBadge}
                      </span>
                      <span className="bpb-chip">{pb.role}</span>
                      {!pb.enabled && <span className="bpb-chip is-warn">{s.disabledBadge}</span>}
                    </div>
                  </button>
                ))
              )}
            </div>
          </aside>

          <main className="bpb-main">
            {errorMsg && (
              <div className="bpb-banner is-error" role="alert" data-testid="bpb-error-banner">
                {errorMsg}
              </div>
            )}
            {noticeMsg && !errorMsg && (
              <div className="bpb-banner is-ok" data-testid="bpb-notice-banner">
                {noticeMsg}
              </div>
            )}
            {isDirty && (
              <div className="bpb-banner is-warn" data-testid="bpb-dirty-banner">
                {s.dirtyBanner}
              </div>
            )}
            {injectionSignals.length > 0 && (
              <div className="bpb-banner is-warn" data-testid="bpb-injection-warn">
                {s.injectionWarn} ({injectionSignals.join(', ')})
              </div>
            )}

            {importOpen && (
              <section className="bpb-import-box" data-testid="bpb-import-box">
                <div className="bpb-label">
                  <span>{s.importTitle}</span>
                  <label className="bpb-hint">
                    <input
                      type="checkbox"
                      checked={importOverwrite}
                      onChange={(e) => setImportOverwrite(e.target.checked)}
                    />{' '}
                    {s.importOverwrite}
                  </label>
                </div>
                <textarea
                  className="bpb-textarea"
                  data-testid="bpb-import-textarea"
                  placeholder={s.importPlaceholder}
                  value={importJson}
                  onChange={(e) => setImportJson(e.target.value)}
                />
                <div className="bpb-actions-group">
                  <button
                    type="button"
                    className="bpb-btn is-primary"
                    data-testid="bpb-import-apply-btn"
                    onClick={() => void handleImport()}
                  >
                    {s.importApply}
                  </button>
                  <button
                    type="button"
                    className="bpb-btn"
                    onClick={() => {
                      setImportOpen(false)
                      setImportJson('')
                    }}
                  >
                    {s.cancel}
                  </button>
                </div>
              </section>
            )}

            <section className="bpb-test-box" data-testid="bpb-test-box">
              <span className="bpb-label">{s.testMatchTitle}</span>
              <div className="bpb-test-row">
                <input
                  type="text"
                  className="bpb-input"
                  data-testid="bpb-test-input"
                  placeholder={s.testMatchPlaceholder}
                  value={testBrief}
                  onChange={(e) => setTestBrief(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleRunTestMatch()
                  }}
                />
                {testRunning ? (
                  <button
                    type="button"
                    className="bpb-btn is-danger"
                    data-testid="bpb-test-abort-btn"
                    onClick={() => abortActiveTestMatch(true)}
                  >
                    {s.testMatchAbort}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="bpb-btn"
                    data-testid="bpb-test-run-btn"
                    onClick={() => void handleRunTestMatch()}
                  >
                    {s.testMatchRun}
                  </button>
                )}
              </div>
              {testStatus && <p className="bpb-hint">{testStatus}</p>}
              {testResults && testResults.length > 0 && (
                <div className="bpb-test-results" data-testid="bpb-test-results">
                  {testResults.map((hit) => (
                    <div key={hit.playbook.id} className="bpb-test-hit">
                      <span>
                        <strong>{hit.playbook.name}</strong>
                        {hit.matchedKeywords.length > 0
                          ? ` (${hit.matchedKeywords.join(', ')})`
                          : ''}
                      </span>
                      <span className="bpb-chip is-score">
                        {s.testMatchScore}: {hit.score}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {draft && (
              <>
                <div className="bpb-grid">
                  <label className="bpb-field">
                    <span className="bpb-label">{s.nameLabel}</span>
                    <input
                      type="text"
                      className="bpb-input"
                      data-testid="bpb-name-input"
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    />
                  </label>
                  <label className="bpb-field">
                    <span className="bpb-label">{s.roleLabel}</span>
                    <select
                      className="bpb-select"
                      data-testid="bpb-role-select"
                      value={draft.role}
                      onChange={(e) =>
                        setDraft({ ...draft, role: e.target.value as ButlerWorkerRole })
                      }
                    >
                      {BUTLER_WORKER_ROLES.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="bpb-field">
                    <span className="bpb-label">
                      <span>{s.priorityLabel}</span>
                      <span>{draft.priority}</span>
                    </span>
                    <input
                      type="range"
                      min={1}
                      max={100}
                      data-testid="bpb-priority-input"
                      value={draft.priority}
                      onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })}
                    />
                  </label>
                </div>

                <label className="bpb-field">
                  <span className="bpb-label">{s.descLabel}</span>
                  <input
                    type="text"
                    className="bpb-input"
                    data-testid="bpb-desc-input"
                    value={draft.description}
                    onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  />
                </label>

                <label className="bpb-field">
                  <span className="bpb-label">
                    <span>{s.keywordsLabel}</span>
                    <span className="bpb-hint">{s.keywordsHint}</span>
                  </span>
                  <input
                    type="text"
                    className="bpb-input"
                    data-testid="bpb-keywords-input"
                    value={draft.keywordsText}
                    onChange={(e) => setDraft({ ...draft, keywordsText: e.target.value })}
                  />
                </label>

                <label className="bpb-field">
                  <span className="bpb-label">
                    <span>{s.workspaceLabel}</span>
                    <span className="bpb-hint">{s.workspaceHint}</span>
                  </span>
                  <input
                    type="text"
                    className="bpb-input"
                    data-testid="bpb-workspace-input"
                    value={draft.defaultWorkspaceHint}
                    onChange={(e) => setDraft({ ...draft, defaultWorkspaceHint: e.target.value })}
                  />
                </label>

                <div className="bpb-field">
                  <span className="bpb-label">
                    <span>{s.allowedToolsLabel}</span>
                    <span className="bpb-hint">{s.allowedToolsHint}</span>
                  </span>
                  <div className="bpb-tools-grid" data-testid="bpb-tools-grid">
                    {BUTLER_KNOWN_BUILTIN_TOOLS.map((tool) => (
                      <label key={tool} className="bpb-tool-toggle">
                        <input
                          type="checkbox"
                          checked={draft.allowedTools.includes(tool)}
                          onChange={() => handleToggleTool(tool)}
                        />
                        <span>{tool}</span>
                      </label>
                    ))}
                  </div>
                </div>

                <label className="bpb-field">
                  <span className="bpb-label">
                    <span>{s.promptLabel}</span>
                    <span className="bpb-hint">
                      {draft.systemPrompt.length} / {BUTLER_PLAYBOOK_MAX_SYSTEM_PROMPT_LEN}
                    </span>
                  </span>
                  <textarea
                    className="bpb-textarea"
                    data-testid="bpb-prompt-input"
                    value={draft.systemPrompt}
                    onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
                  />
                </label>

                <label className="bpb-hint">
                  <input
                    type="checkbox"
                    data-testid="bpb-enabled-checkbox"
                    checked={draft.enabled}
                    onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                  />{' '}
                  {s.enabledLabel}
                </label>

                {draft.isBuiltIn && <p className="bpb-hint">{s.protectedHint}</p>}

                <div className="bpb-actions">
                  <div className="bpb-actions-group">
                    {draft.id && (
                      <button
                        type="button"
                        className="bpb-btn is-danger"
                        data-testid="bpb-delete-btn"
                        disabled={saving}
                        onClick={() => void handleDeleteOrRevert()}
                      >
                        {draft.isBuiltIn ? s.revertBtn : s.deleteBtn}
                      </button>
                    )}
                  </div>
                  <div className="bpb-actions-group">
                    <button
                      type="button"
                      className="bpb-btn"
                      data-testid="bpb-cancel-btn"
                      onClick={() => (isDirty ? discardDirtyDraft() : onClose())}
                    >
                      {s.cancel}
                    </button>
                    <button
                      type="button"
                      className="bpb-btn is-primary"
                      data-testid="bpb-save-btn"
                      disabled={saving}
                      onClick={() => void handleSave()}
                    >
                      {saving ? s.saving : s.save}
                    </button>
                  </div>
                </div>
              </>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}
