/**
 * Autopilot and Daily Briefing scheduler for AI Butler 2.0.
 *
 * Reuses `buildButlerBriefing()` and the Desktop Todo store to run scheduled
 * morning briefings, periodic workspace summaries, or manual "Run Now" checks
 * with strict single-flight idempotency, AbortSignal cancellation, corrupt-file
 * recovery, and atomic `0o600` persistence.
 */

import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type {
  ButlerBriefing,
  ButlerBriefingItem,
  ButlerBriefingKind,
  ButlerBriefingRef,
  ButlerPartOfDay,
} from '../../shared/butler-api'
import {
  DEFAULT_BUTLER_AUTOPILOT_CONFIG,
  normalizeButlerAutopilotConfig,
  type ButlerAutopilotConfig,
  type ButlerAutopilotConfigPatch,
  type ButlerAutopilotRunRecord,
  type ButlerAutopilotRunResult,
  type ButlerAutopilotRunStatus,
  type ButlerAutopilotState,
  type ButlerAutopilotTrigger,
} from '../../shared/butler-v2-api'
import type { TodoItem } from '../../shared/home-api'
import { buildButlerBriefing, formatLocalDayKey, type ButlerTaskRecord } from './butler-briefing'
import { atomicWriteSecureFile } from './butler-secure-write'

const BUTLER_AUTOPILOT_FILENAME = 'butler-autopilot.json'
const MAX_HISTORY_RECORDS = 10
const MAX_SUMMARY_LEN = 420
const DEFAULT_TICK_INTERVAL_MS = 30_000
const MAX_MORNING_RETRIES_PER_DAY = 3
const MORNING_RETRY_BACKOFF_MS = 15 * 60_000
const SIR_LEFTOVER_RE = /(?:^|[\s,，。！？!?])[，,]?\s*\bsir\b[，,]?/gi
const VALID_TRIGGERS = new Set<ButlerAutopilotTrigger>(['manual', 'morning', 'periodic'])
const VALID_STATUSES = new Set<ButlerAutopilotRunStatus>(['running', 'done', 'cancelled', 'error'])
const VALID_PARTS_OF_DAY = new Set<ButlerPartOfDay>(['morning', 'afternoon', 'evening', 'night'])
const VALID_BRIEFING_KINDS = new Set<ButlerBriefingKind>([
  'tasks-waiting',
  'tasks-failed',
  'tasks-done',
  'todos-open',
  'recent-docs',
])

interface PersistedAutopilotFile {
  readonly version: 1
  readonly config: ButlerAutopilotConfig
  readonly history: readonly ButlerAutopilotRunRecord[]
  readonly updatedAt: number
}

export interface ButlerAutopilotDeps {
  readonly statePath: string
  readonly now?: () => number
  readonly tickIntervalMs?: number
  readonly readTodos: () => readonly TodoItem[]
  readonly readRecents: () => readonly {
    readonly path: string
    readonly name: string
    readonly mtimeMs: number
    readonly missing?: boolean
  }[]
  readonly readTasks: () => readonly ButlerTaskRecord[]
  readonly getLiveConfirms?: () => readonly {
    readonly sessionKey: string
    readonly title: string
  }[]
  readonly readMemoryCount?: () => number | Promise<number>
  /** Optional custom summarizer (e.g. LLM refinement or test hook); must respect `signal`. */
  readonly generateSummaryNote?: (
    ctx: {
      readonly trigger: ButlerAutopilotTrigger
      readonly briefing: ButlerBriefing
      readonly openTodoCount: number
      readonly todoCount: number
      readonly recentDocCount: number
      readonly memoryCount: number
      readonly defaultSummary: string
    },
    signal: AbortSignal,
  ) => Promise<string | void> | string | void
  readonly onBriefingGenerated?: (record: ButlerAutopilotRunRecord) => void
  readonly onStateChanged?: (state: ButlerAutopilotState) => void
}

export interface ButlerAutopilotService {
  start(): void
  dispose(): void
  getState(): ButlerAutopilotState
  updateConfig(patch: ButlerAutopilotConfigPatch): Promise<ButlerAutopilotState>
  runNow(opts?: {
    readonly trigger?: ButlerAutopilotTrigger
    readonly signal?: AbortSignal
  }): Promise<ButlerAutopilotRunResult>
  cancel(reason?: string): { readonly ok: boolean; readonly cancelled: boolean; readonly state: ButlerAutopilotState }
  tick(): Promise<ButlerAutopilotRunResult | null>
}

