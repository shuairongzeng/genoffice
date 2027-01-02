/**
 * Pure client-side state & persistence helpers for Desktop Widgets 2.0.
 *
 * Manages per-widget visibility and pinned grid-cell reservation state with
 * safe localStorage recovery (corrupt/missing values never break DesktopView).
 */

import { DESKTOP_WIDGET_IDS, type DesktopWidgetId } from '../../../shared/desktop-widgets-api'

export const DESKTOP_WIDGETS_PREFS_KEY = 'home.desktop-widgets.v1'

export interface DesktopWidgetPref {
  readonly visible: boolean
  readonly pinned: boolean
}

export type DesktopWidgetsState = Record<DesktopWidgetId, DesktopWidgetPref>

export const DEFAULT_DESKTOP_WIDGETS_STATE: DesktopWidgetsState = {
  briefing: { visible: false, pinned: true },
  workflows: { visible: false, pinned: true },
  shelf: { visible: false, pinned: true },
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Normalize raw persisted JSON into a complete, strictly typed widgets state. */
export function normalizeWidgetsState(raw: unknown): DesktopWidgetsState {
  const source = isRecord(raw) ? raw : {}
  const next: DesktopWidgetsState = {
    briefing: { ...DEFAULT_DESKTOP_WIDGETS_STATE.briefing },
    workflows: { ...DEFAULT_DESKTOP_WIDGETS_STATE.workflows },
    shelf: { ...DEFAULT_DESKTOP_WIDGETS_STATE.shelf },
  }
  for (const id of DESKTOP_WIDGET_IDS) {
    const entry = source[id]
    if (!isRecord(entry)) continue
    next[id] = {
      visible: typeof entry.visible === 'boolean' ? entry.visible : next[id].visible,
      pinned: typeof entry.pinned === 'boolean' ? entry.pinned : next[id].pinned,
    }
  }
  return next
}

/** Read widget visibility/pin preferences from localStorage safely. */
export function readWidgetsState(storage?: Pick<Storage, 'getItem'>): DesktopWidgetsState {
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
    const raw = target?.getItem(DESKTOP_WIDGETS_PREFS_KEY)
    if (!raw) return normalizeWidgetsState(null)
    return normalizeWidgetsState(JSON.parse(raw))
  } catch {
    return normalizeWidgetsState(null)
  }
}

/** Persist widget visibility/pin preferences to localStorage safely. */
export function writeWidgetsState(
  state: DesktopWidgetsState,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
    target?.setItem(DESKTOP_WIDGETS_PREFS_KEY, JSON.stringify(state))
  } catch {
    // Quota or private-browsing failures remain session-only.
  }
}

/** Toggle one widget's visibility without disturbing pin preference. */
export function toggleWidgetVisibility(
  state: DesktopWidgetsState,
  id: DesktopWidgetId,
): DesktopWidgetsState {
  const current = state[id]
  return {
    ...state,
    [id]: {
      ...current,
      visible: !current.visible,
    },
  }
}

/** Toggle whether one widget reserves grid cells via `widgetReservedCellKeys`. */
export function toggleWidgetPinned(
  state: DesktopWidgetsState,
  id: DesktopWidgetId,
): DesktopWidgetsState {
  const current = state[id]
  return {
    ...state,
    [id]: {
      ...current,
      pinned: !current.pinned,
    },
  }
}

/**
 * Count how many Desktop OS widget bands should reserve grid cells.
 * Only widgets that are both visible and pinned reserve space so toggling a
 * widget off immediately releases its cells back to desktop icons.
 */
export function countReservedDesktopWidgets(state: DesktopWidgetsState): number {
  let count = 0
  for (const id of DESKTOP_WIDGET_IDS) {
    if (state[id].visible && state[id].pinned) count += 1
  }
  return count
}

/** Format a compact byte label for Drop Shelf items. */
export function formatShelfBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.floor(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
