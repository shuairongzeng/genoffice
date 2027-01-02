#!/usr/bin/env node
/**
 * Bundle size & chunk budget checker across apps/<app>/out (pure Node ESM, zero external deps).
 *
 * Produces strictly deterministic, byte-identical JSON output (sorted keys/arrays,
 * zero timestamps or elapsed-time fields) and deterministic diffs against a baseline.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_BUDGETS = {
  mainEntryMaxBytes: 120 * 1024,
  mainTotalMaxBytes: 24 * 1024 * 1024,
  preloadTotalMaxBytes: 2 * 1024 * 1024,
  rendererInitialJsMaxBytes: 2.5 * 1024 * 1024,
  rendererLargestChunkMaxBytes: 4 * 1024 * 1024,
  rendererTotalJsMaxBytes: 12 * 1024 * 1024,
  rendererTotalCssMaxBytes: 2 * 1024 * 1024,
  warnDeltaPct: 5,
}

export function parseArgs(argv) {
  const opts = {
    root: DEFAULT_ROOT,
    appsDir: null,
    baseline: null,
    updateBaseline: null,
    config: null,
    json: false,
    allowMissing: false,
    apps: [],
    help: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--root' || arg.startsWith('--root=')) {
      const raw = arg.includes('=') ? arg.slice('--root='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --root')
      opts.root = resolve(raw)
    } else if (arg === '--apps-dir' || arg.startsWith('--apps-dir=')) {
      const raw = arg.includes('=') ? arg.slice('--apps-dir='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --apps-dir')
      opts.appsDir = resolve(raw)
    } else if (arg === '--baseline' || arg.startsWith('--baseline=')) {
      const raw = arg.includes('=') ? arg.slice('--baseline='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --baseline')
      opts.baseline = resolve(raw)
    } else if (arg === '--update-baseline' || arg.startsWith('--update-baseline=')) {
      const raw = arg.includes('=') ? arg.slice('--update-baseline='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --update-baseline')
      opts.updateBaseline = resolve(raw)
    } else if (arg === '--config' || arg.startsWith('--config=')) {
      const raw = arg.includes('=') ? arg.slice('--config='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --config')
      opts.config = resolve(raw)
    } else if (arg === '--app' || arg.startsWith('--app=')) {
      const raw = arg.includes('=') ? arg.slice('--app='.length) : argv[++i]
      if (!raw) throw new Error('Missing value for --app')
      opts.apps.push(raw)
    } else if (arg === '--json') {
      opts.json = true
    } else if (arg === '--allow-missing') {
      opts.allowMissing = true
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return opts
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      // Skip externalized runtime node_modules trees (audited separately).
      if (entry.name === 'pi-runtime' || entry.name === 'node_modules') continue
      walkFiles(full, out)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

function normalizeAssetRef(raw) {
  return raw.replace(/^\.\//, '').replace(/^\//, '').replace(/\\/g, '/')
}

/**
 * Parse initial script and modulepreload JS assets referenced from index.html.
 */
function parseInitialJsRefs(rendererDir) {
  const indexHtml = join(rendererDir, 'index.html')
  if (!existsSync(indexHtml)) return []
  const html = readFileSync(indexHtml, 'utf8')
  const refs = new Set()
  const scriptRe = /<script\b[^>]*\bsrc=["']([^"']+\.(?:js|mjs|cjs))["']/gi
  for (const match of html.matchAll(scriptRe)) {
    refs.add(normalizeAssetRef(match[1]))
  }
  const preloadRe = /<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+\.(?:js|mjs|cjs))["']/gi
  for (const match of html.matchAll(preloadRe)) {
    refs.add(normalizeAssetRef(match[1]))
  }
  return [...refs].sort()
}

function stripHash(fileName) {
  return fileName.replace(/-[A-Za-z0-9_-]{8,}(\.(?:js|mjs|cjs|css))$/, '$1')
}

