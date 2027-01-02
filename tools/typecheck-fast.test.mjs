import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildDag,
  computeAffected,
  computeLayers,
  detectCycle,
  discoverWorkspaces,
  loadTimingHistory,
  parseArgs,
  runTypecheckFast,
  safeCacheFileName,
  sortReadyQueue,
  validateTsBuildInfo,
} from './typecheck-fast.mjs'

const TOOL_PATH = resolve(fileURLToPath(new URL('./typecheck-fast.mjs', import.meta.url)))
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

function createFakeRepo(workspaceDefs, { rootFiles = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tc-fast-test-'))
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'fake-monorepo', private: true, workspaces: ['packages/*', 'apps/*'] }),
  )
  for (const [rel, content] of Object.entries(rootFiles)) {
    const full = join(dir, rel)
    mkdirSync(resolve(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  for (const def of workspaceDefs) {
    const wsDir = join(dir, def.relDir)
    mkdirSync(wsDir, { recursive: true })
    writeFileSync(
      join(wsDir, 'package.json'),
      JSON.stringify({
        name: def.name,
        version: '0.0.1',
        scripts: def.skipTypecheck ? {} : { typecheck: 'tsc --noEmit' },
        dependencies: def.deps ?? {},
        devDependencies: def.devDeps ?? {},
      }),
    )
    if (!def.missingTsconfig) {
      writeFileSync(join(wsDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: {} }))
    }
  }
  return dir
}

function writeFakeTsc(dir, scriptBody) {
  const file = join(dir, 'fake-tsc.mjs')
  writeFileSync(file, scriptBody)
  return file
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('typecheck-fast CLI & DAG', () => {
  it('discovers all 35 workspaces in this repo including all 33 from npm run typecheck', () => {
    const workspaces = discoverWorkspaces(REPO_ROOT)
    assert.ok(workspaces.length >= 33, `expected >= 33 workspaces, got ${workspaces.length}`)
    const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
    const listed = [...rootPkg.scripts.typecheck.matchAll(/-w\s+([^\s&]+)/g)].map((m) => m[1])
    const found = new Set(workspaces.map((w) => w.name))
    for (const name of listed) {
      assert.ok(found.has(name), `missing workspace from root typecheck: ${name}`)
    }
    const dag = buildDag(workspaces)
    assert.equal(detectCycle(dag), null, 'real repo workspace DAG must be acyclic')
    const layers = computeLayers(dag)
    assert.equal(layers.size, workspaces.length)
  })

  it('rejects invalid --concurrency values cleanly with exit code 2', () => {
    for (const bad of ['0', '-1', 'NaN', 'abc', '1.5', '']) {
      assert.throws(() => parseArgs(['--concurrency', bad]), /Invalid --concurrency/)
      let status = 0
      try {
        execFileSync(process.execPath, [TOOL_PATH, '--concurrency', bad], { stdio: 'pipe' })
      } catch (err) {
        status = err.status
      }
      assert.equal(status, 2, `expected exit 2 for --concurrency=${JSON.stringify(bad)}`)
    }
  })

  it('detects cyclic workspace dependencies and reports explicit cycle path', () => {
    const repo = createFakeRepo([
      { name: '@t/a', relDir: 'packages/a', deps: { '@t/b': '*' } },
      { name: '@t/b', relDir: 'packages/b', deps: { '@t/c': '*' } },
      { name: '@t/c', relDir: 'packages/c', deps: { '@t/a': '*' } },
    ])
    try {
      const workspaces = discoverWorkspaces(repo)
      const dag = buildDag(workspaces)
      const cycle = detectCycle(dag)
      assert.ok(cycle, 'expected cycle')
      assert.equal(cycle[0], cycle[cycle.length - 1])
      assert.throws(() => computeLayers(dag), /Cyclic workspace dependency detected: .*->/)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('computes transitive affected dependents for --changed', () => {
    const repo = createFakeRepo([
      { name: '@t/base', relDir: 'packages/base' },
      { name: '@t/mid', relDir: 'packages/mid', deps: { '@t/base': '*' } },
      { name: '@t/app', relDir: 'apps/app', deps: { '@t/mid': '*' } },
      { name: '@t/unrelated', relDir: 'packages/unrelated' },
    ])
    try {
      const workspaces = discoverWorkspaces(repo)
      const dag = buildDag(workspaces)
      assert.deepEqual(computeAffected(workspaces, dag, ['packages/base/src/x.ts']), [
        '@t/app',
        '@t/base',
        '@t/mid',
      ])
      assert.deepEqual(computeAffected(workspaces, dag, ['packages/unrelated/index.ts']), [
        '@t/unrelated',
      ])
      assert.deepEqual(computeAffected(workspaces, dag, ['tsconfig.base.json']), [
        '@t/app',
        '@t/base',
        '@t/mid',
        '@t/unrelated',
      ])
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('propagates non-zero exit for missing tsconfig and failing workspace', async () => {
    const repo = createFakeRepo([
      { name: '@t/ok', relDir: 'packages/ok' },
      { name: '@t/missing', relDir: 'packages/missing', missingTsconfig: true },
      { name: '@t/fail', relDir: 'packages/fail', deps: { '@t/ok': '*' } },
    ])
    const tscBin = writeFakeTsc(
      repo,
      `
      if (process.cwd().endsWith('fail')) {
        console.error('TS2322: synthetic type error');
        process.exit(2);
      }
      process.exit(0);
      `,
    )
    try {
      const summary = await runTypecheckFast({ root: repo, concurrency: 2, tscBin, quiet: true })
      assert.equal(summary.ok, false)
      assert.equal(summary.exitCode, 1)
      assert.equal(summary.passedCount, 1)
      assert.equal(summary.failedCount, 2)
      const missingRes = summary.workspaces.find((w) => w.name === '@t/missing')
      assert.match(missingRes.output, /Missing tsconfig\.json/)
      const failRes = summary.workspaces.find((w) => w.name === '@t/fail')
      assert.match(failRes.output, /TS2322/)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('auto-recovers from corrupt .tsbuildinfo cache files and succeeds on 2x warm runs', async () => {
    const repo = createFakeRepo([{ name: '@t/alpha', relDir: 'packages/alpha' }])
    const cacheDir = join(repo, '.cache', 'tsbuildinfo')
    mkdirSync(cacheDir, { recursive: true })
    const cacheFile = join(cacheDir, safeCacheFileName('@t/alpha'))
    writeFileSync(cacheFile, '{corrupt truncated json!!!')
    assert.equal(validateTsBuildInfo(cacheFile).valid, false)

    const tscBin = writeFakeTsc(
      repo,
      `
      import { existsSync, readFileSync, writeFileSync } from 'node:fs';
      const idx = process.argv.indexOf('--tsBuildInfoFile');
      const file = idx >= 0 ? process.argv[idx + 1] : null;
      const delay = file && existsSync(file) ? 10 : 120;
      setTimeout(() => {
        if (file) {
          if (existsSync(file)) {
            JSON.parse(readFileSync(file, 'utf8'));
          }
          writeFileSync(file, JSON.stringify({ version: '5.9.3', program: { fileNames: [] } }));
        }
        process.exit(0);
      }, delay);
      `,
    )
    try {
      const r1 = await runTypecheckFast({
        root: repo,
        concurrency: 2,
        incremental: true,
        cacheDir,
        tscBin,
        quiet: true,
      })
      assert.equal(r1.ok, true)
      assert.equal(r1.recoveredCaches.length, 1)
      assert.equal(validateTsBuildInfo(cacheFile).valid, true)

      const r2 = await runTypecheckFast({
        root: repo,
        concurrency: 2,
        incremental: true,
        cacheDir,
        tscBin,
        quiet: true,
      })
      assert.equal(r2.ok, true)
      assert.equal(r2.recoveredCaches.length, 0)

      const r3 = await runTypecheckFast({
        root: repo,
        concurrency: 2,
        incremental: true,
        cacheDir,
        tscBin,
        quiet: true,
      })
      assert.equal(r3.ok, true)
      assert.equal(r3.recoveredCaches.length, 0)
      assert.ok(r2.totalMs < r1.totalMs + 80, `warm run should be fast: r1=${r1.totalMs} r2=${r2.totalMs}`)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('aborts mid-run via AbortSignal and kills all spawned child processes with zero orphans', async () => {
    const repo = createFakeRepo([
      { name: '@t/s1', relDir: 'packages/s1' },
      { name: '@t/s2', relDir: 'packages/s2' },
      { name: '@t/s3', relDir: 'packages/s3' },
    ])
    const pidLog = join(repo, 'pids.txt')
    const tscBin = writeFakeTsc(
      repo,
      `
      import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(pidLog)}, String(process.pid) + '\\n');
      setTimeout(() => process.exit(0), 30000);
      `,
    )
    try {
      const controller = new AbortController()
      const runPromise = runTypecheckFast(
        { root: repo, concurrency: 3, tscBin, quiet: true },
        { signal: controller.signal },
      )
      const waitStart = Date.now()
      while (Date.now() - waitStart < 5000) {
        if (existsSync(pidLog)) {
          const lines = readFileSync(pidLog, 'utf8').trim().split(/\r?\n/).filter(Boolean)
          if (lines.length >= 2) break
        }
        await new Promise((r) => setTimeout(r, 40))
      }
      controller.abort(new Error('test abort'))
      const summary = await runPromise
      assert.equal(summary.ok, false)
      assert.equal(summary.aborted, true)
      assert.equal(summary.exitCode, 130)

      await new Promise((r) => setTimeout(r, 200))
      const pids = readFileSync(pidLog, 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((n) => Number.parseInt(n, 10))
        .filter(Number.isFinite)
      assert.ok(pids.length >= 1, 'expected at least 1 spawned child pid')
      for (const pid of pids) {
        assert.equal(isPidAlive(pid), false, `orphan child process still alive: pid=${pid}`)
      }
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('respects --fail-fast and skips queued downstream workspaces', async () => {
    const repo = createFakeRepo([
      { name: '@t/a', relDir: 'packages/a' },
      { name: '@t/b', relDir: 'packages/b', deps: { '@t/a': '*' } },
    ])
    const tscBin = writeFakeTsc(
      repo,
      `
      if (process.cwd().endsWith('a')) {
        console.error('boom');
        process.exit(1);
      }
      process.exit(0);
      `,
    )
    try {
      const summary = await runTypecheckFast({
        root: repo,
        concurrency: 1,
        failFast: true,
        tscBin,
        quiet: true,
      })
      assert.equal(summary.ok, false)
      assert.equal(summary.failedCount, 1)
      assert.equal(summary.skippedCount, 1)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('emits valid JSON output via CLI subprocess', () => {
    const repo = createFakeRepo([{ name: '@t/one', relDir: 'packages/one' }])
    const tscBin = writeFakeTsc(repo, 'process.exit(0);\n')
    try {
      const out = execFileSync(
        process.execPath,
        [TOOL_PATH, '--root', repo, '--tsc-bin', tscBin, '--json'],
        { encoding: 'utf8' },
      )
      const parsed = JSON.parse(out)
      assert.equal(parsed.ok, true)
      assert.equal(parsed.selectedCount, 1)
      assert.equal(parsed.workspaces[0].name, '@t/one')
      assert.equal(typeof parsed.workspaces[0].durationMs, 'number')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('orders ready queue using LPT historical durations and tolerates corrupt _timings.json', () => {
    const repo = createFakeRepo([
      { name: '@t/fast', relDir: 'packages/fast' },
      { name: '@t/slow', relDir: 'packages/slow' },
      { name: '@t/hub', relDir: 'packages/hub' },
      { name: '@t/leaf', relDir: 'apps/leaf', deps: { '@t/hub': '*' } },
    ])
    try {
      const workspaces = discoverWorkspaces(repo)
      const dag = buildDag(workspaces)
      const layers = computeLayers(dag)
      const corruptPath = join(repo, '_timings.json')
      writeFileSync(corruptPath, '{not valid json')
      const empty = loadTimingHistory(corruptPath)
      assert.equal(empty.size, 0)

      // Cold tie-break: higher fanout (@t/hub) launches first.
      const coldQueue = ['@t/fast', '@t/slow', '@t/hub']
      sortReadyQueue(coldQueue, { layers, dag, timingHistory: empty })
      assert.equal(coldQueue[0], '@t/hub')

      // Warm LPT: slowest known workspace (@t/slow) launches first.
      const history = new Map([
        ['@t/fast', 1200],
        ['@t/slow', 9500],
        ['@t/hub', 2500],
      ])
      const warmQueue = ['@t/fast', '@t/hub', '@t/slow']
      sortReadyQueue(warmQueue, { layers, dag, timingHistory: history })
      assert.deepEqual(warmQueue, ['@t/slow', '@t/hub', '@t/fast'])
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it('kills spawned children on SIGTERM signal sent to CLI', async () => {
    const repo = createFakeRepo([
      { name: '@t/k1', relDir: 'packages/k1' },
      { name: '@t/k2', relDir: 'packages/k2' },
    ])
    const pidLog = join(repo, 'sig-pids.txt')
    const tscBin = writeFakeTsc(
      repo,
      `
      import { appendFileSync } from 'node:fs';
      appendFileSync(${JSON.stringify(pidLog)}, String(process.pid) + '\\n');
      setTimeout(() => process.exit(0), 30000);
      `,
    )
    try {
      const child = spawn(
        process.execPath,
        [TOOL_PATH, '--root', repo, '--tsc-bin', tscBin, '--concurrency', '2'],
        { stdio: 'pipe' },
      )
      const start = Date.now()
      while (Date.now() - start < 5000) {
        if (existsSync(pidLog)) {
          const lines = readFileSync(pidLog, 'utf8').trim().split(/\r?\n/).filter(Boolean)
          if (lines.length >= 1) break
        }
        await new Promise((r) => setTimeout(r, 40))
      }
      child.kill('SIGTERM')
      await new Promise((r) => child.once('exit', r))
      await new Promise((r) => setTimeout(r, 200))
      const pids = existsSync(pidLog)
        ? readFileSync(pidLog, 'utf8')
            .trim()
            .split(/\r?\n/)
            .map((n) => Number.parseInt(n, 10))
            .filter(Number.isFinite)
        : []
      // Note: On Windows, child.kill('SIGTERM') terminates the parent directly without running JS handlers;
      // clean up any test child left by Windows hard-kill and verify AbortSignal test above covers tree kill.
      for (const pid of pids) {
        if (process.platform !== 'win32') {
          assert.equal(isPidAlive(pid), false, `orphan after SIGTERM: ${pid}`)
        } else if (isPidAlive(pid)) {
          try {
            process.kill(pid, 'SIGKILL')
          } catch {
            // already dead
          }
        }
      }
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})
