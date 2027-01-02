/**
 * Pure dual-pane split-view layout, ratio clamping, pane normalization, and
 * resize-state helpers shared by the shell main process, renderer, and tests.
 * Zero Electron or DOM imports so every calculation runs deterministically.
 */

import {
  SPLIT_DEFAULT_RATIO,
  SPLIT_DIVIDER_WIDTH,
  SPLIT_MAX_RATIO,
  SPLIT_MIN_PANE_WIDTH,
  SPLIT_MIN_RATIO,
  type SplitPaneSide,
  type SplitState,
} from './split-api'

export {
  SPLIT_DEFAULT_RATIO,
  SPLIT_DIVIDER_WIDTH,
  SPLIT_MAX_RATIO,
  SPLIT_MIN_PANE_WIDTH,
  SPLIT_MIN_RATIO,
}

export type SplitViewPane = SplitPaneSide

export const SPLIT_NARROW_FALLBACK_WIDTH = 2 * SPLIT_MIN_PANE_WIDTH + SPLIT_DIVIDER_WIDTH
export const SPLIT_KEYBOARD_STEP = 0.02
export const SPLIT_KEYBOARD_LARGE_STEP = 0.05

export interface SplitViewRect {
  x: number
  y: number
  width: number
  height: number
}

export interface SplitViewBoundsInput {
  x?: number
  y?: number
  width: number
  height: number
  topInset?: number
  bottomInset?: number
  rightInset?: number
  leftInset?: number
  dividerWidth?: number
  minPaneWidth?: number
}

export type SplitViewLayoutReason = 'ok' | 'narrow-window' | 'invalid-bounds'

export interface SplitViewLayoutResult {
  collapsed: boolean
  reason: SplitViewLayoutReason
  effectiveRatio: number
  dividerWidth: number
  left: SplitViewRect
  divider: SplitViewRect
  right: SplitViewRect
  /** Full usable stage rect (used when collapsed in narrow viewports or single view). */
  single: SplitViewRect
}

export type SplitPairValidation =
  | { ok: true; leftTabId: string; rightTabId: string }
  | { ok: false; reason: 'empty-id' | 'same-tab' | 'missing-tab' }

export interface SplitCollapseResult {
  nextSplit: null
  survivingTabId: string | null
}

function nonNegativeFinite(value: number | undefined, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.round(value))
}

function safeCoord(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.round(value)
}

/**
 * Sanitize an untrusted ratio value (IPC / persisted state / drag input) into
 * [SPLIT_MIN_RATIO, SPLIT_MAX_RATIO], falling back to SPLIT_DEFAULT_RATIO when
 * the value is non-finite (NaN, Infinity, -Infinity, non-number).
 */
export function sanitizeRatioInput(raw: unknown, fallback = SPLIT_DEFAULT_RATIO): number {
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback)
      ? Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, fallback))
      : SPLIT_DEFAULT_RATIO
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return safeFallback
  return Math.min(SPLIT_MAX_RATIO, Math.max(SPLIT_MIN_RATIO, raw))
}

/**
 * Clamp a split ratio to [SPLIT_MIN_RATIO, SPLIT_MAX_RATIO]. When a positive
 * finite availableWidth (width minus divider) is supplied, also guarantee each
 * pane stays at least minPaneWidth wide (returning 0.5 when the viewport is
 * too narrow to fit both minimums).
 */
export function clampSplitViewRatio(
  ratio: number,
  availableWidth?: number,
  minPaneWidth = SPLIT_MIN_PANE_WIDTH,
): number {
  let clamped = sanitizeRatioInput(ratio, SPLIT_DEFAULT_RATIO)
  const safeMinPane = nonNegativeFinite(minPaneWidth, SPLIT_MIN_PANE_WIDTH)
  if (
    availableWidth !== undefined &&
    Number.isFinite(availableWidth) &&
    availableWidth > 0 &&
    safeMinPane > 0
  ) {
    if (availableWidth < safeMinPane * 2) return SPLIT_DEFAULT_RATIO
    const minByWidth = safeMinPane / availableWidth
    const maxByWidth = (availableWidth - safeMinPane) / availableWidth
    const minAllowed = Math.max(SPLIT_MIN_RATIO, minByWidth)
    const maxAllowed = Math.min(SPLIT_MAX_RATIO, maxByWidth)
    if (minAllowed > maxAllowed) return SPLIT_DEFAULT_RATIO
    clamped = Math.min(maxAllowed, Math.max(minAllowed, clamped))
  }
  return clamped
}

