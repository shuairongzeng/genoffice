/**
 * Shared IPC contracts, constants, normalizers, and strict runtime validators
 * for AI Butler 2.0: Visual Long-Term Memory Manager, Autopilot / Daily
 * Briefing Scheduler, and Active Document Context Bridge.
 */

import type { ButlerBriefing } from './butler-api'
import type { ButlerMemoryEntry, ButlerMemoryKind } from './butler-orchestrator-api'

export const BUTLER_MEMORY_MAX_QUERY_LEN = 200
export const BUTLER_MEMORY_MAX_IMPORT_BYTES = 2 * 1024 * 1024
export const BUTLER_MEMORY_MAX_IMPORT_ENTRIES = 500
export const BUTLER_MEMORY_MAX_STORED = 200
export const BUTLER_MEMORY_MAX_TITLE_LEN = 80
export const BUTLER_MEMORY_MAX_SUMMARY_LEN = 360
export const BUTLER_MEMORY_MAX_KEYWORDS = 16
export const BUTLER_MEMORY_MAX_KEYWORD_LEN = 32
export const BUTLER_MEMORY_MAX_ARTIFACTS = 12
export const BUTLER_MEMORY_MAX_ARTIFACT_LEN = 512

export const BUTLER_AUTOPILOT_ALLOWED_INTERVALS = [0, 15, 30, 60, 120, 240, 480] as const
export type ButlerAutopilotIntervalMinutes = (typeof BUTLER_AUTOPILOT_ALLOWED_INTERVALS)[number]

export const BUTLER_ACTIVE_CONTEXT_MIN_EXCERPT_CHARS = 200
export const BUTLER_ACTIVE_CONTEXT_MAX_EXCERPT_CHARS = 4000
export const BUTLER_ACTIVE_CONTEXT_DEFAULT_EXCERPT_CHARS = 1200

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VALID_MEMORY_KINDS = new Set<ButlerMemoryKind>(['mission', 'conversation', 'fact'])
const MORNING_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Return true if a raw JSON object contains prototype-pollution keys as own properties. */
export function hasOwnForbiddenKey(value: unknown): boolean {
  if (!isPlainRecord(value)) return false
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) return true
  }
  return false
}

/** Return true if `value` matches strict 24-hour `HH:MM` format (`00:00`..`23:59`). */
export function isValidMorningTime(value: string): boolean {
  return MORNING_TIME_RE.test(value.trim())
}

// ---------------------------------------------------------------------------
// 1. Visual Long-Term Memory Manager
// ---------------------------------------------------------------------------

export interface ButlerMemoryListQuery {
  readonly query?: string
  readonly kind?: ButlerMemoryKind
  readonly pinnedOnly?: boolean
  readonly limit?: number
}

export interface ButlerMemoryStats {
  readonly total: number
  readonly pinned: number
  readonly mission: number
  readonly conversation: number
  readonly fact: number
}

export interface ButlerMemoryListResult {
  readonly ok: boolean
  readonly memories: readonly ButlerMemoryEntry[]
  readonly stats: ButlerMemoryStats
  readonly queryTruncated?: boolean
  readonly error?: string
}

export interface ButlerMemoryUpdateRequest {
  readonly id: string
  readonly title?: string
  readonly summary?: string
  readonly kind?: ButlerMemoryKind
  readonly keywords?: readonly string[]
  readonly pinned?: boolean
}

export interface ButlerMemoryMutationResult {
  readonly ok: boolean
  readonly entry?: ButlerMemoryEntry
  readonly deleted?: boolean
  readonly stats: ButlerMemoryStats
  readonly error?: string
}

export interface ButlerMemoryExportEnvelope {
  readonly version: 1
  readonly exportedAt: number
  readonly count: number
  readonly memories: readonly ButlerMemoryEntry[]
}

export interface ButlerMemoryExportResult {
  readonly ok: boolean
  readonly json?: string
  readonly count: number
  readonly byteLength: number
  readonly error?: string
}

