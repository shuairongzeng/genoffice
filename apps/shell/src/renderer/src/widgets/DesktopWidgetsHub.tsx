/**
 * Desktop Widgets 2.0 Hub: compact glass toggle pill + popover controlling
 * visibility and grid-cell reservation (pin/unpin) for Briefing Card,
 * Quick Workflow Tiles, and Drop Shelf.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import type { Lang } from '@genoffice/i18n'
import { DESKTOP_WIDGET_IDS, type DesktopWidgetId } from '../../../shared/desktop-widgets-api'
import { BriefingWidget } from './BriefingWidget'
import { DropShelfWidget } from './DropShelfWidget'
import { QuickWorkflowWidget } from './QuickWorkflowWidget'
import {
  countReservedDesktopWidgets,
  readWidgetsState,
  toggleWidgetPinned,
  toggleWidgetVisibility,
  writeWidgetsState,
  type DesktopWidgetsState,
} from './desktop-widgets-state'
import { desktopWidgetStrings } from './desktop-widgets-strings'
import './desktop-widgets.css'

export interface DesktopWidgetsHubProps {
  readonly lang: Lang
  readonly onOpenButler?: () => void
  readonly onPinnedCountChange?: (count: number) => void
}

const WIDGET_LABELS: Record<DesktopWidgetId, 'widgetBriefing' | 'widgetWorkflows' | 'widgetShelf'> = {
  briefing: 'widgetBriefing',
  workflows: 'widgetWorkflows',
  shelf: 'widgetShelf',
}

export function DesktopWidgetsHub({
  lang,
  onOpenButler,
  onPinnedCountChange,
}: DesktopWidgetsHubProps): ReactElement {
  const s = desktopWidgetStrings(lang)
  const [state, setState] = useState<DesktopWidgetsState>(() => readWidgetsState())
  const [menuOpen, setMenuOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const onPinnedCountChangeRef = useRef(onPinnedCountChange)
  onPinnedCountChangeRef.current = onPinnedCountChange

  const visibleCount = DESKTOP_WIDGET_IDS.filter((id) => state[id].visible).length
  const reservedCount = countReservedDesktopWidgets(state)

  useEffect(() => {
    onPinnedCountChangeRef.current?.(reservedCount)
  }, [reservedCount])

  useEffect(() => {
    return () => {
      onPinnedCountChangeRef.current?.(0)
    }
  }, [])

  useEffect(() => {
    writeWidgetsState(state)
  }, [state])

  useEffect(() => {
    if (!menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      setMenuOpen(false)
      triggerRef.current?.focus()
    }
    const onPointerDown = (event: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [menuOpen])

  const handleToggleVisible = useCallback((id: DesktopWidgetId) => {
    setState((prev) => toggleWidgetVisibility(prev, id))
  }, [])

  const handleTogglePinned = useCallback((id: DesktopWidgetId) => {
    setState((prev) => toggleWidgetPinned(prev, id))
  }, [])

  return (
    <div
      className="dw-layer"
      data-testid="desktop-widgets-layer"
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <div className="dw-hub-anchor" ref={anchorRef}>
        <button
          ref={triggerRef}
          type="button"
          className="dw-hub-trigger"
          data-testid="desktop-widgets-hub-btn"
          aria-expanded={menuOpen}
          aria-haspopup="dialog"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <span>{s.hubButton}</span>
          <span className="dw-hub-count" data-testid="desktop-widgets-visible-count">
            {visibleCount}
          </span>
        </button>

        {menuOpen && (
          <div
            className="dw-hub-popover"
            role="dialog"
            aria-label={s.hubTitle}
            data-testid="desktop-widgets-hub-popover"
          >
            <div className="dw-hub-pop-head">
              <span className="dw-hub-pop-title">{s.hubTitle}</span>
              <button
                type="button"
                className="dw-btn dw-btn-icon"
                aria-label={s.hubClose}
                onClick={() => {
                  setMenuOpen(false)
                  triggerRef.current?.focus()
                }}
              >
                ×
              </button>
            </div>

            {DESKTOP_WIDGET_IDS.map((id) => {
              const pref = state[id]
              return (
                <div key={id} className="dw-hub-row" data-testid={`hub-row-${id}`}>
                  <span className="dw-hub-row-label">{s[WIDGET_LABELS[id]]}</span>
                  <button
                    type="button"
                    className={`dw-btn${pref.pinned ? ' dw-btn-primary' : ''}`}
                    data-testid={`hub-pin-${id}`}
                    aria-pressed={pref.pinned}
                    title={pref.pinned ? s.hubUnpin : s.hubPin}
                    onClick={() => handleTogglePinned(id)}
                  >
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M5.5 2.5h5l-.8 4 2.3 2v1.2H8.6V14l-.6.6-.6-.6V9.7H4V8.5l2.3-2-.8-4Z"
                        fill={pref.pinned ? 'currentColor' : 'none'}
                        stroke="currentColor"
                        strokeWidth="1.25"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className={`dw-btn${pref.visible ? ' dw-btn-primary' : ''}`}
                    data-testid={`hub-toggle-${id}`}
                    aria-pressed={pref.visible}
                    onClick={() => handleToggleVisible(id)}
                  >
                    {pref.visible ? s.hubHide : s.hubShow}
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="dw-stack">
        {state.briefing.visible && <BriefingWidget lang={lang} onOpenButler={onOpenButler} />}
        {state.workflows.visible && <QuickWorkflowWidget lang={lang} />}
        {state.shelf.visible && <DropShelfWidget lang={lang} />}
      </div>
    </div>
  )
}
