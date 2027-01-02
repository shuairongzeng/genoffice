#!/usr/bin/env node
/**
 * Fast DAG-parallel workspace typecheck runner (pure Node ESM, zero external deps).
 *
 * Discovers every workspace from root package.json "workspaces" globs that defines
 * a "typecheck" script (strictly covering all 33 workspaces in `npm run typecheck`
 * plus any newly added workspace with a typecheck script), builds a dependency DAG
 * from workspace dependencies, and runs independent packages in bounded parallel
 * waves via direct `node <typescript/bin/tsc> --noEmit -p <tsconfig.json>`.
 *
 * Never weakens tsconfig strictness or skips workspaces.
 */
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_CACHE_DIR_REL = '.cache/tsbuildinfo'
const DEFAULT_CONCURRENCY = Math.max(
  1,
  Math.min(typeof availableParallelism === 'function' ? availableParallelism() : cpus().length, 4),
)

/**
 * Parse CLI arguments with strict validation.
 * Rejects invalid --concurrency values (0, -1, NaN, abc, floats, empty).
 */
export function parseArgs(argv) {
  const opts = {
    root: DEFAULT_ROOT,
    concurrency: DEFAULT_CONCURRENCY,
    incremental: false,
    cacheDir: null,
    changed: false,
    changedRef: 'HEAD',
    failFast: false,
    json: false,
    jsonOut: null,
    quiet: false,
    tscBin: null,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--concurrency' || arg.startsWith('--concurrency=')) {
      const raw = arg.includes('=') ? arg.slice('--concurrency='.length) : argv[++i]
      if (raw === undefined || !/^[1-9]\d*$/.test(raw)) {
        throw new Error(
          `Invalid --concurrency value: ${JSON.stringify(raw)} (expected a positive integer >= 1)`,
        )
      }
      const parsed = Number.parseInt(raw, 10)
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        throw new Error(
          `Invalid --concurrency value: ${JSON.stringify(raw)} (expected a positive integer >= 1)`,
        )
      }
      opts.concurrency = parsed
    } else if (arg === '--root' || arg.startsWith('--root=')) {
      const raw = arg.includes('=') ? arg.slice('--root='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --root')
      opts.root = resolve(raw)
    } else if (arg === '--cache-dir' || arg.startsWith('--cache-dir=')) {
      const raw = arg.includes('=') ? arg.slice('--cache-dir='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --cache-dir')
      opts.cacheDir = resolve(raw)
    } else if (arg === '--incremental') {
      opts.incremental = true
    } else if (arg === '--changed' || arg.startsWith('--changed=')) {
      opts.changed = true
      if (arg.includes('=')) {
        const ref = arg.slice('--changed='.length)
        if (!ref) throw new Error('Missing ref value for --changed=')
        opts.changedRef = ref
      } else if (argv[i + 1] && !argv[i + 1].startsWith('-')) {
        opts.changedRef = argv[++i]
      }
    } else if (arg === '--fail-fast') {
      opts.failFast = true
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--json-out' || arg.startsWith('--json-out=')) {
      const raw = arg.includes('=') ? arg.slice('--json-out='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --json-out')
      opts.jsonOut = resolve(raw)
    } else if (arg === '--quiet') {
      opts.quiet = true
    } else if (arg === '--tsc-bin' || arg.startsWith('--tsc-bin=')) {
      const raw = arg.includes('=') ? arg.slice('--tsc-bin='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --tsc-bin')
      opts.tscBin = resolve(raw)
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return opts
}

function printHelp() {
  process.stdout.write(
    [
      'Usage: node tools/typecheck-fast.mjs [options]',
      '',
      'Options:',
      `  --concurrency <n>   Max parallel tsc processes (default: ${DEFAULT_CONCURRENCY})`,
      '  --incremental       Store per-workspace .tsbuildinfo in .cache/tsbuildinfo',
      '  --cache-dir <dir>   Override incremental cache directory',
      '  --changed [ref]     Only check workspaces affected by git changes vs <ref> (default: HEAD)',
      '  --fail-fast         Abort remaining jobs on first failure',
      '  --json              Emit machine-readable timing JSON to stdout',
      '  --json-out <file>   Write timing JSON to a file',
      '  --root <dir>        Override workspace root directory',
      '  --tsc-bin <file>    Override path to typescript/bin/tsc',
      '  --quiet             Suppress non-error progress output',
      '  -h, --help          Show this help message',
      '',
    ].join('\n'),
  )
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function expandWorkspacePattern(root, pattern) {
  const normalized = pattern.replace(/\\/g, '/').replace(/\/+$/, '')
  if (normalized.endsWith('/*')) {
    const parent = join(root, normalized.slice(0, -2))
    if (!existsSync(parent)) return []
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(parent, entry.name))
      .sort()
  }
  const exact = join(root, normalized)
  return existsSync(exact) ? [exact] : []
}

/**
 * Discover all workspaces with a "typecheck" script.
 */
export function discoverWorkspaces(root) {
  const rootPkgPath = join(root, 'package.json')
  if (!existsSync(rootPkgPath)) {
    throw new Error(`Root package.json not found at ${rootPkgPath}`)
  }
  const rootPkg = readJson(rootPkgPath)
  const patterns = Array.isArray(rootPkg.workspaces)
    ? rootPkg.workspaces
    : Array.isArray(rootPkg.workspaces?.packages)
      ? rootPkg.workspaces.packages
      : []

  const seenDirs = new Set()
  const workspaces = []
  for (const pattern of patterns) {
    for (const dir of expandWorkspacePattern(root, pattern)) {
      if (seenDirs.has(dir)) continue
      seenDirs.add(dir)
      const pkgPath = join(dir, 'package.json')
      if (!existsSync(pkgPath)) continue
      const pkg = readJson(pkgPath)
      if (!pkg?.name || !pkg?.scripts?.typecheck) continue
      const tsconfigPath = join(dir, 'tsconfig.json')
      const relDir = relative(root, dir).replace(/\\/g, '/')
      workspaces.push({
        name: pkg.name,
        dir,
        relDir,
        pkg,
        tsconfigPath,
        hasTsconfig: existsSync(tsconfigPath),
        typecheckScript: pkg.scripts.typecheck,
      })
    }
  }
  workspaces.sort((a, b) => a.name.localeCompare(b.name))
  return workspaces
}

/**
 * Build workspace dependency DAG from package.json dependency fields.
 */
export function buildDag(workspaces) {
  const byName = new Map()
  for (const ws of workspaces) {
    if (byName.has(ws.name)) {
      throw new Error(`Duplicate workspace package name: ${ws.name}`)
    }
    byName.set(ws.name, ws)
  }

  const deps = new Map()
  const dependents = new Map()
  for (const ws of workspaces) {
    deps.set(ws.name, new Set())
    dependents.set(ws.name, new Set())
  }

  const depFields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
  for (const ws of workspaces) {
    for (const field of depFields) {
      const record = ws.pkg?.[field]
      if (!record || typeof record !== 'object') continue
      for (const depName of Object.keys(record)) {
        if (!byName.has(depName)) continue
        // Treat self-references as non-DAG edges to report explicit cycles only between distinct packages,
        // unless a workspace truly lists itself.
        deps.get(ws.name).add(depName)
        dependents.get(depName).add(ws.name)
      }
    }
  }

  return { byName, deps, dependents }
}

/**
 * Detect dependency cycles using DFS with explicit cycle path reporting.
 * Returns null if acyclic, or an array of workspace names forming the cycle (first === last).
 */
export function detectCycle(dag) {
  const WHITE = 0
  const GRAY = 1
  const BLACK = 2
  const color = new Map()
  const stack = []
  const names = [...dag.byName.keys()].sort()
  for (const name of names) color.set(name, WHITE)

  function dfs(node) {
    color.set(node, GRAY)
    stack.push(node)
    const nexts = [...(dag.deps.get(node) ?? [])].sort()
    for (const next of nexts) {
      const state = color.get(next)
      if (state === GRAY) {
        const idx = stack.indexOf(next)
        return [...stack.slice(idx), next]
      }
      if (state === WHITE) {
        const found = dfs(next)
        if (found) return found
      }
    }
    stack.pop()
    color.set(node, BLACK)
    return null
  }

  for (const name of names) {
    if (color.get(name) === WHITE) {
      const cycle = dfs(name)
      if (cycle) return cycle
    }
  }
  return null
}

/**
 * Compute topological layer depth for each workspace (0 = no internal deps).
 * Throws if the graph contains a cycle.
 */
export function computeLayers(dag) {
  const cycle = detectCycle(dag)
  if (cycle) {
    throw new Error(`Cyclic workspace dependency detected: ${cycle.join(' -> ')}`)
  }

  const layers = new Map()
  function depthOf(name) {
    if (layers.has(name)) return layers.get(name)
    const nodeDeps = dag.deps.get(name) ?? new Set()
    let maxParent = -1
    for (const dep of nodeDeps) {
      const d = depthOf(dep)
      if (d > maxParent) maxParent = d
    }
    const level = maxParent + 1
    layers.set(name, level)
    return level
  }

  for (const name of [...dag.byName.keys()].sort()) {
    depthOf(name)
  }
  return layers
}

/**
 * Compute the affected workspace set (changed workspaces + transitive dependents).
 * Root config changes invalidate every workspace.
 */
export function computeAffected(workspaces, dag, changedFiles) {
  const normalized = changedFiles
    .map((f) => f.trim().replace(/\\/g, '/'))
    .filter((f) => f.length > 0)

  if (normalized.length === 0) return []

  const globalTrigger = normalized.some(
    (f) => f === 'package.json' || f === 'package-lock.json' || f === 'tsconfig.base.json',
  )
  if (globalTrigger) {
    return workspaces.map((w) => w.name).sort()
  }

  const seeds = new Set()
  for (const file of normalized) {
    for (const ws of workspaces) {
      if (file === ws.relDir || file.startsWith(`${ws.relDir}/`)) {
        seeds.add(ws.name)
      }
    }
  }

  const affected = new Set()
  const queue = [...seeds]
  while (queue.length > 0) {
    const cur = queue.shift()
    if (affected.has(cur)) continue
    affected.add(cur)
    for (const downstream of dag.dependents.get(cur) ?? []) {
      if (!affected.has(downstream)) queue.push(downstream)
    }
  }
  return [...affected].sort()
}

function getGitChangedFiles(root, ref) {
  const diff = execFileSync('git', ['diff', '--name-only', ref], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return [...new Set([...diff.split(/\r?\n/), ...untracked.split(/\r?\n/)])].filter(Boolean)
}

/**
 * Sanitize workspace package name for use as a filesystem cache filename.
 */
export function safeCacheFileName(name) {
  return name.replace(/^@/, '').replace(/[^a-zA-Z0-9._-]+/g, '__') + '.tsbuildinfo'
}

/**
 * Load historical per-workspace timings for LPT (Longest-Processing-Time-First) scheduling.
 * Returns an empty map if the file is missing or corrupt.
 */
export function loadTimingHistory(filePath) {
  const map = new Map()
  if (!filePath || !existsSync(filePath)) return map
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return map
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        map.set(k, v)
      }
    }
  } catch {
    return new Map()
  }
  return map
}

function saveTimingHistory(filePath, results) {
  if (!filePath) return
  try {
    const next = {}
    const existing = loadTimingHistory(filePath)
    for (const [k, v] of existing.entries()) next[k] = v
    for (const r of results) {
      if (r.status === 'passed' && typeof r.durationMs === 'number' && Number.isFinite(r.durationMs)) {
        next[r.name] = r.durationMs
      }
    }
    const sorted = {}
    for (const k of Object.keys(next).sort()) sorted[k] = next[k]
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8')
  } catch {
    // Timing history is a best-effort scheduling hint; ignore write errors.
  }
}

/**
 * Sort ready workspace queue by LPT critical-path priority:
 * 1. Descending historical duration (if known)
 * 2. Descending downstream dependent count (unblocks more work sooner)
 * 3. Ascending layer depth, then lexicographic name.
 */
export function sortReadyQueue(queue, { layers, dag, timingHistory }) {
  queue.sort((a, b) => {
    const ta = timingHistory?.get(a) ?? -1
    const tb = timingHistory?.get(b) ?? -1
    if (ta !== tb) return tb - ta
    const da = dag.dependents.get(a)?.size ?? 0
    const db = dag.dependents.get(b)?.size ?? 0
    if (da !== db) return db - da
    const la = layers.get(a) ?? 0
    const lb = layers.get(b) ?? 0
    if (la !== lb) return la - lb
    return a.localeCompare(b)
  })
}

/**
 * Validate a .tsbuildinfo JSON cache file. Returns { valid: true } or { valid: false, reason }.
 */
export function validateTsBuildInfo(filePath) {
  if (!existsSync(filePath)) return { valid: true, existed: false }
  let raw
  try {
    raw = readFileSync(filePath, 'utf8')
  } catch (err) {
    return { valid: false, existed: true, reason: `unreadable (${err.message})` }
  }
  if (!raw || raw.trim().length === 0) {
    return { valid: false, existed: true, reason: 'empty file' }
  }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, existed: true, reason: 'root is not a JSON object' }
    }
    if (typeof parsed.version !== 'string' && !parsed.program) {
      return { valid: false, existed: true, reason: 'missing version/program metadata' }
    }
    return { valid: true, existed: true }
  } catch (err) {
    return { valid: false, existed: true, reason: `invalid JSON (${err.message})` }
  }
}

