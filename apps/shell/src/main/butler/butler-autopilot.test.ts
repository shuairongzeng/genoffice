import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { butlerAutopilotPath, createButlerAutopilotService } from './butler-autopilot'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'genoffice-butler-autopilot-'))
  tempDirs.push(dir)
  return dir
}

describe('butler-autopilot', () => {
  it('runs manual briefing wired to todos/recents/memory and handles empty workspace gracefully', async () => {
    const dir = makeTempDir()
    const onBriefingGenerated = vi.fn()
    const service = createButlerAutopilotService({
      statePath: butlerAutopilotPath(dir),
      now: () => new Date(2026, 11, 30, 8, 30, 0).getTime(),
      readTodos: () => [],
      readRecents: () => [],
      readTasks: () => [],
      readMemoryCount: () => 0,
      onBriefingGenerated,
    })

    const emptyRes = await service.runNow({ trigger: 'manual' })
    expect(emptyRes.ok).toBe(true)
    expect(emptyRes.record?.status).toBe('done')
    expect(emptyRes.record?.openTodoCount).toBe(0)
    expect(emptyRes.record?.summaryText).toContain('no open todos')
    expect(onBriefingGenerated).toHaveBeenCalledTimes(1)
    service.dispose()
  })

  it('enforces strict single-flight idempotency on double-click Run Now', async () => {
    const dir = makeTempDir()
    let releaseRun!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseRun = resolve
    })
    const summarizer = vi.fn(async () => {
      await gate
      return 'Good morning, sir, summary complete.'
    })

    const service = createButlerAutopilotService({
      statePath: butlerAutopilotPath(dir),
      now: () => Date.now(),
      readTodos: () => [{ id: 't1', text: 'Ship Butler 2.0', done: false }],
      readRecents: () => [],
      readTasks: () => [],
      generateSummaryNote: summarizer,
    })

    const p1 = service.runNow({ trigger: 'manual' })
    const p2 = service.runNow({ trigger: 'manual' })
    const p3 = service.runNow({ trigger: 'manual' })

    const deduped2 = await p2
    const deduped3 = await p3
    expect(deduped2.ok).toBe(true)
    expect(deduped2.deduped).toBe(true)
    expect(deduped3.ok).toBe(true)
    expect(deduped3.deduped).toBe(true)
    expect(summarizer).toHaveBeenCalledTimes(1)

    releaseRun()
    const r1 = await p1
    expect(r1.ok).toBe(true)
    expect(r1.record?.summaryText.toLowerCase()).not.toContain('sir')
    expect(service.getState().history).toHaveLength(1)
    service.dispose()
  })

  it('cancels mid-flight runs cleanly via cancel() and external AbortSignal and recovers lock', async () => {
    const dir = makeTempDir()
    let calls = 0
    const service = createButlerAutopilotService({
      statePath: butlerAutopilotPath(dir),
      now: () => Date.now(),
      readTodos: () => [],
      readRecents: () => [],
      readTasks: () => [],
      generateSummaryNote: async (_ctx, signal) => {
        calls += 1
        if (calls <= 2) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 10_000)
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                resolve()
              },
              { once: true },
            )
          })
          return 'Should never commit after abort'
        }
        return 'Recovered run completed.'
      },
    })

    // Cancel via service.cancel()
    const p1 = service.runNow({ trigger: 'manual' })
    expect(service.getState().running).toBe(true)
    const cancelRes = service.cancel('Escape pressed')
    expect(cancelRes.cancelled).toBe(true)
    const r1 = await p1
    expect(r1.ok).toBe(false)
    expect(r1.cancelled).toBe(true)
    expect(r1.record?.status).toBe('cancelled')
    expect(service.getState().running).toBe(false)

    // Cancel via external AbortSignal
    const ext = new AbortController()
    const p2 = service.runNow({ trigger: 'manual', signal: ext.signal })
    ext.abort()
    const r2 = await p2
    expect(r2.cancelled).toBe(true)
    expect(service.getState().running).toBe(false)

    // Lock is released; subsequent run succeeds cleanly
    const r3 = await service.runNow({ trigger: 'manual' })
    expect(r3.ok).toBe(true)
    expect(r3.record?.status).toBe('done')
    expect(r3.record?.summaryText).toContain('Recovered run')
    service.dispose()
  })

  it('recovers from corrupt/poisoned schedule files and throwing summarizer', async () => {
    const dir = makeTempDir()
    const filePath = butlerAutopilotPath(dir)
    writeFileSync(
      filePath,
      JSON.stringify({
        __proto__: { polluted: true },
        version: 1,
        config: {
          enabled: true,
          morningTime: '29:99',
          periodicIntervalMinutes: -120,
        },
        history: [{ id: 'bad' }],
      }),
      'utf8',
    )

    let shouldThrow = true
    const service = createButlerAutopilotService({
      statePath: filePath,
      now: () => new Date(2026, 11, 30, 9, 5, 0).getTime(),
      readTodos: () => [],
      readRecents: () => [],
      readTasks: () => [],
      generateSummaryNote: () => {
        if (shouldThrow) throw new Error('boom')
        return 'ok after error'
      },
    })

    const initial = service.getState()
    expect(initial.config.morningTime).toBe('09:00')
    expect(initial.config.periodicIntervalMinutes).toBe(0)
    expect(initial.history).toEqual([])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    const errRun = await service.runNow({ trigger: 'manual' })
    expect(errRun.ok).toBe(false)
    expect(errRun.record?.status).toBe('error')
    expect(service.getState().running).toBe(false)

    shouldThrow = false
    const okRun = await service.runNow({ trigger: 'manual' })
    expect(okRun.ok).toBe(true)
    expect(okRun.record?.status).toBe('done')
    service.dispose()
  })

  it('fires morning briefing once per day and periodic summary after interval', async () => {
    const dir = makeTempDir()
    let currentMs = new Date(2026, 11, 30, 8, 59, 0).getTime()
    const service = createButlerAutopilotService({
      statePath: butlerAutopilotPath(dir),
      now: () => currentMs,
      readTodos: () => [{ id: '1', text: 'Review PR', done: false }],
      readRecents: () => [],
      readTasks: () => [],
    })

    await service.updateConfig({
      enabled: true,
      morningTime: '09:00',
      periodicIntervalMinutes: 60,
    })

    // Before morning slot: no run yet
    expect(await service.tick()).toBeNull()

    // At 09:01: morning briefing fires once
    currentMs = new Date(2026, 11, 30, 9, 1, 0).getTime()
    const morning = await service.tick()
    expect(morning?.ok).toBe(true)
    expect(morning?.record?.trigger).toBe('morning')

    // At 09:02: morning does NOT duplicate
    currentMs = new Date(2026, 11, 30, 9, 2, 0).getTime()
    expect(await service.tick()).toBeNull()

    // At 10:01: periodic fires after 60 minutes from anchor
    currentMs = new Date(2026, 11, 30, 10, 1, 0).getTime()
    const periodic = await service.tick()
    expect(periodic?.ok).toBe(true)
    expect(periodic?.record?.trigger).toBe('periodic')

    service.dispose()
  })

  it('drops corrupt briefing items/refs without crashing and backs off failed morning retries', async () => {
    const dir = makeTempDir()
    const filePath = butlerAutopilotPath(dir)
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        config: { enabled: true, morningTime: '08:00', periodicIntervalMinutes: 0 },
        history: [
          {
            id: 'h-corrupt',
            trigger: 'morning',
            status: 'done',
            startedAt: 1000,
            finishedAt: 2000,
            briefing: {
              dayKey: '2026-12-29',
              partOfDay: 'morning',
              items: [null, { kind: 'todos-open', count: 2 }, { kind: 'recent-docs', count: 1, refs: [null, { type: 'file', path: '', label: 'bad' }] }],
            },
            summaryText: 'Recovered briefing',
            todoCount: 2,
            openTodoCount: 2,
            recentDocCount: 1,
            memoryCount: 0,
          },
        ],
      }),
      'utf8',
    )

    let currentMs = new Date(2026, 11, 30, 8, 5, 0).getTime()
    let failCount = 0
    const service = createButlerAutopilotService({
      statePath: filePath,
      now: () => currentMs,
      readTodos: () => [],
      readRecents: () => [],
      readTasks: () => [],
      generateSummaryNote: () => {
        failCount += 1
        throw new Error('morning failure')
      },
    })

    const hist = service.getState().history[0]!
    expect(hist.briefing?.items).toHaveLength(1)
    expect(hist.briefing?.items[0]!.refs).toEqual([])

    // Attempt 1 fails -> backoff blocks immediate tick retry.
    const r1 = await service.tick()
    expect(r1?.ok).toBe(false)
    expect(failCount).toBe(1)
    currentMs += 60_000
    expect(await service.tick()).toBeNull()
    expect(failCount).toBe(1)

    // After 15 min backoff: attempt 2 fails.
    currentMs += 16 * 60_000
    await service.tick()
    expect(failCount).toBe(2)

    // After another 15 min backoff: attempt 3 fails, hits daily cap.
    currentMs += 16 * 60_000
    await service.tick()
    expect(failCount).toBe(3)

    // Even 2 hours later same day: capped at 3 retries.
    currentMs += 120 * 60_000
    expect(await service.tick()).toBeNull()
    expect(failCount).toBe(3)

    // Next day resets retry cap.
    currentMs = new Date(2026, 11, 31, 8, 5, 0).getTime()
    await service.tick()
    expect(failCount).toBe(4)

    service.dispose()
  })
})
