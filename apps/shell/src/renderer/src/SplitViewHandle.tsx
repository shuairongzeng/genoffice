import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactElement, RefObject } from 'react'
import type { Lang } from '@genoffice/i18n'
import {
  SPLIT_DEFAULT_RATIO,
  SPLIT_DIVIDER_WIDTH,
  SPLIT_KEYBOARD_LARGE_STEP,
  SPLIT_KEYBOARD_STEP,
  SPLIT_MAX_RATIO,
  SPLIT_MIN_RATIO,
  clampSplitViewRatio,
  formatSplitRatioPercentages,
  isNarrowSplitViewport,
  resolveSplitViewResizeCommit,
  stepSplitViewRatio,
  type SplitViewPane,
} from '../../shared/split-view-layout'
import { useI18n } from './locale'
import { splitViewStrings } from './split-view-strings'
import './split-view.css'

export interface SplitViewHandleProps {
  ratio: number
  activePane: SplitViewPane
  containerRef: RefObject<HTMLDivElement | null>
  /** Optional explicit container width override (also observed via ResizeObserver). */
  viewportWidth?: number
  /** Whether split view is currently active; turning false mid-drag cancels cleanly. */
  splitActive?: boolean
  onRatioChange: (ratio: number, commit: boolean) => void
  onFocusPane?: (side: SplitViewPane) => void
  onSwap?: () => void
  onClose?: () => void
  lang?: Lang
}

export interface SplitViewToggleTriggerProps {
  active: boolean
  disabled?: boolean
  lang?: Lang
  onToggle: () => void
}

function SwapGlyph(): ReactElement {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 5.5h11m0 0L11 3m2.5 2.5L11 8M13.5 10.5h-11m0 0L5 8m-2.5 2.5L5 13"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CloseGlyph(): ReactElement {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 4l8 8M12 4l-8 8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

function SplitToggleGlyph(): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.75" y="2.5" width="12.5" height="11" rx="2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 2.5v11" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

/** Standalone toggle trigger button for entering or exiting dual-pane split view. */
export function SplitViewToggleTrigger({
  active,
  disabled = false,
  lang,
  onToggle,
}: SplitViewToggleTriggerProps): ReactElement {
  const i18n = useI18n()
  const strings = splitViewStrings(lang ?? i18n.lang)
  const label = disabled
    ? strings.needTwoTabs
    : active
      ? strings.toggleSplitClose
      : strings.toggleSplitOpen
  return (
    <button
      type="button"
      className={`split-view-toggle-btn${active ? ' is-active' : ''}`}
      data-testid="split-view-toggle-trigger"
      aria-pressed={active}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onToggle}
    >
      <SplitToggleGlyph />
    </button>
  )
}

/**
 * Dual-pane split-view overlay: draws the active-pane accent indicator,
 * draggable & keyboard-accessible divider with Escape-to-cancel recovery,
 * inline swap/close controls, live ratio badge, and narrow-window fallback bar.
 */
