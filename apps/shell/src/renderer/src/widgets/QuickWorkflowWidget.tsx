/**
 * Desktop Quick Workflow Tiles widget: one-click triggers for built-in
 * declarative workflow recipes with live running/done/cancelled/error badges,
 * synchronous double-click deduplication, and AbortSignal cancellation.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { Lang } from '@genoffice/i18n'
import type {
  QuickWorkflowRunStatus,
  QuickWorkflowSummary,
} from '../../../shared/desktop-widgets-api'
import type { HomeApi } from '../../../shared/home-api'
import { desktopWidgetStrings } from './desktop-widgets-strings'

export interface QuickWorkflowWidgetProps {
  readonly lang: Lang
}

interface TileState {
  readonly status: QuickWorkflowRunStatus
  readonly durationMs?: number
  readonly error?: string
  readonly deduped?: boolean
}

const FALLBACK_WORKFLOWS: readonly QuickWorkflowSummary[] = [
  {
    id: 'batch-doc-sanitize',
    name: 'Batch Document Sanitize & Manifest',
    stepCount: 2,
  },
  {
    id: 'desktop-window-layout',
    name: 'Desktop Window Layout Preset',
    stepCount: 2,
  },
  {
    id: 'open-docs-summary',
    name: 'Open Documents Summary Report',
    stepCount: 2,
  },
]

export function QuickWorkflowWidget({ lang }: QuickWorkflowWidgetProps): ReactElement {
  const s = desktopWidgetStrings(lang)
  const [workflows, setWorkflows] = useState<readonly QuickWorkflowSummary[]>([])
  const [tileStates, setTileStates] = useState<Readonly<Record<string, TileState>>>({})
  // Synchronous lock ref prevents duplicate runs on rapid double-clicks before state flushes.
  const inFlightRef = useRef<Set<string>>(new Set())
  const controllersRef = useRef<Map<string, AbortController>>(new Map())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    let alive = true
    const api = window.aiOffice as Partial<HomeApi>
    if (!api.workflowsList) {
      setWorkflows(FALLBACK_WORKFLOWS)
      return () => {
        mountedRef.current = false
      }
    }
    api.workflowsList().then(
      (list) => {
        if (!alive) return
        setWorkflows(Array.isArray(list) && list.length > 0 ? list : FALLBACK_WORKFLOWS)
      },
      () => {
        if (alive) setWorkflows(FALLBACK_WORKFLOWS)
      },
    )
    return () => {
      alive = false
      mountedRef.current = false
      for (const controller of controllersRef.current.values()) {
        controller.abort()
      }
      controllersRef.current.clear()
    }
  }, [])

  const updateTile = useCallback((recipeId: string, next: TileState) => {
    if (!mountedRef.current) return
    setTileStates((prev) => ({ ...prev, [recipeId]: next }))
  }, [])

  const handleRun = useCallback(
    async (recipeId: string) => {
      if (inFlightRef.current.has(recipeId)) {
        updateTile(recipeId, { status: 'running', deduped: true })
        return
      }
      const api = window.aiOffice as Partial<HomeApi>
      if (!api.workflowsRun) return

      const controller = new AbortController()
      inFlightRef.current.add(recipeId)
      controllersRef.current.set(recipeId, controller)
      updateTile(recipeId, { status: 'running' })

      try {
        const result = await api.workflowsRun(recipeId)
        if (controller.signal.aborted) {
          updateTile(recipeId, { status: 'cancelled' })
          return
        }
        if (result?.deduped) {
          updateTile(recipeId, { status: 'running', deduped: true })
          return
        }
        updateTile(recipeId, {
          status: result?.status === 'ok' ? 'ok' : result?.status === 'cancelled' ? 'cancelled' : 'error',
          durationMs: result?.durationMs,
          ...(result?.error ? { error: result.error } : {}),
        })
      } catch (err) {
        if (controller.signal.aborted) {
          updateTile(recipeId, { status: 'cancelled' })
        } else {
          updateTile(recipeId, {
            status: 'error',
            error: err instanceof Error ? err.message : String(err),
          })
        }
      } finally {
        if (controllersRef.current.get(recipeId) === controller) {
          controllersRef.current.delete(recipeId)
        }
        inFlightRef.current.delete(recipeId)
      }
    },
    [updateTile],
  )

  const handleCancel = useCallback(
    async (recipeId: string) => {
      controllersRef.current.get(recipeId)?.abort()
      const api = window.aiOffice as Partial<HomeApi>
      try {
        await api.workflowsCancel?.(recipeId)
      } catch {
        // State settles via the run promise or local abort flag.
      }
      updateTile(recipeId, { status: 'cancelled' })
    },
    [updateTile],
  )

  const renderBadge = (state: TileState | undefined): ReactElement | null => {
    if (!state || state.status === 'idle') return null
    if (state.status === 'running') {
      return (
        <span className="dw-badge dw-badge-accent">
          {state.deduped ? s.workflowsDeduped : s.workflowsRunning}
        </span>
      )
    }
    if (state.status === 'ok') {
      return <span className="dw-badge dw-badge-ok">{s.workflowsDone}</span>
    }
    if (state.status === 'cancelled') {
      return <span className="dw-badge dw-badge-warn">{s.workflowsCancelled}</span>
    }
    return <span className="dw-badge dw-badge-err">{s.workflowsError}</span>
  }

  return (
    <section
      className="dw-card"
      data-testid="desktop-widget-workflows"
      aria-label={s.workflowsTitle}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <div className="dw-card-head">
        <span className="dw-card-title">{s.workflowsTitle}</span>
        <span className="dw-badge">{workflows.length}</span>
      </div>

      {workflows.length === 0 ? (
        <p className="dw-briefing-empty">{s.workflowsEmpty}</p>
      ) : (
        <div className="dw-wf-list">
          {workflows.map((wf) => {
            const tile = tileStates[wf.id]
            const running = tile?.status === 'running'
            return (
              <div
                key={wf.id}
                className="dw-wf-tile"
                data-testid={`workflow-tile-${wf.id}`}
                data-status={tile?.status ?? 'idle'}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Escape' &&
                    !event.defaultPrevented &&
                    !event.nativeEvent.isComposing &&
                    running
                  ) {
                    event.preventDefault()
                    event.stopPropagation()
                    void handleCancel(wf.id)
                  }
                }}
              >
                <button
                  type="button"
                  className="dw-wf-main"
                  data-testid={`workflow-run-${wf.id}`}
                  aria-busy={running}
                  onClick={() => void handleRun(wf.id)}
                >
                  <span className="dw-wf-name" title={wf.description ?? wf.name}>
                    {wf.name}
                  </span>
                  <span className="dw-wf-meta">
                    <span>{s.workflowsSteps.replace('{n}', String(wf.stepCount))}</span>
                    {tile?.durationMs !== undefined && tile.status === 'ok' && (
                      <span>{tile.durationMs}ms</span>
                    )}
                  </span>
                </button>
                {renderBadge(tile)}
                {running ? (
                  <button
                    type="button"
                    className="dw-btn dw-btn-danger"
                    data-testid={`workflow-cancel-${wf.id}`}
                    onClick={() => void handleCancel(wf.id)}
                  >
                    {s.workflowsCancel}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="dw-btn"
                    aria-label={`${s.workflowsRun} ${wf.name}`}
                    onClick={() => void handleRun(wf.id)}
                  >
                    {s.workflowsRun}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
