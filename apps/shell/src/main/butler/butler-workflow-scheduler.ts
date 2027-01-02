/**
 * Single-flight scheduled workflow runner and IPC registrar for Butler Desk's
 * Workflow Studio Lite panel.
 *
 * Built atop `apps/shell/src/main/workflow-engine.ts` and
 * `packages/cli/src/workflow-schema.ts`, mirroring `butler-autopilot.ts`:
 * - Atomic `0o600` persistence for schedules and bounded run history.
 * - Corrupt-file & prototype-pollution safe recovery on startup.
 * - Strict single-flight lock across manual runs and overlapping timer ticks.
 * - AbortSignal cancellation leaving zero zombie runs and verifying lock release.
 * - True resume-from-failed-step seeding verified upstream step outputs.
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import {
  getBuiltinWorkflowRecipe,
  parseWorkflowRecipeJson,
  validateSafeWorkflowPath,
  validateWorkflowRecipe,
  type WorkflowRecipe,
  type WorkflowStep,
} from '@genoffice/cli/workflow-schema'
import {
  BUTLER_WORKFLOW_ALLOWED_INTERVALS,
  BUTLER_WORKFLOW_MAX_HISTORY,
  BUTLER_WORKFLOW_MAX_LOG_PREVIEW,
  BUTLER_WORKFLOW_MAX_PARAM_LEN,
  computeNextCronRun,
  formatWorkflowDayKey,
  formatWorkflowMinuteKey,
  isButlerWorkflowResumeRequest,
  isButlerWorkflowRunRequest,
  isButlerWorkflowSchedulePatch,
  isValidWorkflowDailyTime,
  matchesCronExpr,
  sanitizeWorkflowDisplayText,
  validateCronExpr,
  type ButlerWorkflowCancelResponse,
  type ButlerWorkflowDryRunDiffItem,
  type ButlerWorkflowDryRunResult,
  type ButlerWorkflowOverrides,
  type ButlerWorkflowRecipeSummary,
  type ButlerWorkflowRunRecord,
  type ButlerWorkflowRunRequest,
  type ButlerWorkflowRunResponse,
  type ButlerWorkflowRunStatus,
  type ButlerWorkflowScheduleConfig,
  type ButlerWorkflowScheduleMode,
  type ButlerWorkflowSchedulePatch,
  type ButlerWorkflowScheduleSaveResponse,
  type ButlerWorkflowStepRecord,
  type ButlerWorkflowStepStatus,
  type ButlerWorkflowStudioSnapshot,
  type ButlerWorkflowTrigger,
} from '../../shared/butler-workflow-api'
import { HOME_CHANNELS } from '../../shared/home-api'
import {
  listBuiltinRecipes,
  listLayoutPresets,
  runWorkflow,
  type WorkflowEngineDeps,
  type WorkflowStepResult,
} from '../workflow-engine'
import { atomicWriteSecureFile } from './butler-secure-write'

const STATE_FILENAME = 'butler-workflow-studio.json'
const DEFAULT_TICK_INTERVAL_MS = 30_000
const MAX_SCHEDULE_FAILURES_PER_DAY = 3
const FAILURE_RETRY_BACKOFF_MS = 15 * 60_000
const VALID_MODES = new Set<ButlerWorkflowScheduleMode>(['off', 'daily', 'interval', 'cron'])
const VALID_TRIGGERS = new Set<ButlerWorkflowTrigger>(['manual', 'schedule', 'resume'])
const VALID_RUN_STATUSES = new Set<ButlerWorkflowRunStatus>([
  'running',
  'ok',
  'dry_run',
  'cancelled',
  'error',
])
const VALID_STEP_STATUSES = new Set<ButlerWorkflowStepStatus>([
  'pending',
  'running',
  'ok',
  'skipped',
  'cancelled',
  'error',
  'timeout',
])

interface PersistedWorkflowStudioState {
  readonly version: 1
  readonly schedules: readonly ButlerWorkflowScheduleConfig[]
  readonly history: readonly ButlerWorkflowRunRecord[]
  readonly updatedAt: number
}

export interface ButlerWorkflowSchedulerDeps {
  readonly statePath: string
  readonly workspaceRoot: string
  readonly engineDeps: Omit<WorkflowEngineDeps, 'rootDir'>
  readonly now?: () => number
  readonly tickIntervalMs?: number
  readonly onSnapshotChanged?: (snapshot: ButlerWorkflowStudioSnapshot) => void
}

export interface ButlerWorkflowScheduler {
  start(): void
  dispose(): void
  getSnapshot(): ButlerWorkflowStudioSnapshot
  dryRun(req: ButlerWorkflowRunRequest): Promise<ButlerWorkflowDryRunResult>
  run(
    req: ButlerWorkflowRunRequest,
    opts?: { readonly trigger?: ButlerWorkflowTrigger; readonly signal?: AbortSignal },
  ): Promise<ButlerWorkflowRunResponse>
  resume(runId: string, opts?: { readonly signal?: AbortSignal }): Promise<ButlerWorkflowRunResponse>
  cancel(reason?: string): Promise<ButlerWorkflowCancelResponse>
  saveSchedule(patch: ButlerWorkflowSchedulePatch): Promise<ButlerWorkflowScheduleSaveResponse>
  tick(): Promise<ButlerWorkflowRunResponse | null>
}

/** Resolve the persisted Workflow Studio state file inside `userDataDir`. */
export function butlerWorkflowStatePath(userDataDir: string): string {
  return join(userDataDir, STATE_FILENAME)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeJsonReviver(key: string, value: unknown): unknown {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined
  return value
}

function inferEditableFields(
  recipe: WorkflowRecipe,
): ('inputDir' | 'outDir' | 'outFile' | 'preset')[] {
  const fields = new Set<'inputDir' | 'outDir' | 'outFile' | 'preset'>()
  for (const step of recipe.steps) {
    if (step.action === 'batch_sanitize' || step.action === 'batch_convert') {
      fields.add('inputDir')
      fields.add('outDir')
    } else if (step.action === 'window_layout') {
      fields.add('preset')
    } else if (step.action === 'export_summary_report') {
      fields.add('outFile')
    }
  }
  return [...fields]
}

function toRecipeSummary(recipe: WorkflowRecipe): ButlerWorkflowRecipeSummary {
  return {
    id: recipe.id,
    name: recipe.name,
    ...(recipe.description ? { description: recipe.description } : {}),
    steps: recipe.steps.map((s) => ({
      id: s.id,
      ...(s.name ? { name: s.name } : {}),
      action: s.action,
      ...(s.dependsOn ? { dependsOn: [...s.dependsOn] } : {}),
      ...(s.timeoutMs !== undefined ? { timeoutMs: s.timeoutMs } : {}),
      params: { ...s.params },
    })),
    editableFields: inferEditableFields(recipe),
  }
}

function sanitizeOverrides(raw: unknown): ButlerWorkflowOverrides {
  if (!isPlainRecord(raw)) return {}
  const out: {
    inputDir?: string
    outDir?: string
    outFile?: string
    preset?: string
  } = {}
  for (const field of ['inputDir', 'outDir', 'outFile', 'preset'] as const) {
    const val = raw[field]
    if (typeof val === 'string') {
      const trimmed = val.replace(/\0/g, '').trim().slice(0, BUTLER_WORKFLOW_MAX_PARAM_LEN)
      if (trimmed) out[field] = trimmed
    }
  }
  return out
}

function validateOverridesAgainstRoot(
  overrides: ButlerWorkflowOverrides,
  rootDir: string,
): string | null {
  for (const field of ['inputDir', 'outDir', 'outFile'] as const) {
    const val = overrides[field]
    if (!val) continue
    const check = validateSafeWorkflowPath(val, rootDir)
    if (!check.ok) return `${field}: ${check.reason}`
  }
  return null
}

function defaultSchedule(recipeId: string): ButlerWorkflowScheduleConfig {
  return {
    recipeId,
    enabled: false,
    mode: 'off',
    dailyTime: '09:00',
    intervalMinutes: 60,
    cronExpr: '0 9 * * 1-5',
    overrides: {},
    lastRunDayKey: null,
    lastRunMinuteKey: null,
    lastRunAt: null,
    lastStatus: null,
    nextRunAt: null,
  }
}

function computeNextRunAt(config: ButlerWorkflowScheduleConfig, nowMs: number): number | null {
  if (!config.enabled || config.mode === 'off') return null
  if (config.mode === 'daily') {
    if (!isValidWorkflowDailyTime(config.dailyTime)) return null
    const [hStr, mStr] = config.dailyTime.trim().split(':')
    const candidate = new Date(nowMs)
    candidate.setHours(Number.parseInt(hStr!, 10), Number.parseInt(mStr!, 10), 0, 0)
    const todayKey = formatWorkflowDayKey(nowMs)
    if (candidate.getTime() <= nowMs && config.lastRunDayKey === todayKey) {
      candidate.setDate(candidate.getDate() + 1)
    } else if (candidate.getTime() < nowMs && config.lastRunDayKey !== todayKey) {
      return nowMs
    }
    return candidate.getTime()
  }
  if (config.mode === 'interval') {
    if (config.intervalMinutes <= 0) return null
    const intervalMs = config.intervalMinutes * 60_000
    if (config.lastRunAt === null) return nowMs + intervalMs
    return Math.max(nowMs, config.lastRunAt + intervalMs)
  }
  if (config.mode === 'cron') {
    return computeNextCronRun(config.cronExpr, nowMs)
  }
  return null
}

function formatOutputPreview(output: Record<string, unknown> | undefined): string | undefined {
  if (!output) return undefined
  try {
    return sanitizeWorkflowDisplayText(JSON.stringify(output, null, 2), BUTLER_WORKFLOW_MAX_LOG_PREVIEW)
  } catch {
    return undefined
  }
}

function mergeStepParams(step: WorkflowStep, overrides?: ButlerWorkflowOverrides): Record<string, unknown> {
  const params: Record<string, unknown> = { ...step.params }
  if (!overrides) return params
  if (step.action === 'batch_sanitize' || step.action === 'batch_convert') {
    if (overrides.inputDir) params.inputDir = overrides.inputDir
    if (overrides.outDir) params.outDir = overrides.outDir
  } else if (step.action === 'window_layout' && overrides.preset) {
    params.preset = overrides.preset
  } else if (step.action === 'export_summary_report' && overrides.outFile) {
    params.outFile = overrides.outFile
  }
  return params
}

function computeDryRunDiffs(
  recipe: WorkflowRecipe,
  order: readonly string[],
  overrides?: ButlerWorkflowOverrides,
): ButlerWorkflowDryRunDiffItem[] {
  const byId = new Map(recipe.steps.map((s) => [s.id, s]))
  const diffs: ButlerWorkflowDryRunDiffItem[] = []
  for (const stepId of order) {
    const step = byId.get(stepId)
    if (!step) continue
    const afterParams = mergeStepParams(step, overrides)
    const keys = new Set([...Object.keys(step.params), ...Object.keys(afterParams)])
    for (const key of keys) {
      const beforeVal = step.params[key]
      const afterVal = afterParams[key]
      const beforeStr = beforeVal === undefined ? '(unset)' : JSON.stringify(beforeVal)
      const afterStr = afterVal === undefined ? '(unset)' : JSON.stringify(afterVal)
      if (beforeStr !== afterStr) {
        diffs.push({
          stepId: step.id,
          action: step.action,
          field: key,
          before: sanitizeWorkflowDisplayText(beforeStr, 200),
          after: sanitizeWorkflowDisplayText(afterStr, 200),
        })
      }
    }
  }
  return diffs
}

function normalizePersistedStep(raw: unknown): ButlerWorkflowStepRecord | null {
  if (!isPlainRecord(raw)) return null
  const stepId = typeof raw.stepId === 'string' && raw.stepId.trim() ? raw.stepId.trim().slice(0, 64) : ''
  const action = typeof raw.action === 'string' && raw.action.trim() ? raw.action.trim().slice(0, 64) : ''
  const status =
    typeof raw.status === 'string' && VALID_STEP_STATUSES.has(raw.status as ButlerWorkflowStepStatus)
      ? (raw.status as ButlerWorkflowStepStatus)
      : null
  if (!stepId || !action || !status) return null
  const settledStatus: ButlerWorkflowStepStatus =
    status === 'running' || status === 'pending' ? 'cancelled' : status
  const output = isPlainRecord(raw.output) ? raw.output : undefined
  return {
    stepId,
    action,
    status: settledStatus,
    durationMs:
      typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0
        ? Math.floor(raw.durationMs)
        : 0,
    ...(typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt)
      ? { startedAt: raw.startedAt }
      : {}),
    ...(typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt)
      ? { finishedAt: raw.finishedAt }
      : {}),
    ...(output ? { output } : {}),
    ...(typeof raw.outputPreview === 'string'
      ? { outputPreview: sanitizeWorkflowDisplayText(raw.outputPreview) }
      : output
        ? { outputPreview: formatOutputPreview(output) }
        : {}),
    ...(typeof raw.error === 'string' && raw.error.trim()
      ? { error: sanitizeWorkflowDisplayText(raw.error, 400) }
      : {}),
    ...(raw.resumedFromCache === true ? { resumedFromCache: true } : {}),
  }
}

