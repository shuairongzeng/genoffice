import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runWorkflow } from '../src/main/workflow-engine'
import type { WorkflowRecipe } from '@genoffice/cli/workflow-schema'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'genoffice-wf-engine-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('workflow-engine', () => {
  it('runs desktop-window-layout preset and records deterministic snapshot', async () => {
    const root = makeTempDir()
    const applyDesktopArrange = vi.fn()
    const applyWindowPreset = vi.fn()

    const res = await runWorkflow(
      { rootDir: root, applyDesktopArrange, applyWindowPreset },
      { recipe: 'desktop-window-layout', overrides: { preset: 'triple-column' } },
    )
    expect(res.status).toBe('ok')
    expect(res.lockReleased).toBe(true)
    expect(applyWindowPreset).toHaveBeenCalledTimes(1)
    expect(applyDesktopArrange).toHaveBeenCalledWith('kind')
    const snapshot = JSON.parse(readFileSync(join(root, 'layout-snapshot.json'), 'utf8'))
    expect(snapshot.data.presetId).toBe('triple-column')
    expect(snapshot.data.sortMode).toBe('kind')
  })

  it('gathers open documents deterministically, redacts secrets, and is idempotent across 2x runs', async () => {
    const root = makeTempDir()
    const docs = [
      { kind: 'slides', title: 'Deck sk-1234567890abcdef12345', filePath: 'b.pptx', dirty: true },
      { kind: 'docs', title: 'Alpha Plan', filePath: 'a.docx', dirty: false },
    ]
    const run1 = await runWorkflow(
      { rootDir: root, listOpenDocuments: async () => docs },
      { recipe: 'open-docs-summary' },
    )
    expect(run1.status).toBe('ok')
    const report1 = readFileSync(join(root, 'open-docs-summary.md'), 'utf8')
    expect(report1).not.toContain('sk-1234567890abcdef12345')
    expect(report1).toContain('[REDACTED]')
    expect(report1.indexOf('Alpha Plan')).toBeLessThan(report1.indexOf('Deck'))

    const run2 = await runWorkflow(
      { rootDir: root, listOpenDocuments: async () => [...docs].reverse() },
      { recipe: 'open-docs-summary' },
    )
    expect(run2.status).toBe('ok')
    const report2 = readFileSync(join(root, 'open-docs-summary.md'), 'utf8')
    expect(report2).toBe(report1)
  })

  it('cancels mid-flight on step 2 of 4, releases lock, leaves zero .part files, and allows clean re-run', async () => {
    const root = makeTempDir()
    const recipe: WorkflowRecipe = {
      schemaVersion: 1,
      id: 'cancel-test',
      name: 'Cancel Test',
      steps: [
        { id: 's1', action: 'noop', params: { delayMs: 10 } },
        { id: 's2', action: 'noop', dependsOn: ['s1'], params: { delayMs: 5000 } },
        { id: 's3', action: 'noop', dependsOn: ['s2'], params: {} },
        { id: 's4', action: 'export_summary_report', dependsOn: ['s3'], params: { outFile: 'never.json' } },
      ],
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('Escape pressed')), 60)
    const cancelled = await runWorkflow({ rootDir: root }, { recipe, signal: controller.signal })
    clearTimeout(timer)

    expect(cancelled.status).toBe('cancelled')
    expect(cancelled.lockReleased).toBe(true)
    expect(cancelled.steps.map((s) => `${s.stepId}:${s.status}`)).toEqual([
      's1:ok',
      's2:cancelled',
    ])
    expect(existsSync(join(root, 'never.json'))).toBe(false)
    expect(readdirSync(root).filter((f) => f.endsWith('.part') || f.endsWith('.lock'))).toEqual([])

    // Verify lock was released cleanly by re-running a fast variant with the same id.
    const fastRecipe: WorkflowRecipe = {
      ...recipe,
      steps: [{ id: 's1', action: 'noop', params: { delayMs: 1 } }],
    }
    const rerun = await runWorkflow({ rootDir: root }, { recipe: fastRecipe })
    expect(rerun.status).toBe('ok')
  })

  it('enforces per-step timeouts and rejects concurrent single-flight runs', async () => {
    const root = makeTempDir()
    const slow: WorkflowRecipe = {
      schemaVersion: 1,
      id: 'timeout-test',
      name: 'Timeout',
      steps: [{ id: 'slow', action: 'noop', timeoutMs: 60, params: { delayMs: 2000 } }],
    }
    const timed = await runWorkflow({ rootDir: root }, { recipe: slow })
    expect(timed.status).toBe('error')
    expect(timed.steps[0]?.status).toBe('timeout')
    expect(timed.lockReleased).toBe(true)

    const concurrentRecipe: WorkflowRecipe = {
      schemaVersion: 1,
      id: 'single-flight',
      name: 'Single Flight',
      steps: [{ id: 'hold', action: 'noop', params: { delayMs: 150 } }],
    }
    const [a, b] = await Promise.all([
      runWorkflow({ rootDir: root }, { recipe: concurrentRecipe }),
      runWorkflow({ rootDir: root }, { recipe: concurrentRecipe }),
    ])
    const statuses = [a.status, b.status].sort()
    expect(statuses).toEqual(['error', 'ok'])
    expect(readdirSync(root).filter((f) => f.endsWith('.lock'))).toEqual([])
  })

  it('rejects dry-run side effects and path traversal recipes', async () => {
    const root = makeTempDir()
    mkdirSync(join(root, 'inputs'), { recursive: true })
    writeFileSync(join(root, 'inputs', 'a.txt'), 'hello', 'utf8')

    const dry = await runWorkflow({ rootDir: root }, { recipe: 'batch-doc-sanitize', dryRun: true })
    expect(dry.status).toBe('dry_run')
    expect(existsSync(join(root, 'sanitized'))).toBe(false)

    const bad = await runWorkflow(
      { rootDir: root },
      {
        recipe: {
          schemaVersion: 1,
          id: 'bad-path',
          name: 'Bad Path',
          steps: [
            {
              id: 's1',
              action: 'export_summary_report',
              params: { outFile: '../escape.json', format: 'json' },
            },
          ],
        },
      },
    )
    expect(bad.status).toBe('error')
    expect(bad.issues?.some((i) => i.code === 'path_traversal')).toBe(true)

    // Invalid overrides must fail closed even during dry-run.
    const badDryOverride = await runWorkflow(
      { rootDir: root },
      { recipe: 'batch-doc-sanitize', dryRun: true, overrides: { outDir: '../escape' } },
    )
    expect(badDryOverride.status).toBe('error')
    expect(badDryOverride.issues?.some((i) => i.code === 'path_traversal')).toBe(true)

    const badPresetOverride = await runWorkflow(
      { rootDir: root },
      { recipe: 'desktop-window-layout', dryRun: true, overrides: { preset: 'bogus' } },
    )
    expect(badPresetOverride.status).toBe('error')
  })

  it('neutralizes leading-whitespace CSV formulas and rejects symlink inputs', async () => {
    const root = makeTempDir()
    const outside = makeTempDir()
    mkdirSync(join(root, 'inputs'), { recursive: true })
    writeFileSync(join(root, 'inputs', 'ws.csv'), 'a,b\n"ok",   =1+1\n', 'utf8')

    const okRes = await runWorkflow({ rootDir: root }, { recipe: 'batch-doc-sanitize' })
    expect(okRes.status).toBe('ok')
    expect(readFileSync(join(root, 'sanitized', 'ws.csv'), 'utf8')).toBe("a,b\n\"ok\",'   =1+1\n")

    const secretFile = join(outside, 'secret.txt')
    writeFileSync(secretFile, 'topsecret', 'utf8')
    let linked = false
    try {
      symlinkSync(secretFile, join(root, 'inputs', 'escape.txt'), 'file')
      linked = true
    } catch {
      // Unprivileged Windows environments may disallow file symlinks.
    }
    if (!linked) return

    const badSym = await runWorkflow({ rootDir: root }, { recipe: 'batch-doc-sanitize' })
    expect(badSym.status).toBe('error')
    expect(badSym.lockReleased).toBe(true)
    expect(existsSync(join(root, 'sanitized', 'escape.txt'))).toBe(false)
    expect(readdirSync(root).filter((f) => f.endsWith('.lock'))).toEqual([])
  })
})
