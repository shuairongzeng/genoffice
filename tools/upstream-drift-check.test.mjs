import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  DEFAULT_WATERMARK_FILE,
  TRACK1_PROTECTED_PACKAGES,
  classifyPermanentSkipPath,
  isTrack1Protected,
  loadSyncWatermark,
  validateSyncWatermark,
} from './upstream-drift-check.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '..')
const SCRIPT = resolve(import.meta.dirname, 'upstream-drift-check.mjs')

const tempDirs = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function gitIn(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function initFixtureRepo() {
  const dir = makeTempDir('drift-fixture-')
  gitIn(dir, ['init', '-b', 'main'])
  gitIn(dir, ['config', 'user.email', 'test@example.com'])
  gitIn(dir, ['config', 'user.name', 'Drift Test'])

  // Ancient ancestor touching a protected package
  const pkgFile = join(dir, 'packages', 'docx-engine', 'index.ts')
  execFileSync(
    process.execPath,
    [
      '-e',
      `const fs=require('fs'),p=require('path');fs.mkdirSync(p.dirname(${JSON.stringify(pkgFile)}),{recursive:true});fs.writeFileSync(${JSON.stringify(pkgFile)},'export const v = 1\\n');`,
    ],
  )
  gitIn(dir, ['add', '.'])
  gitIn(dir, ['commit', '-m', 'ancestor'])
  const ancestorSha = gitIn(dir, ['rev-parse', 'HEAD'])

  // Upstream sync baseline commit (v = 2)
  gitIn(dir, ['checkout', '-b', 'upstream'])
  writeFileSync(pkgFile, 'export const v = 2\n', 'utf8')
  gitIn(dir, ['commit', '-am', 'upstream sync base'])
  const syncBaseSha = gitIn(dir, ['rev-parse', 'HEAD'])

  // Upstream post-sync commit (v = 3)
  writeFileSync(pkgFile, 'export const v = 3\n', 'utf8')
  gitIn(dir, ['commit', '-am', 'upstream post-sync change'])
  const upstreamHeadSha = gitIn(dir, ['rev-parse', 'HEAD'])

  // Fork branch synced selectively to v = 2
  gitIn(dir, ['checkout', '-b', 'fork-synced', ancestorSha])
  writeFileSync(pkgFile, 'export const v = 2\n', 'utf8')
  gitIn(dir, ['commit', '-am', 'fork selective sync to v2'])
  const forkSyncedSha = gitIn(dir, ['rev-parse', 'HEAD'])

  // Fork branch with divergent local edit conflicting with upstream v = 3
  gitIn(dir, ['checkout', '-b', 'fork-conflict', forkSyncedSha])
  writeFileSync(pkgFile, 'export const v = 999\n', 'utf8')
  gitIn(dir, ['commit', '-am', 'fork divergent edit'])
  const forkConflictSha = gitIn(dir, ['rev-parse', 'HEAD'])

  return { dir, ancestorSha, syncBaseSha, upstreamHeadSha, forkSyncedSha, forkConflictSha }
}

function writeWatermark(dir, name, payload) {
  const path = join(dir, name)
  writeFileSync(path, typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2))
  return path
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('validateSyncWatermark', () => {
  it('accepts a valid schemaVersion 1 watermark', () => {
    const sha = 'a'.repeat(40)
    const result = validateSyncWatermark({
      schemaVersion: 1,
      upstreamCommit: sha,
      upstreamRef: 'upstream/main',
      syncDate: '2026-12-29',
      wave: 'wave4',
      syncedPackages: ['docx-engine'],
      notes: 'ok',
    })
    assert.equal(result.upstreamCommit, sha)
    assert.equal(result.upstreamRef, 'upstream/main')
    assert.equal(result.wave, 'wave4')
    assert.deepEqual(result.syncedPackages, ['docx-engine'])
  })

  it('rejects corrupt/invalid watermark shapes', () => {
    assert.throws(() => validateSyncWatermark(null), /JSON object/)
    assert.throws(() => validateSyncWatermark([]), /JSON object/)
    assert.throws(() => validateSyncWatermark({ schemaVersion: 2 }), /schemaVersion/)
    assert.throws(
      () => validateSyncWatermark({ schemaVersion: 1, upstreamCommit: 'not-a-sha' }),
      /upstreamCommit/,
    )
    assert.throws(
      () =>
        validateSyncWatermark({
          schemaVersion: 1,
          upstreamCommit: 'a'.repeat(40),
          upstreamRef: '',
        }),
      /upstreamRef/,
    )
    assert.throws(
      () =>
        validateSyncWatermark({
          schemaVersion: 1,
          upstreamCommit: 'a'.repeat(40),
          upstreamRef: 'upstream/main',
          syncDate: '29-12-2026',
        }),
      /syncDate/,
    )
    assert.throws(
      () =>
        validateSyncWatermark({
          schemaVersion: 1,
          upstreamCommit: 'a'.repeat(40),
          upstreamRef: 'upstream/main',
          syncDate: '2026-12-29',
          syncedPackages: [''],
        }),
      /syncedPackages/,
    )
  })
})

describe('loadSyncWatermark', () => {
  it('fails closed for missing and corrupt JSON files', () => {
    const dir = makeTempDir('drift-wm-')
    assert.throws(() => loadSyncWatermark(join(dir, 'missing.json')), /Missing or unreadable/)
    const corrupt = writeWatermark(dir, 'corrupt.json', '{broken')
    assert.throws(() => loadSyncWatermark(corrupt), /Corrupt JSON/)
  })

  it('validates the repository .upstream-sync-base file', () => {
    const wm = loadSyncWatermark(join(REPO_ROOT, DEFAULT_WATERMARK_FILE))
    assert.equal(wm.schemaVersion, 1)
    assert.equal(wm.upstreamCommit, '639a07e15d3ddbf178d527eb607726bbaf0c6390')
    assert.equal(wm.syncedPackages.length, TRACK1_PROTECTED_PACKAGES.length)
  })
})

describe('path classifiers', () => {
  it('identifies protected packages and permanent skips', () => {
    assert.equal(isTrack1Protected('packages/docx-engine/src/index.ts'), true)
    assert.equal(isTrack1Protected('apps/shell/src/main/index.ts'), false)
    assert.equal(classifyPermanentSkipPath('apps/browser/src/main.ts'), 'apps/browser/**')
    assert.equal(
      classifyPermanentSkipPath('apps/shell/src/renderer/src/i18n/help/topics/home-screen.tr.md'),
      'Excluded locales (tr/hu)',
    )
  })
})

describe('CLI watermark & conflict behavior', () => {
  it('fails closed on missing, corrupt, invalid-schema, and unknown-commit watermarks', () => {
    const { dir, forkSyncedSha, upstreamHeadSha } = initFixtureRepo()
    const cases = [
      { label: 'missing', path: join(dir, 'nope.json'), match: /Missing or unreadable/ },
      { label: 'corrupt', path: writeWatermark(dir, 'bad.json', '{oops'), match: /Corrupt JSON/ },
      {
        label: 'invalid schema',
        path: writeWatermark(dir, 'schema.json', { schemaVersion: 99 }),
        match: /schemaVersion/,
      },
      {
        label: 'unknown commit',
        path: writeWatermark(dir, 'unknown.json', {
          schemaVersion: 1,
          upstreamCommit: 'f'.repeat(40),
          upstreamRef: 'upstream',
          syncDate: '2026-12-29',
          syncedPackages: ['docx-engine'],
        }),
        match: /rev-parse/,
      },
    ]

    for (const c of cases) {
      const res = spawnSync(
        process.execPath,
        [SCRIPT, '--base', forkSyncedSha, '--watermark', c.path, '--upstream', upstreamHeadSha],
        { cwd: dir, encoding: 'utf8' },
      )
      assert.equal(res.status, 2, `${c.label} should exit 2`)
      assert.match(res.stderr, c.match, `${c.label} stderr mismatch`)
    }
  })

  it('rejects combining --no-watermark with --watermark', () => {
    const dir = makeTempDir('drift-flags-')
    const wm = writeWatermark(dir, 'wm.json', {
      schemaVersion: 1,
      upstreamCommit: 'a'.repeat(40),
      upstreamRef: 'upstream',
      syncDate: '2026-12-29',
      syncedPackages: [],
    })
    const res = spawnSync(process.execPath, [SCRIPT, '--no-watermark', '--watermark', wm], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    assert.equal(res.status, 2)
    assert.match(res.stderr, /Cannot combine/)
  })

  it('clears false-positive drift at synced watermark and still detects real post-sync conflicts', () => {
    const { dir, syncBaseSha, upstreamHeadSha, forkSyncedSha, forkConflictSha } = initFixtureRepo()
    const wm = writeWatermark(dir, DEFAULT_WATERMARK_FILE, {
      schemaVersion: 1,
      upstreamCommit: syncBaseSha,
      upstreamRef: 'upstream',
      syncDate: '2026-12-29',
      wave: 'wave4',
      syncedPackages: ['docx-engine'],
    })

    // Synced fork vs syncBase: CLEAN (0 conflicts, 0 commits after watermark)
    const cleanRes = spawnSync(
      process.execPath,
      [SCRIPT, '--base', forkSyncedSha, '--watermark', wm, '--upstream', syncBaseSha],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(cleanRes.status, 0, cleanRes.stderr)
    assert.match(cleanRes.stdout, /CLEAN/)
    assert.match(cleanRes.stdout, /No non-skipped upstream commits in range/)

    // Synced fork vs post-sync upstream (v2 -> v3): cleanly applies (0 conflicts, 1 commit in Track 2)
    const ffRes = spawnSync(
      process.execPath,
      [SCRIPT, '--base', forkSyncedSha, '--watermark', wm, '--upstream', upstreamHeadSha],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(ffRes.status, 0, ffRes.stderr)
    assert.match(ffRes.stdout, /CLEAN/)
    assert.match(ffRes.stdout, /upstream post-sync change/)

    // Divergent fork (v999) vs post-sync upstream (v3) with watermark v2: REAL CONFLICT (exit 1)
    const conflictRes = spawnSync(
      process.execPath,
      [SCRIPT, '--base', forkConflictSha, '--watermark', wm, '--upstream', upstreamHeadSha],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(conflictRes.status, 1, conflictRes.stdout)
    assert.match(conflictRes.stdout, /CONFLICT/)
    assert.match(conflictRes.stdout, /packages\/docx-engine\/index\.ts/)

    // Direct legacy comparison (--no-watermark) from forkConflictSha vs syncBaseSha flags ancestor conflict (exit 1)
    const legacyRes = spawnSync(
      process.execPath,
      [SCRIPT, '--base', forkConflictSha, '--no-watermark', '--upstream', syncBaseSha],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(legacyRes.status, 1, legacyRes.stdout)
    assert.match(legacyRes.stdout, /CONFLICT/)
    assert.match(legacyRes.stdout, /packages\/docx-engine\/index\.ts/)

    // Direct legacy comparison (--no-watermark) from forkSyncedSha sees historical commit noise in Track 2
    const legacySyncedRes = spawnSync(
      process.execPath,
      [SCRIPT, '--base', forkSyncedSha, '--no-watermark', '--upstream', syncBaseSha],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(legacySyncedRes.status, 0, legacySyncedRes.stdout)
    assert.match(legacySyncedRes.stdout, /upstream sync base/)
  })

  it('produces byte-identical deterministic output across repeated runs on real repo', () => {
    const run1 = spawnSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' })
    const run2 = spawnSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' })
    assert.equal(run1.status, 0, run1.stderr)
    assert.equal(run2.status, 0, run2.stderr)
    assert.equal(run1.stdout, run2.stdout)
    assert.match(run1.stdout, /CLEAN/)
    assert.match(run1.stdout, /Sync watermark.*639a07e1/)
  })
})