export interface ButlerMemoryImportRequest {
  readonly json: string
  readonly overwrite?: boolean
}

export interface ButlerMemoryImportResult {
  readonly ok: boolean
  readonly imported: number
  readonly updated: number
  readonly skipped: number
  readonly rejected: number
  readonly total: number
  readonly stats: ButlerMemoryStats
  readonly error?: string
}

export const EMPTY_BUTLER_MEMORY_STATS: ButlerMemoryStats = {
  total: 0,
  pinned: 0,
  mission: 0,
  conversation: 0,
  fact: 0,
}

/** Runtime shape check for memory list/search requests from the renderer. */
export function isButlerMemoryListQuery(value: unknown): value is ButlerMemoryListQuery | undefined {
  if (value === undefined || value === null) return true
  if (!isPlainRecord(value) || hasOwnForbiddenKey(value)) return false
  if (value.query !== undefined && typeof value.query !== 'string') return false
  if (
    value.kind !== undefined &&
    (typeof value.kind !== 'string' || !VALID_MEMORY_KINDS.has(value.kind as ButlerMemoryKind))
  ) {
    return false
  }
  if (value.pinnedOnly !== undefined && typeof value.pinnedOnly !== 'boolean') return false
  if (
    value.limit !== undefined &&
    (typeof value.limit !== 'number' || !Number.isFinite(value.limit))
  ) {
    return false
  }
  return true
}

/** Runtime shape check for memory edit/pin requests from the renderer. */
export function isButlerMemoryUpdateRequest(value: unknown): value is ButlerMemoryUpdateRequest {
  if (!isPlainRecord(value) || hasOwnForbiddenKey(value)) return false
  if (typeof value.id !== 'string' || value.id.trim().length === 0 || value.id.length > 128) {
    return false
  }
  if (value.title !== undefined && typeof value.title !== 'string') return false
  if (value.summary !== undefined && typeof value.summary !== 'string') return false
  if (
    value.kind !== undefined &&
    (typeof value.kind !== 'string' || !VALID_MEMORY_KINDS.has(value.kind as ButlerMemoryKind))
  ) {
    return false
  }
  if (value.pinned !== undefined && typeof value.pinned !== 'boolean') return false
  if (value.keywords !== undefined) {
    if (!Array.isArray(value.keywords) || value.keywords.length > BUTLER_MEMORY_MAX_KEYWORDS * 2) {
      return false
    }
    if (!value.keywords.every((k) => typeof k === 'string')) return false
  }
  return true
}

/** Runtime shape check for memory import JSON requests from the renderer. */
export function isButlerMemoryImportRequest(value: unknown): value is ButlerMemoryImportRequest {
  if (!isPlainRecord(value) || hasOwnForbiddenKey(value)) return false
  if (typeof value.json !== 'string') return false
  if (value.overwrite !== undefined && typeof value.overwrite !== 'boolean') return false
  return true
}

// ---------------------------------------------------------------------------
// 2. Autopilot / Daily Briefing Scheduler
// ---------------------------------------------------------------------------

export type ButlerAutopilotTrigger = 'manual' | 'morning' | 'periodic'
export type ButlerAutopilotRunStatus = 'running' | 'done' | 'cancelled' | 'error'

export interface ButlerAutopilotConfig {
  readonly enabled: boolean
  readonly morningTime: string
  readonly periodicIntervalMinutes: number
  readonly includeTodos: boolean
  readonly includeRecentDocs: boolean
  readonly includeMemoryStats: boolean
  readonly lastMorningDayKey: string | null
  readonly lastPeriodicAt: number | null
}

export interface ButlerAutopilotConfigPatch {
  readonly enabled?: boolean
  readonly morningTime?: string
  readonly periodicIntervalMinutes?: number
  readonly includeTodos?: boolean
  readonly includeRecentDocs?: boolean
  readonly includeMemoryStats?: boolean
}

