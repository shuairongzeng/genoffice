import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  computeChangeStatsAndDiff,
  createAiCheckpointStore,
  detectBinaryFormat,
} from '../src/main/ai-checkpoints'
import {
  createDocumentAgentCheckpointHooks,
} from '../src/main/ai-checkpoint-ipc'
import {
  AI_CHECKPOINT_MAX_FILE_BYTES,
  isValidCheckpointId,
  isValidSha256,
} from '../src/shared/ai-checkpoint-api'

async function collectTmpFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await collectTmpFiles(full)))
    } else if (entry.name.endsWith('.tmp')) {
      out.push(full)
    }
  }
  return out
}

function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

describe('ai-checkpoints store', () => {
  let root: string
  let storeDir: string
  let workDir: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'genoffice-ai-cp-'))
    storeDir = join(root, 'store')
    workDir = join(root, 'work')
    await mkdir(workDir, { recursive: true })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('snapshots, finalizes, computes stats & unified diff, and rolls back atomically', async () => {
    const file = join(workDir, 'report.md')
    const before = '# Title\n\n## Intro\nLine 1\nLine 2\n\n## Body\nOld body\n'
    const after = '# Title\n\n## Intro\nLine 1\nLine 2 updated\n\n## Body\nNew body\nExtra line\n'
    await writeFile(file, before, 'utf8')

    const store = createAiCheckpointStore({ storeDir })
    const snap = await store.snapshot({
      filePath: file,
      tabId: 'tab-1',
      kind: 'markdown',
      turnId: 'turn-1',
      summary: 'Rewrite intro and body',
    })
    expect(snap.ok).toBe(true)
    expect(snap.checkpoint?.beforeHash).toBe(sha256(before))
    expect(snap.blobReused).toBe(false)

    // Verify 0o600 permissions on POSIX.
    if (process.platform !== 'win32') {
      const idxStat = await stat(join(storeDir, 'index.json'))
      expect(idxStat.mode & 0o777).toBe(0o600)
    }

    await writeFile(file, after, 'utf8')
    const fin = await store.finalize(snap.checkpoint!.id)
    expect(fin.ok).toBe(true)
    expect(fin.checkpoint?.status).toBe('active')
    expect(fin.checkpoint?.stats?.linesAdded).toBe(3)
    expect(fin.checkpoint?.stats?.linesRemoved).toBe(2)
    expect(fin.checkpoint?.stats?.sectionsChanged).toBe(2)
    expect(fin.checkpoint?.stats?.bytesDelta).toBe(
      Buffer.byteLength(after) - Buffer.byteLength(before),
    )

    const diffRes = await store.diff(snap.checkpoint!.id)
    expect(diffRes.ok).toBe(true)
    expect(diffRes.source).toBe('recorded_after')
    expect(diffRes.externalChangeDetected).toBe(false)
    expect(diffRes.unifiedText).toContain('--- a/report.md')
    expect(diffRes.unifiedText).toContain('+++ b/report.md')
    expect(diffRes.unifiedText).toContain('-Line 2')
    expect(diffRes.unifiedText).toContain('+Line 2 updated')
    expect(diffRes.unifiedText).toContain('+Extra line')

    const rb = await store.rollback({ checkpointId: snap.checkpoint!.id })
    expect(rb.ok).toBe(true)
    expect(rb.alreadyRestored).toBe(false)
    expect(rb.conflict).toBe(false)
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(store.activeLocks()).toEqual([])
    expect(await collectTmpFiles(root)).toEqual([])
  })

  it('deduplicates identical content blobs and handles double-snapshot idempotency', async () => {
    const file = join(workDir, 'notes.txt')
    await writeFile(file, 'same content\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir })

    const s1 = await store.snapshot({ filePath: file, turnId: 'turn-dup' })
    const s2 = await store.snapshot({ filePath: file, turnId: 'turn-dup' })
    expect(s1.ok).toBe(true)
    expect(s2.ok).toBe(true)
    expect(s2.deduplicated).toBe(true)
    expect(s2.checkpoint?.id).toBe(s1.checkpoint?.id)

    // Distinct turn on identical file still reuses the SHA-256 content blob.
    const s3 = await store.snapshot({ filePath: file, turnId: 'turn-other' })
    expect(s3.ok).toBe(true)
    expect(s3.deduplicated).toBe(false)
    expect(s3.blobReused).toBe(true)
    expect((await store.listBlobHashes()).length).toBe(1)

    const listed = await store.list()
    expect(listed.totalCount).toBe(2)
  })

  it('handles double-rollback idempotently without duplicating history or backups', async () => {
    const file = join(workDir, 'doc.txt')
    await writeFile(file, 'v1\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir })
    const snap = await store.snapshot({ filePath: file, turnId: 't1' })
    await writeFile(file, 'v2-ai\n', 'utf8')
    await store.finalize(snap.checkpoint!.id)

    const rb1 = await store.rollback({ checkpointId: snap.checkpoint!.id })
    expect(rb1.ok).toBe(true)
    expect(rb1.alreadyRestored).toBe(false)
    const firstRolledAt = rb1.checkpoint?.rolledBackAt

    const rb2 = await store.rollback({ checkpointId: snap.checkpoint!.id })
    expect(rb2.ok).toBe(true)
    expect(rb2.alreadyRestored).toBe(true)
    expect(rb2.conflict).toBe(false)
    expect(rb2.safetyBackupPath).toBeUndefined()
    expect(rb2.checkpoint?.rolledBackAt).toBe(firstRolledAt)
    expect((await store.list()).totalCount).toBe(1)
    expect(await readFile(file, 'utf8')).toBe('v1\n')
  })

  it('detects external modification conflict and saves safety backup before overwrite', async () => {
    const file = join(workDir, 'contract.md')
    await writeFile(file, 'original clause\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir })
    const snap = await store.snapshot({ filePath: file, turnId: 't1' })

    // AI turn modifies the document.
    await writeFile(file, 'ai edited clause\n', 'utf8')
    await store.finalize(snap.checkpoint!.id)

    // External user edit occurs after the AI turn.
    const externalText = 'ai edited clause + priceless human note\n'
    await writeFile(file, externalText, 'utf8')

    // Diff detects external change.
    const diffRes = await store.diff(snap.checkpoint!.id)
    expect(diffRes.ok).toBe(true)
    expect(diffRes.externalChangeDetected).toBe(true)

    // Rollback without safety backup must refuse without clobbering.
    const blocked = await store.rollback({ checkpointId: snap.checkpoint!.id })
    expect(blocked.ok).toBe(false)
    expect(blocked.conflict).toBe(true)
    expect(blocked.reason).toBe('external_modification')
    expect(await readFile(file, 'utf8')).toBe(externalText)

    // Rollback with createSafetyBackup saves external version first, then restores.
    const confirmed = await store.rollback({
      checkpointId: snap.checkpoint!.id,
      createSafetyBackup: true,
    })
    expect(confirmed.ok).toBe(true)
    expect(confirmed.safetyBackupPath).toBeTruthy()
    expect(await readFile(confirmed.safetyBackupPath!, 'utf8')).toBe(externalText)
    expect(await readFile(file, 'utf8')).toBe('original clause\n')
  })

  it('warns with target_missing conflict if file deleted after AI turn', async () => {
    const file = join(workDir, 'temp-note.md')
    await writeFile(file, 'before\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir })
    const snap = await store.snapshot({ filePath: file, turnId: 't1' })
    await writeFile(file, 'after\n', 'utf8')
    await store.finalize(snap.checkpoint!.id)
    await rm(file)

    const blocked = await store.rollback({ checkpointId: snap.checkpoint!.id })
    expect(blocked.ok).toBe(false)
    expect(blocked.conflict).toBe(true)
    expect(blocked.reason).toBe('target_missing')

    const recreated = await store.rollback({ checkpointId: snap.checkpoint!.id, force: true })
    expect(recreated.ok).toBe(true)
    expect(await readFile(file, 'utf8')).toBe('before\n')
  })

  it('rejects path traversal IDs, invalid hashes, and non-regular / oversized files', async () => {
    expect(isValidCheckpointId('../etc/passwd')).toBe(false)
    expect(isValidCheckpointId('cp\\evil')).toBe(false)
    expect(isValidCheckpointId('cp\0evil')).toBe(false)
    expect(isValidCheckpointId('')).toBe(false)
    expect(isValidCheckpointId('cp-safe_123')).toBe(true)
    expect(isValidSha256('../../index.json')).toBe(false)

    const store = createAiCheckpointStore({ storeDir, maxFileBytes: 1024 })
    expect((await store.diff('../index.json')).reason).toBe('invalid_id')
    expect((await store.rollback({ checkpointId: '..\\evil' })).reason).toBe('invalid_id')
    expect((await store.remove('../escape')).ok).toBe(false)
    expect((await store.snapshot({ filePath: 'relative/path.txt' })).reason).toBe('invalid_path')
    expect((await store.snapshot({ filePath: join(workDir, 'bad\0name.txt') })).reason).toBe(
      'invalid_path',
    )
    expect((await store.snapshot({ filePath: workDir })).reason).toBe('not_regular_file')

    const huge = join(workDir, 'huge.bin')
    await writeFile(huge, Buffer.alloc(2048, 0x41))
    const oversized = await store.snapshot({ filePath: huge })
    expect(oversized.ok).toBe(false)
    expect(oversized.reason).toBe('file_too_large')
    expect(AI_CHECKPOINT_MAX_FILE_BYTES).toBe(50 * 1024 * 1024)
  })

  it('handles binary/zip archives, null bytes, Unicode emoji, RTL, and CRLF faithfully', async () => {
    // ZIP/OOXML magic header (PK\x03\x04)
    const zipBefore = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x01, 0x02])
    const zipAfter = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x09, 0x08, 0x07])
    expect(detectBinaryFormat(zipBefore)).toEqual({ isBinary: true, formatHint: 'zip/archive' })

    const zipFile = join(workDir, 'deck.pptx')
    await writeFile(zipFile, zipBefore)
    const store = createAiCheckpointStore({ storeDir })
    const zSnap = await store.snapshot({ filePath: zipFile, kind: 'slides' })
    expect(zSnap.ok).toBe(true)
    expect(zSnap.checkpoint?.isBinary).toBe(true)
    expect(zSnap.checkpoint?.formatHint).toBe('zip/archive')
    await writeFile(zipFile, zipAfter)
    await store.finalize(zSnap.checkpoint!.id)
    const zDiff = await store.diff(zSnap.checkpoint!.id)
    expect(zDiff.stats.isBinary).toBe(true)
    expect(zDiff.stats.bytesDelta).toBe(1)
    expect(zDiff.hunks).toEqual([])
    expect(zDiff.unifiedText).toContain('Binary file (zip/archive)')
    await store.rollback({ checkpointId: zSnap.checkpoint!.id })
    expect(Buffer.compare(await readFile(zipFile), zipBefore)).toBe(0)

    // Null bytes inside otherwise ASCII content must be treated as binary.
    expect(detectBinaryFormat(Buffer.from('hello\0world'))).toEqual({
      isBinary: true,
      formatHint: 'binary-null-bytes',
    })

    // Unicode CJK + emoji + Arabic RTL + CRLF line endings stay text & preserve raw CRLF bytes.
    const rtlBefore = Buffer.from('# 标题 🚀\r\nمرحبا بالعالم\r\nLine A\r\n', 'utf8')
    const rtlAfter = Buffer.from('# 标题 🚀\r\nمرحبا بالعالم\r\nLine B\r\n', 'utf8')
    expect(detectBinaryFormat(rtlBefore)).toEqual({ isBinary: false })
    const rtlFile = join(workDir, 'rtl-crlf.md')
    await writeFile(rtlFile, rtlBefore)
    const rSnap = await store.snapshot({ filePath: rtlFile })
    await writeFile(rtlFile, rtlAfter)
    await store.finalize(rSnap.checkpoint!.id)
    const rDiff = await store.diff(rSnap.checkpoint!.id)
    expect(rDiff.stats.isBinary).toBe(false)
    expect(rDiff.stats.linesAdded).toBe(1)
    expect(rDiff.stats.linesRemoved).toBe(1)
    await store.rollback({ checkpointId: rSnap.checkpoint!.id })
    expect(Buffer.compare(await readFile(rtlFile), rtlBefore)).toBe(0)
  })

  it('recovers cleanly from corrupt index.json and quarantines the broken file', async () => {
    await mkdir(storeDir, { recursive: true })
    await writeFile(join(storeDir, 'index.json'), '{broken json!!!', 'utf8')
    const store = createAiCheckpointStore({ storeDir })

    const listed = await store.list()
    expect(listed.ok).toBe(true)
    expect(listed.entries).toEqual([])
    expect(listed.recoveredFromCorruption).toBe(true)
    expect(listed.recoveryNotice).toContain('corrupt')

    const files = await readdir(storeDir)
    expect(files.some((f) => f.startsWith('index.json.corrupt-'))).toBe(true)

    // Subsequent snapshots continue working normally.
    const file = join(workDir, 'fresh.md')
    await writeFile(file, 'hello\n', 'utf8')
    const snap = await store.snapshot({ filePath: file })
    expect(snap.ok).toBe(true)
  })

  it('refuses rollback if a stored content blob is corrupted/tampered', async () => {
    const file = join(workDir, 'guarded.txt')
    await writeFile(file, 'trusted\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir })
    const snap = await store.snapshot({ filePath: file })
    const hash = snap.checkpoint!.beforeHash
    const blobPath = join(storeDir, 'blobs', hash.slice(0, 2), hash)
    await writeFile(blobPath, 'tampered', 'utf8')

    await writeFile(file, 'modified\n', 'utf8')
    const rb = await store.rollback({ checkpointId: snap.checkpoint!.id })
    expect(rb.ok).toBe(false)
    expect(rb.reason).toBe('blob_corrupt')
    expect(await readFile(file, 'utf8')).toBe('modified\n')
  })

  it('enforces LRU count cap and garbage-collects unreferenced blobs', async () => {
    let clock = 1_000
    const store = createAiCheckpointStore({
      storeDir,
      maxCount: 2,
      now: () => (clock += 100),
    })

    const files = ['a.txt', 'b.txt', 'c.txt'].map((name) => join(workDir, name))
    for (let i = 0; i < files.length; i += 1) {
      await writeFile(files[i]!, `unique-content-${i}\n`, 'utf8')
    }

    const s1 = await store.snapshot({ filePath: files[0]! })
    const s2 = await store.snapshot({ filePath: files[1]! })
    // Touch s1 so s2 becomes the least recently used entry.
    await store.diff(s1.checkpoint!.id)
    await store.snapshot({ filePath: files[2]! })

    const listed = await store.list()
    expect(listed.totalCount).toBe(2)
    expect(listed.entries.some((e) => e.id === s2.checkpoint!.id)).toBe(false)
    expect(listed.entries.some((e) => e.id === s1.checkpoint!.id)).toBe(true)
    expect((await store.listBlobHashes()).length).toBe(2)
  })

  it('cleans up temp files and releases locks when aborted mid-snapshot or mid-rollback', async () => {
    const file = join(workDir, 'abort.md')
    await writeFile(file, 'stable-before\n', 'utf8')

    let snapCtrl = new AbortController()
    const snapStore = createAiCheckpointStore({
      storeDir,
      beforeCommitHook: (phase) => {
        if (phase === 'blob') snapCtrl.abort(new Error('user escape'))
      },
    })

    const abortedSnap = await snapStore.snapshot({ filePath: file, signal: snapCtrl.signal })
    expect(abortedSnap.ok).toBe(false)
    expect(abortedSnap.aborted).toBe(true)
    expect(snapStore.activeLocks()).toEqual([])
    expect(await collectTmpFiles(root)).toEqual([])
    expect((await snapStore.list()).totalCount).toBe(0)

    // Create a valid checkpoint, mutate file, then abort mid-rollback.
    const cleanStore = createAiCheckpointStore({ storeDir })
    const valid = await cleanStore.snapshot({ filePath: file, turnId: 'ok-1' })
    await writeFile(file, 'ai-updated\n', 'utf8')
    await cleanStore.finalize(valid.checkpoint!.id)

    const rbCtrl = new AbortController()
    const rbStore = createAiCheckpointStore({
      storeDir,
      beforeCommitHook: (phase) => {
        if (phase === 'rollback') rbCtrl.abort(new Error('user escape'))
      },
    })
    const abortedRb = await rbStore.rollback({
      checkpointId: valid.checkpoint!.id,
      signal: rbCtrl.signal,
    })
    expect(abortedRb.ok).toBe(false)
    expect(abortedRb.aborted).toBe(true)
    expect(rbStore.activeLocks()).toEqual([])
    expect(await collectTmpFiles(root)).toEqual([])
    // Original post-AI file remains intact (zero partial overwrite).
    expect(await readFile(file, 'utf8')).toBe('ai-updated\n')
  })

  it('bounds huge unified diffs cleanly and marks truncated=true', () => {
    const before = Buffer.from(
      Array.from({ length: 80 }, (_, i) => `old line ${i + 1}`).join('\n'),
      'utf8',
    )
    const after = Buffer.from(
      Array.from({ length: 80 }, (_, i) => `new line ${i + 1}`).join('\n'),
      'utf8',
    )
    const result = computeChangeStatsAndDiff(before, after, {
      fileName: 'big.txt',
      maxLines: 20,
    })
    expect(result.stats.truncated).toBe(true)
    expect(result.stats.linesAdded).toBe(80)
    expect(result.stats.linesRemoved).toBe(80)
    expect(result.unifiedText).toContain('truncated')
  })

  it('wires automatic pre/post document-agent hooks without throwing on missing path', async () => {
    const file = join(workDir, 'auto.md')
    await writeFile(file, '# Start\nalpha\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir })
    const events: string[] = []
    const hooks = createDocumentAgentCheckpointHooks(
      store,
      (tabId) => (tabId === 'tab-doc' ? file : undefined),
      (evt) => events.push(evt.kind),
    )

    // Untitled tab without filePath is a safe no-op.
    const noop = await hooks.onBeforeRun({ tabId: 'untitled', kind: 'docs', title: 'New', task: 'Edit' })
    expect(noop).toBeUndefined()

    const pre = await hooks.onBeforeRun({
      tabId: 'tab-doc',
      kind: 'markdown',
      title: 'auto.md',
      task: 'Update body',
    })
    expect(pre?.checkpointId).toBeTruthy()
    await writeFile(file, '# Start\nbeta\n', 'utf8')
    await hooks.onAfterRun({ tabId: 'tab-doc', checkpointId: pre?.checkpointId, ok: true })
    expect(events).toEqual(['snapshot', 'finalized'])
  })

  it('enforces LRU total byte cap without deleting blobs shared by surviving checkpoints', async () => {
    let clock = 10_000
    const store = createAiCheckpointStore({
      storeDir,
      maxCount: 50,
      maxTotalBytes: 1_500,
      now: () => (clock += 100),
    })

    const shared = Buffer.alloc(600, 0x61).toString('utf8')
    const f1 = join(workDir, 'shared1.txt')
    const f2 = join(workDir, 'shared2.txt')
    const f3 = join(workDir, 'large3.txt')
    const f4 = join(workDir, 'large4.txt')
    await writeFile(f1, shared, 'utf8')
    await writeFile(f2, shared, 'utf8')
    await writeFile(f3, Buffer.alloc(600, 0x62).toString('utf8'), 'utf8')
    await writeFile(f4, Buffer.alloc(600, 0x63).toString('utf8'), 'utf8')

    const s1 = await store.snapshot({ filePath: f1 })
    const s2 = await store.snapshot({ filePath: f2 })
    // Adding f3 (total unique bytes = 1,200 <= 1,500) keeps s1, s2, and s3.
    const s3 = await store.snapshot({ filePath: f3 })
    expect((await store.list()).totalCount).toBe(3)
    // Touch s2 so s1 is evicted first when f4 pushes unique bytes to 1,800 > 1,500.
    // Removing s1 frees 0 bytes (shared with s2), so s2 also gets evicted if older than s3;
    // keep s2 newest so s1 & s3 are evicted and shared blob MUST remain for s2.
    await store.diff(s2.checkpoint!.id)
    await store.snapshot({ filePath: f4 })

    const listed = await store.list()
    const blobs = await store.listBlobHashes()
    expect(blobs).toContain(sha256(shared))
    expect(listed.entries.some((e) => e.id === s1.checkpoint!.id)).toBe(false)
    expect(listed.entries.some((e) => e.id === s3.checkpoint!.id)).toBe(false)
    expect(listed.entries.some((e) => e.id === s2.checkpoint!.id)).toBe(true)
    expect(listed.totalBytes).toBeLessThanOrEqual(1_500)
  })

  it('falls back to live_disk diff when finalize ran before editor flush', async () => {
    const file = join(workDir, 'delayed-flush.md')
    await writeFile(file, '# Title\noriginal\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir })
    const snap = await store.snapshot({ filePath: file, turnId: 't-flush' })
    // Simulate finalize firing before disk write flushed.
    await store.finalize(snap.checkpoint!.id)
    await writeFile(file, '# Title\nflushed later\n', 'utf8')

    const diffRes = await store.diff(snap.checkpoint!.id)
    expect(diffRes.ok).toBe(true)
    expect(diffRes.source).toBe('live_disk')
    expect(diffRes.externalChangeDetected).toBe(true)
    expect(diffRes.unifiedText).toContain('+flushed later')
  })

  it('guards rollback when target file grew beyond maxFileBytes cap', async () => {
    const file = join(workDir, 'grew.bin')
    await writeFile(file, 'small\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir, maxFileBytes: 1_024 })
    const snap = await store.snapshot({ filePath: file, turnId: 't-grew' })
    await writeFile(file, 'after-ai\n', 'utf8')
    await store.finalize(snap.checkpoint!.id)
    // External tool replaces file with > maxFileBytes content.
    await writeFile(file, Buffer.alloc(2_048, 0x58))

    const blocked = await store.rollback({ checkpointId: snap.checkpoint!.id })
    expect(blocked.ok).toBe(false)
    expect(blocked.conflict).toBe(false)
    expect(blocked.reason).toBe('oversized_cannot_backup')
    expect((await stat(file)).size).toBe(2_048)
  })

  it('rejects concurrent colliding operation on the same file with path_locked', async () => {
    const file = join(workDir, 'race.md')
    await writeFile(file, 'content\n', 'utf8')
    let releaseHook!: () => void
    const entered = new Promise<void>((resolve) => {
      releaseHook = resolve
    })
    let finishHook!: () => void
    const gate = new Promise<void>((resolve) => {
      finishHook = resolve
    })
    const store = createAiCheckpointStore({
      storeDir,
      beforeCommitHook: async (phase) => {
        if (phase === 'snapshot') {
          releaseHook()
          await gate
        }
      },
    })

    const p1 = store.snapshot({ filePath: file, turnId: 't1' })
    await entered
    expect(store.activeLocks().length).toBe(1)
    const p2 = await store.snapshot({ filePath: file, turnId: 't2' })
    expect(p2.ok).toBe(false)
    expect(p2.reason).toBe('path_locked')

    finishHook()
    const r1 = await p1
    expect(r1.ok).toBe(true)
    expect(store.activeLocks()).toEqual([])
  })

  it('guards NaN/Infinity/negative options in store and diff bounds safely', async () => {
    const before = Buffer.from('alpha\nbeta\ngamma\n', 'utf8')
    const after = Buffer.from('alpha\nBETA\ngamma\n', 'utf8')
    const diff = computeChangeStatsAndDiff(before, after, {
      contextLines: Number.NaN,
      maxLines: Number.POSITIVE_INFINITY,
      maxBytes: -500,
    })
    expect(diff.stats.linesAdded).toBe(1)
    expect(diff.stats.linesRemoved).toBe(1)
    expect(diff.hunks.length).toBe(1)

    const safeStore = createAiCheckpointStore({
      storeDir,
      maxCount: Number.NaN,
      maxTotalBytes: Number.NEGATIVE_INFINITY,
      maxFileBytes: Number.POSITIVE_INFINITY,
    })
    const file = join(workDir, 'safe-opts.txt')
    await writeFile(file, 'ok\n', 'utf8')
    const snap = await safeStore.snapshot({ filePath: file })
    expect(snap.ok).toBe(true)
  })

  it('commits index before blob GC so an aborted index write never orphans existing blobs (#1)', async () => {
    const f1 = join(workDir, 'keep-me.txt')
    const f2 = join(workDir, 'abort-me.txt')
    await writeFile(f1, 'precious-v1\n', 'utf8')
    await writeFile(f2, 'candidate-v2\n', 'utf8')

    const clean = createAiCheckpointStore({ storeDir, maxCount: 1 })
    const s1 = await clean.snapshot({ filePath: f1, turnId: 't1' })
    expect(s1.ok).toBe(true)

    const ctrl = new AbortController()
    const abortOnIndex = createAiCheckpointStore({
      storeDir,
      maxCount: 1,
      beforeCommitHook: (phase) => {
        if (phase === 'index') ctrl.abort(new Error('index commit aborted'))
      },
    })
    const s2 = await abortOnIndex.snapshot({ filePath: f2, turnId: 't2', signal: ctrl.signal })
    expect(s2.ok).toBe(false)
    expect(s2.reason).toBe('aborted')

    // Original entry and its blob must both remain intact and restorable.
    expect((await clean.listBlobHashes())).toContain(s1.checkpoint!.beforeHash)
    await writeFile(f1, 'changed\n', 'utf8')
    const rb1 = await clean.rollback({ checkpointId: s1.checkpoint!.id })
    expect(rb1.ok).toBe(true)
    expect(await readFile(f1, 'utf8')).toBe('precious-v1\n')
  })

  it('verifies existing blob SHA-256 in writeBlobIfMissing instead of reusing same-size corrupt blob (#2)', async () => {
    const file = join(workDir, 'tamper-reuse.txt')
    const content = 'HELLO-WORLD-12345\n'
    await writeFile(file, content, 'utf8')
    const store = createAiCheckpointStore({ storeDir })

    const s1 = await store.snapshot({ filePath: file, turnId: 't1' })
    const hash = s1.checkpoint!.beforeHash
    const blobPath = join(storeDir, 'blobs', hash.slice(0, 2), hash)
    // Corrupt blob with exact same byte length.
    await writeFile(blobPath, 'XXXXX-WORLD-12345\n', 'utf8')

    const s2 = await store.snapshot({ filePath: file, turnId: 't2' })
    expect(s2.ok).toBe(true)
    expect(s2.blobReused).toBe(false)

    await writeFile(file, 'after\n', 'utf8')
    const rb2 = await store.rollback({ checkpointId: s2.checkpoint!.id })
    expect(rb2.ok).toBe(true)
    expect(await readFile(file, 'utf8')).toBe(content)
  })

  it('returns non-looping oversized_cannot_backup on EFBIG even when createSafetyBackup=true (#3)', async () => {
    const file = join(workDir, 'oversized-after.bin')
    await writeFile(file, 'small\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir, maxFileBytes: 1_024 })
    const snap = await store.snapshot({ filePath: file, turnId: 't-big' })
    await writeFile(file, 'after-ai\n', 'utf8')
    await store.finalize(snap.checkpoint!.id)
    await writeFile(file, Buffer.alloc(2_048, 0x5a))

    const rb1 = await store.rollback({ checkpointId: snap.checkpoint!.id })
    expect(rb1.ok).toBe(false)
    expect(rb1.conflict).toBe(false)
    expect(rb1.reason).toBe('oversized_cannot_backup')

    const rb2 = await store.rollback({ checkpointId: snap.checkpoint!.id, createSafetyBackup: true })
    expect(rb2.ok).toBe(false)
    expect(rb2.conflict).toBe(false)
    expect(rb2.reason).toBe('oversized_cannot_backup')
    expect((await stat(file)).size).toBe(2_048)
  })

  it('scans past 8 KiB for NUL bytes in detectBinaryFormat (#4)', () => {
    const mixed = Buffer.concat([Buffer.alloc(8192, 0x61), Buffer.from([0x00, 0x01, 0x02, 0xff])])
    expect(detectBinaryFormat(mixed)).toEqual({ isBinary: true, formatHint: 'binary-null-bytes' })
  })

  it('rejects symlinks instead of clobbering them during rollback (#5)', async () => {
    const { symlink } = await import('node:fs/promises')
    const target = join(workDir, 'real-target.txt')
    const link = join(workDir, 'link-target.txt')
    await writeFile(target, 'real-v1\n', 'utf8')
    try {
      await symlink(target, link, 'file')
    } catch {
      // Skip on restricted Windows accounts without symlink privilege.
      return
    }
    const store = createAiCheckpointStore({ storeDir })
    const res = await store.snapshot({ filePath: link })
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('not_regular_file')
  })

  it('rejects relative/unsafe filePath and persists cleaned index during partial recovery (#6/P7)', async () => {
    await mkdir(storeDir, { recursive: true })
    const validEntry = {
      id: 'cp-valid-1',
      filePath: join(workDir, 'ok.md'),
      canonicalPath: join(workDir, 'ok.md').toLowerCase(),
      fileName: 'ok.md',
      beforeHash: 'a'.repeat(64),
      beforeBytes: 10,
      beforeMtimeMs: 1000,
      isBinary: false,
      status: 'active',
      createdAt: 1000,
      lastAccessedAt: 1000,
    }
    const badRelEntry = {
      ...validEntry,
      id: 'cp-bad-rel',
      filePath: 'relative/escape.txt',
      canonicalPath: 'relative/escape.txt',
    }
    await writeFile(
      join(storeDir, 'index.json'),
      JSON.stringify({ version: 1, entries: [badRelEntry, validEntry] }),
      'utf8',
    )

    const store = createAiCheckpointStore({ storeDir })
    const listed = await store.list()
    expect(listed.recoveredFromCorruption).toBe(true)
    expect(listed.entries.map((e) => e.id)).toEqual(['cp-valid-1'])

    // Verify cleaned index was persisted to disk immediately.
    const persisted = JSON.parse(await readFile(join(storeDir, 'index.json'), 'utf8')) as {
      entries: Array<{ id: string }>
    }
    expect(persisted.entries.map((e) => e.id)).toEqual(['cp-valid-1'])
  })

  it('reports sectionsChanged=1 on pure equal-byte EOL swaps (P8)', () => {
    const before = Buffer.from('a\r\nb\nc\n', 'utf8')
    const after = Buffer.from('a\nb\r\nc\n', 'utf8')
    const res = computeChangeStatsAndDiff(before, after, { fileName: 'eol.txt' })
    expect(res.stats.bytesDelta).toBe(0)
    expect(res.stats.sectionsChanged).toBe(1)
    expect(res.unifiedText).toContain('line endings changed')
  })
})