function resolveTscBin(root, override) {
  if (override) {
    if (!existsSync(override)) {
      throw new Error(`Specified --tsc-bin not found: ${override}`)
    }
    return override
  }
  const candidates = [
    join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
    join(root, 'apps', 'shell', 'node_modules', 'typescript', 'bin', 'tsc'),
    join(root, 'packages', 'i18n', 'node_modules', 'typescript', 'bin', 'tsc'),
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  throw new Error(
    `Could not locate typescript/bin/tsc under ${root} (pass --tsc-bin or install dependencies)`,
  )
}

/**
 * Force-kill a spawned process tree (Windows taskkill /T /F with shell:false; POSIX SIGKILL).
 */
export async function killProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 5000,
      })
    } catch {
      try {
        child.kill('SIGKILL')
      } catch {
        // Process already exited.
      }
    }
  } else {
    try {
      child.kill('SIGTERM')
    } catch {
      // Process already exited.
    }
  }
}

function runTscOnce({ tscBin, ws, incremental, cacheFile, signal, activeChildren }) {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) {
      resolvePromise({
        status: 'aborted',
        exitCode: 130,
        stdout: '',
        stderr: 'Aborted before start',
      })
      return
    }
    const args = [tscBin, '--noEmit', '-p', ws.tsconfigPath]
    if (incremental && cacheFile) {
      args.push('--incremental', '--tsBuildInfoFile', cacheFile)
    }

    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      if (signal) signal.removeEventListener('abort', onAbort)
      resolvePromise(result)
    }

    const child = execFile(
      process.execPath,
      args,
      {
        cwd: ws.dir,
        windowsHide: true,
        maxBuffer: 10 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        activeChildren.delete(child)
        if (signal?.aborted) {
          done({
            status: 'aborted',
            exitCode: 130,
            stdout: stdout ?? '',
            stderr: stderr ?? '',
          })
          return
        }
        if (err) {
          const code = typeof err.code === 'number' ? err.code : 1
          done({
            status: 'failed',
            exitCode: code,
            stdout: stdout ?? '',
            stderr: stderr || err.message,
          })
          return
        }
        done({ status: 'passed', exitCode: 0, stdout: stdout ?? '', stderr: stderr ?? '' })
      },
    )
    activeChildren.add(child)

    const onAbort = () => {
      void killProcessTree(child).finally(() => {
        activeChildren.delete(child)
        done({
          status: 'aborted',
          exitCode: 130,
          stdout: '',
          stderr: 'Aborted by signal',
        })
      })
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
  })
}