function normalizePersistedRun(raw: unknown): ButlerWorkflowRunRecord | null {
  if (!isPlainRecord(raw)) return null
  const runId = typeof raw.runId === 'string' && raw.runId.trim() ? raw.runId.trim().slice(0, 80) : ''
  const recipeId =
    typeof raw.recipeId === 'string' && raw.recipeId.trim() ? raw.recipeId.trim().slice(0, 64) : ''
  const recipeName =
    typeof raw.recipeName === 'string' && raw.recipeName.trim()
      ? sanitizeWorkflowDisplayText(raw.recipeName.trim(), 160)
      : recipeId
  const trigger =
    typeof raw.trigger === 'string' && VALID_TRIGGERS.has(raw.trigger as ButlerWorkflowTrigger)
      ? (raw.trigger as ButlerWorkflowTrigger)
      : null
  const status =
    typeof raw.status === 'string' && VALID_RUN_STATUSES.has(raw.status as ButlerWorkflowRunStatus)
      ? (raw.status as ButlerWorkflowRunStatus)
      : null
  const startedAt =
    typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) ? raw.startedAt : null
  if (!runId || !recipeId || !trigger || !status || startedAt === null) return null

  // Any run left in 'running' across a process restart is marked 'cancelled'.
  const settledStatus: ButlerWorkflowRunStatus = status === 'running' ? 'cancelled' : status
  const steps = Array.isArray(raw.steps)
    ? raw.steps.map(normalizePersistedStep).filter((s): s is ButlerWorkflowStepRecord => s !== null)
    : []
  const order = Array.isArray(raw.order)
    ? raw.order.filter((id): id is string => typeof id === 'string').slice(0, 32)
    : steps.map((s) => s.stepId)

  return {
    runId,
    recipeId,
    recipeName,
    trigger,
    status: settledStatus,
    dryRun: raw.dryRun === true,
    startedAt,
    finishedAt:
      typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt)
        ? raw.finishedAt
        : startedAt,
    durationMs:
      typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0
        ? Math.floor(raw.durationMs)
        : 0,
    order,
    steps,
    outputs: Array.isArray(raw.outputs)
      ? raw.outputs.filter((p): p is string => typeof p === 'string').slice(0, 64)
      : [],
    cleanedTempFiles: Array.isArray(raw.cleanedTempFiles)
      ? raw.cleanedTempFiles.filter((p): p is string => typeof p === 'string').slice(0, 64)
      : [],
    lockReleased: raw.lockReleased !== false,
    ...(isPlainRecord(raw.overrides) ? { overrides: sanitizeOverrides(raw.overrides) } : {}),
    ...(typeof raw.customRecipeJson === 'string' && raw.customRecipeJson.length <= 256 * 1024
      ? { customRecipeJson: raw.customRecipeJson }
      : {}),
    ...(typeof raw.resumedFromRunId === 'string' ? { resumedFromRunId: raw.resumedFromRunId } : {}),
    ...(typeof raw.resumedFromStepId === 'string' ? { resumedFromStepId: raw.resumedFromStepId } : {}),
    ...(typeof raw.failedStepId === 'string' ? { failedStepId: raw.failedStepId } : {}),
    ...(typeof raw.error === 'string' && raw.error.trim()
      ? { error: sanitizeWorkflowDisplayText(raw.error, 400) }
      : settledStatus === 'cancelled' && status === 'running'
        ? { error: 'Run interrupted by restart.' }
        : {}),
  }
}