export interface ButlerAutopilotRunRecord {
  readonly id: string
  readonly trigger: ButlerAutopilotTrigger
  readonly status: ButlerAutopilotRunStatus
  readonly startedAt: number
  readonly finishedAt: number | null
  readonly briefing: ButlerBriefing | null
  readonly summaryText: string
  readonly todoCount: number
  readonly openTodoCount: number
  readonly recentDocCount: number
  readonly memoryCount: number
  readonly error?: string
}

export interface ButlerAutopilotState {
  readonly config: ButlerAutopilotConfig
  readonly running: boolean
  readonly activeRunId: string | null
  readonly nextMorningAt: number | null
  readonly nextPeriodicAt: number | null
  readonly history: readonly ButlerAutopilotRunRecord[]
}

export interface ButlerAutopilotRunResult {
  readonly ok: boolean
  readonly deduped?: boolean
  readonly cancelled?: boolean
  readonly runId?: string
  readonly record?: ButlerAutopilotRunRecord
  readonly state: ButlerAutopilotState
  readonly error?: string
}

export const DEFAULT_BUTLER_AUTOPILOT_CONFIG: ButlerAutopilotConfig = {
  enabled: false,
  morningTime: '09:00',
  periodicIntervalMinutes: 0,
  includeTodos: true,
  includeRecentDocs: true,
  includeMemoryStats: true,
  lastMorningDayKey: null,
  lastPeriodicAt: null,
}

function normalizeIntervalMinutes(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback
  const rounded = Math.max(0, Math.floor(raw))
  if (rounded === 0) return 0
  if (
    (BUTLER_AUTOPILOT_ALLOWED_INTERVALS as readonly number[]).includes(rounded)
  ) {
    return rounded
  }
  // Snap unsupported positive numbers to the nearest allowed interval.
  let best: number = BUTLER_AUTOPILOT_ALLOWED_INTERVALS[1]
  let bestDiff = Math.abs(rounded - best)
  for (const candidate of BUTLER_AUTOPILOT_ALLOWED_INTERVALS) {
    if (candidate === 0) continue
    const diff = Math.abs(rounded - candidate)
    if (diff < bestDiff) {
      best = candidate
      bestDiff = diff
    }
  }
  return best
}

/** Normalize untrusted persisted or patched autopilot config into safe bounded values. */
export function normalizeButlerAutopilotConfig(
  raw: unknown,
  base: ButlerAutopilotConfig = DEFAULT_BUTLER_AUTOPILOT_CONFIG,
): ButlerAutopilotConfig {
  if (!isPlainRecord(raw)) return base
  const morningTime =
    typeof raw.morningTime === 'string' && isValidMorningTime(raw.morningTime)
      ? raw.morningTime.trim()
      : base.morningTime
  const lastMorningDayKey =
    raw.lastMorningDayKey === null
      ? null
      : typeof raw.lastMorningDayKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastMorningDayKey)
        ? raw.lastMorningDayKey
        : base.lastMorningDayKey
  const lastPeriodicAt =
    raw.lastPeriodicAt === null
      ? null
      : typeof raw.lastPeriodicAt === 'number' && Number.isFinite(raw.lastPeriodicAt) && raw.lastPeriodicAt >= 0
        ? raw.lastPeriodicAt
        : base.lastPeriodicAt
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    morningTime,
    periodicIntervalMinutes: normalizeIntervalMinutes(
      raw.periodicIntervalMinutes,
      base.periodicIntervalMinutes,
    ),
    includeTodos: typeof raw.includeTodos === 'boolean' ? raw.includeTodos : base.includeTodos,
    includeRecentDocs:
      typeof raw.includeRecentDocs === 'boolean' ? raw.includeRecentDocs : base.includeRecentDocs,
    includeMemoryStats:
      typeof raw.includeMemoryStats === 'boolean'
        ? raw.includeMemoryStats
        : base.includeMemoryStats,
    lastMorningDayKey,
    lastPeriodicAt,
  }
}