/** Resolve the persisted autopilot scheduler file inside `userDataDir`. */
export function butlerAutopilotPath(userDataDir: string): string {
  return join(userDataDir, BUTLER_AUTOPILOT_FILENAME)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stripLegacyAddress(text: string): string {
  return text
    .replace(SIR_LEFTOVER_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，、.。:：—-]+/, '')
    .trim()
}

function clipSummary(raw: string): string {
  const clean = stripLegacyAddress(raw).replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length <= MAX_SUMMARY_LEN ? clean : `${clean.slice(0, MAX_SUMMARY_LEN - 1).trimEnd()}…`
}

function parseMorningMinutes(morningTime: string): { readonly hour: number; readonly minute: number } {
  const parts = morningTime.split(':')
  const hour = Number.parseInt(parts[0] ?? '9', 10)
  const minute = Number.parseInt(parts[1] ?? '0', 10)
  return {
    hour: Number.isFinite(hour) && hour >= 0 && hour <= 23 ? hour : 9,
    minute: Number.isFinite(minute) && minute >= 0 && minute <= 59 ? minute : 0,
  }
}

function computeNextMorningAt(config: ButlerAutopilotConfig, nowMs: number): number | null {
  if (!config.enabled) return null
  const { hour, minute } = parseMorningMinutes(config.morningTime)
  const candidate = new Date(nowMs)
  candidate.setHours(hour, minute, 0, 0)
  const todayKey = formatLocalDayKey(nowMs)
  if (candidate.getTime() <= nowMs && config.lastMorningDayKey === todayKey) {
    candidate.setDate(candidate.getDate() + 1)
  } else if (candidate.getTime() < nowMs && config.lastMorningDayKey !== todayKey) {
    // Today's morning slot already passed and has not run yet: due immediately.
    return nowMs
  }
  return candidate.getTime()
}

function computeNextPeriodicAt(config: ButlerAutopilotConfig, nowMs: number): number | null {
  if (!config.enabled || config.periodicIntervalMinutes <= 0) return null
  const intervalMs = config.periodicIntervalMinutes * 60_000
  if (config.lastPeriodicAt === null) {
    return nowMs + intervalMs
  }
  return Math.max(nowMs, config.lastPeriodicAt + intervalMs)
}

function normalizeBriefingRef(raw: unknown): ButlerBriefingRef | null {
  if (!isPlainRecord(raw)) return null
  if (typeof raw.label !== 'string') return null
  const label = clipSummary(raw.label)
  if (!label) return null
  if (raw.type === 'file' && typeof raw.path === 'string' && raw.path.trim().length > 0) {
    return { type: 'file', path: raw.path.trim(), label }
  }
  if (raw.type === 'todo' && typeof raw.id === 'string' && raw.id.trim().length > 0) {
    return { type: 'todo', id: raw.id.trim(), label }
  }
  if (
    raw.type === 'session' &&
    typeof raw.sessionKey === 'string' &&
    raw.sessionKey.trim().length > 0
  ) {
    return { type: 'session', sessionKey: raw.sessionKey.trim(), label }
  }
  return null
}

function normalizeBriefing(raw: unknown): ButlerBriefing | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.items)) return null
  if (typeof raw.dayKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.dayKey)) return null
  if (
    typeof raw.partOfDay !== 'string' ||
    !VALID_PARTS_OF_DAY.has(raw.partOfDay as ButlerPartOfDay)
  ) {
    return null
  }
  const items: ButlerBriefingItem[] = []
  for (const rawItem of raw.items) {
    if (!isPlainRecord(rawItem)) continue
    if (
      typeof rawItem.kind !== 'string' ||
      !VALID_BRIEFING_KINDS.has(rawItem.kind as ButlerBriefingKind)
    ) {
      continue
    }
    if (
      typeof rawItem.count !== 'number' ||
      !Number.isFinite(rawItem.count) ||
      rawItem.count < 0
    ) {
      continue
    }
    if (!Array.isArray(rawItem.refs)) continue
    const refs: ButlerBriefingRef[] = []
    for (const rawRef of rawItem.refs) {
      const normalizedRef = normalizeBriefingRef(rawRef)
      if (normalizedRef) refs.push(normalizedRef)
    }
    items.push({
      kind: rawItem.kind as ButlerBriefingKind,
      count: Math.floor(rawItem.count),
      refs,
    })
  }
  return {
    dayKey: raw.dayKey,
    partOfDay: raw.partOfDay as ButlerPartOfDay,
    items,
  }
}

