import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { canonicalStringify, checkBundleBudgets } from './bundle-budget-check.mjs'

const TOOL_PATH = resolve(fileURLToPath(new URL('./bundle-budget-check.mjs', import.meta.url)))

function createFakeApps(appSpecs) {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-budget-test-'))
  const appsDir = join(dir, 'apps')
  mkdirSync(appsDir, { recursive: true })
  for (const spec of appSpecs) {
    const appDir = join(appsDir, spec.name)
    mkdirSync(appDir, { recursive: true })
    if (spec.missingOut) continue
    const outDir = join(appDir, 'out')
    mkdirSync(join(outDir, 'main'), { recursive: true })
    mkdirSync(join(outDir, 'preload'), { recursive: true })
    mkdirSync(join(outDir, 'renderer', 'assets'), { recursive: true })
    writeFileSync(join(outDir, 'main', 'index.js'), 'x'.repeat(spec.mainBytes ?? 1024))
    writeFileSync(join(outDir, 'preload', 'index.js'), 'p'.repeat(spec.preloadBytes ?? 512))
    writeFileSync(
      join(outDir, 'renderer', 'assets', 'index-AbCdEf12.js'),
      'a'.repeat(spec.initBytes ?? 2048),
    )
    writeFileSync(
      join(outDir, 'renderer', 'assets', 'lazy-XyZ98765.js'),
      'l'.repeat(spec.lazyBytes ?? 4096),
    )
    writeFileSync(
      join(outDir, 'renderer', 'assets', 'index-AbCdEf12.css'),
      'c'.repeat(spec.cssBytes ?? 256),
    )
    writeFileSync(
      join(outDir, 'renderer', 'index.html'),
      `<!doctype html><html><head><script type="module" src="./assets/index-AbCdEf12.js"></script></head><body></body></html>`,
    )
  }
  return { dir, appsDir }
}

describe('bundle-budget-check', () => {
  it('fails loudly with non-zero exit when an app out/ directory is missing', () => {
    const { dir, appsDir } = createFakeApps([{ name: 'alpha', missingOut: true }])
    try {
      const report = checkBundleBudgets({ appsDir })
      assert.equal(report.ok, false)
      assert.equal(report.missingCount, 1)
      assert.equal(report.apps[0].budgetStatus, 'missing')
      let exitCode = 0
      try {
        execFileSync(process.execPath, [TOOL_PATH, '--apps-dir', appsDir, '--json'], {
          stdio: 'pipe',
        })
      } catch (err) {
        exitCode = err.status
      }
      assert.equal(exitCode, 1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('produces byte-identical canonical JSON across consecutive runs', () => {
    const { dir, appsDir } = createFakeApps([
      { name: 'zeta', initBytes: 3000, lazyBytes: 6000 },
      { name: 'alpha', initBytes: 2000, lazyBytes: 5000 },
    ])
    try {
      const run1 = execFileSync(process.execPath, [TOOL_PATH, '--apps-dir', appsDir, '--json'], {
        encoding: 'utf8',
      })
      const run2 = execFileSync(process.execPath, [TOOL_PATH, '--apps-dir', appsDir, '--json'], {
        encoding: 'utf8',
      })
      assert.equal(run1, run2, 'consecutive --json outputs must be byte-identical')
      const parsed = JSON.parse(run1)
      assert.equal(parsed.ok, true)
      assert.deepEqual(
        parsed.apps.map((a) => a.app),
        ['alpha', 'zeta'],
      )
      assert.equal(parsed.apps[0].metrics.rendererInitialJsBytes, 2000)
      assert.equal(parsed.apps[0].metrics.rendererTotalJsBytes, 7000)
      assert.equal(parsed.apps[0].metrics.rendererLargestChunkFile, 'assets/lazy.js')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('computes deterministic baseline diff and detects budget violations', () => {
    const { dir, appsDir } = createFakeApps([
      { name: 'shell', mainBytes: 2048, initBytes: 5000, lazyBytes: 8000 },
    ])
    const baselinePath = join(dir, 'baseline.json')
    const configPath = join(dir, 'config.json')
    try {
      execFileSync(process.execPath, [
        TOOL_PATH,
        '--apps-dir',
        appsDir,
        '--update-baseline',
        baselinePath,
      ])
      const baselineJson = JSON.parse(readFileSync(baselinePath, 'utf8'))
      assert.equal(baselineJson.apps[0].metrics.rendererInitialJsBytes, 5000)

      // Grow initial chunk past custom budget.
      writeFileSync(
        join(appsDir, 'shell', 'out', 'renderer', 'assets', 'index-AbCdEf12.js'),
        'a'.repeat(7500),
      )
      writeFileSync(
        configPath,
        JSON.stringify({ defaults: { rendererInitialJsMaxBytes: 6000 } }),
      )

      const report = checkBundleBudgets({ appsDir, baseline: baselinePath, config: configPath })
      assert.equal(report.ok, false)
      assert.equal(report.violationCount, 1)
      assert.equal(report.apps[0].budgetStatus, 'over-budget')
      assert.equal(report.apps[0].diff.rendererInitialJsBytes.deltaBytes, 2500)
      assert.equal(report.apps[0].diff.rendererInitialJsBytes.deltaPct, 50)
      assert.equal(canonicalStringify(report), canonicalStringify(report))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allows partial inspections only when --allow-missing is explicitly passed', () => {
    const { dir, appsDir } = createFakeApps([
      { name: 'alpha', initBytes: 1000 },
      { name: 'beta', missingOut: true },
    ])
    try {
      const report = checkBundleBudgets({ appsDir, allowMissing: true })
      assert.equal(report.ok, true)
      assert.equal(report.missingCount, 1)
      assert.equal(report.apps[1].budgetStatus, 'missing-allowed')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
