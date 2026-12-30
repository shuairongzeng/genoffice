import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { runPreflight } from './release-preflight.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const SCRIPT = resolve(import.meta.dirname, 'release-preflight.mjs')

const tempDirs = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeRel(root, rel, content) {
  const full = join(root, rel)
  mkdirSync(resolve(full, '..'), { recursive: true })
  writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
}

function makePassingFixture() {
  const dir = makeTempDir('preflight-ok-')
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Preflight Test'], { cwd: dir, stdio: 'ignore' })

  writeRel(dir, 'package.json', {
    name: 'genoffice',
    version: '0.1.0',
    dependencies: { sharp: 'file:./tools/stubs/no-sharp' },
  })
  writeRel(dir, 'package-lock.json', {
    lockfileVersion: 3,
    packages: {
      '': { name: 'genoffice', version: '0.1.0' },
      'node_modules/good-dep': { version: '1.0.0', license: 'MIT' },
    },
  })
  writeRel(dir, 'tools/stubs/no-sharp/package.json', {
    name: 'sharp',
    version: '0.35.99',
    license: 'Apache-2.0',
  })
  writeRel(dir, 'tools/stubs/no-sharp/index.js', 'export default function sharpStub() {}\n')

  writeRel(dir, 'apps/shell/package.json', {
    name: '@genoffice/shell',
    version: '0.13.0',
    scripts: { build: 'electron-vite build && node scripts/collect-pi-deps.mjs' },
  })
  writeRel(dir, 'apps/shell/scripts/collect-pi-deps.mjs', '// stub\n')
  writeRel(dir, 'apps/shell/out/pi-runtime/node_modules/@earendil-works/pi-coding-agent/package.json', { name: '@earendil-works/pi-coding-agent' })
  writeRel(dir, 'apps/shell/out/pi-runtime/node_modules/@cortexkit/pi-magic-context/package.json', { name: '@cortexkit/pi-magic-context' })
  writeRel(dir, 'apps/shell/out/pi-runtime/node_modules/@lydell/node-pty/package.json', { name: '@lydell/node-pty' })

  // Core fork surfaces
  for (const rel of [
    'apps/shell/src/renderer/src/DesktopView.tsx',
    'apps/shell/src/renderer/src/Home.tsx',
    'apps/shell/src/main/desktop-ipc.ts',
    'apps/shell/src/renderer/src/ButlerDeskView.tsx',
    'apps/shell/src/main/butler/butler-persona.ts',
    'apps/shell/src/renderer/src/terminal/index.ts',
    'apps/browser/package.json',
    'apps/shell/src/main/mcp/tools/desktop-tools.ts',
  ]) {
    writeRel(dir, rel, '// present\n')
  }
  writeRel(dir, 'packages/cli/src/mcp/tools.ts', "export const tool = 'desktop_list'\n")
  writeRel(dir, 'packages/cli/package.json', { name: '@genoffice/cli', version: '0.10.0' })
  writeRel(
    dir,
    'packages/cli/dist/genoffice.cjs',
    `const __cliAppVersion = "0.13.0";\n${'// padding\n'.repeat(120)}`,
  )

  const langs = [
    'zh', 'en', 'ja', 'ko', 'fr', 'de', 'es', 'th', 'id', 'ru', 'ar',
    'pt', 'it', 'pl', 'cs', 'nl', 'ms', 'he', 'hi', 'zh-TW', 'vi',
  ]
  writeRel(
    dir,
    'packages/i18n/src/index.ts',
    `export const LANGS: readonly string[] = [\n${langs.map((l) => `  '${l}',`).join('\n')}\n]\n`,
  )
  mkdirSync(join(dir, 'apps/shell/src/renderer/src/i18n/help/topics'), { recursive: true })

  writeRel(
    dir,
    'apps/shell/build/THIRD-PARTY-NOTICES.txt',
    'GenOffice notices\n@embedpdf/pdfium\nCopyright 2014 PDFium Authors\nApache License 2.0\n'.repeat(4),
  )

  writeRel(dir, '.upstream-sync-base', {
    schemaVersion: 1,
    upstreamCommit: 'a'.repeat(40),
    upstreamRef: 'upstream/main',
    syncDate: '2026-12-29',
    wave: 'wave4',
    syncedPackages: ['docx-engine'],
  })

  // Copy real check scripts into fixture so script gates exercise real code
  for (const script of [
    'check-theme-colors.mjs',
    'check-english-comments.mjs',
    'check-licenses.mjs',
  ]) {
    cpSync(join(REPO_ROOT, 'tools', script), join(dir, 'tools', script))
  }
  writeRel(dir, 'tools/check-help-langs.mjs', "console.log('all 21 languages ok')\n")

  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'fixture'], { cwd: dir, stdio: 'ignore' })
  return dir
}

