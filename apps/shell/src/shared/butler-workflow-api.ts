/**
 * Shared IPC contracts, schedule validators (daily HH:MM, interval minutes,
 * 5-field cron), dry-run diff types, and strict runtime validators for the
 * Butler Desk Workflow Studio Lite panel and single-flight scheduler.
 */

export const BUTLER_WORKFLOW_MAX_JSON_BYTES = 256 * 1024
export const BUTLER_WORKFLOW_MAX_PARAM_LEN = 512
export const BUTLER_WORKFLOW_MAX_CRON_LEN = 100
export const BUTLER_WORKFLOW_MAX_HISTORY = 20
export const BUTLER_WORKFLOW_MAX_LOG_PREVIEW = 800
export const BUTLER_WORKFLOW_ALLOWED_INTERVALS = [0, 15, 30, 60, 120, 240, 480] as const

export type ButlerWorkflowScheduleMode = 'off' | 'daily' | 'interval' | 'cron'
export type ButlerWorkflowTrigger = 'manual' | 'schedule' | 'resume'
export type ButlerWorkflowRunStatus = 'running' | 'ok' | 'dry_run' | 'cancelled' | 'error'
export type ButlerWorkflowStepStatus =
  | 'pending'
  | 'running'
  | 'ok'
  | 'skipped'
  | 'cancelled'
  | 'error'
  | 'timeout'

export interface ButlerWorkflowOverrides {
  readonly inputDir?: string
  readonly outDir?: string
  readonly outFile?: string
  readonly preset?: string
}

export interface ButlerWorkflowStepDescriptor {
  readonly id: string
  readonly name?: string
  readonly action: string
  readonly dependsOn?: readonly string[]
  readonly timeoutMs?: number
  readonly params: Record<string, unknown>
}

export interface ButlerWorkflowRecipeSummary {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly steps: readonly ButlerWorkflowStepDescriptor[]
  readonly editableFields: readonly ('inputDir' | 'outDir' | 'outFile' | 'preset')[]
}

export interface ButlerWorkflowPresetSummary {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly sortMode: string
  readonly columns: number
}

export interface ButlerWorkflowScheduleConfig {
  readonly recipeId: string
  readonly enabled: boolean
  readonly mode: ButlerWorkflowScheduleMode
  readonly dailyTime: string
  readonly intervalMinutes: number
  readonly cronExpr: string
  readonly overrides: ButlerWorkflowOverrides
  readonly lastRunDayKey: string | null
  readonly lastRunMinuteKey: string | null
  readonly lastRunAt: number | null
  readonly lastStatus: ButlerWorkflowRunStatus | null
  readonly nextRunAt: number | null
}

export interface ButlerWorkflowSchedulePatch {
  readonly recipeId: string
  readonly enabled?: boolean
  readonly mode?: ButlerWorkflowScheduleMode
  readonly dailyTime?: string
  readonly intervalMinutes?: number
  readonly cronExpr?: string
  readonly overrides?: ButlerWorkflowOverrides
}

export interface ButlerWorkflowStepRecord {
  readonly stepId: string
  readonly action: string
  readonly status: ButlerWorkflowStepStatus
  readonly durationMs: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly output?: Record<string, unknown>
  readonly outputPreview?: string
  readonly error?: string
  readonly resumedFromCache?: boolean
}

export interface ButlerWorkflowDryRunDiffItem {
  readonly stepId: string
  readonly action: string
  readonly field: string
  readonly before: string
  readonly after: string
}

export interface ButlerWorkflowRunRecord {
  readonly runId: string
  readonly recipeId: string
  readonly recipeName: string
  readonly trigger: ButlerWorkflowTrigger
  readonly status: ButlerWorkflowRunStatus
  readonly dryRun: boolean
  readonly startedAt: number
  readonly finishedAt: number | null
  readonly durationMs: number
  readonly order: readonly string[]
  readonly steps: readonly ButlerWorkflowStepRecord[]
  readonly outputs: readonly string[]
  readonly cleanedTempFiles: readonly string[]
  readonly lockReleased: boolean
  readonly overrides?: ButlerWorkflowOverrides
  readonly customRecipeJson?: string
  readonly resumedFromRunId?: string
  readonly resumedFromStepId?: string
  readonly failedStepId?: string
  readonly error?: string
}