/** Return true when totalWidth cannot comfortably fit two panes plus divider. */
export function isNarrowSplitViewport(
  totalWidth: number,
  dividerWidth = SPLIT_DIVIDER_WIDTH,
  minPaneWidth = SPLIT_MIN_PANE_WIDTH,
): boolean {
  if (typeof totalWidth !== 'number' || !Number.isFinite(totalWidth)) return true
  const safeDivider = nonNegativeFinite(dividerWidth, SPLIT_DIVIDER_WIDTH)
  const safeMinPane = nonNegativeFinite(minPaneWidth, SPLIT_MIN_PANE_WIDTH)
  return totalWidth < safeMinPane * 2 + safeDivider
}

/**
 * Compute pixel-exact, non-overlapping dual-pane rects inside a container while
 * accounting for top chrome, bottom dock/terminal drawer, and optional side
 * panel insets. Never produces negative widths or heights.
 */
export function computeSplitViewLayout(
  bounds: SplitViewBoundsInput,
  ratio: number,
): SplitViewLayoutResult {
  const baseX = safeCoord(bounds.x)
  const baseY = safeCoord(bounds.y)
  const rawW = typeof bounds.width === 'number' && Number.isFinite(bounds.width) ? bounds.width : 0
  const rawH =
    typeof bounds.height === 'number' && Number.isFinite(bounds.height) ? bounds.height : 0
  const topInset = nonNegativeFinite(bounds.topInset, 0)
  const bottomInset = nonNegativeFinite(bounds.bottomInset, 0)
  const leftInset = nonNegativeFinite(bounds.leftInset, 0)
  const rightInset = nonNegativeFinite(bounds.rightInset, 0)
  const requestedDivider = nonNegativeFinite(bounds.dividerWidth, SPLIT_DIVIDER_WIDTH)
  const minPaneWidth = nonNegativeFinite(bounds.minPaneWidth, SPLIT_MIN_PANE_WIDTH)

  const usableWidth = Math.max(0, Math.round(rawW) - leftInset - rightInset)
  const usableHeight = Math.max(0, Math.round(rawH) - topInset - bottomInset)
  const originX = baseX + leftInset
  const originY = baseY + topInset
  const single: SplitViewRect = {
    x: originX,
    y: originY,
    width: usableWidth,
    height: usableHeight,
  }

  if (rawW <= 0 || rawH <= 0 || usableWidth <= 0 || usableHeight <= 0) {
    const emptyRight: SplitViewRect = { x: originX + usableWidth, y: originY, width: 0, height: usableHeight }
    return {
      collapsed: true,
      reason: 'invalid-bounds',
      effectiveRatio: SPLIT_DEFAULT_RATIO,
      dividerWidth: 0,
      left: { ...single },
      divider: { ...emptyRight },
      right: { ...emptyRight },
      single,
    }
  }

  if (isNarrowSplitViewport(usableWidth, requestedDivider, minPaneWidth)) {
    const edge: SplitViewRect = { x: originX + usableWidth, y: originY, width: 0, height: usableHeight }
    return {
      collapsed: true,
      reason: 'narrow-window',
      effectiveRatio: SPLIT_DEFAULT_RATIO,
      dividerWidth: 0,
      left: { ...single },
      divider: { ...edge },
      right: { ...edge },
      single,
    }
  }

  const dividerWidth = Math.min(requestedDivider, Math.max(0, usableWidth - 2))
  const available = Math.max(0, usableWidth - dividerWidth)
  const effectiveRatio = clampSplitViewRatio(ratio, available, minPaneWidth)
  const leftWidth = Math.max(0, Math.min(available, Math.round(available * effectiveRatio)))
  const rightWidth = Math.max(0, available - leftWidth)

  return {
    collapsed: false,
    reason: 'ok',
    effectiveRatio,
    dividerWidth,
    left: { x: originX, y: originY, width: leftWidth, height: usableHeight },
    divider: { x: originX + leftWidth, y: originY, width: dividerWidth, height: usableHeight },
    right: {
      x: originX + leftWidth + dividerWidth,
      y: originY,
      width: rightWidth,
      height: usableHeight,
    },
    single,
  }
}

