import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { pdfRectToCss, viewToPdf } from './annotations'
import type { PageGeom } from './annotations'

type Rect = [number, number, number, number]

/** a smaller drag is a click, not a region (PDF points) */
export const AI_REGION_MIN_PTS = 6

/**
 * "Select region for AI" (#3164): while active, a drag on the page draws a
 * rectangle that becomes the AI scope. Shows the live drag and the region
 * currently in scope. Coordinates are PDF user space, like the redaction layer
 * this mirrors. Pressing Escape cancels an in-progress drag synchronously (so a
 * trailing pointerup before React re-renders can never commit) and calls onCancel.
 */
export function AiRegionLayer({
  active,
  geom,
  scale,
  pageWidth,
  pageHeight,
  region,
  label,
  onCommit,
  onCancel,
}: {
  active: boolean
  geom: PageGeom
  scale: number
  pageWidth: number
  pageHeight: number
  /** the region in scope on this page, if any */
  region: readonly [number, number, number, number] | null
  label: string
  onCommit: (rect: Rect) => void
  onCancel?: () => void
}) {
  const [live, setLive] = useState<Rect | null>(null)
  const start = useRef<[number, number] | null>(null)
  const liveRef = useRef<Rect | null>(null)
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel

  const clearDrag = () => {
    start.current = null
    liveRef.current = null
    setLive(null)
  }

  // Clear any in-flight drag when the tool is turned off externally.
  useEffect(() => {
    if (!active) clearDrag()
  }, [active])

  // Escape cancels a live region drag synchronously and exits region-select mode.
  useEffect(() => {
    if (!active) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      if (start.current || liveRef.current) {
        e.preventDefault()
        e.stopPropagation()
      }
      clearDrag()
      cancelRef.current?.()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [active])

  const toPdf = (e: ReactPointerEvent): [number, number] => {
    const box = e.currentTarget.getBoundingClientRect()
    const safeScale = scale > 0 && Number.isFinite(scale) ? scale : 1
    return viewToPdf(geom, (e.clientX - box.left) / safeScale, (e.clientY - box.top) / safeScale)
  }
  const rectTo = (e: ReactPointerEvent, [sx, sy]: [number, number]): Rect => {
    const [x, y] = toPdf(e)
    return [Math.min(sx, x), Math.min(sy, y), Math.max(sx, x), Math.max(sy, y)]
  }
  const down = (e: ReactPointerEvent) => {
    if (!active || e.button !== 0) return
    // no text selection, no hand pan: the drag is the region
    e.preventDefault()
    e.stopPropagation()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // pointer capture may fail on synthetic or detached events
    }
    const pt = toPdf(e)
    start.current = pt
    liveRef.current = null
  }
  const move = (e: ReactPointerEvent) => {
    if (!active || !start.current) return
    const rect = rectTo(e, start.current)
    liveRef.current = rect
    setLive(rect)
  }
  const up = (e: ReactPointerEvent) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      // ignore if capture was already released
    }
    // Check liveRef synchronously so Escape followed by pointerup before re-render never commits
    const origin = start.current
    const currentLive = liveRef.current
    clearDrag()
    if (!origin) return
    const rect = e.type === 'pointerup' ? rectTo(e, origin) : currentLive
    if (!rect || !rect.every(Number.isFinite)) return
    if (rect[2] - rect[0] < AI_REGION_MIN_PTS || rect[3] - rect[1] < AI_REGION_MIN_PTS) return
    onCommit(rect)
  }
  const shown = live ?? region
  return (
    <div
      className={`pdf-ai-region-layer${active ? ' active' : ''}`}
      style={{
        width: pageWidth * scale,
        height: pageHeight * scale,
        pointerEvents: active ? 'auto' : 'none',
      }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={clearDrag}
    >
      {shown && (
        <div
          className="pdf-ai-region-mark"
          style={pdfRectToCss(geom, shown, scale)}
          aria-label={label}
        />
      )}
    </div>
  )
}