export interface ButlerWorkflowValidationIssue {
  readonly code: string
  readonly path: string
  readonly message: string
}

export interface ButlerWorkflowDryRunResult {
  readonly ok: boolean
  readonly status: 'dry_run' | 'error'
  readonly recipeId: string
  readonly recipeName: string
  readonly order: readonly string[]
  readonly steps: readonly ButlerWorkflowStepRecord[]
  readonly diffs: readonly ButlerWorkflowDryRunDiffItem[]
  readonly issues: readonly ButlerWorkflowValidationIssue[]
  readonly durationMs: number
  readonly error?: string
}

export interface ButlerWorkflowStudioSnapshot {
  readonly workspaceRoot: string
  readonly recipes: readonly ButlerWorkflowRecipeSummary[]
  readonly presets: readonly ButlerWorkflowPresetSummary[]
  readonly schedules: readonly ButlerWorkflowScheduleConfig[]
  readonly activeRun: ButlerWorkflowRunRecord | null
  readonly history: readonly ButlerWorkflowRunRecord[]
}

export interface ButlerWorkflowRunRequest {
  readonly recipeId?: string
  readonly customRecipeJson?: string
  readonly overrides?: ButlerWorkflowOverrides
}

export interface ButlerWorkflowResumeRequest {
  readonly runId: string
}

export interface ButlerWorkflowRunResponse {
  readonly ok: boolean
  readonly deduped?: boolean
  readonly cancelled?: boolean
  readonly runId?: string
  readonly record?: ButlerWorkflowRunRecord
  readonly snapshot: ButlerWorkflowStudioSnapshot
  readonly issues?: readonly ButlerWorkflowValidationIssue[]
  readonly error?: string
}

export interface ButlerWorkflowCancelResponse {
  readonly ok: boolean
  readonly cancelled: boolean
  readonly snapshot: ButlerWorkflowStudioSnapshot
}

export interface ButlerWorkflowScheduleSaveResponse {
  readonly ok: boolean
  readonly schedule?: ButlerWorkflowScheduleConfig
  readonly snapshot: ButlerWorkflowStudioSnapshot
  readonly error?: string
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const DAILY_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const SAFE_RECIPE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const VALID_MODES = new Set<ButlerWorkflowScheduleMode>(['off', 'daily', 'interval', 'cron'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Return true if `value` contains prototype-pollution keys as own properties. */
export function hasForbiddenWorkflowKey(value: unknown): boolean {
  if (!isPlainRecord(value)) return false
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true
  }
  return false
}

/** Strict 24-hour HH:MM check (`00:00`..`23:59`). */
export function isValidWorkflowDailyTime(value: string): boolean {
  return typeof value === 'string' && DAILY_TIME_RE.test(value.trim())
}

/** Format a local calendar day key `YYYY-MM-DD`. */
export function formatWorkflowDayKey(tsMs: number): string {
  const d = new Date(tsMs)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** Format a local minute key `YYYY-MM-DDTHH:MM` for idempotent schedule firing. */
export function formatWorkflowMinuteKey(tsMs: number): string {
  const d = new Date(tsMs)
  const h = String(d.getHours()).padStart(2, '0')
  const min = String(d.getMinutes()).padStart(2, '0')
  return `${formatWorkflowDayKey(tsMs)}T${h}:${min}`
}

interface ParsedCronField {
  readonly any: boolean
  readonly values: ReadonlySet<number>
}

interface ParsedCronExpr {
  readonly minute: ParsedCronField
  readonly hour: ParsedCronField
  readonly dom: ParsedCronField
  readonly month: ParsedCronField
  readonly dow: ParsedCronField
}

function parseCronField(
  token: string,
  min: number,
  max: number,
  normalizeDow: boolean,
): ParsedCronField | null {
  const trimmed = token.trim()
  if (!trimmed) return null
  if (trimmed === '*') {
    const all = new Set<number>()
    for (let v = min; v <= max; v += 1) all.add(normalizeDow && v === 7 ? 0 : v)
    return { any: true, values: all }
  }

  const values = new Set<number>()
  const parts = trimmed.split(',')
  if (parts.length === 0 || parts.length > 32) return null

  for (const part of parts) {
    const p = part.trim()
    if (!p) return null
    const slashParts = p.split('/')
    if (slashParts.length > 2) return null
    const rangePart = slashParts[0]!
    let step = 1
    if (slashParts.length === 2) {
      if (!/^\d+$/.test(slashParts[1]!)) return null
      step = Number.parseInt(slashParts[1]!, 10)
      if (!Number.isInteger(step) || step <= 0 || step > max - min + 1) return null
    }

    let start: number
    let end: number
    if (rangePart === '*') {
      start = min
      end = max
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-')
      if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]!) || !/^\d+$/.test(bounds[1]!)) {
        return null
      }
      start = Number.parseInt(bounds[0]!, 10)
      end = Number.parseInt(bounds[1]!, 10)
      if (start > end) return null
    } else {
      if (!/^\d+$/.test(rangePart)) return null
      start = Number.parseInt(rangePart, 10)
      end = slashParts.length === 2 ? max : start
    }

    const upperLimit = normalizeDow ? 7 : max
    if (start < min || end > upperLimit || start > upperLimit) return null
    for (let v = start; v <= end; v += step) {
      values.add(normalizeDow && v === 7 ? 0 : v)
    }
  }