function normalizePersistedSchedule(raw: unknown, allowedRecipeIds: ReadonlySet<string>): ButlerWorkflowScheduleConfig | null {
  if (!isPlainRecord(raw)) return null
  const recipeId = typeof raw.recipeId === 'string' ? raw.recipeId.trim() : ''
  if (!recipeId || !allowedRecipeIds.has(recipeId)) return null
  const base = defaultSchedule(recipeId)
  const mode =
    typeof raw.mode === 'string' && VALID_MODES.has(raw.mode as ButlerWorkflowScheduleMode)
      ? (raw.mode as ButlerWorkflowScheduleMode)
      : 'off'
  const dailyTime =
    typeof raw.dailyTime === 'string' && isValidWorkflowDailyTime(raw.dailyTime)
      ? raw.dailyTime.trim()
      : base.dailyTime
  const rawInterval = raw.intervalMinutes
  const intervalMinutes =
    typeof rawInterval === 'number' &&
    (BUTLER_WORKFLOW_ALLOWED_INTERVALS as readonly number[]).includes(Math.floor(rawInterval))
      ? Math.floor(rawInterval)
      : base.intervalMinutes
  const cronExpr =
    typeof raw.cronExpr === 'string' && validateCronExpr(raw.cronExpr).ok
      ? raw.cronExpr.trim()
      : base.cronExpr
  const enabled = raw.enabled === true && mode !== 'off'
  return {
    recipeId,
    enabled,
    mode,
    dailyTime,
    intervalMinutes,
    cronExpr,
    overrides: sanitizeOverrides(raw.overrides),
    lastRunDayKey:
      typeof raw.lastRunDayKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.lastRunDayKey)
        ? raw.lastRunDayKey
        : null,
    lastRunMinuteKey:
      typeof raw.lastRunMinuteKey === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw.lastRunMinuteKey)
        ? raw.lastRunMinuteKey
        : null,
    lastRunAt:
      typeof raw.lastRunAt === 'number' && Number.isFinite(raw.lastRunAt) && raw.lastRunAt >= 0
        ? raw.lastRunAt
        : null,
    lastStatus:
      typeof raw.lastStatus === 'string' && VALID_RUN_STATUSES.has(raw.lastStatus as ButlerWorkflowRunStatus)
        ? (raw.lastStatus as ButlerWorkflowRunStatus)
        : null,
    nextRunAt: null,
  }
}

