#!/usr/bin/env node
/**
 * Release preflight & security audit gate for GenOffice fork releases.
 *
 * Verifies:
 *   1. no-sharp Apache-2.0 stub wiring (`package.json` + `tools/stubs/no-sharp/`)
 *   2. `collect-pi-deps.mjs` presence & build script wiring
 *   3. `apps/shell/out/pi-runtime/node_modules` completeness (no real `sharp`)
 *   4. Core fork surfaces (Desktop OS, no `tabbar.css`, AI Butler, Terminal, Browser, `desktop_*` tools)
 *   5. Strictly 21 locales with ZERO `tr`/`hu` across `@genoffice/i18n` and help topics
 *   6. `check-theme-colors.mjs` (when inside a git worktree)
 *   7. `check-english-comments.mjs` (when inside a git worktree)
 *   8. `check-help-langs.mjs` (18 topics x 21 locales structural + content parity)
 *   9. `apps/shell/build/THIRD-PARTY-NOTICES.txt` presence + PDFium terms
 *  10. `check-licenses.mjs` (all production npm deps permissive)
 *  11. `packages/cli/dist/genoffice.cjs` bundle health (no `require('electron')`, valid version banner)
 *  12. Version parity (`apps/shell/package.json` vs CLI bundle `__cliAppVersion`, optional `--expect-version`)
 *  13. Secret scan (zero stray high-confidence credentials/private keys; matches always redacted)
 *  14. `.upstream-sync-base` watermark validity
 *
 * Fails closed on any missing, invalid, or violated gate. Supports deterministic
 * `--json` output and cooperative `AbortSignal` cancellation.
 * Pure Node.js ESM with zero external dependencies.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadSyncWatermark } from './upstream-drift-check.mjs'

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const CLI_VERSION_BANNER_RE = /^const __cliAppVersion = ("(?:[^"\\]|\\.)*");$/m
const ELECTRON_REQUIRE_RE = /\brequire\((["'])electron\1\)/
const PDFIUM_NOTICE_TERMS = ['@embedpdf/pdfium', 'Copyright 2014 PDFium Authors', 'Apache License']
const EXPECTED_LOCALE_COUNT = 21

const SECRET_PATTERNS = [
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub classic token', re: /\bgh[pousr]_[A-Za-z0-9]{36}\b/ },
  { name: 'GitHub fine-grained token', re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: 'OpenAI/Anthropic API key', re: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  {
    name: 'Private key block',
    re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
]

const SECRET_SCAN_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'out',
  'dist',
  'release',
  'target',
  'tests',
  '__tests__',
  'fixtures',
  'e2e',
  'docs',
])

const SECRET_SCAN_EXT_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|json|yml|yaml|toml|sh|ps1|env|ini|cfg|pem|key)$/i
const SECRET_SCAN_TEST_FILE_RE = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/i
const SECRET_FILENAME_RE =
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\.ppk)?|.*\.(?:p12|pfx|jks|keystore))$/i
const SECRET_SCAN_SKIP_FILES = new Set([
  'package-lock.json',
  'THIRD-PARTY-NOTICES.txt',
  'Cargo.lock',
])
const MAX_SECRET_SCAN_BYTES = 2 * 1024 * 1024

function printUsage() {
  console.log(
    [
      'Usage: node tools/release-preflight.mjs [options]',
      '',
      'Options:',
      '  --root <dir>                 Repository root to audit (default: repo root)',
      '  --json                       Emit deterministic JSON report',
      '  --expect-version <x.y.z>     Require shell version and CLI bundle to match this version',
      '  --strict-workspace-versions  Also require packages/cli/package.json version == shell version',
      '  --allow-missing-build        Downgrade missing build outputs (pi-runtime, cli dist, notices) to warn',
      '  -h, --help                   Show this help message',
    ].join('\n'),
  )
}

function parseArgs(argv) {
  const opts = {
    root: resolve(import.meta.dirname, '..'),
    json: false,
    expectVersion: '',
    strictWorkspaceVersions: false,
    allowMissingBuild: false,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      printUsage()
      process.exit(0)
    }
    if (arg === '--json') {
      opts.json = true
      continue
    }
    if (arg === '--strict-workspace-versions') {
      opts.strictWorkspaceVersions = true
      continue
    }
    if (arg === '--allow-missing-build') {
      opts.allowMissingBuild = true
      continue
    }

    const eqIdx = arg.indexOf('=')
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg
    const nextVal = () => {
      if (eqIdx >= 0) return arg.slice(eqIdx + 1)
      if (i + 1 >= argv.length) {
        console.error(`Missing value for ${flag}`)
        process.exit(2)
      }
      i++
      return argv[i]
    }

    if (flag === '--root') {
      opts.root = resolve(nextVal())
    } else if (flag === '--expect-version') {
      opts.expectVersion = nextVal().trim()
      if (!SEMVER_RE.test(opts.expectVersion)) {
        console.error(`Invalid --expect-version value: ${opts.expectVersion}`)
        process.exit(2)
      }
    } else {
      console.error(`Unknown argument: ${arg}`)
      process.exit(2)
    }
  }

  return opts
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function checkAborted(signal) {
  if (signal?.aborted) {
    const reason = signal.reason instanceof Error ? signal.reason.message : 'preflight aborted'
    const err = new Error(reason)
    err.name = 'AbortError'
    throw err
  }
}

function runNodeScript(root, scriptRel, args = [], signal) {
  checkAborted(signal)
  const scriptPath = join(root, scriptRel)
  if (!existsSync(scriptPath)) {
    return { status: 1, output: `missing script: ${scriptRel}` }
  }
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  checkAborted(signal)
  const output = `${res.stdout || ''}${res.stderr || ''}`.trim()
  return { status: res.status ?? 1, output }
}

function hasGitMetadata(root) {
  return existsSync(join(root, '.git'))
}

function walkFilesDeterministic(dir, root, out = [], signal, skipDirs = new Set()) {
  if (!existsSync(dir)) return out
  checkAborted(signal)
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
  for (const entry of entries) {
    checkAborted(signal)
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue
      walkFilesDeterministic(full, root, out, signal, skipDirs)
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

function checkNoSharpStub(root) {
  const rootPkgPath = join(root, 'package.json')
  const stubPkgPath = join(root, 'tools/stubs/no-sharp/package.json')
  const stubIndexPath = join(root, 'tools/stubs/no-sharp/index.js')
  const errors = []

  if (!existsSync(rootPkgPath)) return failResult('no-sharp-stub', 'missing root package.json')
  let rootPkg
  try {
    rootPkg = readJsonFile(rootPkgPath)
  } catch (err) {
    return failResult('no-sharp-stub', `invalid root package.json: ${err.message}`)
  }
  if (rootPkg.dependencies?.sharp !== 'file:./tools/stubs/no-sharp') {
    errors.push(
      `root package.json dependencies.sharp must be "file:./tools/stubs/no-sharp" (got ${JSON.stringify(rootPkg.dependencies?.sharp)})`,
    )
  }
  if (!existsSync(stubPkgPath)) {
    errors.push('missing tools/stubs/no-sharp/package.json')
  } else {
    try {
      const stubPkg = readJsonFile(stubPkgPath)
      if (stubPkg.license !== 'Apache-2.0') {
        errors.push(`no-sharp stub license must be Apache-2.0 (got ${JSON.stringify(stubPkg.license)})`)
      }
      if (stubPkg.name !== 'sharp') {
        errors.push(`no-sharp stub name must be "sharp" (got ${JSON.stringify(stubPkg.name)})`)
      }
    } catch (err) {
      errors.push(`invalid tools/stubs/no-sharp/package.json: ${err.message}`)
    }
  }
  if (!existsSync(stubIndexPath)) {
    errors.push('missing tools/stubs/no-sharp/index.js')
  }

  return errors.length === 0
    ? passResult('no-sharp-stub', 'sharp aliased to Apache-2.0 local stub')
    : failResult('no-sharp-stub', errors.join('; '))
}

function checkCollectPiDeps(root) {
  const scriptPath = join(root, 'apps/shell/scripts/collect-pi-deps.mjs')
  const shellPkgPath = join(root, 'apps/shell/package.json')
  const errors = []
  if (!existsSync(scriptPath)) errors.push('missing apps/shell/scripts/collect-pi-deps.mjs')
  if (!existsSync(shellPkgPath)) {
    errors.push('missing apps/shell/package.json')
  } else {
    try {
      const shellPkg = readJsonFile(shellPkgPath)
      const buildScript = shellPkg.scripts?.build ?? ''
      if (!buildScript.includes('collect-pi-deps.mjs')) {
        errors.push('apps/shell/package.json scripts.build must invoke collect-pi-deps.mjs')
      }
    } catch (err) {
      errors.push(`invalid apps/shell/package.json: ${err.message}`)
    }
  }
  return errors.length === 0
    ? passResult('collect-pi-deps', 'collect-pi-deps.mjs present and wired into shell build')
    : failResult('collect-pi-deps', errors.join('; '))
}

function checkPiRuntime(root, allowMissingBuild) {
  const piRuntimeDir = join(root, 'apps/shell/out/pi-runtime/node_modules')
  if (!existsSync(piRuntimeDir)) {
    return allowMissingBuild
      ? warnResult('pi-runtime', 'missing apps/shell/out/pi-runtime/node_modules (skipped via --allow-missing-build)')
      : failResult('pi-runtime', 'missing apps/shell/out/pi-runtime/node_modules (run shell build first)')
  }
  const required = [
    '@earendil-works/pi-coding-agent',
    '@cortexkit/pi-magic-context',
    '@lydell/node-pty',
  ]
  const missing = required.filter((pkg) => !existsSync(join(piRuntimeDir, pkg, 'package.json')))
  if (missing.length > 0) {
    return failResult('pi-runtime', `incomplete pi-runtime; missing: ${missing.join(', ')}`)
  }
  if (existsSync(join(piRuntimeDir, 'sharp'))) {
    return failResult('pi-runtime', 'unexpected real sharp package found inside out/pi-runtime/node_modules')
  }
  const topCount = readdirSync(piRuntimeDir).length
  return passResult('pi-runtime', `out/pi-runtime/node_modules present (${topCount} top-level entries, no sharp)`)
}

function checkForkSurfaces(root, signal) {
  const requiredPaths = [
    'apps/shell/src/renderer/src/DesktopView.tsx',
    'apps/shell/src/renderer/src/Home.tsx',
    'apps/shell/src/main/desktop-ipc.ts',
    'apps/shell/src/renderer/src/ButlerDeskView.tsx',
    'apps/shell/src/main/butler/butler-persona.ts',
    'apps/shell/src/renderer/src/terminal',
    'apps/browser/package.json',
    'apps/shell/src/main/mcp/tools/desktop-tools.ts',
    'packages/cli/src/mcp/tools.ts',
  ]
  const errors = []
  for (const rel of requiredPaths) {
    if (!existsSync(join(root, rel))) errors.push(`missing ${rel}`)
  }

  // Ensure tabbar.css was never re-introduced under apps/shell/src/renderer/src
  const rendererSrc = join(root, 'apps/shell/src/renderer/src')
  if (existsSync(rendererSrc)) {
    const files = walkFilesDeterministic(rendererSrc, root, [], signal)
    const tabbarHits = files
      .filter((f) => relative(root, f).replace(/\\/g, '/').endsWith('/tabbar.css'))
      .map((f) => relative(root, f).replace(/\\/g, '/'))
    if (tabbarHits.length > 0) {
      errors.push(`forbidden tabbar.css reintroduced: ${tabbarHits.join(', ')}`)
    }
  }

  // Verify desktop_* tool registration survives in CLI MCP tools
  const cliToolsPath = join(root, 'packages/cli/src/mcp/tools.ts')
  if (existsSync(cliToolsPath)) {
    const text = readFileSync(cliToolsPath, 'utf8')
    if (!text.includes('desktop_')) {
      errors.push('packages/cli/src/mcp/tools.ts no longer references desktop_* tools')
    }
  }

  return errors.length === 0
    ? passResult('fork-surfaces', 'Desktop OS, AI Butler, Terminal, Browser, desktop_* tools intact; no tabbar.css')
    : failResult('fork-surfaces', errors.join('; '))
}

function parseLangsArray(source) {
  const decl = source.indexOf('export const LANGS')
  if (decl < 0) return null
  const open = source.indexOf('[', source.indexOf('=', decl))
  const end = source.indexOf(']', open)
  if (open < 0 || end < 0) return null
  return [...source.slice(open, end).matchAll(/'([a-zA-Z-]+)'/g)].map((m) => m[1])
}

function checkLocales(root) {
  const i18nPath = join(root, 'packages/i18n/src/index.ts')
  const topicsDir = join(root, 'apps/shell/src/renderer/src/i18n/help/topics')
  const errors = []

  if (!existsSync(i18nPath)) {
    return failResult('locales-21-no-tr-hu', 'missing packages/i18n/src/index.ts')
  }
  const langs = parseLangsArray(readFileSync(i18nPath, 'utf8'))
  if (!langs) {
    return failResult('locales-21-no-tr-hu', 'could not parse LANGS in packages/i18n/src/index.ts')
  }
  if (langs.length !== EXPECTED_LOCALE_COUNT) {
    errors.push(`expected ${EXPECTED_LOCALE_COUNT} locales, found ${langs.length}`)
  }
  const forbidden = langs.filter((l) => l === 'tr' || l === 'hu' || l.startsWith('tr-') || l.startsWith('hu-'))
  if (forbidden.length > 0) {
    errors.push(`forbidden locale(s) in LANGS: ${forbidden.join(', ')}`)
  }
  if (existsSync(topicsDir)) {
    const badFiles = readdirSync(topicsDir)
      .filter((f) => /\.(?:tr|hu)\.md$/i.test(f))
      .sort()
    if (badFiles.length > 0) {
      errors.push(`forbidden tr/hu help files: ${badFiles.join(', ')}`)
    }
  }

  return errors.length === 0
    ? passResult('locales-21-no-tr-hu', `${langs.length} locales, zero tr/hu`)
    : failResult('locales-21-no-tr-hu', errors.join('; '))
}

function checkThirdPartyNotices(root, allowMissingBuild) {
  const noticePath = join(root, 'apps/shell/build/THIRD-PARTY-NOTICES.txt')
  if (!existsSync(noticePath)) {
    return allowMissingBuild
      ? warnResult('third-party-notices', 'missing apps/shell/build/THIRD-PARTY-NOTICES.txt (skipped via --allow-missing-build)')
      : failResult('third-party-notices', 'missing apps/shell/build/THIRD-PARTY-NOTICES.txt (run npm run notices)')
  }
  const text = readFileSync(noticePath, 'utf8')
  if (text.trim().length < 100) {
    return failResult('third-party-notices', 'THIRD-PARTY-NOTICES.txt is unexpectedly empty or truncated')
  }
  const missingTerms = PDFIUM_NOTICE_TERMS.filter((term) => !text.includes(term))
  if (missingTerms.length > 0) {
    return failResult('third-party-notices', `missing required notice terms: ${missingTerms.join(', ')}`)
  }
  return passResult('third-party-notices', `valid (${Math.round(text.length / 1024)} KB, PDFium terms present)`)
}

function checkCliBundleAndVersionParity(root, { allowMissingBuild, expectVersion, strictWorkspaceVersions }) {
  const shellPkgPath = join(root, 'apps/shell/package.json')
  const cliPkgPath = join(root, 'packages/cli/package.json')
  const rootPkgPath = join(root, 'package.json')
  const cliBundlePath = join(root, 'packages/cli/dist/genoffice.cjs')
  const versionErrors = []

  let shellVersion = ''
  let cliPkgVersion = ''
  let rootVersion = ''

  try {
    shellVersion = readJsonFile(shellPkgPath).version ?? ''
    if (!SEMVER_RE.test(shellVersion)) versionErrors.push(`invalid shell version: ${JSON.stringify(shellVersion)}`)
  } catch (err) {
    versionErrors.push(`cannot read apps/shell/package.json: ${err.message}`)
  }

  try {
    cliPkgVersion = readJsonFile(cliPkgPath).version ?? ''
    if (!SEMVER_RE.test(cliPkgVersion)) versionErrors.push(`invalid cli package version: ${JSON.stringify(cliPkgVersion)}`)
  } catch (err) {
    versionErrors.push(`cannot read packages/cli/package.json: ${err.message}`)
  }

  try {
    rootVersion = readJsonFile(rootPkgPath).version ?? ''
    if (!SEMVER_RE.test(rootVersion)) versionErrors.push(`invalid root version: ${JSON.stringify(rootVersion)}`)
  } catch (err) {
    versionErrors.push(`cannot read root package.json: ${err.message}`)
  }

  if (expectVersion && shellVersion && shellVersion !== expectVersion) {
    versionErrors.push(`shell version ${shellVersion} != expected ${expectVersion}`)
  }
  if (strictWorkspaceVersions && shellVersion && cliPkgVersion && cliPkgVersion !== shellVersion) {
    versionErrors.push(`packages/cli/package.json (${cliPkgVersion}) != apps/shell/package.json (${shellVersion})`)
  }

  let bundleResult
  let bakedVersion = null
  if (!existsSync(cliBundlePath)) {
    bundleResult = allowMissingBuild
      ? warnResult('cli-bundle', 'missing packages/cli/dist/genoffice.cjs (skipped via --allow-missing-build)')
      : failResult('cli-bundle', 'missing packages/cli/dist/genoffice.cjs (run npm run build -w @genoffice/cli)')
  } else {
    const content = readFileSync(cliBundlePath, 'utf8')
    const bundleErrors = []
    if (content.length < 1024) bundleErrors.push('CLI bundle is unexpectedly small')
    if (ELECTRON_REQUIRE_RE.test(content)) {
      bundleErrors.push('CLI bundle contains forbidden require("electron")')
    }
    const bannerMatch = CLI_VERSION_BANNER_RE.exec(content)
    if (!bannerMatch) {
      bundleErrors.push('CLI bundle missing __cliAppVersion banner')
    } else {
      try {
        bakedVersion = JSON.parse(bannerMatch[1])
      } catch {
        bundleErrors.push('CLI bundle __cliAppVersion banner is invalid JSON')
      }
    }
    bundleResult =
      bundleErrors.length === 0
        ? passResult('cli-bundle', `genoffice.cjs valid (${Math.round(content.length / 1024)} KB, baked v${bakedVersion}, no electron require)`)
        : failResult('cli-bundle', bundleErrors.join('; '))
  }

  if (bakedVersion !== null) {
    const expected = expectVersion || shellVersion
    if (expected && bakedVersion !== expected) {
      versionErrors.push(
        `CLI bundle baked version (${bakedVersion}) != target app version (${expected}) — rebuild with GENOFFICE_APP_VERSION=${expected}`,
      )
    }
  }

  const versionDetail =
    versionErrors.length > 0
      ? versionErrors.join('; ')
      : `shell=${shellVersion}, cliPkg=${cliPkgVersion}${bakedVersion ? `, cliBundle=${bakedVersion}` : ''}${cliPkgVersion !== shellVersion ? ' (override via GENOFFICE_APP_VERSION at pack time)' : ''}`

  const versionResult =
    versionErrors.length === 0
      ? passResult('version-parity', versionDetail)
      : failResult('version-parity', versionDetail)

  return [bundleResult, versionResult]
}

function checkSecrets(root, signal) {
  const findings = []
  const files = walkFilesDeterministic(root, root, [], signal, SECRET_SCAN_SKIP_DIRS)

  for (const full of files) {
    checkAborted(signal)
    const rel = relative(root, full).replace(/\\/g, '/')
    const base = rel.split('/').pop() ?? rel
    if (SECRET_SCAN_SKIP_FILES.has(base)) continue
    if (SECRET_FILENAME_RE.test(base)) {
      findings.push(`${rel} (sensitive credential filename: [REDACTED])`)
      continue
    }
    if (SECRET_SCAN_TEST_FILE_RE.test(base)) continue
    if (!SECRET_SCAN_EXT_RE.test(base) && !base.startsWith('.env')) continue
    let size = 0
    try {
      size = statSync(full).size
    } catch {
      continue
    }
    if (size === 0 || size > MAX_SECRET_SCAN_BYTES) continue
    let content = ''
    try {
      content = readFileSync(full, 'utf8')
    } catch {
      continue
    }
    const lines = content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.re.test(line)) {
          // Never emit the matched secret text itself
          findings.push(`${rel}:${i + 1} (${pattern.name}: [REDACTED])`)
        }
      }
    }
  }

  return findings.length === 0
    ? passResult('secret-scan', 'zero stray secrets detected')
    : failResult('secret-scan', `found ${findings.length} potential secret(s): ${findings.slice(0, 10).join(', ')}`)
}

function checkWatermark(root) {
  const wmPath = join(root, '.upstream-sync-base')
  try {
    const wm = loadSyncWatermark(wmPath)
    return passResult(
      'upstream-watermark',
      `${wm.upstreamCommit.slice(0, 8)} (${wm.syncDate}${wm.wave ? `, ${wm.wave}` : ''}, ${wm.syncedPackages.length} protected packages)`,
    )
  } catch (err) {
    return failResult('upstream-watermark', err.message)
  }
}

function checkScriptGate(root, name, scriptRel, args, signal, { requireGit = false } = {}) {
  if (requireGit && !hasGitMetadata(root)) {
    return failResult(name, `not a git worktree (cannot run ${scriptRel})`)
  }
  const res = runNodeScript(root, scriptRel, args, signal)
  if (res.status === 0) {
    const summary = res.output.split(/\r?\n/).filter(Boolean).pop() || 'OK'
    return passResult(name, summary)
  }
  const firstLines = res.output.split(/\r?\n/).filter(Boolean).slice(0, 5).join(' | ')
  return failResult(name, `${scriptRel} exited ${res.status}${firstLines ? `: ${firstLines}` : ''}`)
}

function passResult(name, detail) {
  return { name, status: 'pass', detail }
}
function warnResult(name, detail) {
  return { name, status: 'warn', detail }
}
function failResult(name, detail) {
  return { name, status: 'fail', detail }
}

export function runPreflight(options = {}) {
  const root = resolve(options.root ?? resolve(import.meta.dirname, '..'))
  const signal = options.signal
  const allowMissingBuild = Boolean(options.allowMissingBuild)
  const expectVersion = options.expectVersion ?? ''
  const strictWorkspaceVersions = Boolean(options.strictWorkspaceVersions)

  checkAborted(signal)
  const checks = []
  checks.push(checkNoSharpStub(root))
  checkAborted(signal)
  checks.push(checkCollectPiDeps(root))
  checkAborted(signal)
  checks.push(checkPiRuntime(root, allowMissingBuild))
  checkAborted(signal)
  checks.push(checkForkSurfaces(root, signal))
  checkAborted(signal)
  checks.push(checkLocales(root))
  checkAborted(signal)
  checks.push(
    checkScriptGate(root, 'theme-colors', 'tools/check-theme-colors.mjs', [], signal, {
      requireGit: true,
    }),
  )
  checkAborted(signal)
  checks.push(
    checkScriptGate(root, 'english-comments', 'tools/check-english-comments.mjs', [], signal, {
      requireGit: true,
    }),
  )
  checkAborted(signal)
  checks.push(checkScriptGate(root, 'help-langs', 'tools/check-help-langs.mjs', [], signal))
  checkAborted(signal)
  checks.push(checkThirdPartyNotices(root, allowMissingBuild))
  checkAborted(signal)
  checks.push(checkScriptGate(root, 'licenses', 'tools/check-licenses.mjs', [], signal))
  checkAborted(signal)
  checks.push(
    ...checkCliBundleAndVersionParity(root, {
      allowMissingBuild,
      expectVersion,
      strictWorkspaceVersions,
    }),
  )
  checkAborted(signal)
  checks.push(checkSecrets(root, signal))
  checkAborted(signal)
  checks.push(checkWatermark(root))

  const passed = checks.filter((c) => c.status === 'pass').length
  const warned = checks.filter((c) => c.status === 'warn').length
  const failed = checks.filter((c) => c.status === 'fail').length

  return {
    ok: failed === 0,
    summary: { total: checks.length, passed, warned, failed },
    checks,
  }
}

function formatTextReport(report) {
  const lines = ['GenOffice Release Preflight Report', '']
  for (const c of report.checks) {
    const tag = c.status === 'pass' ? 'PASS' : c.status === 'warn' ? 'WARN' : 'FAIL'
    lines.push(`  [${tag}] ${c.name}: ${c.detail}`)
  }
  lines.push(
    '',
    `Summary: ${report.summary.passed} passed, ${report.summary.warned} warned, ${report.summary.failed} failed (${report.summary.total} checks) — ${report.ok ? 'READY' : 'BLOCKED'}`,
  )
  return lines.join('\n')
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const controller = new AbortController()
  const onSignal = (sig) => {
    controller.abort(new Error(`interrupted by ${sig}`))
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  try {
    const report = runPreflight({
      root: opts.root,
      signal: controller.signal,
      expectVersion: opts.expectVersion,
      strictWorkspaceVersions: opts.strictWorkspaceVersions,
      allowMissingBuild: opts.allowMissingBuild,
    })
    console.log(opts.json ? JSON.stringify(report, null, 2) : formatTextReport(report))
    process.exit(report.ok ? 0 : 1)
  } catch (err) {
    if (err?.name === 'AbortError') {
      const msg = { ok: false, aborted: true, error: err.message }
      if (opts.json) console.log(JSON.stringify(msg, null, 2))
      else console.error(`[ABORT] ${err.message}`)
      process.exit(130)
    }
    console.error(`[ERROR] ${err?.message ?? String(err)}`)
    process.exit(2)
  } finally {
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])

if (isDirectRun) {
  main()
}