function normalizeHistoryRecord(raw: unknown): ButlerAutopilotRunRecord | null {
  if (!isPlainRecord(raw)) return null
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : ''
  const trigger =
    typeof raw.trigger === 'string' && VALID_TRIGGERS.has(raw.trigger as ButlerAutopilotTrigger)
      ? (raw.trigger as ButlerAutopilotTrigger)
      : null
  const status =
    typeof raw.status === 'string' && VALID_STATUSES.has(raw.status as ButlerAutopilotRunStatus)
      ? (raw.status as ButlerAutopilotRunStatus)
      : null
  const startedAt = typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) ? raw.startedAt : null
  if (!id || !trigger || !status || startedAt === null) return null

  // A process restart interrupts any previously "running" record.
  const settledStatus: ButlerAutopilotRunStatus = status === 'running' ? 'cancelled' : status
  const finishedAt =
    typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt)
      ? raw.finishedAt
      : settledStatus === 'cancelled'
        ? startedAt
        : null
  const briefing = normalizeBriefing(raw.briefing)
  const summaryText = typeof raw.summaryText === 'string' ? clipSummary(raw.summaryText) : ''
  const toCount = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0

  return {
    id,
    trigger,
    status: settledStatus,
    startedAt,
    finishedAt,
    briefing,
    summaryText,
    todoCount: toCount(raw.todoCount),
    openTodoCount: toCount(raw.openTodoCount),
    recentDocCount: toCount(raw.recentDocCount),
    memoryCount: toCount(raw.memoryCount),
    ...(typeof raw.error === 'string' && raw.error.trim()
      ? { error: clipSummary(raw.error) }
      : {}),
  }
}

function safeJsonReviver(key: string, value: unknown): unknown {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
    return undefined
  }
  return value
}

function loadPersistedState(filePath: string): {
  config: ButlerAutopilotConfig
  history: ButlerAutopilotRunRecord[]
} {
  if (!existsSync(filePath)) {
    return { config: { ...DEFAULT_BUTLER_AUTOPILOT_CONFIG }, history: [] }
  }
  try {
    const rawText = readFileSync(filePath, 'utf8')
    const parsed: unknown = JSON.parse(rawText, safeJsonReviver)
    if (!isPlainRecord(parsed)) {
      return { config: { ...DEFAULT_BUTLER_AUTOPILOT_CONFIG }, history: [] }
    }
    const config = normalizeButlerAutopilotConfig(parsed.config)
    const history: ButlerAutopilotRunRecord[] = []
    if (Array.isArray(parsed.history)) {
      for (const item of parsed.history) {
        const normalized = normalizeHistoryRecord(item)
        if (normalized) history.push(normalized)
        if (history.length >= MAX_HISTORY_RECORDS) break
      }
    }
    return { config, history }
  } catch {
    return { config: { ...DEFAULT_BUTLER_AUTOPILOT_CONFIG }, history: [] }
  }
}