function measureApp(appsDir, appName) {
  const outDir = join(appsDir, appName, 'out')
  if (!existsSync(outDir)) {
    return { app: appName, status: 'missing', outDir: `apps/${appName}/out`, metrics: null }
  }

  const mainDir = join(outDir, 'main')
  const preloadDir = join(outDir, 'preload')
  const rendererDir = join(outDir, 'renderer')

  const mainFiles = walkFiles(mainDir)
    .filter((f) => /\.(js|cjs|mjs)$/.test(f))
    .map((f) => ({ path: relative(outDir, f).replace(/\\/g, '/'), bytes: statSync(f).size }))
    .sort((a, b) => a.path.localeCompare(b.path))
  const mainEntry =
    mainFiles.find((f) => f.path === 'main/index.js') ??
    mainFiles.find((f) => f.path === 'main/index.cjs') ??
    mainFiles.find((f) => f.path === 'main/index.mjs') ??
    null
  const mainTotalBytes = mainFiles.reduce((acc, f) => acc + f.bytes, 0)

  const preloadFiles = walkFiles(preloadDir)
    .filter((f) => /\.(js|cjs|mjs)$/.test(f))
    .map((f) => ({ path: relative(outDir, f).replace(/\\/g, '/'), bytes: statSync(f).size }))
    .sort((a, b) => a.path.localeCompare(b.path))
  const preloadTotalBytes = preloadFiles.reduce((acc, f) => acc + f.bytes, 0)

  const rendererFilesAll = walkFiles(rendererDir)
  const rendererJsFiles = rendererFilesAll
    .filter((f) => /\.(js|cjs|mjs)$/.test(f))
    .map((f) => ({ path: relative(rendererDir, f).replace(/\\/g, '/'), bytes: statSync(f).size }))
    .sort((a, b) => a.path.localeCompare(b.path))
  const rendererCssFiles = rendererFilesAll
    .filter((f) => /\.css$/.test(f))
    .map((f) => ({ path: relative(rendererDir, f).replace(/\\/g, '/'), bytes: statSync(f).size }))
    .sort((a, b) => a.path.localeCompare(b.path))

  const initialRefs = parseInitialJsRefs(rendererDir)
  const initialRefSet = new Set(initialRefs)
  const initialJsFiles = rendererJsFiles.filter((f) => initialRefSet.has(f.path))
  const rendererInitialJsBytes = initialJsFiles.reduce((acc, f) => acc + f.bytes, 0)
  const rendererTotalJsBytes = rendererJsFiles.reduce((acc, f) => acc + f.bytes, 0)
  const rendererTotalCssBytes = rendererCssFiles.reduce((acc, f) => acc + f.bytes, 0)

  let rendererLargestChunk = null
  for (const f of rendererJsFiles) {
    if (
      !rendererLargestChunk ||
      f.bytes > rendererLargestChunk.bytes ||
      (f.bytes === rendererLargestChunk.bytes && f.path.localeCompare(rendererLargestChunk.path) < 0)
    ) {
      rendererLargestChunk = { file: stripHash(f.path), rawFile: f.path, bytes: f.bytes }
    }
  }

  return {
    app: appName,
    status: 'ok',
    outDir: `apps/${appName}/out`,
    metrics: {
      mainEntryBytes: mainEntry ? mainEntry.bytes : 0,
      mainTotalBytes,
      preloadTotalBytes,
      rendererInitialJsBytes,
      rendererInitialJsFiles: initialJsFiles.map((f) => ({
        file: stripHash(f.path),
        bytes: f.bytes,
      })),
      rendererLargestChunkBytes: rendererLargestChunk ? rendererLargestChunk.bytes : 0,
      rendererLargestChunkFile: rendererLargestChunk ? rendererLargestChunk.file : null,
      rendererTotalJsBytes,
      rendererTotalCssBytes,
      rendererChunkCount: rendererJsFiles.length,
    },
  }
}

