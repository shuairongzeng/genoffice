import { describe, expect, it } from 'vitest'

import {
  SPLIT_DEFAULT_RATIO,
  SPLIT_DIVIDER_WIDTH,
  SPLIT_MAX_RATIO,
  SPLIT_MIN_PANE_WIDTH,
  SPLIT_MIN_RATIO,
  SPLIT_NARROW_FALLBACK_WIDTH,
  clampSplitViewRatio,
  collapseSplitViewPane,
  computeSplitViewLayout,
  dedupeSplitViewIds,
  formatSplitRatioPercentages,
  isNarrowSplitViewport,
  normalizeSplitViewPair,
  resolveSplitViewResizeCommit,
  sanitizeRatioInput,
  stepSplitViewRatio,
  swapSplitViewPanes,
} from '../src/shared/split-view-layout'

describe('split-view-layout', () => {
  it('clamps out-of-range and non-finite ratios safely', () => {
    expect(sanitizeRatioInput(Number.NaN)).toBe(SPLIT_DEFAULT_RATIO)
    expect(sanitizeRatioInput(Number.POSITIVE_INFINITY)).toBe(SPLIT_DEFAULT_RATIO)
    expect(sanitizeRatioInput(Number.NEGATIVE_INFINITY)).toBe(SPLIT_DEFAULT_RATIO)
    expect(sanitizeRatioInput('0.4')).toBe(SPLIT_DEFAULT_RATIO)
    expect(sanitizeRatioInput(-1)).toBe(SPLIT_MIN_RATIO)
    expect(sanitizeRatioInput(0)).toBe(SPLIT_MIN_RATIO)
    expect(sanitizeRatioInput(99)).toBe(SPLIT_MAX_RATIO)
    expect(sanitizeRatioInput(1)).toBe(SPLIT_MAX_RATIO)
    expect(sanitizeRatioInput(0.62)).toBeCloseTo(0.62, 6)

    expect(clampSplitViewRatio(Number.NaN, 1200)).toBe(SPLIT_DEFAULT_RATIO)
    expect(clampSplitViewRatio(-1, 1200)).toBe(SPLIT_MIN_RATIO)
    expect(clampSplitViewRatio(99, 1200)).toBe(SPLIT_MAX_RATIO)
    // With 700px available and 280px min pane width, ratio stays in [0.4, 0.6].
    expect(clampSplitViewRatio(0.25, 700)).toBeCloseTo(0.4, 6)
    expect(clampSplitViewRatio(0.75, 700)).toBeCloseTo(0.6, 6)
    // Below 2 * minPaneWidth, falls back to 0.5.
    expect(clampSplitViewRatio(0.3, 400)).toBe(SPLIT_DEFAULT_RATIO)
  })

  it('handles narrow, zero, negative, and inset-heavy viewports with zero negative bounds', () => {
    expect(SPLIT_NARROW_FALLBACK_WIDTH).toBe(2 * SPLIT_MIN_PANE_WIDTH + SPLIT_DIVIDER_WIDTH)
    expect(isNarrowSplitViewport(0)).toBe(true)
    expect(isNarrowSplitViewport(320)).toBe(true)
    expect(isNarrowSplitViewport(SPLIT_NARROW_FALLBACK_WIDTH - 1)).toBe(true)
    expect(isNarrowSplitViewport(SPLIT_NARROW_FALLBACK_WIDTH)).toBe(false)
    expect(isNarrowSplitViewport(Number.NaN)).toBe(true)

    for (const width of [0, -100, 1, 320, 567, Number.NaN]) {
      const res = computeSplitViewLayout({ width, height: 800 }, 0.3)
      expect(res.collapsed).toBe(true)
      expect(res.left.width).toBeGreaterThanOrEqual(0)
      expect(res.right.width).toBeGreaterThanOrEqual(0)
      expect(res.divider.width).toBe(0)
      expect(res.single.width).toBeGreaterThanOrEqual(0)
      expect(res.single.height).toBeGreaterThanOrEqual(0)
    }

    // Excessive insets exceeding viewport dimensions clamp to zero cleanly.
    const crushed = computeSplitViewLayout(
      { width: 200, height: 100, topInset: 80, bottomInset: 60, rightInset: 250 },
      0.5,
    )
    expect(crushed.collapsed).toBe(true)
    expect(crushed.reason).toBe('invalid-bounds')
    expect(crushed.single.width).toBe(0)
    expect(crushed.single.height).toBe(0)
  })

  it('computes exact non-overlapping rects leaving room for divider, chrome, and dock', () => {
    const res = computeSplitViewLayout(
      { x: 0, y: 0, width: 1280, height: 800, topInset: 44, bottomInset: 64, rightInset: 0 },
      0.4,
    )
    expect(res.collapsed).toBe(false)
    expect(res.reason).toBe('ok')
    expect(res.single).toEqual({ x: 0, y: 44, width: 1280, height: 692 })
    expect(res.left.x).toBe(0)
    expect(res.left.x + res.left.width).toBe(res.divider.x)
    expect(res.divider.width).toBe(SPLIT_DIVIDER_WIDTH)
    expect(res.divider.x + res.divider.width).toBe(res.right.x)
    expect(res.right.x + res.right.width).toBe(1280)
    expect(res.left.width).toBeGreaterThanOrEqual(SPLIT_MIN_PANE_WIDTH)
    expect(res.right.width).toBeGreaterThanOrEqual(SPLIT_MIN_PANE_WIDTH)
  })

  it('validates split pairs, rejects identical or missing tabs, and deduplicates IDs', () => {
    const live = new Set(['t1', 't2', 't3'])
    expect(normalizeSplitViewPair('t1', 't1', live)).toEqual({ ok: false, reason: 'same-tab' })
    expect(normalizeSplitViewPair('', 't2', live)).toEqual({ ok: false, reason: 'empty-id' })
    expect(normalizeSplitViewPair('t1', 't99', live)).toEqual({ ok: false, reason: 'missing-tab' })
    expect(normalizeSplitViewPair('t1', 't2', live)).toEqual({
      ok: true,
      leftTabId: 't1',
      rightTabId: 't2',
    })
    expect(dedupeSplitViewIds(['t1', '', 't2', 't1', 't3', 't2'])).toEqual(['t1', 't2', 't3'])
  })

  it('supports involutive pane swap and single-pane collapse on close', () => {
    const initial = { leftTabId: 'pdf-1', rightTabId: 'doc-2', activePane: 'left' as const, ratio: 0.42 }
    const once = swapSplitViewPanes(initial)
    expect(once).toEqual({ leftTabId: 'doc-2', rightTabId: 'pdf-1', activePane: 'right', ratio: 0.42 })
    const twice = swapSplitViewPanes(once)
    expect(twice).toEqual(initial)

    expect(collapseSplitViewPane(initial, 'left')).toEqual({ nextSplit: null, survivingTabId: 'doc-2' })
    expect(collapseSplitViewPane(initial, 'right')).toEqual({ nextSplit: null, survivingTabId: 'pdf-1' })
    expect(collapseSplitViewPane(initial, 'doc-2')).toEqual({ nextSplit: null, survivingTabId: 'pdf-1' })
    expect(collapseSplitViewPane(initial)).toEqual({ nextSplit: null, survivingTabId: 'pdf-1' })
    expect(collapseSplitViewPane(null, 'left')).toEqual({ nextSplit: null, survivingTabId: null })
  })

  it('handles keyboard stepping, Escape resize cancel, and percentage rounding', () => {
    expect(stepSplitViewRatio(0.5, -1, 0.02, 1200)).toBeCloseTo(0.48, 6)
    expect(stepSplitViewRatio(0.5, 1, 0.05, 1200)).toBeCloseTo(0.55, 6)
    expect(stepSplitViewRatio(0.26, -1, 0.05, 1200)).toBe(SPLIT_MIN_RATIO)

    // Escape mid-drag always restores start ratio cleanly.
    expect(resolveSplitViewResizeCommit(0.38, 0.72, true, 1200)).toBeCloseTo(0.38, 6)
    expect(resolveSplitViewResizeCommit(0.38, Number.NaN, false, 1200)).toBeCloseTo(0.38, 6)
    expect(resolveSplitViewResizeCommit(0.38, 0.64, false, 1200)).toBeCloseTo(0.64, 6)

    for (const r of [0.25, 0.333, 0.5, 0.666, 0.75, Number.NaN]) {
      const pct = formatSplitRatioPercentages(r)
      expect(pct.left + pct.right).toBe(100)
    }
  })
})