function loadState(
  filePath: string,
  allowedRecipeIds: ReadonlySet<string>,
): {
  schedules: Map<string, ButlerWorkflowScheduleConfig>
  history: ButlerWorkflowRunRecord[]
} {
  const schedules = new Map<string, ButlerWorkflowScheduleConfig>()
  for (const id of allowedRecipeIds) schedules.set(id, defaultSchedule(id))
  if (!existsSync(filePath)) return { schedules, history: [] }
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'), safeJsonReviver)
    if (!isPlainRecord(parsed)) return { schedules, history: [] }
    if (Array.isArray(parsed.schedules)) {
      for (const item of parsed.schedules) {
        const normalized = normalizePersistedSchedule(item, allowedRecipeIds)
        if (normalized) schedules.set(normalized.recipeId, normalized)
      }
    }
    const history: ButlerWorkflowRunRecord[] = []
    if (Array.isArray(parsed.history)) {
      for (const item of parsed.history) {
        const normalized = normalizePersistedRun(item)
        if (normalized) history.push(normalized)
        if (history.length >= BUTLER_WORKFLOW_MAX_HISTORY) break
      }
    }
    return { schedules, history }
  } catch {
    return { schedules, history: [] }
  }
}

/** Create the Workflow Studio Lite single-flight scheduler service. */
export function createButlerWorkflowScheduler(
  deps: ButlerWorkflowSchedulerDeps,
): ButlerWorkflowScheduler {
  const nowFn = deps.now ?? (() => Date.now())
  const workspaceRoot = resolve(deps.workspaceRoot)
  const tickIntervalMs =
    typeof deps.tickIntervalMs === 'number' && Number.isFinite(deps.tickIntervalMs) && deps.tickIntervalMs >= 1000
      ? Math.floor(deps.tickIntervalMs)
      : DEFAULT_TICK_INTERVAL_MS

  const builtinRecipes = listBuiltinRecipes()
  const recipeSummaries = builtinRecipes.map(toRecipeSummary)
  const presetSummaries = listLayoutPresets().map((p) => ({
    id: p.id,
    label: p.label,
    description: p.description,
    sortMode: p.sortMode,
    columns: p.columns,
  }))
  const allowedRecipeIds = new Set(builtinRecipes.map((r) => r.id))

  const loaded = loadState(deps.statePath, allowedRecipeIds)
  const schedules = loaded.schedules
  let history: ButlerWorkflowRunRecord[] = loaded.history
  let timer: ReturnType<typeof setInterval> | null = null
  let disposed = false
  let persistChain: Promise<void> = Promise.resolve()

  const failureTrack = new Map<string, { dayKey: string; count: number; lastAt: number }>()

  let inFlight: {
    readonly runId: string
    readonly controller: AbortController
    readonly done: Promise<void>
    readonly detachExternalSignal?: () => void
    record: ButlerWorkflowRunRecord
  } | null = null

  const getSchedulesSnapshot = (): ButlerWorkflowScheduleConfig[] => {
    const nowMs = nowFn()
    return builtinRecipes.map((r) => {
      const cfg = schedules.get(r.id) ?? defaultSchedule(r.id)
      return {
        ...cfg,
        overrides: { ...cfg.overrides },
        nextRunAt: computeNextRunAt(cfg, nowMs),
      }
    })
  }

  const getSnapshot = (): ButlerWorkflowStudioSnapshot => ({
    workspaceRoot,
    recipes: recipeSummaries,
    presets: presetSummaries,
    schedules: getSchedulesSnapshot(),
    activeRun: inFlight ? cloneRunRecord(inFlight.record) : null,
    history: history.map(cloneRunRecord),
  })

  const emitSnapshot = (): void => {
    if (disposed) return
    deps.onSnapshotChanged?.(getSnapshot())
  }

  const enqueuePersist = (): Promise<void> => {
    const payload: PersistedWorkflowStudioState = {
      version: 1,
      schedules: [...schedules.values()].map((s) => ({ ...s, nextRunAt: null })),
      history: history.slice(0, BUTLER_WORKFLOW_MAX_HISTORY),
      updatedAt: nowFn(),
    }
    const serialized = `${JSON.stringify(payload, null, 2)}\n`
    persistChain = persistChain
      .then(() => atomicWriteSecureFile(deps.statePath, serialized))
      .catch(() => {})
    return persistChain
  }

  const resolveValidatedRecipe = (req: ButlerWorkflowRunRequest) => {
    if (req.customRecipeJson !== undefined && req.customRecipeJson.length > 0) {
      return parseWorkflowRecipeJson(req.customRecipeJson, { rootDir: workspaceRoot })
    }
    const recipeId = req.recipeId?.trim() ?? ''
    const builtin = getBuiltinWorkflowRecipe(recipeId)
    if (!builtin) {
      return {
        ok: false as const,
        issues: [{ code: 'missing_field' as const, path: '$.recipeId', message: `Unknown recipe "${recipeId}".` }],
      }
    }
    return validateWorkflowRecipe(builtin, { rootDir: workspaceRoot })
  }

  const dryRun: ButlerWorkflowScheduler['dryRun'] = async (req) => {
    const startedAt = nowFn()
    const overrides = sanitizeOverrides(req.overrides)
    const baseValidation = resolveValidatedRecipe(req)
    if (!baseValidation.ok || !baseValidation.recipe || !baseValidation.order) {
      return {
        ok: false,
        status: 'error',
        recipeId: req.recipeId ?? 'custom',
        recipeName: req.recipeId ?? 'Custom Recipe',
        order: [],
        steps: [],
        diffs: [],
        issues: baseValidation.issues.map((i) => ({
          code: i.code,
          path: i.path,
          message: sanitizeWorkflowDisplayText(i.message, 300),
        })),
        durationMs: Math.max(0, nowFn() - startedAt),
        error:
          baseValidation.issues.map((i) => `${i.path}: ${i.message}`).join('; ') ||
          'Invalid workflow recipe.',
      }
    }

    const recipeInput =
      req.customRecipeJson !== undefined && req.customRecipeJson.length > 0
        ? req.customRecipeJson
        : baseValidation.recipe.id

    const result = await runWorkflow(
      { ...deps.engineDeps, rootDir: workspaceRoot },
      { recipe: recipeInput, dryRun: true, rootDir: workspaceRoot, overrides },
    )

    if (result.status !== 'dry_run') {
      return {
        ok: false,
        status: 'error',
        recipeId: result.recipeId,
        recipeName: result.recipeName,
        order: [],
        steps: [],
        diffs: [],
        issues: (result.issues ?? []).map((i) => ({
          code: i.code,
          path: i.path,
          message: sanitizeWorkflowDisplayText(i.message, 300),
        })),
        durationMs: Math.max(0, nowFn() - startedAt),
        error: sanitizeWorkflowDisplayText(result.error ?? 'Dry-run validation failed.', 400),
      }
    }

    const diffs = computeDryRunDiffs(baseValidation.recipe, result.order, overrides)
    return {
      ok: true,
      status: 'dry_run',
      recipeId: result.recipeId,
      recipeName: result.recipeName,
      order: [...result.order],
      steps: result.steps.map((s) => ({
        stepId: s.stepId,
        action: s.action,
        status: 'skipped',
        durationMs: 0,
        ...(s.output ? { output: s.output, outputPreview: formatOutputPreview(s.output) } : {}),
      })),
      diffs,
      issues: [],
      durationMs: Math.max(0, nowFn() - startedAt),
    }
  }

  const executeRunInternal = async (opts: {
    readonly req: ButlerWorkflowRunRequest
    readonly trigger: ButlerWorkflowTrigger
    readonly signal?: AbortSignal
    readonly seedStepOutputs?: ReadonlyMap<string, Record<string, unknown>>
    readonly resumedFromRunId?: string
    readonly resumedFromStepId?: string
  }): Promise<ButlerWorkflowRunResponse> => {
    if (disposed) {
      return { ok: false, snapshot: getSnapshot(), error: 'Workflow scheduler is disposed.' }
    }

    // Strict single-flight guard: never run two workflows concurrently.
    if (inFlight !== null) {
      return {
        ok: true,
        deduped: true,
        runId: inFlight.runId,
        record: cloneRunRecord(inFlight.record),
        snapshot: getSnapshot(),
      }
    }

    const overrides = sanitizeOverrides(opts.req.overrides)
    const validation = resolveValidatedRecipe(opts.req)
    if (!validation.ok || !validation.recipe || !validation.order) {
      const errorMsg =
        validation.issues.map((i) => `${i.path}: ${i.message}`).join('; ') ||
        'Invalid workflow recipe.'
      return {
        ok: false,
        snapshot: getSnapshot(),
        issues: validation.issues,
        error: sanitizeWorkflowDisplayText(errorMsg, 400),
      }
    }

    const overrideErr = validateOverridesAgainstRoot(overrides, workspaceRoot)
    if (overrideErr) {
      return {
        ok: false,
        snapshot: getSnapshot(),
        issues: [{ code: 'path_traversal', path: '$.overrides', message: overrideErr }],
        error: sanitizeWorkflowDisplayText(overrideErr, 400),
      }
    }

    const recipe = validation.recipe
    const order = [...validation.order]
    const stepsById = new Map(recipe.steps.map((s) => [s.id, s]))
    const startedAt = nowFn()
    const runId = `wf-${startedAt}-${randomBytes(3).toString('hex')}`
    const controller = new AbortController()

    let detachExternalSignal: (() => void) | undefined
    if (opts.signal) {
      if (opts.signal.aborted) {
        controller.abort(opts.signal.reason)
      } else {
        const onExternalAbort = () => controller.abort(opts.signal?.reason)
        opts.signal.addEventListener('abort', onExternalAbort, { once: true })
        detachExternalSignal = () => opts.signal?.removeEventListener('abort', onExternalAbort)
      }
    }

    const stepState: ButlerWorkflowStepRecord[] = order.map((stepId) => {
      const cached = opts.seedStepOutputs?.get(stepId)
      return {
        stepId,
        action: stepsById.get(stepId)?.action ?? 'noop',
        status: cached ? 'ok' : 'pending',
        durationMs: 0,
        ...(cached
          ? {
              output: cached,
              outputPreview: formatOutputPreview(cached),
              resumedFromCache: true,
            }
          : {}),
      }
    })

    const initialRecord: ButlerWorkflowRunRecord = {
      runId,
      recipeId: recipe.id,
      recipeName: sanitizeWorkflowDisplayText(recipe.name, 160),
      trigger: opts.trigger,
      status: 'running',
      dryRun: false,
      startedAt,
      finishedAt: null,
      durationMs: 0,
      order,
      steps: stepState.map((s) => ({ ...s })),
      outputs: [],
      cleanedTempFiles: [],
      lockReleased: false,
      overrides,
      ...(opts.req.customRecipeJson ? { customRecipeJson: opts.req.customRecipeJson } : {}),
      ...(opts.resumedFromRunId ? { resumedFromRunId: opts.resumedFromRunId } : {}),
      ...(opts.resumedFromStepId ? { resumedFromStepId: opts.resumedFromStepId } : {}),
    }

    let resolveDone!: () => void
    const done = new Promise<void>((resolvePromise) => {
      resolveDone = resolvePromise
    })

    const active = {
      runId,
      controller,
      done,
      ...(detachExternalSignal ? { detachExternalSignal } : {}),
      record: initialRecord,
    }
    inFlight = active
    emitSnapshot()

    const updateStepInPlace = (next: ButlerWorkflowStepRecord): void => {
      const idx = stepState.findIndex((s) => s.stepId === next.stepId)
      if (idx >= 0) stepState[idx] = next
      else stepState.push(next)
      active.record = {
        ...active.record,
        steps: stepState.map((s) => ({ ...s })),
      }
      emitSnapshot()
    }

    const recipeInput =
      opts.req.customRecipeJson && opts.req.customRecipeJson.length > 0
        ? opts.req.customRecipeJson
        : recipe.id

    try {
      const result = await runWorkflow(
        { ...deps.engineDeps, rootDir: workspaceRoot },
        {
          recipe: recipeInput,
          rootDir: workspaceRoot,
          overrides,
          signal: controller.signal,
          ...(opts.seedStepOutputs && opts.seedStepOutputs.size > 0
            ? { seedStepOutputs: opts.seedStepOutputs }
            : {}),
          onStepStart: (stepId, action) => {
            updateStepInPlace({
              stepId,
              action,
              status: 'running',
              durationMs: 0,
              startedAt: nowFn(),
            })
          },
          onStepFinish: (res: WorkflowStepResult) => {
            updateStepInPlace({
              stepId: res.stepId,
              action: res.action,
              status: res.status,
              durationMs: res.durationMs,
              finishedAt: nowFn(),
              ...(res.output ? { output: res.output, outputPreview: formatOutputPreview(res.output) } : {}),
              ...(res.error ? { error: sanitizeWorkflowDisplayText(res.error, 400) } : {}),
            })
          },
        },
      )

      // Merge final engine step statuses (including skipped/cancelled steps).
      const finalSteps: ButlerWorkflowStepRecord[] = order.map((stepId) => {
        const res = result.steps.find((s) => s.stepId === stepId)
        const cached = opts.seedStepOutputs?.get(stepId)
        if (res) {
          return {
            stepId: res.stepId,
            action: res.action,
            status: cached && res.status === 'skipped' ? 'ok' : res.status,
            durationMs: res.durationMs,
            ...(res.output ? { output: res.output, outputPreview: formatOutputPreview(res.output) } : {}),
            ...(cached && res.status === 'skipped' ? { resumedFromCache: true } : {}),
            ...(res.error ? { error: sanitizeWorkflowDisplayText(res.error, 400) } : {}),
          }
        }
        return {
          stepId,
          action: stepsById.get(stepId)?.action ?? 'noop',
          status: result.status === 'cancelled' ? 'cancelled' : 'pending',
          durationMs: 0,
        }
      })

      const failedStep = finalSteps.find(
        (s) => s.status === 'error' || s.status === 'timeout' || s.status === 'cancelled',
      )
      const finishedAt = Math.max(startedAt, nowFn())
      const finalStatus: ButlerWorkflowRunStatus =
        result.status === 'ok'
          ? 'ok'
          : result.status === 'cancelled'
            ? 'cancelled'
            : 'error'

      const finalRecord: ButlerWorkflowRunRecord = {
        ...active.record,
        status: finalStatus,
        finishedAt,
        durationMs: Math.max(0, result.durationMs),
        steps: finalSteps,
        outputs: [...result.outputs],
        cleanedTempFiles: [...result.cleanedTempFiles],
        lockReleased: result.lockReleased,
        ...(failedStep ? { failedStepId: failedStep.stepId } : {}),
        ...(result.error ? { error: sanitizeWorkflowDisplayText(result.error, 400) } : {}),
      }

      if (opts.trigger === 'schedule' && allowedRecipeIds.has(recipe.id)) {
        const prev = schedules.get(recipe.id) ?? defaultSchedule(recipe.id)
        const dayKey = formatWorkflowDayKey(startedAt)
        const minuteKey = formatWorkflowMinuteKey(startedAt)
        schedules.set(recipe.id, {
          ...prev,
          lastRunDayKey: finalStatus === 'ok' ? dayKey : prev.lastRunDayKey,
          lastRunMinuteKey: finalStatus === 'ok' || finalStatus === 'cancelled' ? minuteKey : prev.lastRunMinuteKey,
          lastRunAt: startedAt,
          lastStatus: finalStatus,
        })
        if (finalStatus === 'ok') {
          failureTrack.delete(recipe.id)
        } else {
          const prevFail = failureTrack.get(recipe.id)
          if (prevFail && prevFail.dayKey === dayKey) {
            failureTrack.set(recipe.id, { dayKey, count: prevFail.count + 1, lastAt: finishedAt })
          } else {
            failureTrack.set(recipe.id, { dayKey, count: 1, lastAt: finishedAt })
          }
        }
      }

      history = [finalRecord, ...history.filter((h) => h.runId !== runId)].slice(
        0,
        BUTLER_WORKFLOW_MAX_HISTORY,
      )
      active.detachExternalSignal?.()
      inFlight = null
      await enqueuePersist()
      emitSnapshot()
      resolveDone()

      return {
        ok: finalStatus === 'ok',
        ...(finalStatus === 'cancelled' ? { cancelled: true } : {}),
        runId,
        record: cloneRunRecord(finalRecord),
        snapshot: getSnapshot(),
        ...(finalRecord.error ? { error: finalRecord.error } : {}),
      }
    } catch (err) {
      const msg = sanitizeWorkflowDisplayText(err instanceof Error ? err.message : String(err), 400)
      const isCancelled = controller.signal.aborted
      const finalRecord: ButlerWorkflowRunRecord = {
        ...active.record,
        status: isCancelled ? 'cancelled' : 'error',
        finishedAt: Math.max(startedAt, nowFn()),
        durationMs: Math.max(0, nowFn() - startedAt),
        lockReleased: true,
        error: msg || (isCancelled ? 'Workflow cancelled.' : 'Workflow execution error.'),
      }
      history = [finalRecord, ...history.filter((h) => h.runId !== runId)].slice(
        0,
        BUTLER_WORKFLOW_MAX_HISTORY,
      )
      active.detachExternalSignal?.()
      inFlight = null
      await enqueuePersist()
      emitSnapshot()
      resolveDone()

      return {
        ok: false,
        ...(isCancelled ? { cancelled: true } : {}),
        runId,
        record: cloneRunRecord(finalRecord),
        snapshot: getSnapshot(),
        error: finalRecord.error,
      }
    }
  }

  const run: ButlerWorkflowScheduler['run'] = async (req, opts) => {
    return executeRunInternal({
      req,
      trigger: opts?.trigger ?? 'manual',
      signal: opts?.signal,
    })
  }

  const resume: ButlerWorkflowScheduler['resume'] = async (runId, opts) => {
    const prev = history.find((h) => h.runId === runId)
    if (!prev) {
      return { ok: false, snapshot: getSnapshot(), error: `Run "${runId}" not found.` }
    }
    if (prev.status === 'ok') {
      return {
        ok: false,
        snapshot: getSnapshot(),
        error: 'Cannot resume a run that already completed cleanly.',
      }
    }

    const seed = new Map<string, Record<string, unknown>>()
    let firstIncompleteStepId: string | undefined
    for (const stepId of prev.order) {
      const step = prev.steps.find((s) => s.stepId === stepId)
      if (step && step.status === 'ok' && step.output) {
        seed.set(stepId, step.output)
      } else {
        firstIncompleteStepId = stepId
        break
      }
    }

    const req: ButlerWorkflowRunRequest = prev.customRecipeJson
      ? { customRecipeJson: prev.customRecipeJson, overrides: prev.overrides }
      : { recipeId: prev.recipeId, overrides: prev.overrides }

    return executeRunInternal({
      req,
      trigger: 'resume',
      signal: opts?.signal,
      seedStepOutputs: seed,
      resumedFromRunId: prev.runId,
      resumedFromStepId: firstIncompleteStepId,
    })
  }

  const cancel: ButlerWorkflowScheduler['cancel'] = async (reason) => {
    const active = inFlight
    if (!active) {
      return { ok: true, cancelled: false, snapshot: getSnapshot() }
    }
    active.controller.abort(new Error(reason ?? 'Workflow cancelled by user.'))
    await active.done
    return { ok: true, cancelled: true, snapshot: getSnapshot() }
  }

  const saveSchedule: ButlerWorkflowScheduler['saveSchedule'] = async (patch) => {
    const recipeId = patch.recipeId.trim()
    if (!allowedRecipeIds.has(recipeId)) {
      return {
        ok: false,
        snapshot: getSnapshot(),
        error: `Unknown built-in recipe "${recipeId}".`,
      }
    }
    const prev = schedules.get(recipeId) ?? defaultSchedule(recipeId)
    const nextMode = patch.mode ?? prev.mode
    const nextDailyTime = patch.dailyTime !== undefined ? patch.dailyTime.trim() : prev.dailyTime
    const nextInterval =
      patch.intervalMinutes !== undefined
        ? Number.isFinite(patch.intervalMinutes)
          ? Math.floor(patch.intervalMinutes)
          : Number.NaN
        : prev.intervalMinutes
    const nextCron = patch.cronExpr !== undefined ? patch.cronExpr.trim() : prev.cronExpr
    const nextOverrides = patch.overrides !== undefined ? sanitizeOverrides(patch.overrides) : prev.overrides

    // Fail closed on invalid schedule times, intervals, cron expressions, or traversal overrides.
    if (nextMode === 'daily' || patch.dailyTime !== undefined) {
      if (!isValidWorkflowDailyTime(nextDailyTime)) {
        return {
          ok: false,
          snapshot: getSnapshot(),
          error: `Invalid daily time "${sanitizeWorkflowDisplayText(nextDailyTime, 40)}". Expected 24h HH:MM.`,
        }
      }
    }
    if (nextMode === 'interval' || patch.intervalMinutes !== undefined) {
      if (
        !(BUTLER_WORKFLOW_ALLOWED_INTERVALS as readonly number[]).includes(nextInterval) ||
        (nextMode === 'interval' && nextInterval <= 0)
      ) {
        return {
          ok: false,
          snapshot: getSnapshot(),
          error: `Invalid interval "${nextInterval}". Allowed: ${BUTLER_WORKFLOW_ALLOWED_INTERVALS.filter((v) => v > 0).join(', ')} min.`,
        }
      }
    }
    if (nextMode === 'cron' || patch.cronExpr !== undefined) {
      const cronCheck = validateCronExpr(nextCron)
      if (!cronCheck.ok) {
        return {
          ok: false,
          snapshot: getSnapshot(),
          error: cronCheck.error,
        }
      }
    }
    const overrideErr = validateOverridesAgainstRoot(nextOverrides, workspaceRoot)
    if (overrideErr) {
      return {
        ok: false,
        snapshot: getSnapshot(),
        error: sanitizeWorkflowDisplayText(overrideErr, 300),
      }
    }

    const enabled = (patch.enabled ?? prev.enabled) && nextMode !== 'off'
    const shouldResetAnchor =
      enabled &&
      (!prev.enabled || prev.mode !== nextMode || prev.intervalMinutes !== nextInterval)
    const updated: ButlerWorkflowScheduleConfig = {
      ...prev,
      enabled,
      mode: nextMode,
      dailyTime: nextDailyTime,
      intervalMinutes: nextInterval,
      cronExpr: nextCron,
      overrides: nextOverrides,
      lastRunAt: shouldResetAnchor && nextMode === 'interval' ? nowFn() : prev.lastRunAt,
      nextRunAt: null,
    }
    schedules.set(recipeId, updated)
    await enqueuePersist()
    emitSnapshot()
    const snapshot = getSnapshot()
    return {
      ok: true,
      schedule: snapshot.schedules.find((s) => s.recipeId === recipeId),
      snapshot,
    }
  }

  const tick: ButlerWorkflowScheduler['tick'] = async () => {
    if (disposed || inFlight !== null) return null
    const nowMs = nowFn()
    const dayKey = formatWorkflowDayKey(nowMs)
    const minuteKey = formatWorkflowMinuteKey(nowMs)

    for (const recipe of builtinRecipes) {
      const cfg = schedules.get(recipe.id)
      if (!cfg || !cfg.enabled || cfg.mode === 'off') continue

      const fail = failureTrack.get(recipe.id)
      if (
        fail &&
        fail.dayKey === dayKey &&
        (fail.count >= MAX_SCHEDULE_FAILURES_PER_DAY || nowMs - fail.lastAt < FAILURE_RETRY_BACKOFF_MS)
      ) {
        continue
      }

      let due = false
      if (cfg.mode === 'daily') {
        const [hStr, mStr] = cfg.dailyTime.split(':')
        const slot = new Date(nowMs)
        slot.setHours(Number.parseInt(hStr!, 10), Number.parseInt(mStr!, 10), 0, 0)
        due = cfg.lastRunDayKey !== dayKey && nowMs >= slot.getTime()
      } else if (cfg.mode === 'interval') {
        if (cfg.lastRunAt === null) {
          schedules.set(recipe.id, { ...cfg, lastRunAt: nowMs })
          await enqueuePersist()
          emitSnapshot()
        } else if (nowMs - cfg.lastRunAt >= cfg.intervalMinutes * 60_000) {
          due = true
        }
      } else if (cfg.mode === 'cron') {
        due = cfg.lastRunMinuteKey !== minuteKey && matchesCronExpr(cfg.cronExpr, nowMs)
      }

      if (due) {
        return run({ recipeId: recipe.id, overrides: cfg.overrides }, { trigger: 'schedule' })
      }
    }
    return null
  }

  return {
    start(): void {
      if (disposed || timer !== null) return
      timer = setInterval(() => {
        void tick()
      }, tickIntervalMs)
      timer.unref?.()
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      if (timer !== null) {
        clearInterval(timer)
        timer = null
      }
      if (inFlight !== null) {
        inFlight.controller.abort(new Error('Workflow scheduler disposed.'))
        inFlight.detachExternalSignal?.()
        inFlight = null
      }
    },

    getSnapshot,
    dryRun,
    run,
    resume,
    cancel,
    saveSchedule,
    tick,
  }
}