function formatDefaultSummary(input: {
  readonly briefing: ButlerBriefing
  readonly openTodoCount: number
  readonly recentDocCount: number
  readonly memoryCount: number
  readonly includeTodos: boolean
  readonly includeRecentDocs: boolean
  readonly includeMemoryStats: boolean
}): string {
  const parts: string[] = []
  const waiting = input.briefing.items.find((i) => i.kind === 'tasks-waiting')?.count ?? 0
  const failed = input.briefing.items.find((i) => i.kind === 'tasks-failed')?.count ?? 0
  const done = input.briefing.items.find((i) => i.kind === 'tasks-done')?.count ?? 0

  if (waiting > 0) parts.push(`${waiting} pending decision(s)`)
  if (failed > 0) parts.push(`${failed} failed task(s)`)
  if (done > 0) parts.push(`${done} completed task(s)`)
  if (input.includeTodos) {
    parts.push(
      input.openTodoCount > 0 ? `${input.openTodoCount} open todo(s)` : 'no open todos',
    )
  }
  if (input.includeRecentDocs && input.recentDocCount > 0) {
    parts.push(`${input.recentDocCount} recent doc(s)`)
  }
  if (input.includeMemoryStats && input.memoryCount > 0) {
    parts.push(`${input.memoryCount} stored memor(ies)`)
  }
  return parts.length > 0 ? `Briefing ready: ${parts.join(', ')}.` : 'Workspace is clear right now.'
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const name = (err as { name?: unknown }).name
  return name === 'AbortError'
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    const err = new Error('Autopilot run cancelled')
    err.name = 'AbortError'
    return Promise.reject(err)
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      const err = new Error('Autopilot run cancelled')
      err.name = 'AbortError'
      reject(err)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

/** Create the Butler 2.0 Autopilot / Daily Briefing scheduler service. */
export function createButlerAutopilotService(deps: ButlerAutopilotDeps): ButlerAutopilotService {
  const nowFn = deps.now ?? (() => Date.now())
  const tickIntervalMs =
    typeof deps.tickIntervalMs === 'number' && Number.isFinite(deps.tickIntervalMs) && deps.tickIntervalMs >= 1000
      ? Math.floor(deps.tickIntervalMs)
      : DEFAULT_TICK_INTERVAL_MS

  const loaded = loadPersistedState(deps.statePath)
  let config: ButlerAutopilotConfig = loaded.config
  let history: ButlerAutopilotRunRecord[] = loaded.history
  let timer: ReturnType<typeof setInterval> | null = null
  let disposed = false
  let persistChain: Promise<void> = Promise.resolve()
  let morningFailureDayKey: string | null = null
  let morningFailureCount = 0
  let lastMorningFailureAt = 0

  let inFlight: {
    readonly id: string
    readonly controller: AbortController
    readonly startedAt: number
    readonly trigger: ButlerAutopilotTrigger
    readonly detachExternalSignal?: () => void
  } | null = null

  const getState = (): ButlerAutopilotState => {
    const nowMs = nowFn()
    return {
      config: { ...config },
      running: inFlight !== null,
      activeRunId: inFlight?.id ?? null,
      nextMorningAt: computeNextMorningAt(config, nowMs),
      nextPeriodicAt: computeNextPeriodicAt(config, nowMs),
      history: history.map((item) => ({ ...item })),
    }
  }

  const emitState = (): void => {
    if (disposed) return
    deps.onStateChanged?.(getState())
  }

  const enqueuePersist = (): Promise<void> => {
    const payload: PersistedAutopilotFile = {
      version: 1,
      config: { ...config },
      history: history.slice(0, MAX_HISTORY_RECORDS),
      updatedAt: nowFn(),
    }
    const serialized = `${JSON.stringify(payload, null, 2)}\n`
    persistChain = persistChain
      .then(() => atomicWriteSecureFile(deps.statePath, serialized))
      .catch(() => {})
    return persistChain
  }

  const pushHistory = (record: ButlerAutopilotRunRecord): void => {
    history = [record, ...history.filter((item) => item.id !== record.id)].slice(
      0,
      MAX_HISTORY_RECORDS,
    )
  }

  const finalizeRun = async (
    runId: string,
    record: ButlerAutopilotRunRecord,
  ): Promise<void> => {
    if (inFlight?.id === runId) {
      inFlight.detachExternalSignal?.()
      inFlight = null
    }
    pushHistory(record)
    await enqueuePersist()
    emitState()
  }

  const runNow: ButlerAutopilotService['runNow'] = async (opts) => {
    if (disposed) {
      return {
        ok: false,
        state: getState(),
        error: 'Autopilot scheduler is disposed',
      }
    }

    // Strict single-flight idempotency: duplicate triggers never spawn a second run.
    if (inFlight !== null) {
      return {
        ok: true,
        deduped: true,
        runId: inFlight.id,
        state: getState(),
      }
    }

    const trigger: ButlerAutopilotTrigger = opts?.trigger ?? 'manual'
    const startedAt = nowFn()
    const runId = `ap-${startedAt}-${randomBytes(3).toString('hex')}`
    const controller = new AbortController()

    let detachExternalSignal: (() => void) | undefined
    if (opts?.signal) {
      if (opts.signal.aborted) {
        controller.abort(opts.signal.reason)
      } else {
        const onExternalAbort = () => controller.abort(opts.signal?.reason)
        opts.signal.addEventListener('abort', onExternalAbort, { once: true })
        detachExternalSignal = () => opts.signal?.removeEventListener('abort', onExternalAbort)
      }
    }

    inFlight = {
      id: runId,
      controller,
      startedAt,
      trigger,
      ...(detachExternalSignal ? { detachExternalSignal } : {}),
    }
    emitState()

    try {
      if (controller.signal.aborted) {
        const cancelledRecord: ButlerAutopilotRunRecord = {
          id: runId,
          trigger,
          status: 'cancelled',
          startedAt,
          finishedAt: Math.max(startedAt, nowFn()),
          briefing: null,
          summaryText: 'Briefing cancelled.',
          todoCount: 0,
          openTodoCount: 0,
          recentDocCount: 0,
          memoryCount: 0,
        }
        await finalizeRun(runId, cancelledRecord)
        return {
          ok: false,
          cancelled: true,
          runId,
          record: cancelledRecord,
          state: getState(),
        }
      }

      const todos = config.includeTodos ? deps.readTodos() : []
      const recents = config.includeRecentDocs ? deps.readRecents() : []
      const tasks = deps.readTasks()
      const liveConfirms = deps.getLiveConfirms?.() ?? []
      const openTodoCount = todos.filter((todo) => !todo.done).length
      const recentDocCount = recents.filter((doc) => !doc.missing && doc.mtimeMs > 0).length

      let memoryCount = 0
      if (config.includeMemoryStats && deps.readMemoryCount) {
        const rawCount = await raceWithAbort(
          Promise.resolve(deps.readMemoryCount()),
          controller.signal,
        )
        memoryCount =
          typeof rawCount === 'number' && Number.isFinite(rawCount) && rawCount > 0
            ? Math.floor(rawCount)
            : 0
      }

      const briefing = buildButlerBriefing({
        now: startedAt,
        todos,
        recents,
        tasks,
        liveConfirms,
        since: null,
      })

      const defaultSummary = formatDefaultSummary({
        briefing,
        openTodoCount,
        recentDocCount,
        memoryCount,
        includeTodos: config.includeTodos,
        includeRecentDocs: config.includeRecentDocs,
        includeMemoryStats: config.includeMemoryStats,
      })

      let summaryText = defaultSummary
      if (deps.generateSummaryNote) {
        const custom = await raceWithAbort(
          Promise.resolve(
            deps.generateSummaryNote(
              {
                trigger,
                briefing,
                openTodoCount,
                todoCount: todos.length,
                recentDocCount,
                memoryCount,
                defaultSummary,
              },
              controller.signal,
            ),
          ),
          controller.signal,
        )
        if (typeof custom === 'string' && custom.trim().length > 0) {
          summaryText = clipSummary(custom) || defaultSummary
        }
      }

      if (controller.signal.aborted || disposed) {
        const cancelledRecord: ButlerAutopilotRunRecord = {
          id: runId,
          trigger,
          status: 'cancelled',
          startedAt,
          finishedAt: Math.max(startedAt, nowFn()),
          briefing: null,
          summaryText: 'Briefing cancelled.',
          todoCount: todos.length,
          openTodoCount,
          recentDocCount,
          memoryCount,
        }
        await finalizeRun(runId, cancelledRecord)
        return {
          ok: false,
          cancelled: true,
          runId,
          record: cancelledRecord,
          state: getState(),
        }
      }

      const finishedAt = Math.max(startedAt, nowFn())
      if (trigger === 'morning') {
        config = { ...config, lastMorningDayKey: formatLocalDayKey(startedAt) }
        morningFailureDayKey = null
        morningFailureCount = 0
        lastMorningFailureAt = 0
      } else if (trigger === 'periodic') {
        config = { ...config, lastPeriodicAt: startedAt }
      }

      const doneRecord: ButlerAutopilotRunRecord = {
        id: runId,
        trigger,
        status: 'done',
        startedAt,
        finishedAt,
        briefing,
        summaryText: clipSummary(summaryText) || defaultSummary,
        todoCount: todos.length,
        openTodoCount,
        recentDocCount,
        memoryCount,
      }
      await finalizeRun(runId, doneRecord)
      deps.onBriefingGenerated?.(doneRecord)
      return {
        ok: true,
        runId,
        record: doneRecord,
        state: getState(),
      }
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        const cancelledRecord: ButlerAutopilotRunRecord = {
          id: runId,
          trigger,
          status: 'cancelled',
          startedAt,
          finishedAt: Math.max(startedAt, nowFn()),
          briefing: null,
          summaryText: 'Briefing cancelled.',
          todoCount: 0,
          openTodoCount: 0,
          recentDocCount: 0,
          memoryCount: 0,
        }
        await finalizeRun(runId, cancelledRecord)
        return {
          ok: false,
          cancelled: true,
          runId,
          record: cancelledRecord,
          state: getState(),
        }
      }

      const errorMsg = clipSummary(err instanceof Error ? err.message : String(err ?? 'Autopilot error'))
      if (trigger === 'morning') {
        const failDayKey = formatLocalDayKey(startedAt)
        if (morningFailureDayKey === failDayKey) {
          morningFailureCount += 1
        } else {
          morningFailureDayKey = failDayKey
          morningFailureCount = 1
        }
        lastMorningFailureAt = nowFn()
      }
      const errorRecord: ButlerAutopilotRunRecord = {
        id: runId,
        trigger,
        status: 'error',
        startedAt,
        finishedAt: nowFn(),
        briefing: null,
        summaryText: 'Briefing run failed.',
        todoCount: 0,
        openTodoCount: 0,
        recentDocCount: 0,
        memoryCount: 0,
        error: errorMsg || 'Autopilot error',
      }
      await finalizeRun(runId, errorRecord)
      return {
        ok: false,
        runId,
        record: errorRecord,
        state: getState(),
        error: errorRecord.error,
      }
    }
  }

  const cancel: ButlerAutopilotService['cancel'] = () => {
    if (!inFlight) {
      return { ok: true, cancelled: false, state: getState() }
    }
    inFlight.controller.abort(new Error('Cancelled by user'))
    return { ok: true, cancelled: true, state: getState() }
  }

  const tick: ButlerAutopilotService['tick'] = async () => {
    if (disposed || !config.enabled || inFlight !== null) return null
    const nowMs = nowFn()
    const todayKey = formatLocalDayKey(nowMs)

    const { hour, minute } = parseMorningMinutes(config.morningTime)
    const morningSlot = new Date(nowMs)
    morningSlot.setHours(hour, minute, 0, 0)
    if (config.lastMorningDayKey !== todayKey && nowMs >= morningSlot.getTime()) {
      const retryBlocked =
        morningFailureDayKey === todayKey &&
        (morningFailureCount >= MAX_MORNING_RETRIES_PER_DAY ||
          nowMs - lastMorningFailureAt < MORNING_RETRY_BACKOFF_MS)
      if (!retryBlocked) {
        return runNow({ trigger: 'morning' })
      }
    }

    if (config.periodicIntervalMinutes > 0) {
      const intervalMs = config.periodicIntervalMinutes * 60_000
      if (config.lastPeriodicAt === null) {
        // Initialize anchor timestamp on first tick so enabling periodic mode does not fire immediately.
        config = { ...config, lastPeriodicAt: nowMs }
        await enqueuePersist()
        emitState()
        return null
      }
      if (nowMs - config.lastPeriodicAt >= intervalMs) {
        return runNow({ trigger: 'periodic' })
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
        inFlight.controller.abort(new Error('Autopilot disposed'))
        inFlight.detachExternalSignal?.()
        inFlight = null
      }
    },

    getState,

    async updateConfig(patch: ButlerAutopilotConfigPatch): Promise<ButlerAutopilotState> {
      const prevInterval = config.periodicIntervalMinutes
      const prevEnabled = config.enabled
      config = normalizeButlerAutopilotConfig(patch, config)
      if ((!prevEnabled && config.enabled) || prevInterval !== config.periodicIntervalMinutes) {
        if (config.periodicIntervalMinutes > 0 && config.enabled) {
          config = { ...config, lastPeriodicAt: nowFn() }
        }
      }
      await enqueuePersist()
      emitState()
      return getState()
    },

    runNow,
    cancel,
    tick,
  }
}
