/**
 * Workflow Studio Lite drawer for Butler Desk.
 *
 * Provides:
 * - Built-in recipe cards + Custom JSON editor with strict schema/DAG/path errors.
 * - Dynamic parameter override form adapting to selected recipe actions.
 * - `--dry-run` preview diff showing topological step order & before/after params.
 * - Single-flight Run Now with client + server deduplication and Escape cancellation.
 * - Live step status badges & expandable output/error logs.
 * - Failed/cancelled run retry & resume-from-failed-step.
 * - Per-recipe schedule toggle (daily HH:MM / interval / 5-field cron).
 *
 * All untrusted strings are rendered strictly via React text nodes.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { htmlDir } from '@genoffice/i18n'
import {
  BUTLER_WORKFLOW_ALLOWED_INTERVALS,
  isValidWorkflowDailyTime,
  validateCronExpr,
  type ButlerWorkflowDryRunResult,
  type ButlerWorkflowOverrides,
  type ButlerWorkflowRunRecord,
  type ButlerWorkflowScheduleConfig,
  type ButlerWorkflowScheduleMode,
  type ButlerWorkflowStepStatus,
  type ButlerWorkflowStudioSnapshot,
} from '../../shared/butler-workflow-api'
import type { HomeApi } from '../../shared/home-api'
import { getWorkflowTranslator, type WorkflowStringKey } from './butler-workflow-strings'
import { useI18n } from './locale'
import './butler-workflow.css'

export interface ButlerWorkflowDrawerProps {
  readonly open: boolean
  readonly onClose: () => void
}

const CUSTOM_RECIPE_KEY = '__custom__'

const EMPTY_SNAPSHOT: ButlerWorkflowStudioSnapshot = {
  workspaceRoot: '',
  recipes: [],
  presets: [],
  schedules: [],
  activeRun: null,
  history: [],
}

function getApi(): Partial<HomeApi> | undefined {
  if (typeof window === 'undefined') return undefined
  return window.aiOffice as Partial<HomeApi> | undefined
}

function formatTs(ts: number | null): string {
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

function stepStatusKey(status: ButlerWorkflowStepStatus): WorkflowStringKey {
  switch (status) {
    case 'running':
      return 'statusRunning'
    case 'ok':
      return 'statusOk'
    case 'skipped':
      return 'statusSkipped'
    case 'cancelled':
      return 'statusCancelled'
    case 'error':
      return 'statusError'
    case 'timeout':
      return 'statusTimeout'
    default:
      return 'statusPending'
  }
}

function runStatusKey(status: ButlerWorkflowRunRecord['status']): WorkflowStringKey {
  switch (status) {
    case 'running':
      return 'statusRunning'
    case 'ok':
      return 'statusOk'
    case 'cancelled':
      return 'statusCancelled'
    case 'error':
      return 'statusError'
    default:
      return 'statusPending'
  }
}

export function ButlerWorkflowDrawer({
  open,
  onClose,
}: ButlerWorkflowDrawerProps): React.JSX.Element | null {
  const { lang } = useI18n()
  const t = useMemo(() => getWorkflowTranslator(lang), [lang])

  const [snapshot, setSnapshot] = useState<ButlerWorkflowStudioSnapshot>(EMPTY_SNAPSHOT)
  const [selectedId, setSelectedId] = useState<string>('')
  const [customJson, setCustomJson] = useState<string>('')
  const [overrides, setOverrides] = useState<ButlerWorkflowOverrides>({})
  const [dryRunResult, setDryRunResult] = useState<ButlerWorkflowDryRunResult | null>(null)
  const [expandedLogs, setExpandedLogs] = useState<ReadonlySet<string>>(() => new Set())
  const [notice, setNotice] = useState<{
    readonly kind: 'ok' | 'warn' | 'error'
    readonly text: string
  } | null>(null)
  const [busyDryRun, setBusyDryRun] = useState(false)
  const [busyRun, setBusyRun] = useState(false)
  const [busySaveSchedule, setBusySaveSchedule] = useState(false)

  // Local schedule editor draft synchronized whenever the selected recipe changes.
  const [schedEnabled, setSchedEnabled] = useState(false)
  const [schedMode, setSchedMode] = useState<ButlerWorkflowScheduleMode>('off')
  const [schedDailyTime, setSchedDailyTime] = useState('09:00')
  const [schedInterval, setSchedInterval] = useState(60)
  const [schedCron, setSchedCron] = useState('0 9 * * 1-5')

  const runGuardRef = useRef(false)
  const activeRunRef = useRef<ButlerWorkflowRunRecord | null>(null)
  activeRunRef.current = snapshot.activeRun

  const syncScheduleDraft = useCallback((cfg: ButlerWorkflowScheduleConfig | undefined) => {
    if (!cfg) {
      setSchedEnabled(false)
      setSchedMode('off')
      setSchedDailyTime('09:00')
      setSchedInterval(60)
      setSchedCron('0 9 * * 1-5')
      return
    }
    setSchedEnabled(cfg.enabled)
    setSchedMode(cfg.mode)
    setSchedDailyTime(cfg.dailyTime)
    setSchedInterval(cfg.intervalMinutes)
    setSchedCron(cfg.cronExpr)
  }, [])

  useEffect(() => {
    if (!open) return
    const api = getApi()
    if (typeof api?.butlerWorkflowState !== 'function') {
      setNotice({ kind: 'warn', text: t('apiUnavailable') })
      return
    }
    let alive = true
    void api
      .butlerWorkflowState()
      .then((next) => {
        if (!alive) return
        setSnapshot(next)
        setSelectedId((prev) => {
          if (prev) return prev
          const first = next.recipes[0]?.id ?? CUSTOM_RECIPE_KEY
          const sched = next.schedules.find((s) => s.recipeId === first)
          syncScheduleDraft(sched)
          if (sched?.overrides) setOverrides({ ...sched.overrides })
          return first
        })
      })
      .catch((err) => {
        if (alive) setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
      })

    const unsub =
      typeof api.onButlerWorkflowUpdated === 'function'
        ? api.onButlerWorkflowUpdated((next) => {
            if (alive) setSnapshot(next)
          })
        : undefined
    return () => {
      alive = false
      unsub?.()
    }
  }, [open, syncScheduleDraft, t])

  const isCustom = selectedId === CUSTOM_RECIPE_KEY
  const selectedRecipe = useMemo(
    () => (isCustom ? undefined : snapshot.recipes.find((r) => r.id === selectedId)),
    [isCustom, selectedId, snapshot.recipes],
  )
  const selectedSchedule = useMemo(
    () => (isCustom ? undefined : snapshot.schedules.find((s) => s.recipeId === selectedId)),
    [isCustom, selectedId, snapshot.schedules],
  )

  const handleSelectRecipe = useCallback(
    (id: string) => {
      setSelectedId(id)
      setDryRunResult(null)
      setNotice(null)
      if (id === CUSTOM_RECIPE_KEY) {
        setOverrides({})
        return
      }
      const sched = snapshot.schedules.find((s) => s.recipeId === id)
      syncScheduleDraft(sched)
      setOverrides(sched?.overrides ? { ...sched.overrides } : {})
    },
    [snapshot.schedules, syncScheduleDraft],
  )

  const handleCancel = useCallback(async () => {
    const api = getApi()
    if (typeof api?.butlerWorkflowCancel !== 'function') return
    try {
      const res = await api.butlerWorkflowCancel()
      setSnapshot(res.snapshot)
      if (res.cancelled) {
        setNotice({ kind: 'warn', text: t('cancelledNotice') })
      }
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }, [t])

  // Escape cancels an active in-flight run first; otherwise closes the drawer.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      if (activeRunRef.current) {
        void handleCancel()
      } else {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [handleCancel, onClose, open])

  const buildRequest = useCallback(
    () =>
      isCustom
        ? { customRecipeJson: customJson, overrides }
        : { recipeId: selectedId, overrides },
    [customJson, isCustom, overrides, selectedId],
  )

  const handleDryRun = useCallback(async () => {
    const api = getApi()
    if (typeof api?.butlerWorkflowDryRun !== 'function' || busyDryRun) return
    setBusyDryRun(true)
    setNotice(null)
    try {
      const res = await api.butlerWorkflowDryRun(buildRequest())
      setDryRunResult(res)
      if (!res.ok && res.error) {
        setNotice({ kind: 'error', text: res.error })
      }
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusyDryRun(false)
    }
  }, [buildRequest, busyDryRun])

  const handleRun = useCallback(async () => {
    const api = getApi()
    if (typeof api?.butlerWorkflowRun !== 'function' || runGuardRef.current) return
    runGuardRef.current = true
    setBusyRun(true)
    setNotice(null)
    try {
      const res = await api.butlerWorkflowRun(buildRequest())
      setSnapshot(res.snapshot)
      if (res.deduped) {
        setNotice({ kind: 'warn', text: t('dedupedNotice') })
      } else if (res.cancelled) {
        setNotice({ kind: 'warn', text: t('cancelledNotice') })
      } else if (res.ok) {
        setNotice({ kind: 'ok', text: t('completedNotice') })
      } else {
        setNotice({ kind: 'error', text: res.error || t('statusError') })
      }
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      runGuardRef.current = false
      setBusyRun(false)
    }
  }, [buildRequest, t])

  const handleResume = useCallback(
    async (runId: string) => {
      const api = getApi()
      if (typeof api?.butlerWorkflowResume !== 'function' || runGuardRef.current) return
      runGuardRef.current = true
      setBusyRun(true)
      setNotice(null)
      try {
        const res = await api.butlerWorkflowResume({ runId })
        setSnapshot(res.snapshot)
        if (res.deduped) {
          setNotice({ kind: 'warn', text: t('dedupedNotice') })
        } else if (res.cancelled) {
          setNotice({ kind: 'warn', text: t('cancelledNotice') })
        } else if (res.ok) {
          setNotice({ kind: 'ok', text: t('completedNotice') })
        } else {
          setNotice({ kind: 'error', text: res.error || t('statusError') })
        }
      } catch (err) {
        setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
      } finally {
        runGuardRef.current = false
        setBusyRun(false)
      }
    },
    [t],
  )

  const handleSaveSchedule = useCallback(async () => {
    if (isCustom || !selectedId) return
    const api = getApi()
    if (typeof api?.butlerWorkflowScheduleSave !== 'function' || busySaveSchedule) return
    if (schedMode === 'daily' && !isValidWorkflowDailyTime(schedDailyTime)) {
      setNotice({ kind: 'error', text: `Invalid daily time "${schedDailyTime}" (expected HH:MM).` })
      return
    }
    if (schedMode === 'cron') {
      const check = validateCronExpr(schedCron)
      if (!check.ok) {
        setNotice({ kind: 'error', text: check.error })
        return
      }
    }
    setBusySaveSchedule(true)
    setNotice(null)
    try {
      const res = await api.butlerWorkflowScheduleSave({
        recipeId: selectedId,
        enabled: schedEnabled && schedMode !== 'off',
        mode: schedMode,
        dailyTime: schedDailyTime,
        intervalMinutes: schedInterval,
        cronExpr: schedCron,
        overrides,
      })
      setSnapshot(res.snapshot)
      if (res.ok) {
        setNotice({ kind: 'ok', text: t('scheduleSaved') })
      } else {
        setNotice({ kind: 'error', text: res.error || 'Failed to save schedule.' })
      }
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusySaveSchedule(false)
    }
  }, [busySaveSchedule, isCustom, overrides, schedCron, schedDailyTime, schedEnabled, schedInterval, schedMode, selectedId, t])

  const toggleLog = useCallback((key: string) => {
    setExpandedLogs((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  if (!open) return null

  const activeRun = snapshot.activeRun
  const isRunning = activeRun !== null
  const editableFields = isCustom
    ? (['inputDir', 'outDir', 'outFile', 'preset'] as const)
    : (selectedRecipe?.editableFields ?? [])
  const currentSteps = activeRun?.steps ?? snapshot.history[0]?.steps ?? []

  return (
    <div
      className="bws-overlay"
      dir={htmlDir(lang)}
      data-testid="bws-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isRunning) onClose()
      }}
    >
      <div className="bws-drawer" role="dialog" aria-modal="true" data-testid="bws-drawer">
        <header className="bws-header">
          <h2 className="bws-title">{t('drawerTitle')}</h2>
          <div className="bws-header-actions">
            {isRunning && (
              <button
                type="button"
                className="bws-btn is-compact is-danger"
                data-testid="bws-header-cancel-btn"
                onClick={() => void handleCancel()}
              >
                {t('btnCancel')}
              </button>
            )}
            <button
              type="button"
              className="bws-btn is-compact"
              data-testid="bws-close-btn"
              onClick={onClose}
            >
              {t('close')}
            </button>
          </div>
        </header>

        {notice && (
          <div
            className={`bws-notice is-${notice.kind}`}
            role={notice.kind === 'error' ? 'alert' : 'status'}
            data-testid="bws-notice"
          >
            {notice.text}
          </div>
        )}

        <div className="bws-body">
          {/* 1. Recipe Cards */}
          <section className="bws-section" data-testid="bws-recipes-section">
            <h3 className="bws-section-title">{t('recipesTitle')}</h3>
            <div className="bws-recipe-grid">
              {snapshot.recipes.map((recipe) => {
                const sched = snapshot.schedules.find((s) => s.recipeId === recipe.id)
                return (
                  <button
                    key={recipe.id}
                    type="button"
                    className={`bws-recipe-card${selectedId === recipe.id ? ' is-selected' : ''}`}
                    data-testid={`bws-recipe-card-${recipe.id}`}
                    onClick={() => handleSelectRecipe(recipe.id)}
                  >
                    <span className="bws-recipe-name">{recipe.name}</span>
                    {recipe.description && (
                      <span className="bws-recipe-desc">{recipe.description}</span>
                    )}
                    <span className="bws-recipe-meta">
                      {recipe.steps.length} steps
                      {sched?.enabled && (
                        <>
                          {' · '}
                          <span className="bws-badge is-ok" data-testid={`bws-sched-badge-${recipe.id}`}>
                            {sched.mode}
                          </span>
                        </>
                      )}
                    </span>
                  </button>
                )
              })}
              <button
                type="button"
                className={`bws-recipe-card${isCustom ? ' is-selected' : ''}`}
                data-testid="bws-recipe-card-custom"
                onClick={() => handleSelectRecipe(CUSTOM_RECIPE_KEY)}
              >
                <span className="bws-recipe-name">{t('customRecipeLabel')}</span>
                <span className="bws-recipe-desc">{t('customRecipeDesc')}</span>
                <span className="bws-recipe-meta">JSON</span>
              </button>
            </div>
          </section>

          {/* 2. Dynamic Parameter Override Form / Custom JSON */}
          <section className="bws-section" data-testid="bws-params-section">
            <h3 className="bws-section-title">{t('paramsTitle')}</h3>
            {isCustom && (
              <textarea
                className="bws-textarea"
                data-testid="bws-custom-json-input"
                value={customJson}
                placeholder={t('customJsonPlaceholder')}
                onChange={(e) => setCustomJson(e.target.value)}
              />
            )}
            <div className="bws-form-grid">
              {editableFields.includes('inputDir') && (
                <label className="bws-field">
                  <span>{t('inputDir')}</span>
                  <input
                    type="text"
                    className="bws-input"
                    data-testid="bws-param-inputDir"
                    value={overrides.inputDir ?? ''}
                    placeholder="inputs"
                    onChange={(e) => setOverrides((p) => ({ ...p, inputDir: e.target.value }))}
                  />
                </label>
              )}
              {editableFields.includes('outDir') && (
                <label className="bws-field">
                  <span>{t('outDir')}</span>
                  <input
                    type="text"
                    className="bws-input"
                    data-testid="bws-param-outDir"
                    value={overrides.outDir ?? ''}
                    placeholder="sanitized"
                    onChange={(e) => setOverrides((p) => ({ ...p, outDir: e.target.value }))}
                  />
                </label>
              )}
              {editableFields.includes('outFile') && (
                <label className="bws-field">
                  <span>{t('outFile')}</span>
                  <input
                    type="text"
                    className="bws-input"
                    data-testid="bws-param-outFile"
                    value={overrides.outFile ?? ''}
                    placeholder="summary.json"
                    onChange={(e) => setOverrides((p) => ({ ...p, outFile: e.target.value }))}
                  />
                </label>
              )}
              {editableFields.includes('preset') && (
                <label className="bws-field">
                  <span>{t('layoutPreset')}</span>
                  <select
                    className="bws-select"
                    data-testid="bws-param-preset"
                    value={overrides.preset ?? ''}
                    onChange={(e) =>
                      setOverrides((p) => ({ ...p, preset: e.target.value || undefined }))
                    }
                  >
                    <option value="">(default)</option>
                    {snapshot.presets.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <div className="bws-actions">
              <button
                type="button"
                className="bws-btn"
                data-testid="bws-dry-run-btn"
                disabled={busyDryRun || !selectedId}
                onClick={() => void handleDryRun()}
              >
                {t('btnDryRun')}
              </button>
              <button
                type="button"
                className="bws-btn is-primary"
                data-testid="bws-run-btn"
                disabled={busyRun || isRunning || !selectedId}
                onClick={() => void handleRun()}
              >
                {isRunning || busyRun ? t('btnRunning') : t('btnRun')}
              </button>
              {isRunning && (
                <button
                  type="button"
                  className="bws-btn is-danger"
                  data-testid="bws-cancel-btn"
                  onClick={() => void handleCancel()}
                >
                  {t('btnCancel')}
                </button>
              )}
            </div>
          </section>

          {/* 3. Dry-Run Preview Diff */}
          {dryRunResult && (
            <section className="bws-section" data-testid="bws-dry-run-section">
              <div className="bws-section-head">
                <h3 className="bws-section-title">{t('dryRunTitle')}</h3>
                <span className={`bws-badge is-${dryRunResult.ok ? 'ok' : 'error'}`}>
                  {dryRunResult.status}
                </span>
              </div>
              {dryRunResult.order.length > 0 && (
                <div className="bws-hint">
                  {t('dryRunOrder')}: {dryRunResult.order.join(' → ')}
                </div>
              )}
              {dryRunResult.ok && dryRunResult.diffs.length === 0 && (
                <div className="bws-hint">{t('dryRunNoDiff')}</div>
              )}
              {dryRunResult.diffs.length > 0 && (
                <table className="bws-diff-table" data-testid="bws-dry-run-diff-table">
                  <thead>
                    <tr>
                      <th>Step</th>
                      <th>{t('diffField')}</th>
                      <th>{t('diffBefore')}</th>
                      <th>{t('diffAfter')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dryRunResult.diffs.map((d) => (
                      <tr key={`${d.stepId}:${d.field}`}>
                        <td>{d.stepId}</td>
                        <td>{d.field}</td>
                        <td>{d.before}</td>
                        <td className="bws-diff-after">{d.after}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {dryRunResult.issues.length > 0 && (
                <pre className="bws-log-pre" data-testid="bws-dry-run-issues">
                  {dryRunResult.issues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join('\n')}
                </pre>
              )}
            </section>
          )}

          {/* 4. Schedule Toggle (Daily Time / Interval / Cron) */}
          {!isCustom && selectedRecipe && (
            <section className="bws-section" data-testid="bws-schedule-section">
              <div className="bws-section-head">
                <h3 className="bws-section-title">{t('scheduleTitle')}</h3>
                <label className="bws-row">
                  <input
                    type="checkbox"
                    data-testid="bws-schedule-enable"
                    checked={schedEnabled}
                    onChange={(e) => {
                      const next = e.target.checked
                      setSchedEnabled(next)
                      if (next && schedMode === 'off') setSchedMode('daily')
                    }}
                  />
                  <span>{t('scheduleEnable')}</span>
                </label>
              </div>
              <div className="bws-form-grid">
                <label className="bws-field">
                  <span>Mode</span>
                  <select
                    className="bws-select"
                    data-testid="bws-schedule-mode"
                    value={schedMode}
                    onChange={(e) => setSchedMode(e.target.value as ButlerWorkflowScheduleMode)}
                  >
                    <option value="off">{t('modeOff')}</option>
                    <option value="daily">{t('modeDaily')}</option>
                    <option value="interval">{t('modeInterval')}</option>
                    <option value="cron">{t('modeCron')}</option>
                  </select>
                </label>
                {schedMode === 'daily' && (
                  <label className="bws-field">
                    <span>{t('dailyTimeLabel')}</span>
                    <input
                      type="text"
                      className="bws-input"
                      data-testid="bws-schedule-daily-time"
                      value={schedDailyTime}
                      placeholder="09:00"
                      onChange={(e) => setSchedDailyTime(e.target.value)}
                    />
                  </label>
                )}
                {schedMode === 'interval' && (
                  <label className="bws-field">
                    <span>{t('intervalLabel')}</span>
                    <select
                      className="bws-select"
                      data-testid="bws-schedule-interval"
                      value={schedInterval}
                      onChange={(e) => setSchedInterval(Number(e.target.value))}
                    >
                      {BUTLER_WORKFLOW_ALLOWED_INTERVALS.filter((v) => v > 0).map((min) => (
                        <option key={min} value={min}>
                          {min} min
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {schedMode === 'cron' && (
                  <label className="bws-field">
                    <span>{t('cronLabel')}</span>
                    <input
                      type="text"
                      className="bws-input"
                      data-testid="bws-schedule-cron"
                      value={schedCron}
                      placeholder="0 9 * * 1-5"
                      onChange={(e) => setSchedCron(e.target.value)}
                    />
                    <span className="bws-hint">{t('cronHint')}</span>
                  </label>
                )}
              </div>
              <div className="bws-row">
                <span className="bws-hint" data-testid="bws-schedule-next">
                  {t('nextRunLabel')}: {formatTs(selectedSchedule?.nextRunAt ?? null)}
                </span>
                <button
                  type="button"
                  className="bws-btn is-primary is-compact"
                  data-testid="bws-schedule-save-btn"
                  disabled={busySaveSchedule}
                  onClick={() => void handleSaveSchedule()}
                >
                  {t('btnSaveSchedule')}
                </button>
              </div>
            </section>
          )}

          {/* 5. Live Step Status & Logs */}
          {currentSteps.length > 0 && (
            <section className="bws-section" data-testid="bws-steps-section">
              <div className="bws-section-head">
                <h3 className="bws-section-title">{t('activeRunTitle')}</h3>
                {activeRun ? (
                  <span className="bws-badge is-running">{t('statusRunning')}</span>
                ) : (
                  snapshot.history[0] && (
                    <span
                      className={`bws-badge is-${snapshot.history[0].lockReleased ? 'ok' : 'error'}`}
                    >
                      {snapshot.history[0].lockReleased ? t('lockReleased') : t('lockHeld')}
                    </span>
                  )
                )}
              </div>
              <div className="bws-step-list">
                {currentSteps.map((step) => {
                  const logKey = `${activeRun?.runId ?? snapshot.history[0]?.runId ?? 'cur'}:${step.stepId}`
                  const expanded = expandedLogs.has(logKey)
                  const hasDetail = Boolean(step.outputPreview || step.error)
                  return (
                    <div key={step.stepId} className="bws-step-row" data-testid={`bws-step-${step.stepId}`}>
                      <div className="bws-step-head">
                        <span>
                          <span className="bws-step-id">{step.stepId}</span>{' '}
                          <span className="bws-hint">({step.action})</span>
                        </span>
                        <span className="bws-actions">
                          {step.resumedFromCache && (
                            <span className="bws-badge is-accent">{t('cachedStep')}</span>
                          )}
                          <span className={`bws-badge is-${step.status}`}>
                            {t(stepStatusKey(step.status))}
                          </span>
                          <span className="bws-hint">{step.durationMs}ms</span>
                        </span>
                      </div>
                      {step.error && <pre className="bws-log-pre">{step.error}</pre>}
                      {hasDetail && (
                        <div>
                          <button
                            type="button"
                            className="bws-btn is-compact"
                            onClick={() => toggleLog(logKey)}
                          >
                            {expanded ? t('hideLogs') : t('showLogs')}
                          </button>
                          {expanded && step.outputPreview && (
                            <pre className="bws-log-pre" style={{ marginTop: 6 }}>
                              {step.outputPreview}
                            </pre>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          {/* 6. Run History & Failed-Step Resume */}
          <section className="bws-section" data-testid="bws-history-section">
            <h3 className="bws-section-title">{t('historyTitle')}</h3>
            {snapshot.history.length === 0 ? (
              <p className="bws-empty">{t('noHistory')}</p>
            ) : (
              snapshot.history.map((run) => {
                const canResume = run.status === 'error' || run.status === 'cancelled'
                return (
                  <div key={run.runId} className="bws-history-card" data-testid={`bws-history-${run.runId}`}>
                    <div className="bws-history-head">
                      <span>
                        <strong>{run.recipeName}</strong>{' '}
                        <span className="bws-hint">({run.trigger})</span>
                      </span>
                      <span className="bws-actions">
                        <span className={`bws-badge is-${run.status}`}>
                          {t(runStatusKey(run.status))}
                        </span>
                      </span>
                    </div>
                    <div className="bws-history-meta">
                      <span>{formatTs(run.startedAt)}</span>
                      <span>{run.durationMs}ms</span>
                      <span>{run.lockReleased ? t('lockReleased') : t('lockHeld')}</span>
                      {run.cleanedTempFiles.length > 0 && (
                        <span>
                          {t('tempCleaned')}: {run.cleanedTempFiles.length}
                        </span>
                      )}
                      {run.resumedFromStepId && (
                        <span className="bws-badge is-accent">
                          {t('resumedFrom')}: {run.resumedFromStepId}
                        </span>
                      )}
                    </div>
                    {run.error && <div className="bws-hint">{run.error}</div>}
                    {canResume && (
                      <div className="bws-actions">
                        <button
                          type="button"
                          className="bws-btn is-compact is-primary"
                          data-testid={`bws-resume-btn-${run.runId}`}
                          disabled={isRunning || busyRun}
                          onClick={() => void handleResume(run.runId)}
                        >
                          {t('btnResume')}
                          {run.failedStepId ? ` (${run.failedStepId})` : ''}
                        </button>
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