function cloneRunRecord(record: ButlerWorkflowRunRecord): ButlerWorkflowRunRecord {
  return {
    ...record,
    order: [...record.order],
    steps: record.steps.map((s) => ({ ...s })),
    outputs: [...record.outputs],
    cleanedTempFiles: [...record.cleanedTempFiles],
    ...(record.overrides ? { overrides: { ...record.overrides } } : {}),
  }
}

/** Register IPC handlers for Workflow Studio Lite with sender authorization. */
export function registerButlerWorkflowIpc(
  scheduler: ButlerWorkflowScheduler | undefined,
  isAuthorizedSender: (wc: WebContents) => boolean,
): void {
  const emptySnapshot = (): ButlerWorkflowStudioSnapshot => ({
    workspaceRoot: '',
    recipes: [],
    presets: [],
    schedules: [],
    activeRun: null,
    history: [],
  })

  ipcMain.handle(HOME_CHANNELS.butlerWorkflowState, async (event) => {
    if (!isAuthorizedSender(event.sender)) throw new Error('Unauthorized workflow state request')
    return scheduler ? scheduler.getSnapshot() : emptySnapshot()
  })

  ipcMain.handle(HOME_CHANNELS.butlerWorkflowDryRun, async (event, rawReq: unknown) => {
    if (!isAuthorizedSender(event.sender)) throw new Error('Unauthorized workflow dry-run request')
    if (!isButlerWorkflowRunRequest(rawReq)) {
      return {
        ok: false,
        status: 'error',
        recipeId: 'invalid',
        recipeName: 'Invalid',
        order: [],
        steps: [],
        diffs: [],
        issues: [{ code: 'invalid_type', path: '$', message: 'Invalid workflow dry-run payload.' }],
        durationMs: 0,
        error: 'Invalid workflow dry-run payload.',
      } satisfies ButlerWorkflowDryRunResult
    }
    if (!scheduler) {
      return {
        ok: false,
        status: 'error',
        recipeId: rawReq.recipeId ?? 'custom',
        recipeName: rawReq.recipeId ?? 'Custom',
        order: [],
        steps: [],
        diffs: [],
        issues: [],
        durationMs: 0,
        error: 'Workflow scheduler is unavailable.',
      } satisfies ButlerWorkflowDryRunResult
    }
    return scheduler.dryRun(rawReq)
  })

  ipcMain.handle(HOME_CHANNELS.butlerWorkflowRun, async (event, rawReq: unknown) => {
    if (!isAuthorizedSender(event.sender)) throw new Error('Unauthorized workflow run request')
    if (!isButlerWorkflowRunRequest(rawReq)) {
      return {
        ok: false,
        snapshot: scheduler ? scheduler.getSnapshot() : emptySnapshot(),
        error: 'Invalid workflow run payload.',
      } satisfies ButlerWorkflowRunResponse
    }
    if (!scheduler) {
      return {
        ok: false,
        snapshot: emptySnapshot(),
        error: 'Workflow scheduler is unavailable.',
      } satisfies ButlerWorkflowRunResponse
    }
    return scheduler.run(rawReq, { trigger: 'manual' })
  })

  ipcMain.handle(HOME_CHANNELS.butlerWorkflowResume, async (event, rawReq: unknown) => {
    if (!isAuthorizedSender(event.sender)) throw new Error('Unauthorized workflow resume request')
    if (!isButlerWorkflowResumeRequest(rawReq)) {
      return {
        ok: false,
        snapshot: scheduler ? scheduler.getSnapshot() : emptySnapshot(),
        error: 'Invalid workflow resume payload.',
      } satisfies ButlerWorkflowRunResponse
    }
    if (!scheduler) {
      return {
        ok: false,
        snapshot: emptySnapshot(),
        error: 'Workflow scheduler is unavailable.',
      } satisfies ButlerWorkflowRunResponse
    }
    return scheduler.resume(rawReq.runId.trim())
  })

  ipcMain.handle(HOME_CHANNELS.butlerWorkflowCancel, async (event) => {
    if (!isAuthorizedSender(event.sender)) throw new Error('Unauthorized workflow cancel request')
    if (!scheduler) return { ok: true, cancelled: false, snapshot: emptySnapshot() }
    return scheduler.cancel('Cancelled by user.')
  })

  ipcMain.handle(HOME_CHANNELS.butlerWorkflowScheduleSave, async (event, rawPatch: unknown) => {
    if (!isAuthorizedSender(event.sender)) {
      throw new Error('Unauthorized workflow schedule save request')
    }
    if (!isButlerWorkflowSchedulePatch(rawPatch)) {
      return {
        ok: false,
        snapshot: scheduler ? scheduler.getSnapshot() : emptySnapshot(),
        error: 'Invalid workflow schedule payload.',
      } satisfies ButlerWorkflowScheduleSaveResponse
    }
    if (!scheduler) {
      return {
        ok: false,
        snapshot: emptySnapshot(),
        error: 'Workflow scheduler is unavailable.',
      } satisfies ButlerWorkflowScheduleSaveResponse
    }
    return scheduler.saveSchedule(rawPatch)
  })
}