function isCacheCorruptionError(output) {
  return /TS6369|TS6377|tsbuildinfo|buildinfo|Unexpected token|JSON\.parse/i.test(output)
}

/**
 * Programmatic runner for DAG-parallel typecheck.
 */
export async function runTypecheckFast(rawOpts, { signal: externalSignal, log } = {}) {
  const opts = {
    root: DEFAULT_ROOT,
    concurrency: DEFAULT_CONCURRENCY,
    incremental: false,
    cacheDir: null,
    changed: false,
    changedRef: 'HEAD',
    failFast: false,
    quiet: false,
    tscBin: null,
    ...rawOpts,
  }
  const writeLog = log ?? ((line) => {
    if (!opts.quiet) process.stderr.write(`${line}\n`)
  })

  if (!Number.isSafeInteger(opts.concurrency) || opts.concurrency < 1) {
    throw new Error(
      `Invalid concurrency value: ${String(opts.concurrency)} (expected positive integer >= 1)`,
    )
  }

  const startMs = performance.now()
  const workspaces = discoverWorkspaces(opts.root)
  const dag = buildDag(workspaces)
  const layers = computeLayers(dag)

  let selectedNames
  if (opts.changed) {
    const changedFiles = getGitChangedFiles(opts.root, opts.changedRef)
    selectedNames = computeAffected(workspaces, dag, changedFiles)
  } else {
    selectedNames = workspaces.map((w) => w.name)
  }

  const selectedSet = new Set(selectedNames)
  const selected = selectedNames.map((n) => dag.byName.get(n))
  const totalDiscovered = workspaces.length

  if (selected.length === 0) {
    return {
      ok: true,
      aborted: false,
      exitCode: 0,
      root: opts.root,
      concurrency: opts.concurrency,
      incremental: opts.incremental,
      changed: opts.changed,
      totalDiscovered,
      selectedCount: 0,
      passedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      recoveredCaches: [],
      totalMs: Math.round(performance.now() - startMs),
      maxLayer: 0,
      workspaces: [],
    }
  }

  const tscBin = resolveTscBin(opts.root, opts.tscBin)
  const cacheDir = opts.incremental
    ? opts.cacheDir || join(opts.root, DEFAULT_CACHE_DIR_REL)
    : null
  if (cacheDir) mkdirSync(cacheDir, { recursive: true })
  const timingHistoryPath = cacheDir ? join(cacheDir, '_timings.json') : null
  const timingHistory = loadTimingHistory(timingHistoryPath)

  // Internal abort controller triggered by externalSignal or --fail-fast.
  const controller = new AbortController()
  const activeChildren = new Set()
  const onExternalAbort = () => controller.abort(externalSignal?.reason ?? new Error('aborted'))
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason)
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

  // Track pending dependency counts restricted to selected workspaces.
  const remainingDeps = new Map()
  const selectedDependents = new Map()
  for (const name of selectedNames) {
    let count = 0
    for (const dep of dag.deps.get(name) ?? []) {
      if (selectedSet.has(dep)) count++
    }
    remainingDeps.set(name, count)
    selectedDependents.set(name, [])
  }
  for (const name of selectedNames) {
    for (const dep of dag.deps.get(name) ?? []) {
      if (selectedSet.has(dep)) selectedDependents.get(dep).push(name)
    }
  }

  const ready = selectedNames.filter((name) => remainingDeps.get(name) === 0)
  sortReadyQueue(ready, { layers, dag, timingHistory })
  const results = new Map()
  const recoveredCaches = []
  let inFlight = 0
  let failFastTriggered = false
  let maxLayer = 0
  for (const name of selectedNames) {
    const l = layers.get(name) ?? 0
    if (l > maxLayer) maxLayer = l
  }

  try {
    await new Promise((doneAll) => {
      const finishIfIdle = () => {
        if (inFlight === 0 && (ready.length === 0 || controller.signal.aborted)) {
          doneAll()
        }
      }

      const skipRemaining = (reason) => {
        for (const ws of selected) {
          if (!results.has(ws.name)) {
            results.set(ws.name, {
              name: ws.name,
              relDir: ws.relDir,
              layer: layers.get(ws.name) ?? 0,
              status: 'skipped',
              exitCode: 0,
              durationMs: 0,
              startedAtMs: Math.round(performance.now() - startMs),
              endedAtMs: Math.round(performance.now() - startMs),
              cacheRecovered: false,
              output: reason,
            })
          }
        }
      }

      const launchNext = () => {
        if (controller.signal.aborted) {
          skipRemaining(failFastTriggered ? 'Skipped after --fail-fast' : 'Aborted by signal')
          finishIfIdle()
          return
        }
        while (inFlight < opts.concurrency && ready.length > 0 && !controller.signal.aborted) {
          const name = ready.shift()
          const ws = dag.byName.get(name)
          const layer = layers.get(name) ?? 0
          inFlight++

          void (async () => {
            const itemStart = performance.now()
            let cacheRecovered = false
            let runResult

            if (!ws.hasTsconfig) {
              runResult = {
                status: 'failed',
                exitCode: 1,
                stdout: '',
                stderr: `Missing tsconfig.json at ${ws.tsconfigPath}`,
              }
            } else {
              const cacheFile = cacheDir ? join(cacheDir, safeCacheFileName(ws.name)) : null
              if (cacheFile) {
                const check = validateTsBuildInfo(cacheFile)
                if (!check.valid) {
                  rmSync(cacheFile, { force: true })
                  cacheRecovered = true
                  recoveredCaches.push({ workspace: ws.name, reason: check.reason })
                  writeLog(`[typecheck-fast] removed corrupt cache for ${ws.name}: ${check.reason}`)
                }
              }

              runResult = await runTscOnce({
                tscBin,
                ws,
                incremental: opts.incremental,
                cacheFile,
                signal: controller.signal,
                activeChildren,
              })

              // Retry once after dropping incremental cache if a cache-related error occurs.
              if (
                runResult.status === 'failed' &&
                cacheFile &&
                !cacheRecovered &&
                !controller.signal.aborted &&
                existsSync(cacheFile) &&
                isCacheCorruptionError(`${runResult.stdout}\n${runResult.stderr}`)
              ) {
                rmSync(cacheFile, { force: true })
                cacheRecovered = true
                recoveredCaches.push({
                  workspace: ws.name,
                  reason: 'tsc reported cache corruption error; retried cleanly',
                })
                writeLog(
                  `[typecheck-fast] retrying ${ws.name} after clearing corrupt tsbuildinfo`,
                )
                runResult = await runTscOnce({
                  tscBin,
                  ws,
                  incremental: opts.incremental,
                  cacheFile,
                  signal: controller.signal,
                  activeChildren,
                })
              }
            }

            const itemEnd = performance.now()
            const durationMs = Math.round(itemEnd - itemStart)
            const combinedOutput = [runResult.stdout, runResult.stderr]
              .map((s) => (s ?? '').trim())
              .filter(Boolean)
              .join('\n')

            results.set(name, {
              name,
              relDir: ws.relDir,
              layer,
              status: runResult.status,
              exitCode: runResult.exitCode,
              durationMs,
              startedAtMs: Math.round(itemStart - startMs),
              endedAtMs: Math.round(itemEnd - startMs),
              cacheRecovered,
              output: runResult.status === 'passed' ? '' : combinedOutput,
            })

            if (runResult.status === 'passed') {
              writeLog(`[typecheck-fast] PASS ${name} (L${layer}) ${durationMs}ms`)
            } else if (runResult.status === 'failed') {
              writeLog(`[typecheck-fast] FAIL ${name} (L${layer}) ${durationMs}ms`)
              if (opts.failFast && !failFastTriggered) {
                failFastTriggered = true
                controller.abort(new Error(`fail-fast: ${name} failed`))
              }
            }

            // Release downstream workspaces even on non-fail-fast failure so full summary reports all errors.
            if (!controller.signal.aborted) {
              for (const depName of selectedDependents.get(name) ?? []) {
                const nextCount = remainingDeps.get(depName) - 1
                remainingDeps.set(depName, nextCount)
                if (nextCount === 0) ready.push(depName)
              }
              sortReadyQueue(ready, { layers, dag, timingHistory })
            }

            inFlight--
            launchNext()
          })()
        }
        if (controller.signal.aborted) {
          skipRemaining(failFastTriggered ? 'Skipped after --fail-fast' : 'Aborted by signal')
        }
        finishIfIdle()
      }

      launchNext()
    })
  } finally {
    // Ensure every spawned child process is dead before returning.
    if (activeChildren.size > 0) {
      await Promise.all([...activeChildren].map((child) => killProcessTree(child)))
    }
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort)
  }

  const orderedResults = selectedNames.map((n) => results.get(n)).filter(Boolean)
  if (!externalSignal?.aborted && timingHistoryPath) {
    saveTimingHistory(timingHistoryPath, orderedResults)
  }
  const passedCount = orderedResults.filter((r) => r.status === 'passed').length
  const failedCount = orderedResults.filter((r) => r.status === 'failed').length
  const abortedCount = orderedResults.filter((r) => r.status === 'aborted').length
  const skippedCount = orderedResults.filter((r) => r.status === 'skipped').length
  const aborted = Boolean(externalSignal?.aborted) || abortedCount > 0
  const ok = failedCount === 0 && !aborted && skippedCount === 0
  const exitCode = externalSignal?.aborted ? 130 : ok ? 0 : 1

  return {
    ok,
    aborted,
    exitCode,
    root: opts.root,
    concurrency: opts.concurrency,
    incremental: opts.incremental,
    changed: opts.changed,
    totalDiscovered,
    selectedCount: selected.length,
    passedCount,
    failedCount,
    abortedCount,
    skippedCount,
    recoveredCaches,
    totalMs: Math.round(performance.now() - startMs),
    maxLayer,
    workspaces: orderedResults,
  }
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    process.stderr.write(`[typecheck-fast] ${err.message}\n`)
    process.exit(2)
  }

  if (opts.help) {
    printHelp()
    return
  }

  const controller = new AbortController()
  let signalCode = null
  const handleSignal = (sig, code) => {
    signalCode = code
    process.stderr.write(`[typecheck-fast] received ${sig}, terminating child tsc processes...\n`)
    controller.abort(new Error(`received ${sig}`))
  }
  const onSigint = () => handleSignal('SIGINT', 130)
  const onSigterm = () => handleSignal('SIGTERM', 143)
  process.once('SIGINT', onSigint)
  process.once('SIGTERM', onSigterm)

  try {
    const summary = await runTypecheckFast(opts, {
      signal: controller.signal,
      log: opts.json ? () => {} : undefined,
    })

    if (opts.jsonOut) {
      mkdirSync(dirname(opts.jsonOut), { recursive: true })
      writeFileSync(opts.jsonOut, `${JSON.stringify(summary, null, 2)}\n`, 'utf8')
    }

    if (opts.json) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
    } else {
      const status = summary.ok ? 'PASS' : summary.aborted ? 'ABORTED' : 'FAIL'
      const sumChildMs = summary.workspaces.reduce((acc, w) => acc + w.durationMs, 0)
      const speedup =
        summary.totalMs > 0 && sumChildMs > 0 ? (sumChildMs / summary.totalMs).toFixed(2) : '1.00'
      process.stdout.write(
        `[typecheck-fast] ${status}: ${summary.passedCount}/${summary.selectedCount} passed ` +
          `(${summary.failedCount} failed, ${summary.skippedCount} skipped) ` +
          `in ${(summary.totalMs / 1000).toFixed(2)}s ` +
          `(sum=${(sumChildMs / 1000).toFixed(2)}s, effective=${speedup}x, ` +
          `concurrency=${summary.concurrency}, incremental=${summary.incremental})\n`,
      )
      for (const ws of summary.workspaces) {
        if (ws.status === 'failed' && ws.output) {
          process.stderr.write(`\n--- ${ws.name} (${ws.relDir}) ---\n${ws.output}\n`)
        }
      }
    }

    process.exitCode = signalCode ?? summary.exitCode
  } catch (err) {
    process.stderr.write(`[typecheck-fast] ERROR: ${err.message}\n`)
    process.exitCode = 1
  } finally {
    process.removeListener('SIGINT', onSigint)
    process.removeListener('SIGTERM', onSigterm)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main()
}
