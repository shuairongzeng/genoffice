import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  computeNextCronRun,
  isButlerWorkflowResumeRequest,
  isButlerWorkflowRunRequest,
  isButlerWorkflowSchedulePatch,
  isValidWorkflowDailyTime,
  matchesCronExpr,
  sanitizeWorkflowDisplayText,
  validateCronExpr,
} from '../../shared/butler-workflow-api'
import { WORKFLOW_STRING_LOCALES, getWorkflowTranslator } from '../../renderer/src/butler-workflow-strings'
import {
  butlerWorkflowStatePath,
  createButlerWorkflowScheduler,
} from './butler-workflow-scheduler'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeWorkspace(): string {
  const dir = join(tmpdir(), `genoffice-wf-studio-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  mkdirSync(dir, { recursive: true })
  tempDirs.push(dir)
  return dir
}

describe('butler-workflow-api validators & locale invariants', () => {
  it('enforces strictly 21 locales with zero tr or hu', () => {
    expect(WORKFLOW_STRING_LOCALES).toHaveLength(21)
    expect(WORKFLOW_STRING_LOCALES).not.toContain('tr')
    expect(WORKFLOW_STRING_LOCALES).not.toContain('hu')
    expect(getWorkflowTranslator('ar')('btnRun')).toBe('تشغيل الآن')
    expect(getWorkflowTranslator('he')('btnRun')).toBe('הפעל עכשיו')
    expect(getWorkflowTranslator('zh-TW')('btnRun')).toBe('立即執行')
    expect(getWorkflowTranslator('tr')('btnRun')).toBe('Run Now') // falls back to en
  })

  it('validates daily HH:MM and 5-field cron expressions strictly', () => {
    expect(isValidWorkflowDailyTime('00:00')).toBe(true)
    expect(isValidWorkflowDailyTime('23:59')).toBe(true)
    expect(isValidWorkflowDailyTime('24:00')).toBe(false)
    expect(isValidWorkflowDailyTime('09:60')).toBe(false)
    expect(isValidWorkflowDailyTime('9:5')).toBe(false)
    expect(isValidWorkflowDailyTime('')).toBe(false)

    expect(validateCronExpr('0 9 * * 1-5').ok).toBe(true)
    expect(validateCronExpr('*/15 * * * *').ok).toBe(true)
    expect(validateCronExpr('30 8,12,18 * * 0,7').ok).toBe(true)
    expect(validateCronExpr('*/0 * * * *').ok).toBe(false)
    expect(validateCronExpr('61 * * * *').ok).toBe(false)
    expect(validateCronExpr('0 9 * *').ok).toBe(false)
    expect(validateCronExpr('0 25 * * *').ok).toBe(false)
    expect(validateCronExpr('x '.repeat(60)).ok).toBe(false)

    // Impossible date terminates cleanly and returns null.
    expect(computeNextCronRun('0 0 31 2 *', new Date(2027, 0, 1, 0, 0).getTime())).toBeNull()

    const mon = new Date(2027, 0, 4, 9, 0, 0).getTime() // Monday 09:00
    expect(matchesCronExpr('0 9 * * 1-5', mon)).toBe(true)
    const next = computeNextCronRun('0 9 * * 1-5', mon)
    expect(next).not.toBeNull()
    expect(new Date(next!).getDay()).toBe(2) // Tuesday
  })

  it('rejects prototype pollution, null bytes, and oversized payloads in IPC guards', () => {
    expect(isButlerWorkflowRunRequest(JSON.parse('{"recipeId":"open-docs-summary","__proto__":{"polluted":true}}'))).toBe(false)
    expect(isButlerWorkflowRunRequest({ recipeId: 'open-docs-summary', overrides: { outFile: 'a\0b.md' } })).toBe(false)
    expect(isButlerWorkflowRunRequest({ recipeId: 'open-docs-summary', overrides: { outDir: 'x'.repeat(600) } })).toBe(false)
    expect(isButlerWorkflowRunRequest({ customRecipeJson: 'a'.repeat(600 * 1024) })).toBe(false)
    expect(isButlerWorkflowRunRequest({ recipeId: '../escape' })).toBe(false)
    expect(isButlerWorkflowResumeRequest({ runId: '' })).toBe(false)
    expect(isButlerWorkflowSchedulePatch({ recipeId: 'open-docs-summary', intervalMinutes: -5 })).toBe(false)
    expect(isButlerWorkflowSchedulePatch({ recipeId: 'open-docs-summary', dailyTime: '9'.repeat(40) })).toBe(false)
    expect(isButlerWorkflowSchedulePatch({ recipeId: 'open-docs-summary', cronExpr: '* '.repeat(60) })).toBe(false)
    expect(sanitizeWorkflowDisplayText('ok\u202Ertl\0🚀\u0007end')).toBe('okrtl🚀end')
  })
})

describe('butler-workflow-scheduler', () => {
  it('computes dry-run preview diff without mutating disk', async () => {
    const root = makeWorkspace()
    const scheduler = createButlerWorkflowScheduler({
      statePath: butlerWorkflowStatePath(root),
      workspaceRoot: root,
      engineDeps: { listOpenDocuments: () => [] },
    })

    const res = await scheduler.dryRun({
      recipeId: 'batch-doc-sanitize',
      overrides: { inputDir: 'raw-in', outDir: 'clean-out' },
    })
    expect(res.ok).toBe(true)
    expect(res.status).toBe('dry_run')
    expect(res.order).toEqual(['sanitize', 'manifest'])
    expect(res.diffs.some((d) => d.field === 'inputDir' && d.after === '"raw-in"')).toBe(true)
    expect(res.diffs.some((d) => d.field === 'outDir' && d.after === '"clean-out"')).toBe(true)
    expect(existsSync(join(root, 'clean-out'))).toBe(false)
    scheduler.dispose()
  })

  it('blocks malformed JSON, path traversal, oversized payloads, and invalid schedules fail-closed', async () => {
    const root = makeWorkspace()
    const scheduler = createButlerWorkflowScheduler({
      statePath: butlerWorkflowStatePath(root),
      workspaceRoot: root,
      engineDeps: {},
    })

    const badJson = await scheduler.dryRun({ customRecipeJson: '{not valid json' })
    expect(badJson.ok).toBe(false)
    expect(badJson.issues[0]?.code).toBe('malformed_json')

    const oversizedWhitespace = await scheduler.dryRun({ customRecipeJson: ' '.repeat(260 * 1024) })
    expect(oversizedWhitespace.ok).toBe(false)
    expect(oversizedWhitespace.issues[0]?.code).toBe('json_too_large')

    const oversized = await scheduler.dryRun({
      customRecipeJson: JSON.stringify({ schemaVersion: 1, id: 'big', name: 'x'.repeat(260 * 1024), steps: [] }),
    })
    expect(oversized.ok).toBe(false)
    expect(oversized.issues[0]?.code).toBe('json_too_large')

    const traversal = await scheduler.run({
      recipeId: 'batch-doc-sanitize',
      overrides: { outDir: '../escape' },
    })
    expect(traversal.ok).toBe(false)
    expect(traversal.issues?.[0]?.code).toBe('path_traversal')

    const badDaily = await scheduler.saveSchedule({
      recipeId: 'open-docs-summary',
      enabled: true,
      mode: 'daily',
      dailyTime: '25:99',
    })
    expect(badDaily.ok).toBe(false)

    const badCron = await scheduler.saveSchedule({
      recipeId: 'open-docs-summary',
      enabled: true,
      mode: 'cron',
      cronExpr: '*/0 * * * *',
    })
    expect(badCron.ok).toBe(false)

    const badOverride = await scheduler.saveSchedule({
      recipeId: 'open-docs-summary',
      enabled: true,
      mode: 'daily',
      dailyTime: '08:30',
      overrides: { outFile: '..\\evil.md' },
    })
    expect(badOverride.ok).toBe(false)

    const nanInterval = await scheduler.saveSchedule({
      recipeId: 'open-docs-summary',
      enabled: true,
      mode: 'interval',
      intervalMinutes: Number.NaN,
    })
    expect(nanInterval.ok).toBe(false)
    scheduler.dispose()
  })

  it('runs a full workflow end-to-end with RTL/emoji titles and persists 0o600 state', async () => {
    const root = makeWorkspace()
    const statePath = butlerWorkflowStatePath(root)
    const scheduler = createButlerWorkflowScheduler({
      statePath,
      workspaceRoot: root,
      engineDeps: {
        listOpenDocuments: () => [
          { kind: 'docs', title: 'تقرير 🚀 Report', filePath: 'a.docx', dirty: true },
        ],
      },
    })

    const res = await scheduler.run({
      recipeId: 'open-docs-summary',
      overrides: { outFile: 'reports/summary.md' },
    })
    expect(res.ok).toBe(true)
    expect(res.record?.lockReleased).toBe(true)
    expect(res.record?.steps.every((s) => s.status === 'ok')).toBe(true)
    const md = readFileSync(join(root, 'reports', 'summary.md'), 'utf8')
    expect(md).toContain('تقرير 🚀 Report')
    expect(existsSync(statePath)).toBe(true)
    if (process.platform !== 'win32') {
      expect(statSync(statePath).mode & 0o777).toBe(0o600)
    }
    scheduler.dispose()
  })

  it('enforces strict single-flight idempotency on concurrent runs and overlapping scheduler ticks', async () => {
    const root = makeWorkspace()
    let nowMs = new Date(2027, 0, 4, 9, 0, 0).getTime()
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const listOpenDocuments = vi.fn(async () => {
      await gate
      return [{ kind: 'docs', title: 'Doc 1' }]
    })

    const scheduler = createButlerWorkflowScheduler({
      statePath: butlerWorkflowStatePath(root),
      workspaceRoot: root,
      now: () => nowMs,
      engineDeps: { listOpenDocuments },
    })

    await scheduler.saveSchedule({
      recipeId: 'open-docs-summary',
      enabled: true,
      mode: 'daily',
      dailyTime: '09:00',
    })

    const p1 = scheduler.run({ recipeId: 'open-docs-summary' })
    const p2 = scheduler.run({ recipeId: 'open-docs-summary' })
    const tickDuringRun = await scheduler.tick()
    expect(tickDuringRun).toBeNull()

    const r2 = await p2
    expect(r2.ok).toBe(true)
    expect(r2.deduped).toBe(true)
    expect(listOpenDocuments).toHaveBeenCalledTimes(1)

    release()
    const r1 = await p1
    expect(r1.ok).toBe(true)

    // Scheduled daily run fires once and never duplicates on the same day.
    const t1 = await scheduler.tick()
    expect(t1?.ok).toBe(true)
    expect(t1?.record?.trigger).toBe('schedule')
    const t2 = await scheduler.tick()
    expect(t2).toBeNull()
    expect(listOpenDocuments).toHaveBeenCalledTimes(2)
    scheduler.dispose()
  })

  it('cancels mid-flight runs cleanly, releases lock, and resumes from the failed step with cached outputs', async () => {
    const root = makeWorkspace()
    const slowRecipe = JSON.stringify({
      schemaVersion: 1,
      id: 'resumable-test',
      name: 'Resumable Test',
      steps: [
        { id: 'gather', action: 'gather_open_docs', params: { includeUntitled: true } },
        { id: 'pause', action: 'noop', dependsOn: ['gather'], params: { delayMs: 300 } },
        {
          id: 'export',
          action: 'export_summary_report',
          dependsOn: ['pause'],
          params: { sourceStep: 'gather', outFile: 'resumed-summary.md', format: 'md' },
        },
      ],
    })

    const scheduler = createButlerWorkflowScheduler({
      statePath: butlerWorkflowStatePath(root),
      workspaceRoot: root,
      engineDeps: {
        listOpenDocuments: () => [{ kind: 'sheets', title: 'Budget.xlsx', dirty: false }],
      },
    })

    const runPromise = scheduler.run({ customRecipeJson: slowRecipe })
    await new Promise((r) => setTimeout(r, 40))
    const cancelRes = await scheduler.cancel('Escape pressed')
    expect(cancelRes.cancelled).toBe(true)

    const cancelledRun = await runPromise
    expect(cancelledRun.cancelled).toBe(true)
    expect(cancelledRun.record?.lockReleased).toBe(true)
    expect(cancelledRun.record?.failedStepId).toBe('pause')
    expect(cancelledRun.record?.steps.find((s) => s.stepId === 'gather')?.status).toBe('ok')
    expect(existsSync(join(root, '.genoffice-workflow-resumable-test.lock'))).toBe(false)

    // Resume from failed step 'pause': gather output is seeded from cache, so export gets Budget.xlsx.
    const resumed = await scheduler.resume(cancelledRun.runId!)
    expect(resumed.ok).toBe(true)
    expect(resumed.record?.resumedFromStepId).toBe('pause')
    expect(resumed.record?.steps.find((s) => s.stepId === 'gather')?.resumedFromCache).toBe(true)
    expect(readFileSync(join(root, 'resumed-summary.md'), 'utf8')).toContain('Budget.xlsx')
    scheduler.dispose()
  })

  it('recovers cleanly from corrupt state JSON and marks stale running records cancelled', async () => {
    const root = makeWorkspace()
    const statePath = butlerWorkflowStatePath(root)
    writeFileSync(statePath, '{corrupt json', { encoding: 'utf8', mode: 0o600 })
    chmodSync(statePath, 0o600)

    const s1 = createButlerWorkflowScheduler({
      statePath,
      workspaceRoot: root,
      engineDeps: {},
    })
    expect(s1.getSnapshot().history).toHaveLength(0)
    s1.dispose()

    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        schedules: [],
        history: [
          {
            runId: 'zombie-1',
            recipeId: 'open-docs-summary',
            recipeName: 'Open Docs',
            trigger: 'manual',
            status: 'running',
            startedAt: Date.now() - 10_000,
            order: ['gather'],
            steps: [{ stepId: 'gather', action: 'gather_open_docs', status: 'running', durationMs: 0 }],
          },
        ],
        updatedAt: Date.now(),
      }),
    )
    const s2 = createButlerWorkflowScheduler({
      statePath,
      workspaceRoot: root,
      engineDeps: {},
    })
    const recovered = s2.getSnapshot().history[0]
    expect(recovered?.status).toBe('cancelled')
    expect(recovered?.steps[0]?.status).toBe('cancelled')
    s2.dispose()
  })

  it('preserves multi-hop resume cache and handles overlapping cron + manual triggers cleanly', async () => {
    const root = makeWorkspace()
    const nowMs = new Date(2027, 0, 4, 9, 15, 0).getTime() // Monday 09:15
    const scheduler = createButlerWorkflowScheduler({
      statePath: butlerWorkflowStatePath(root),
      workspaceRoot: root,
      now: () => nowMs,
      engineDeps: {
        listOpenDocuments: () => [{ kind: 'docs', title: 'Alpha.docx', dirty: true }],
      },
    })

    const saved = await scheduler.saveSchedule({
      recipeId: 'open-docs-summary',
      enabled: true,
      mode: 'cron',
      cronExpr: '15 9 * * 1-5',
      overrides: { outFile: 'cron-out/report.md' },
    })
    expect(saved.ok).toBe(true)
    expect(saved.schedule?.nextRunAt).not.toBeNull()

    const tick1 = await scheduler.tick()
    expect(tick1?.ok).toBe(true)
    expect(tick1?.record?.trigger).toBe('schedule')
    // Same-minute replay must be a no-op (single-flight minute-key idempotency).
    const tick2 = await scheduler.tick()
    expect(tick2).toBeNull()
    expect(readFileSync(join(root, 'cron-out', 'report.md'), 'utf8')).toContain('Alpha.docx')

    // Multi-step custom recipe: fail on step 2, resume succeeds and preserves step 1 output.
    const multiStep = JSON.stringify({
      schemaVersion: 1,
      id: 'multi-hop-resume',
      name: 'Multi-Hop Resume',
      steps: [
        { id: 'gather', action: 'gather_open_docs', params: { includeUntitled: true } },
        { id: 'delay', action: 'noop', dependsOn: ['gather'], params: { delayMs: 250 } },
        {
          id: 'write',
          action: 'export_summary_report',
          dependsOn: ['delay'],
          params: { sourceStep: 'gather', outFile: 'multi/out.md', format: 'md' },
        },
      ],
    })
    const pRun = scheduler.run({ customRecipeJson: multiStep })
    await new Promise((r) => setTimeout(r, 30))
    await scheduler.cancel('Abort step 2')
    const rCancelled = await pRun
    expect(rCancelled.cancelled).toBe(true)

    const rResumed = await scheduler.resume(rCancelled.runId!)
    expect(rResumed.ok).toBe(true)
    expect(rResumed.record?.resumedFromRunId).toBe(rCancelled.runId)
    expect(rResumed.record?.steps.find((s) => s.stepId === 'gather')?.resumedFromCache).toBe(true)
    expect(readFileSync(join(root, 'multi', 'out.md'), 'utf8')).toContain('Alpha.docx')
    scheduler.dispose()
  })

  it('retries a failed daily schedule after backoff instead of skipping the whole day', async () => {
    const root = makeWorkspace()
    let nowMs = new Date(2027, 0, 5, 9, 0, 0).getTime()
    let shouldFail = true
    const scheduler = createButlerWorkflowScheduler({
      statePath: butlerWorkflowStatePath(root),
      workspaceRoot: root,
      now: () => nowMs,
      engineDeps: {
        listOpenDocuments: () => {
          if (shouldFail) throw new Error('Transient read error')
          return [{ kind: 'docs', title: 'Recovered.docx' }]
        },
      },
    })

    await scheduler.saveSchedule({
      recipeId: 'open-docs-summary',
      enabled: true,
      mode: 'daily',
      dailyTime: '09:00',
    })

    const failTick = await scheduler.tick()
    expect(failTick?.ok).toBe(false)
    expect(failTick?.record?.status).toBe('error')

    // Within 15-minute backoff window: must not hammer-retry.
    nowMs += 5 * 60_000
    expect(await scheduler.tick()).toBeNull()

    // After 15-minute backoff expires: retries cleanly and succeeds!
    shouldFail = false
    nowMs += 11 * 60_000
    const retryTick = await scheduler.tick()
    expect(retryTick?.ok).toBe(true)
    expect(retryTick?.record?.status).toBe('ok')
    expect(await scheduler.tick()).toBeNull() // now settled for the day
    scheduler.dispose()
  })
})