/** Runtime shape check for partial autopilot config updates from IPC. */
export function isButlerAutopilotConfigPatch(value: unknown): value is ButlerAutopilotConfigPatch {
  if (!isPlainRecord(value) || hasOwnForbiddenKey(value)) return false
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false
  if (
    value.morningTime !== undefined &&
    (typeof value.morningTime !== 'string' || !isValidMorningTime(value.morningTime))
  ) {
    return false
  }
  if (
    value.periodicIntervalMinutes !== undefined &&
    (typeof value.periodicIntervalMinutes !== 'number' ||
      !Number.isFinite(value.periodicIntervalMinutes) ||
      value.periodicIntervalMinutes < 0)
  ) {
    return false
  }
  if (value.includeTodos !== undefined && typeof value.includeTodos !== 'boolean') return false
  if (value.includeRecentDocs !== undefined && typeof value.includeRecentDocs !== 'boolean') {
    return false
  }
  if (value.includeMemoryStats !== undefined && typeof value.includeMemoryStats !== 'boolean') {
    return false
  }
  return true
}

// ---------------------------------------------------------------------------
// 3. Active Document / Window Context Bridge
// ---------------------------------------------------------------------------

export interface ButlerActiveContextConfig {
  readonly enabled: boolean
  readonly includeExcerpt: boolean
  readonly maxExcerptChars: number
}

export interface ButlerActiveContextConfigPatch {
  readonly enabled?: boolean
  readonly includeExcerpt?: boolean
  readonly maxExcerptChars?: number
}

export interface ButlerSplitPaneContext {
  readonly id: string
  readonly kind: string
  readonly title: string
  readonly pathGranted: boolean
  readonly filePath?: string
}

export interface ButlerActiveContextSnapshot {
  readonly captureId: string
  readonly capturedAt: number
  readonly tabId: string
  readonly kind: string
  readonly title: string
  readonly pathGranted: boolean
  readonly filePath?: string
  readonly excerpt?: string
  readonly excerptTruncated: boolean
  readonly redactedCount: number
  readonly stale: boolean
  readonly splitTabs?: readonly ButlerSplitPaneContext[]
}

export interface ButlerActiveContextState {
  readonly config: ButlerActiveContextConfig
  readonly preview: ButlerActiveContextSnapshot | null
}

export const DEFAULT_BUTLER_ACTIVE_CONTEXT_CONFIG: ButlerActiveContextConfig = {
  enabled: false,
  includeExcerpt: true,
  maxExcerptChars: BUTLER_ACTIVE_CONTEXT_DEFAULT_EXCERPT_CHARS,
}

/** Normalize persisted or patched active-context bridge settings into safe bounds. */
export function normalizeButlerActiveContextConfig(
  raw: unknown,
  base: ButlerActiveContextConfig = DEFAULT_BUTLER_ACTIVE_CONTEXT_CONFIG,
): ButlerActiveContextConfig {
  if (!isPlainRecord(raw)) return base
  const rawMax = raw.maxExcerptChars
  const maxExcerptChars =
    typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0
      ? Math.max(
          BUTLER_ACTIVE_CONTEXT_MIN_EXCERPT_CHARS,
          Math.min(BUTLER_ACTIVE_CONTEXT_MAX_EXCERPT_CHARS, Math.floor(rawMax)),
        )
      : base.maxExcerptChars
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    includeExcerpt:
      typeof raw.includeExcerpt === 'boolean' ? raw.includeExcerpt : base.includeExcerpt,
    maxExcerptChars,
  }
}

/** Runtime shape check for partial active-context bridge config patches from IPC. */
export function isButlerActiveContextConfigPatch(
  value: unknown,
): value is ButlerActiveContextConfigPatch {
  if (!isPlainRecord(value) || hasOwnForbiddenKey(value)) return false
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false
  if (value.includeExcerpt !== undefined && typeof value.includeExcerpt !== 'boolean') {
    return false
  }
  if (
    value.maxExcerptChars !== undefined &&
    (typeof value.maxExcerptChars !== 'number' || !Number.isFinite(value.maxExcerptChars))
  ) {
    return false
  }
  return true
}