  if (values.size === 0) return null
  return { any: false, values }
}

function parseCronInternal(expr: string): { ok: true; parsed: ParsedCronExpr } | { ok: false; error: string } {
  if (typeof expr !== 'string') return { ok: false, error: 'Cron expression must be a string.' }
  const trimmed = expr.trim()
  if (!trimmed) return { ok: false, error: 'Cron expression cannot be empty.' }
  if (trimmed.length > BUTLER_WORKFLOW_MAX_CRON_LEN) {
    return { ok: false, error: `Cron expression exceeds ${BUTLER_WORKFLOW_MAX_CRON_LEN} characters.` }
  }
  const fields = trimmed.split(/\s+/)
  if (fields.length !== 5) {
    return { ok: false, error: 'Cron expression must have exactly 5 fields: min hour dom month dow.' }
  }
  const minute = parseCronField(fields[0]!, 0, 59, false)
  if (!minute) return { ok: false, error: `Invalid cron minute field: "${fields[0]}".` }
  const hour = parseCronField(fields[1]!, 0, 23, false)
  if (!hour) return { ok: false, error: `Invalid cron hour field: "${fields[1]}".` }
  const dom = parseCronField(fields[2]!, 1, 31, false)
  if (!dom) return { ok: false, error: `Invalid cron day-of-month field: "${fields[2]}".` }
  const month = parseCronField(fields[3]!, 1, 12, false)
  if (!month) return { ok: false, error: `Invalid cron month field: "${fields[3]}".` }
  const dow = parseCronField(fields[4]!, 0, 6, true)
  if (!dow) return { ok: false, error: `Invalid cron day-of-week field: "${fields[4]}".` }
  return { ok: true, parsed: { minute, hour, dom, month, dow } }
}

/** Validate a 5-field cron expression (`min hour dom month dow`). */
export function validateCronExpr(expr: string): { ok: true } | { ok: false; error: string } {
  const res = parseCronInternal(expr)
  return res.ok ? { ok: true } : { ok: false, error: res.error }
}

/** Check whether a timestamp matches a parsed 5-field cron expression (local time). */
export function matchesCronExpr(expr: string, tsMs: number): boolean {
  const res = parseCronInternal(expr)
  if (!res.ok) return false
  const { minute, hour, dom, month, dow } = res.parsed
  const d = new Date(tsMs)
  if (!minute.values.has(d.getMinutes())) return false
  if (!hour.values.has(d.getHours())) return false
  if (!month.values.has(d.getMonth() + 1)) return false
  const domMatch = dom.values.has(d.getDate())
  const dowMatch = dow.values.has(d.getDay())
  if (!dom.any && !dow.any) return domMatch || dowMatch
  return domMatch && dowMatch
}

/**
 * Compute the next local timestamp matching a 5-field cron expression strictly
 * after `afterMs`. Scans at most 366 days forward to guarantee termination on
 * impossible calendar dates such as `0 0 31 2 *`.
 */