/** Deduplicate an ordered list of tab IDs, ignoring empty strings. */
export function dedupeSplitViewIds(ids: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of ids) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * Validate a candidate left/right split pair against live tab IDs. Rejects
 * empty IDs, identical left/right IDs, and missing/destroyed tabs.
 */
export function normalizeSplitViewPair(
  leftTabId: string,
  rightTabId: string,
  existingIds: ReadonlySet<string>,
): SplitPairValidation {
  const left = typeof leftTabId === 'string' ? leftTabId.trim() : ''
  const right = typeof rightTabId === 'string' ? rightTabId.trim() : ''
  if (!left || !right) return { ok: false, reason: 'empty-id' }
  if (left === right) return { ok: false, reason: 'same-tab' }
  if (!existingIds.has(left) || !existingIds.has(right)) return { ok: false, reason: 'missing-tab' }
  return { ok: true, leftTabId: left, rightTabId: right }
}

/**
 * Swap left and right panes while preserving which tab is focused. Calling this
 * twice is strictly involutive (returns the original left/right/activePane).
 */
export function swapSplitViewPanes<
  T extends Pick<SplitState, 'leftTabId' | 'rightTabId' | 'activePane'>,
>(state: T): T {
  return {
    ...state,
    leftTabId: state.rightTabId,
    rightTabId: state.leftTabId,
    activePane: state.activePane === 'left' ? 'right' : 'left',
  }
}

/**
 * Collapse a split view after closing either a pane side ('left' | 'right') or
 * a specific tab ID, returning the surviving tab to show in single-pane mode.
 */
export function collapseSplitViewPane(
  state: Pick<SplitState, 'leftTabId' | 'rightTabId' | 'activePane'> | null,
  closedSideOrTabId?: SplitViewPane | string,
): SplitCollapseResult {
  if (!state) return { nextSplit: null, survivingTabId: null }
  if (closedSideOrTabId === 'left' || closedSideOrTabId === state.leftTabId) {
    return { nextSplit: null, survivingTabId: state.rightTabId }
  }
  if (closedSideOrTabId === 'right' || closedSideOrTabId === state.rightTabId) {
    return { nextSplit: null, survivingTabId: state.leftTabId }
  }
  // Closing the split toggle without targeting a pane preserves the active pane.
  return {
    nextSplit: null,
    survivingTabId: state.activePane === 'right' ? state.rightTabId : state.leftTabId,
  }
}

/** Step the split ratio left (-1) or right (+1) for keyboard resizing. */
export function stepSplitViewRatio(
  ratio: number,
  direction: -1 | 1,
  step = SPLIT_KEYBOARD_STEP,
  availableWidth?: number,
): number {
  const safeStep = Number.isFinite(step) && step > 0 ? step : SPLIT_KEYBOARD_STEP
  const current = clampSplitViewRatio(ratio, availableWidth)
  return clampSplitViewRatio(current + direction * safeStep, availableWidth)
}

/**
 * Resolve the ratio to apply when a divider drag ends or is cancelled via
 * Escape. Cancelled drags always restore startRatio cleanly.
 */
export function resolveSplitViewResizeCommit(
  startRatio: number,
  draftRatio: number | null,
  cancelled: boolean,
  availableWidth?: number,
): number {
  if (cancelled) return clampSplitViewRatio(startRatio, availableWidth)
  if (draftRatio === null || !Number.isFinite(draftRatio)) {
    return clampSplitViewRatio(startRatio, availableWidth)
  }
  return clampSplitViewRatio(draftRatio, availableWidth)
}

/** Format integer percentages for the divider readout badge, summing to 100. */
export function formatSplitRatioPercentages(ratio: number): { left: number; right: number } {
  const clamped = clampSplitViewRatio(ratio)
  const left = Math.round(clamped * 100)
  return { left, right: 100 - left }
}