export function SplitViewHandle({
  ratio,
  activePane,
  containerRef,
  viewportWidth,
  splitActive = true,
  onRatioChange,
  onFocusPane,
  onSwap,
  onClose,
  lang,
}: SplitViewHandleProps): ReactElement | null {
  const i18n = useI18n()
  const strings = splitViewStrings(lang ?? i18n.lang)
  const [measuredWidth, setMeasuredWidth] = useState<number>(() => {
    if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth)) return viewportWidth
    return containerRef.current?.getBoundingClientRect().width ?? 1200
  })
  const [dragging, setDragging] = useState(false)
  const [dragRatio, setDragRatio] = useState<number | null>(null)
  const [showKeyboardRatio, setShowKeyboardRatio] = useState(false)

  const draggingRef = useRef(false)
  const dragStartRatioRef = useRef(clampSplitViewRatio(ratio))
  const latestRatioRef = useRef(clampSplitViewRatio(ratio))
  const pointerIdRef = useRef<number | null>(null)
  const dividerRef = useRef<HTMLDivElement | null>(null)
  const rafIdRef = useRef<number | null>(null)
  const keyBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)

  const effectiveWidth =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth)
      ? viewportWidth
      : measuredWidth
  const narrow = isNarrowSplitViewport(effectiveWidth)
  const availableWidth = Math.max(0, effectiveWidth - SPLIT_DIVIDER_WIDTH)
  const clampedPropRatio = clampSplitViewRatio(ratio, narrow ? undefined : availableWidth)

  if (!draggingRef.current) {
    latestRatioRef.current = clampedPropRatio
  }

  const cancelScheduledFrame = useCallback(() => {
    if (rafIdRef.current !== null) {
      cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
    }
  }, [])

  const releaseCaptureSafely = useCallback(() => {
    const pid = pointerIdRef.current
    const el = dividerRef.current
    pointerIdRef.current = null
    if (pid === null || !el) return
    try {
      if (el.hasPointerCapture?.(pid)) {
        el.releasePointerCapture(pid)
      }
    } catch {
      // Ignore capture errors when the divider unmounts mid-drag.
    }
  }, [])

  const cancelActiveDrag = useCallback(
    (restoreRatio: boolean) => {
      if (!draggingRef.current) return
      draggingRef.current = false
      cancelScheduledFrame()
      releaseCaptureSafely()
      const restored = resolveSplitViewResizeCommit(
        dragStartRatioRef.current,
        latestRatioRef.current,
        true,
        narrow ? undefined : availableWidth,
      )
      latestRatioRef.current = restored
      if (mountedRef.current) {
        setDragging(false)
        setDragRatio(null)
      }
      if (restoreRatio) {
        onRatioChange(restored, true)
      }
    },
    [availableWidth, cancelScheduledFrame, narrow, onRatioChange, releaseCaptureSafely],
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      draggingRef.current = false
      cancelScheduledFrame()
      releaseCaptureSafely()
      if (keyBadgeTimerRef.current !== null) {
        clearTimeout(keyBadgeTimerRef.current)
        keyBadgeTimerRef.current = null
      }
    }
  }, [cancelScheduledFrame, releaseCaptureSafely])

  // Track container width so narrow-window fallback reacts immediately to resize.
  useEffect(() => {
    if (typeof viewportWidth === 'number' && Number.isFinite(viewportWidth)) {
      setMeasuredWidth(viewportWidth)
      return
    }
    const el = containerRef.current
    if (!el) return
    const updateWidth = () => {
      const next = el.getBoundingClientRect().width
      if (Number.isFinite(next)) setMeasuredWidth(next)
    }
    updateWidth()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateWidth)
    observer.observe(el)
    return () => observer.disconnect()
  }, [containerRef, viewportWidth])

  // Abort any in-flight drag cleanly if split view closes or viewport turns narrow.
  useEffect(() => {
    if (!splitActive) {
      cancelActiveDrag(false)
    } else if (narrow) {
      cancelActiveDrag(true)
    }
  }, [cancelActiveDrag, narrow, splitActive])

  // Listen for Escape, blur, and window pointer release only while dragging.
  useEffect(() => {
    if (!dragging) return
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      cancelActiveDrag(true)
    }
    const onWindowBlur = () => {
      cancelActiveDrag(true)
    }
    const onWindowPointerUp = (event: globalThis.PointerEvent) => {
      if (pointerIdRef.current !== null && event.pointerId !== pointerIdRef.current) return
      if (!draggingRef.current) return
      draggingRef.current = false
      cancelScheduledFrame()
      releaseCaptureSafely()
      const committed = resolveSplitViewResizeCommit(
        dragStartRatioRef.current,
        latestRatioRef.current,
        false,
        availableWidth,
      )
      latestRatioRef.current = committed
      if (mountedRef.current) {
        setDragging(false)
        setDragRatio(null)
      }
      onRatioChange(committed, true)
    }
    const onWindowPointerCancel = (event: globalThis.PointerEvent) => {
      if (pointerIdRef.current !== null && event.pointerId !== pointerIdRef.current) return
      cancelActiveDrag(true)
    }
    window.addEventListener('keydown', onWindowKeyDown, true)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('pointerup', onWindowPointerUp, true)
    window.addEventListener('pointercancel', onWindowPointerCancel, true)
    return () => {
      window.removeEventListener('keydown', onWindowKeyDown, true)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('pointerup', onWindowPointerUp, true)
      window.removeEventListener('pointercancel', onWindowPointerCancel, true)
    }
  }, [availableWidth, cancelActiveDrag, cancelScheduledFrame, dragging, onRatioChange, releaseCaptureSafely])

  const flashKeyboardRatio = useCallback(() => {
    setShowKeyboardRatio(true)
    if (keyBadgeTimerRef.current !== null) clearTimeout(keyBadgeTimerRef.current)
    keyBadgeTimerRef.current = setTimeout(() => {
      keyBadgeTimerRef.current = null
      if (mountedRef.current) setShowKeyboardRatio(false)
    }, 900)
  }, [])

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || narrow || !splitActive) return
      if ((e.target as HTMLElement | null)?.closest?.('.split-view-btn')) return
      e.preventDefault()
      const start = clampSplitViewRatio(latestRatioRef.current, availableWidth)
      dragStartRatioRef.current = start
      latestRatioRef.current = start
      draggingRef.current = true
      pointerIdRef.current = e.pointerId
      setDragging(true)
      setDragRatio(start)
      try {
        e.currentTarget.setPointerCapture(e.pointerId)
      } catch {
        // Ignore environments without pointer capture support.
      }
    },
    [availableWidth, narrow, splitActive],
  )

  const handlePointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current) return
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= SPLIT_DIVIDER_WIDTH) return
      const available = Math.max(1, rect.width - SPLIT_DIVIDER_WIDTH)
      const rawRatio = (e.clientX - rect.left - SPLIT_DIVIDER_WIDTH / 2) / available
      const clamped = clampSplitViewRatio(rawRatio, available)
      latestRatioRef.current = clamped
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(() => {
          rafIdRef.current = null
          if (!draggingRef.current || !mountedRef.current) return
          const next = latestRatioRef.current
          setDragRatio(next)
          onRatioChange(next, false)
        })
      }
    },
    [containerRef, onRatioChange],
  )

  const finishDrag = useCallback(
    (cancelled: boolean) => {
      if (!draggingRef.current) return
      if (cancelled) {
        cancelActiveDrag(true)
        return
      }
      draggingRef.current = false
      cancelScheduledFrame()
      releaseCaptureSafely()
      const committed = resolveSplitViewResizeCommit(
        dragStartRatioRef.current,
        latestRatioRef.current,
        false,
        availableWidth,
      )
      latestRatioRef.current = committed
      if (mountedRef.current) {
        setDragging(false)
        setDragRatio(null)
      }
      onRatioChange(committed, true)
    },
    [availableWidth, cancelActiveDrag, cancelScheduledFrame, onRatioChange, releaseCaptureSafely],
  )

  const handleDoubleClick = useCallback(() => {
    if (narrow || !splitActive) return
    draggingRef.current = false
    cancelScheduledFrame()
    releaseCaptureSafely()
    const reset = clampSplitViewRatio(SPLIT_DEFAULT_RATIO, availableWidth)
    setDragging(false)
    setDragRatio(null)
    latestRatioRef.current = reset
    onRatioChange(reset, true)
    flashKeyboardRatio()
  }, [availableWidth, cancelScheduledFrame, flashKeyboardRatio, narrow, onRatioChange, releaseCaptureSafely, splitActive])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.defaultPrevented || e.nativeEvent?.isComposing) return
      if (e.key === 'Escape' && draggingRef.current) {
        e.preventDefault()
        e.stopPropagation()
        cancelActiveDrag(true)
        return
      }
      const step = e.shiftKey ? SPLIT_KEYBOARD_LARGE_STEP : SPLIT_KEYBOARD_STEP
      let next: number | null = null
      if (e.key === 'ArrowLeft') {
        next = stepSplitViewRatio(latestRatioRef.current, -1, step, availableWidth)
      } else if (e.key === 'ArrowRight') {
        next = stepSplitViewRatio(latestRatioRef.current, 1, step, availableWidth)
      } else if (e.key === 'Home') {
        next = clampSplitViewRatio(SPLIT_DEFAULT_RATIO, availableWidth)
      }
      if (next === null) return
      e.preventDefault()
      latestRatioRef.current = next
      onRatioChange(next, true)
      flashKeyboardRatio()
    },
    [availableWidth, cancelActiveDrag, flashKeyboardRatio, onRatioChange],
  )

  if (!splitActive) return null

  const displayRatio = dragging && dragRatio !== null ? dragRatio : clampedPropRatio
  const leftWidthExpr = `calc((100% - ${SPLIT_DIVIDER_WIDTH}px) * ${displayRatio})`
  const rightLeftExpr = `calc((100% - ${SPLIT_DIVIDER_WIDTH}px) * ${displayRatio} + ${SPLIT_DIVIDER_WIDTH}px)`
  const ratioPct = formatSplitRatioPercentages(displayRatio)
  const ratioText = strings.ratioLabel
    .replace('{left}', String(ratioPct.left))
    .replace('{right}', String(ratioPct.right))

  if (narrow) {
    return (
      <div className="split-view-overlay" data-testid="split-view-handle" data-narrow="true">
        <div
          className="split-view-narrow-banner"
          data-testid="split-narrow-notice"
          role="status"
          aria-live="polite"
        >
          <span className="split-view-narrow-text">{strings.narrowFallbackHint}</span>
          {onSwap && (
            <button
              type="button"
              className="split-view-btn"
              data-testid="split-handle-swap"
              aria-label={strings.swapPanes}
              title={strings.swapPanes}
              onClick={onSwap}
            >
              <SwapGlyph />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="split-view-btn is-danger"
              data-testid="split-handle-close"
              aria-label={strings.closeSplit}
              title={strings.closeSplit}
              onClick={onClose}
            >
              <CloseGlyph />
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="split-view-overlay" data-testid="split-view-handle" data-narrow="false">
      <div
        className={`split-view-focus-bar is-left${activePane === 'left' ? ' is-active' : ''}`}
        style={{ left: 0, width: leftWidthExpr }}
        onClick={onFocusPane ? () => onFocusPane('left') : undefined}
        aria-hidden="true"
      />
      <div
        className={`split-view-focus-bar is-right${activePane === 'right' ? ' is-active' : ''}`}
        style={{ left: rightLeftExpr, right: 0 }}
        onClick={onFocusPane ? () => onFocusPane('right') : undefined}
        aria-hidden="true"
      />
      <div
        ref={dividerRef}
        className={`split-view-divider${dragging ? ' is-dragging' : ''}`}
        data-testid="split-divider"
        role="separator"
        aria-orientation="vertical"
        aria-label={strings.dividerAria}
        title={strings.dividerHint}
        aria-valuenow={ratioPct.left}
        aria-valuemin={Math.round(SPLIT_MIN_RATIO * 100)}
        aria-valuemax={Math.round(SPLIT_MAX_RATIO * 100)}
        tabIndex={0}
        style={{ left: leftWidthExpr, width: `${SPLIT_DIVIDER_WIDTH}px` }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={() => finishDrag(false)}
        onPointerCancel={() => finishDrag(true)}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
      >
        <div className="split-view-divider-line">
          <div className="split-view-divider-grip" />
        </div>
        {(onSwap || onClose) && (
          <div className="split-view-controls" role="toolbar" aria-label={strings.dividerAria}>
            {onSwap && (
              <button
                type="button"
                className="split-view-btn"
                data-testid="split-handle-swap"
                aria-label={strings.swapPanes}
                title={strings.swapPanes}
                onClick={(e) => {
                  e.stopPropagation()
                  onSwap()
                }}
              >
                <SwapGlyph />
              </button>
            )}
            {onClose && (
              <button
                type="button"
                className="split-view-btn is-danger"
                data-testid="split-handle-close"
                aria-label={strings.closeSplit}
                title={strings.closeSplit}
                onClick={(e) => {
                  e.stopPropagation()
                  onClose()
                }}
              >
                <CloseGlyph />
              </button>
            )}
          </div>
        )}
        {(dragging || showKeyboardRatio) && (
          <div className="split-view-ratio-badge" data-testid="split-handle-ratio" aria-live="polite">
            {ratioText}
          </div>
        )}
      </div>
    </div>
  )
}