export function computeNextCronRun(expr: string, afterMs: number): number | null {
  const res = parseCronInternal(expr)
  if (!res.ok) return null
  const { minute, hour, dom, month, dow } = res.parsed
  const cursor = new Date(afterMs)
  cursor.setSeconds(0, 0)
  cursor.setMinutes(cursor.getMinutes() + 1)

  const limitMs = afterMs + 366 * 24 * 60 * 60_000
  while (cursor.getTime() <= limitMs) {
    if (!month.values.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }
    const domMatch = dom.values.has(cursor.getDate())
    const dowMatch = dow.values.has(cursor.getDay())
    const dayOk = !dom.any && !dow.any ? domMatch || dowMatch : domMatch && dowMatch
    if (!dayOk) {
      cursor.setDate(cursor.getDate() + 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }
    if (!hour.values.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0)
      continue
    }
    if (!minute.values.has(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0)
      continue
    }
    return cursor.getTime()
  }
  return null
}

/** Strip ASCII control chars (except newline/tab) and Unicode bidi overrides from display strings. */
export function sanitizeWorkflowDisplayText(raw: string, maxLen = BUTLER_WORKFLOW_MAX_LOG_PREVIEW): string {
  const cleaned = raw
    .replace(/\0/g, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 1)}…`
}

function isValidOverrideString(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    !value.includes('\0') &&
    value.length <= BUTLER_WORKFLOW_MAX_PARAM_LEN
  )
}

/** Strict runtime check for workflow override objects passed over IPC. */
export function isButlerWorkflowOverrides(value: unknown): value is ButlerWorkflowOverrides {
  if (value === undefined) return true
  if (!isPlainRecord(value) || hasForbiddenWorkflowKey(value)) return false
  for (const field of ['inputDir', 'outDir', 'outFile', 'preset'] as const) {
    if (value[field] !== undefined && !isValidOverrideString(value[field])) return false
  }
  return true
}

/** Strict runtime check for dry-run / execute requests from the renderer. */
export function isButlerWorkflowRunRequest(value: unknown): value is ButlerWorkflowRunRequest {
  if (!isPlainRecord(value) || hasForbiddenWorkflowKey(value)) return false
  if (value.recipeId !== undefined) {
    if (typeof value.recipeId !== 'string' || !SAFE_RECIPE_ID_RE.test(value.recipeId.trim())) {
      return false
    }
  }
  if (value.customRecipeJson !== undefined) {
    if (typeof value.customRecipeJson !== 'string') return false
    if (value.customRecipeJson.length > BUTLER_WORKFLOW_MAX_JSON_BYTES * 2) return false
  }
  if (!value.recipeId && !value.customRecipeJson) return false
  if (!isButlerWorkflowOverrides(value.overrides)) return false
  return true
}

/** Strict runtime check for resume-from-failed-step requests. */
export function isButlerWorkflowResumeRequest(value: unknown): value is ButlerWorkflowResumeRequest {
  if (!isPlainRecord(value) || hasForbiddenWorkflowKey(value)) return false
  return typeof value.runId === 'string' && value.runId.trim().length > 0 && value.runId.length <= 80
}

/** Strict runtime check for schedule save requests from the renderer. */
export function isButlerWorkflowSchedulePatch(value: unknown): value is ButlerWorkflowSchedulePatch {
  if (!isPlainRecord(value) || hasForbiddenWorkflowKey(value)) return false
  if (typeof value.recipeId !== 'string' || !SAFE_RECIPE_ID_RE.test(value.recipeId.trim())) {
    return false
  }
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false
  if (
    value.mode !== undefined &&
    (typeof value.mode !== 'string' || !VALID_MODES.has(value.mode as ButlerWorkflowScheduleMode))
  ) {
    return false
  }
  if (value.dailyTime !== undefined && (typeof value.dailyTime !== 'string' || value.dailyTime.length > 32)) {
    return false
  }
  if (
    value.intervalMinutes !== undefined &&
    (typeof value.intervalMinutes !== 'number' ||
      !Number.isFinite(value.intervalMinutes) ||
      value.intervalMinutes < 0)
  ) {
    return false
  }
  if (
    value.cronExpr !== undefined &&
    (typeof value.cronExpr !== 'string' || value.cronExpr.length > BUTLER_WORKFLOW_MAX_CRON_LEN)
  ) {
    return false
  }
  if (!isButlerWorkflowOverrides(value.overrides)) return false
  return true
}