function checkByName(report, name) {
  return report.checks.find((c) => c.name === name)
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('release-preflight', () => {
  it('passes cleanly on a complete valid fixture and produces byte-identical JSON across 2 runs', () => {
    const dir = makePassingFixture()
    const run1 = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--json'], {
      encoding: 'utf8',
    })
    const run2 = spawnSync(process.execPath, [SCRIPT, '--root', dir, '--json'], {
      encoding: 'utf8',
    })
    assert.equal(run1.status, 0, run1.stdout + run1.stderr)
    assert.equal(run2.status, 0, run2.stdout + run2.stderr)
    assert.equal(run1.stdout, run2.stdout)
    const parsed = JSON.parse(run1.stdout)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.summary.failed, 0)
  })

  it('fails closed on every injected failure condition', () => {
    const cases = [
      {
        name: 'no-sharp stub license tampered',
        mutate: (d) =>
          writeRel(d, 'tools/stubs/no-sharp/package.json', {
            name: 'sharp',
            version: '0.35.99',
            license: 'GPL-3.0',
          }),
        expectedCheck: 'no-sharp-stub',
      },
      {
        name: 'real sharp leaked into pi-runtime',
        mutate: (d) =>
          writeRel(d, 'apps/shell/out/pi-runtime/node_modules/sharp/package.json', {
            name: 'sharp',
          }),
        expectedCheck: 'pi-runtime',
      },
      {
        name: 'tabbar.css reintroduced',
        mutate: (d) => writeRel(d, 'apps/shell/src/renderer/src/tabbar.css', '.tabbar {}\n'),
        expectedCheck: 'fork-surfaces',
      },
      {
        name: 'forbidden tr locale added',
        mutate: (d) =>
          writeRel(
            d,
            'apps/shell/src/renderer/src/i18n/help/topics/home-screen.tr.md',
            '# Turkish\n',
          ),
        expectedCheck: 'locales-21-no-tr-hu',
      },
      {
        name: 'copyleft GPL dependency in lockfile',
        mutate: (d) =>
          writeRel(d, 'package-lock.json', {
            lockfileVersion: 3,
            packages: {
              '': { name: 'genoffice', version: '0.1.0' },
              'node_modules/bad-dep': { version: '1.0.0', license: 'GPL-3.0' },
            },
          }),
        expectedCheck: 'licenses',
      },
      {
        name: 'missing PDFium notice term',
        mutate: (d) =>
          writeRel(d, 'apps/shell/build/THIRD-PARTY-NOTICES.txt', 'missing pdfium notice\n'.repeat(20)),
        expectedCheck: 'third-party-notices',
      },
      {
        name: 'CLI bundle requires electron',
        mutate: (d) =>
          writeRel(
            d,
            'packages/cli/dist/genoffice.cjs',
            `const __cliAppVersion = "0.13.0";\nrequire("electron");\n${'// pad\n'.repeat(120)}`,
          ),
        expectedCheck: 'cli-bundle',
      },
      {
        name: 'CLI bundle version mismatch vs shell',
        mutate: (d) =>
          writeRel(
            d,
            'packages/cli/dist/genoffice.cjs',
            `const __cliAppVersion = "0.9.9";\n${'// pad\n'.repeat(120)}`,
          ),
        expectedCheck: 'version-parity',
      },
      {
        name: 'stray API secret committed (redacted in output)',
        mutate: (d) => {
          // Construct fake key dynamically so this test file never triggers the scanner
          const fakeKey = ['AKIA', 'IOSFODNN7EXAMPLE'].join('')
          writeRel(d, 'apps/shell/src/main/leak.ts', `export const k = '${fakeKey}'\n`)
        },
        expectedCheck: 'secret-scan',
        verifyRedacted: ['AKIA', 'IOSFODNN7EXAMPLE'].join(''),
      },
      {
        name: 'stray .env with OpenAI-style key (redacted in output)',
        mutate: (d) => {
          const fakeSk = ['sk-proj-', 'a'.repeat(28)].join('')
          writeRel(d, '.env.production', `OPENAI_API_KEY=${fakeSk}\n`)
        },
        expectedCheck: 'secret-scan',
        verifyRedacted: ['sk-proj-', 'a'.repeat(28)].join(''),
      },
      {
        name: 'stray .pem private key block (redacted in output)',
        mutate: (d) => {
          const header = ['-----BEGIN ', 'PRIVATE KEY-----'].join('')
          writeRel(d, 'apps/shell/signing/server.pem', `${header}\nMIIEvQIBADANBg==\n`)
        },
        expectedCheck: 'secret-scan',
        verifyRedacted: 'MIIEvQIBADANBg==',
      },
      {
        name: 'stray credential filename id_rsa / .p12 / .pfx',
        mutate: (d) => {
          writeRel(d, 'apps/shell/signing/cert.p12', 'binary-cert-placeholder')
        },
        expectedCheck: 'secret-scan',
      },
      {
        name: 'corrupt .upstream-sync-base watermark',
        mutate: (d) => writeRel(d, '.upstream-sync-base', '{corrupt'),
        expectedCheck: 'upstream-watermark',
      },
      {
        name: 'missing build artifact without --allow-missing-build',
        mutate: (d) => rmSync(join(d, 'packages/cli/dist/genoffice.cjs')),
        expectedCheck: 'cli-bundle',
      },
    ]

    for (const c of cases) {
      const dir = makePassingFixture()
      c.mutate(dir)
      const report = runPreflight({ root: dir })
      assert.equal(report.ok, false, `${c.name}: expected ok=false`)
      const target = checkByName(report, c.expectedCheck)
      assert.ok(target, `${c.name}: check ${c.expectedCheck} missing`)
      assert.equal(target.status, 'fail', `${c.name}: expected ${c.expectedCheck} to fail`)
      if (c.verifyRedacted) {
        assert.equal(
          JSON.stringify(report).includes(c.verifyRedacted),
          false,
          `${c.name}: secret must be redacted from output`,
        )
        assert.match(target.detail, /\[REDACTED\]/)
      }
    }
  })

  it('skips *.test.* and *.spec.* source files in secret-scan while still scanning production files', () => {
    const dir = makePassingFixture()
    const fakeSk = ['sk-', '1234567890abcdefghijklmnop'].join('')
    writeRel(
      dir,
      'apps/shell/src/main/butler/fake-redaction.test.ts',
      `export const sample = '${fakeSk}'\n`,
    )
    writeRel(
      dir,
      'apps/shell/src/main/butler/fake-redaction.spec.tsx',
      `export const sample = '${fakeSk}'\n`,
    )
    const report = runPreflight({ root: dir })
    assert.equal(report.ok, true, JSON.stringify(report.checks, null, 2))
    const secretCheck = checkByName(report, 'secret-scan')
    assert.ok(secretCheck)
    assert.equal(secretCheck.status, 'pass')
  })

  it('honors AbortSignal cancellation immediately', () => {
    const dir = makePassingFixture()
    const controller = new AbortController()
    controller.abort(new Error('user canceled'))
    assert.throws(
      () => runPreflight({ root: dir, signal: controller.signal }),
      (err) => err.name === 'AbortError' && /user canceled/.test(err.message),
    )
  })
})