function loadJsonIfPresent(filePath) {
  if (!filePath || !existsSync(filePath)) return null
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

function resolveBudgetForApp(config, appName) {
  const defaults = { ...DEFAULT_BUDGETS, ...(config?.defaults ?? {}) }
  const override = config?.apps?.[appName]?.budgets ?? config?.overrides?.[appName] ?? {}
  return { ...defaults, ...override }
}

/**
 * Deterministic canonical JSON stringifier (sorted object keys).
 */
export function canonicalStringify(value) {
  const normalize = (v) => {
    if (Array.isArray(v)) return v.map(normalize)
    if (v && typeof v === 'object') {
      const sorted = {}
      for (const k of Object.keys(v).sort()) {
        sorted[k] = normalize(v[k])
      }
      return sorted
    }
    return v
  }
  return `${JSON.stringify(normalize(value), null, 2)}\n`
}

const BUDGET_METRICS = [
  ['mainEntryBytes', 'mainEntryMaxBytes'],
  ['mainTotalBytes', 'mainTotalMaxBytes'],
  ['preloadTotalBytes', 'preloadTotalMaxBytes'],
  ['rendererInitialJsBytes', 'rendererInitialJsMaxBytes'],
  ['rendererLargestChunkBytes', 'rendererLargestChunkMaxBytes'],
  ['rendererTotalJsBytes', 'rendererTotalJsMaxBytes'],
  ['rendererTotalCssBytes', 'rendererTotalCssMaxBytes'],
]

export function checkBundleBudgets(rawOpts = {}) {
  const root = rawOpts.root ?? DEFAULT_ROOT
  const appsDir = rawOpts.appsDir ?? join(root, 'apps')
  if (!existsSync(appsDir)) {
    throw new Error(`Apps directory not found: ${appsDir}`)
  }

  const configPath = rawOpts.config ?? null
  const config = loadJsonIfPresent(configPath)
  if (configPath && !config) {
    throw new Error(`Budget config file not found: ${configPath}`)
  }

  const baselinePath = rawOpts.baseline ?? null
  const baseline = loadJsonIfPresent(baselinePath)
  if (baselinePath && !baseline) {
    throw new Error(`Baseline file not found: ${baselinePath}`)
  }

  const discoveredApps = readdirSync(appsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const targetApps =
    rawOpts.apps && rawOpts.apps.length > 0
      ? [...new Set(rawOpts.apps)].sort()
      : discoveredApps

  const baselineByApp = new Map()
  for (const entry of baseline?.apps ?? []) {
    if (entry?.app) baselineByApp.set(entry.app, entry)
  }

  const appReports = []
  const violations = []
  let missingCount = 0

  for (const appName of targetApps) {
    const measured = measureApp(appsDir, appName)
    if (measured.status === 'missing') {
      missingCount++
      appReports.push({
        app: appName,
        budgetStatus: rawOpts.allowMissing ? 'missing-allowed' : 'missing',
        diff: null,
        metrics: null,
        outDir: measured.outDir,
        violations: rawOpts.allowMissing ? [] : [`missing build output: ${measured.outDir}`],
      })
      if (!rawOpts.allowMissing) {
        violations.push({
          app: appName,
          metric: 'outDir',
          actualBytes: 0,
          limitBytes: 0,
          reason: `missing build output: ${measured.outDir}`,
        })
      }
      continue
    }

    const budgets = resolveBudgetForApp(config, appName)
    const appViolations = []
    for (const [metricKey, limitKey] of BUDGET_METRICS) {
      const limit = budgets[limitKey]
      const actual = measured.metrics[metricKey]
      if (typeof limit === 'number' && Number.isFinite(limit) && actual > limit) {
        const reason = `${metricKey} ${actual}B exceeds budget ${limit}B (+${actual - limit}B)`
        appViolations.push(reason)
        violations.push({
          app: appName,
          metric: metricKey,
          actualBytes: actual,
          limitBytes: limit,
          reason,
        })
      }
    }

    const baseEntry = baselineByApp.get(appName)?.metrics ?? null
    let diff = null
    if (baseEntry) {
      diff = {}
      for (const [metricKey] of BUDGET_METRICS) {
        const baseVal = typeof baseEntry[metricKey] === 'number' ? baseEntry[metricKey] : null
        const curVal = measured.metrics[metricKey]
        if (baseVal === null) {
          diff[metricKey] = { baselineBytes: null, currentBytes: curVal, deltaBytes: null, deltaPct: null }
        } else {
          const deltaBytes = curVal - baseVal
          const deltaPct =
            baseVal === 0
              ? curVal === 0
                ? 0
                : 100
              : Math.round((deltaBytes / baseVal) * 10000) / 100
          diff[metricKey] = { baselineBytes: baseVal, currentBytes: curVal, deltaBytes, deltaPct }
        }
      }
    }

    appReports.push({
      app: appName,
      budgetStatus: appViolations.length > 0 ? 'over-budget' : 'ok',
      diff,
      metrics: measured.metrics,
      outDir: measured.outDir,
      violations: appViolations,
    })
  }

  const ok = violations.length === 0
  return {
    apps: appReports,
    missingCount,
    ok,
    schemaVersion: 1,
    totalApps: targetApps.length,
    violationCount: violations.length,
    violations,
  }
}

function formatKB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`
}

function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    process.stderr.write(`[bundle-budget-check] ${err.message}\n`)
    process.exit(2)
  }

  if (opts.help) {
    process.stdout.write(
      [
        'Usage: node tools/bundle-budget-check.mjs [options]',
        '',
        'Options:',
        '  --root <dir>              Repo root (default: parent of tools/)',
        '  --apps-dir <dir>          Apps directory (default: <root>/apps)',
        '  --app <name>              Check only named app (repeatable)',
        '  --config <file>           Budget config JSON file',
        '  --baseline <file>         Baseline JSON file for deterministic diff',
        '  --update-baseline <file>  Write measured baseline JSON file',
        '  --allow-missing           Do not fail on missing apps/<app>/out directories',
        '  --json                    Emit deterministic canonical JSON to stdout',
        '  -h, --help                Show help',
        '',
      ].join('\n'),
    )
    return
  }

  try {
    const report = checkBundleBudgets(opts)
    if (opts.updateBaseline) {
      const baselinePayload = {
        apps: report.apps
          .filter((a) => a.metrics !== null)
          .map((a) => ({ app: a.app, metrics: a.metrics })),
        schemaVersion: 1,
      }
      mkdirSync(dirname(opts.updateBaseline), { recursive: true })
      writeFileSync(opts.updateBaseline, canonicalStringify(baselinePayload), 'utf8')
    }

    if (opts.json) {
      process.stdout.write(canonicalStringify(report))
    } else {
      for (const app of report.apps) {
        if (!app.metrics) {
          process.stdout.write(`[bundle-budget] ${app.app}: ${app.budgetStatus} (${app.outDir})\n`)
          continue
        }
        const m = app.metrics
        const initDelta = app.diff?.rendererInitialJsBytes?.deltaBytes
        const deltaText =
          typeof initDelta === 'number'
            ? ` (${initDelta >= 0 ? '+' : ''}${formatKB(initDelta)} vs base)`
            : ''
        process.stdout.write(
          `[bundle-budget] ${app.app}: ${app.budgetStatus.toUpperCase()} | ` +
            `main=${formatKB(m.mainEntryBytes)} (tot ${formatKB(m.mainTotalBytes)}) | ` +
            `initJS=${formatKB(m.rendererInitialJsBytes)}${deltaText} | ` +
            `maxChunk=${formatKB(m.rendererLargestChunkBytes)} | ` +
            `totJS=${formatKB(m.rendererTotalJsBytes)} | ` +
            `totCSS=${formatKB(m.rendererTotalCssBytes)} | ` +
            `chunks=${m.rendererChunkCount}\n`,
        )
      }
      if (!report.ok) {
        for (const v of report.violations) {
          process.stderr.write(`[bundle-budget] VIOLATION ${v.app}: ${v.reason}\n`)
        }
      }
    }

    process.exitCode = report.ok ? 0 : 1
  } catch (err) {
    process.stderr.write(`[bundle-budget-check] ERROR: ${err.message}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
