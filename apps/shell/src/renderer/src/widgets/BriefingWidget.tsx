/**
 * Desktop Briefing Card widget: displays the latest Butler autopilot briefing
 * summary, waiting/failed/done/todo/doc counts, quick run/cancel controls, and
 * an action to open the Chief Butler workbench.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { Lang } from '@genoffice/i18n'
import type { ButlerAutopilotState, HomeApi } from '../../../shared/home-api'
import { desktopWidgetStrings } from './desktop-widgets-strings'

export interface BriefingWidgetProps {
  readonly lang: Lang
  readonly onOpenButler?: () => void
}

/** Extract count for a briefing item kind without throwing on malformed payloads. */
function briefingCount(state: ButlerAutopilotState | null, kind: string): number {
  const latest = state?.history.find((item) => item.status === 'done' && item.briefing)
  const item = latest?.briefing?.items.find((entry) => entry.kind === kind)
  return typeof item?.count === 'number' && Number.isFinite(item.count) ? item.count : 0
}

export function BriefingWidget({ lang, onOpenButler }: BriefingWidgetProps): ReactElement {
  const s = desktopWidgetStrings(lang)
  const [state, setState] = useState<ButlerAutopilotState | null>(null)
  const [busy, setBusy] = useState(false)
  const inFlightRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    let alive = true
    const api = window.aiOffice as Partial<HomeApi>
    api.butlerAutopilotState?.().then(
      (next) => {
        if (alive && next) setState(next)
      },
      () => undefined,
    )
    const off = api.onButlerAutopilotUpdated?.((next) => {
      if (alive && next) setState(next)
    })
    return () => {
      alive = false
      mountedRef.current = false
      off?.()
    }
  }, [])

  const isRunning = busy || state?.running === true

  const handleRunNow = useCallback(async () => {
    if (inFlightRef.current || state?.running) return
    const api = window.aiOffice as Partial<HomeApi>
    if (!api.butlerAutopilotRunNow) return
    inFlightRef.current = true
    setBusy(true)
    try {
      const res = await api.butlerAutopilotRunNow()
      if (mountedRef.current && res?.state) setState(res.state)
    } catch {
      // Keep previous briefing visible on transient IPC errors.
    } finally {
      inFlightRef.current = false
      if (mountedRef.current) setBusy(false)
    }
  }, [state?.running])

  const handleCancel = useCallback(async () => {
    const api = window.aiOffice as Partial<HomeApi>
    try {
      const res = await api.butlerAutopilotCancel?.()
      if (res?.state) setState(res.state)
    } catch {
      // Non-fatal; state broadcast will reconcile.
    }
  }, [])

  const handleOpenDesk = useCallback(() => {
    if (onOpenButler) {
      onOpenButler()
      return
    }
    const api = window.aiOffice as Partial<HomeApi>
    void api.butlerOpenDesk?.({})
  }, [onOpenButler])

  const latestRecord = state?.history.find((entry) => entry.status === 'done') ?? null
  const waitingCount = briefingCount(state, 'tasks-waiting')
  const failedCount = briefingCount(state, 'tasks-failed')
  const doneCount = briefingCount(state, 'tasks-done')
  const openTodos = latestRecord?.openTodoCount ?? briefingCount(state, 'todos-open')
  const recentDocs = latestRecord?.recentDocCount ?? briefingCount(state, 'recent-docs')

  return (
    <section
      className="dw-card"
      data-testid="desktop-widget-briefing"
      aria-label={s.briefingTitle}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          isRunning
        ) {
          event.preventDefault()
          event.stopPropagation()
          void handleCancel()
        }
      }}
    >
      <div className="dw-card-head">
        <span className="dw-card-title">{s.briefingTitle}</span>
        {waitingCount > 0 && (
          <span className="dw-badge dw-badge-warn" data-testid="briefing-waiting-badge">
            {waitingCount} {s.briefingWaiting}
          </span>
        )}
        <div className="dw-head-actions">
          {isRunning ? (
            <button
              type="button"
              className="dw-btn dw-btn-danger"
              data-testid="briefing-cancel-btn"
              onClick={() => void handleCancel()}
            >
              {s.briefingCancel}
            </button>
          ) : (
            <button
              type="button"
              className="dw-btn"
              data-testid="briefing-run-btn"
              onClick={() => void handleRunNow()}
            >
              {s.briefingRefresh}
            </button>
          )}
        </div>
      </div>

      {isRunning && !latestRecord ? (
        <p className="dw-briefing-empty">{s.briefingRunning}</p>
      ) : latestRecord?.summaryText ? (
        <p className="dw-briefing-summary">{latestRecord.summaryText}</p>
      ) : (
        <p className="dw-briefing-empty">{s.briefingEmpty}</p>
      )}

      <div className="dw-metrics">
        {failedCount > 0 && (
          <span className="dw-badge dw-badge-err">
            {failedCount} {s.briefingFailed}
          </span>
        )}
        {doneCount > 0 && (
          <span className="dw-badge dw-badge-ok">
            {doneCount} {s.briefingDone}
          </span>
        )}
        <span className="dw-badge">
          {openTodos} {s.briefingTodos}
        </span>
        <span className="dw-badge">
          {recentDocs} {s.briefingDocs}
        </span>
      </div>

      <div className="dw-briefing-foot">
        <button
          type="button"
          className="dw-btn dw-btn-primary"
          data-testid="briefing-open-desk-btn"
          onClick={handleOpenDesk}
        >
          {s.briefingOpenDesk}
        </button>
      </div>
    </section>
  )
}
