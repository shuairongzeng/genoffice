import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clampOcrConcurrency,
  detectImageFormat,
  detectTextlessPdfPages,
  formatOcrPageChunks,
  isTextlessPdfPage,
  KbLocalOcrService,
  parseWinOcrJson,
  sanitizeLanguageHints,
  splitPdfPageTexts,
  validatePdfHeader,
  type ExecFileLike,
} from './kb-local-ocr'
import { computeFileSha256, defaultKbWatchPathAllows, KbFolderWatcher } from './kb-folder-watcher'
import { KB_WATCH_OCR_STRINGS } from '../renderer/src/kb-watch-ocr-strings'

/** Minimal valid PNG signature + IHDR bytes for header detection tests. */
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00,
])

const VALID_JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
])

const VALID_WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
])

const MINIMAL_PDF_BYTES = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8')

const tempDirs: string[] = []
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

/** Fake child process helper for deterministic OCR concurrency/abort tests. */
function makeMockExecFile(
  handler: (
    args: readonly string[],
    stdinData: Buffer,
    child: ChildProcess & { _finish: (err: Error | null, stdout: Buffer, stderr?: Buffer) => void },
  ) => void,
): { impl: ExecFileLike; calls: Array<{ args: readonly string[]; shell: boolean }> } {
  const calls: Array<{ args: readonly string[]; shell: boolean }> = []
  const impl: ExecFileLike = (_file, args, options, callback) => {
    calls.push({ args: [...args], shell: options.shell })
    const ee = new EventEmitter() as ChildProcess & {
      _finish: (err: Error | null, stdout: Buffer, stderr?: Buffer) => void
    }
    const stdin = new PassThrough()
    const chunks: Buffer[] = []
    Object.assign(ee, {
      pid: Math.floor(10000 + Math.random() * 50000),
      exitCode: null,
      killed: false,
      stdin,
      kill: vi.fn(() => {
        Object.assign(ee, { killed: true, exitCode: 143 })
        ee.emit('exit', 143, 'SIGTERM')
        return true
      }),
      _finish: (err: Error | null, stdout: Buffer, stderr: Buffer = Buffer.alloc(0)) => {
        if (ee.exitCode !== null) return
        Object.assign(ee, { exitCode: err ? 1 : 0 })
        ee.emit('exit', ee.exitCode, null)
        callback(err as Parameters<typeof callback>[0], stdout, stderr)
      },
    })
    stdin.on('data', (c: Buffer) => chunks.push(c))
    stdin.on('end', () => handler(args, Buffer.concat(chunks), ee))
    return ee
  }
  return { impl, calls }
}

describe('kb-local-ocr helpers & safety', () => {
  it('detects image formats and rejects corrupt/spoofed payloads', () => {
    expect(detectImageFormat(VALID_PNG_BYTES)).toBe('png')
    expect(detectImageFormat(VALID_JPEG_BYTES)).toBe('jpeg')
    expect(detectImageFormat(VALID_WEBP_BYTES)).toBe('webp')
    expect(detectImageFormat(Buffer.from('not an image'))).toBeNull()
    expect(detectImageFormat(Buffer.alloc(0))).toBeNull()
    expect(detectImageFormat(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBeNull()
    // Valid 8-byte PNG signature with bogus chunk marker instead of IHDR
    const fakePngChunk = Buffer.from(VALID_PNG_BYTES)
    fakePngChunk.write('XXXX', 12, 'ascii')
    expect(detectImageFormat(fakePngChunk)).toBeNull()
  })

  it('validates PDF headers and detects textless scanned pages', () => {
    expect(validatePdfHeader(MINIMAL_PDF_BYTES)).toBe(true)
    expect(validatePdfHeader(Buffer.from('corrupt pdf data'))).toBe(false)
    expect(isTextlessPdfPage('[Page 1]\n   ')).toBe(true)
    expect(isTextlessPdfPage('[Page 2]\nThis page has plenty of real digital text content.')).toBe(
      false,
    )
    expect(
      detectTextlessPdfPages([
        '[Page 1]\nReal digital paragraph that is clearly longer than threshold.',
        '[Page 2]\n  ',
        '#page=3\nscan',
      ]),
    ).toEqual([2, 3])
  })

  it('formats and splits #page=N chunks cleanly', () => {
    const formatted = formatOcrPageChunks([
      { page: 1, text: 'Digital intro text', source: 'text' },
      { page: 2, text: '   ', source: 'empty' },
      { page: 3, text: 'Scanned invoice #42', source: 'ocr' },
    ])
    expect(formatted).toBe('#page=1\nDigital intro text\n\n#page=3\nScanned invoice #42')
    expect(splitPdfPageTexts(formatted)).toEqual([
      { page: 1, text: 'Digital intro text' },
      { page: 3, text: 'Scanned invoice #42' },
    ])
  })

  it('sanitizes BCP-47 language hints and clamps invalid concurrency', () => {
    expect(
      sanitizeLanguageHints(['zh-Hans', 'en-US', '$(id)', 'a; rm -rf /', 'en-US', '']),
    ).toEqual(['zh-Hans', 'en-US'])
    expect(clampOcrConcurrency(0)).toBe(1)
    expect(clampOcrConcurrency(-5)).toBe(1)
    expect(clampOcrConcurrency(Number.NaN)).toBe(2)
    expect(clampOcrConcurrency(99)).toBe(8)
  })

  it('parses win-ocr JSON with optional UTF-8 BOM and rejects malformed JSON', () => {
    const ok = parseWinOcrJson(
      '\uFEFF{"paper":0.95,"lines":[{"t":"Hello OCR","c":1.0,"b":[0.1,0.2,0.8,0.3]}]}',
    )
    expect(ok?.paperShare).toBe(0.95)
    expect(ok?.lines[0]?.t).toBe('Hello OCR')
    expect(parseWinOcrJson('{broken')).toBeNull()
    expect(parseWinOcrJson('{"paper":0.5}')).toBeNull()
  })

  it('gracefully falls back when win-ocr.exe is missing', async () => {
    const service = new KbLocalOcrService({ disableAutoDiscovery: true })
    expect(service.isAvailable()).toBe(false)
    const res = await service.ocrBuffer(VALID_PNG_BYTES)
    expect(res.ok).toBe(false)
    expect(res.status).toBe('ocr-unavailable')
    service.dispose()
  })

  it('enforces shell:false and bounded concurrency cap', async () => {
    const dir = await makeTempDir('kb-ocr-cap-')
    const fakeHelper = join(dir, 'win-ocr.exe')
    await writeFile(fakeHelper, 'stub')

    let active = 0
    let peak = 0
    const { impl, calls } = makeMockExecFile((_args, _stdin, child) => {
      active += 1
      peak = Math.max(peak, active)
      setTimeout(() => {
        active -= 1
        child._finish(
          null,
          Buffer.from(JSON.stringify({ paper: 0.9, lines: [{ t: 'ok', c: 1, b: [0, 0, 1, 1] }] })),
        )
      }, 25)
    })

    const service = new KbLocalOcrService({
      helperPath: fakeHelper,
      concurrency: 2,
      execFileImpl: impl,
    })

    const results = await Promise.all(
      Array.from({ length: 6 }, () => service.ocrBuffer(VALID_PNG_BYTES)),
    )
    expect(results.every((r) => r.ok && r.text === 'ok')).toBe(true)
    expect(peak).toBeLessThanOrEqual(2)
    expect(calls.every((c) => c.shell === false)).toBe(true)
    expect(service.getActiveChildPids()).toEqual([])
    service.dispose()
  })

  it('aborts real spawned child process cleanly with zero surviving PIDs', async () => {
    const dir = await makeTempDir('kb-ocr-abort-')
    const fakeHelper = join(dir, 'slow-helper.exe')
    await writeFile(fakeHelper, 'stub')

    let spawnedPid: number | undefined
    const realExecFileLike: ExecFileLike = (_file, _args, options, cb) => {
      // Spawn a harmless node timer process so abort truly kills a live OS PID.
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        shell: options.shell,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      spawnedPid = child.pid
      let stdout = Buffer.alloc(0)
      let stderr = Buffer.alloc(0)
      child.stdout?.on('data', (c: Buffer) => {
        stdout = Buffer.concat([stdout, c])
      })
      child.stderr?.on('data', (c: Buffer) => {
        stderr = Buffer.concat([stderr, c])
      })
      child.on('error', (err) => cb(err as Parameters<typeof cb>[0], stdout, stderr))
      child.on('close', (code, signal) => {
        if (code === 0) cb(null, stdout, stderr)
        else {
          const err = Object.assign(new Error(`exited ${code}`), { code, signal, killed: true })
          cb(err as Parameters<typeof cb>[0], stdout, stderr)
        }
      })
      return child
    }

    const service = new KbLocalOcrService({
      helperPath: fakeHelper,
      timeoutMs: 10_000,
      execFileImpl: realExecFileLike,
    })

    const controller = new AbortController()
    const runPromise = service.ocrBuffer(VALID_PNG_BYTES, { signal: controller.signal })
    await new Promise((r) => setTimeout(r, 80))
    expect(spawnedPid).toBeDefined()
    controller.abort()
    const res = await runPromise
    expect(res.ok).toBe(false)
    expect(res.status).toBe('aborted')
    expect(service.getActiveChildPids()).toEqual([])

    // Verify the OS PID has actually exited.
    await new Promise((r) => setTimeout(r, 100))
    let alive = false
    try {
      process.kill(spawnedPid!, 0)
      alive = true
    } catch {
      alive = false
    }
    expect(alive).toBe(false)
    service.dispose()
  })

  it('merges digital and OCR pages into #page=N chunks for PDFs', async () => {
    const dir = await makeTempDir('kb-ocr-pdf-')
    const pdfPath = join(dir, 'mixed.pdf')
    const fakeHelper = join(dir, 'win-ocr.exe')
    await writeFile(pdfPath, MINIMAL_PDF_BYTES)
    await writeFile(fakeHelper, 'stub')

    const { impl } = makeMockExecFile((_args, _stdin, child) => {
      child._finish(
        null,
        Buffer.from(
          JSON.stringify({ paper: 0.96, lines: [{ t: 'Scanned contract clause', c: 1, b: [0.1, 0.1, 0.9, 0.2] }] }),
        ),
      )
    })

    const service = new KbLocalOcrService({
      helperPath: fakeHelper,
      execFileImpl: impl,
      pdfRasterizer: async (_p, pageNum) => (pageNum === 2 ? VALID_PNG_BYTES : null),
    })

    const res = await service.ocrPdfPages(pdfPath, [
      '[Page 1]\nThis digital cover page has plenty of searchable text already.',
      '[Page 2]\n',
    ])
    expect(res.ok).toBe(true)
    expect(res.textlessPages).toEqual([2])
    expect(res.ocrPages).toEqual([2])
    expect(res.text).toContain('#page=1\nThis digital cover page')
    expect(res.text).toContain('#page=2\nScanned contract clause')
    service.dispose()
  })

  it('latches exit code 4 (no OCR language) to avoid repeated spawns and supports resetAvailability', async () => {
    const dir = await makeTempDir('kb-ocr-nolang-')
    const fakeHelper = join(dir, 'win-ocr.exe')
    await writeFile(fakeHelper, 'stub')

    const { impl, calls } = makeMockExecFile((_args, _stdin, child) => {
      const err = Object.assign(new Error('no OCR language'), { code: 4 })
      child._finish(err, Buffer.alloc(0), Buffer.from('no OCR recognizer language available'))
    })

    const service = new KbLocalOcrService({ helperPath: fakeHelper, execFileImpl: impl })
    expect(service.isAvailable()).toBe(true)

    const r1 = await service.ocrBuffer(VALID_PNG_BYTES)
    expect(r1.status).toBe('ocr-unavailable')
    expect(service.isAvailable()).toBe(false)
    expect(calls).toHaveLength(1)

    const r2 = await service.ocrBuffer(VALID_PNG_BYTES)
    expect(r2.status).toBe('ocr-unavailable')
    expect(calls).toHaveLength(1) // Short-circuited without spawning again

    service.resetAvailability()
    expect(service.isAvailable()).toBe(true)
    const r3 = await service.ocrBuffer(VALID_PNG_BYTES)
    expect(r3.status).toBe('ocr-unavailable')
    expect(calls).toHaveLength(2)
    service.dispose()
  })

  it('kills in-flight batch and cancels queued OCR tasks on dispose()', async () => {
    const dir = await makeTempDir('kb-ocr-batch-dispose-')
    const fakeHelper = join(dir, 'win-ocr.exe')
    await writeFile(fakeHelper, 'stub')

    const { impl } = makeMockExecFile(() => {
      // Never completes until killed by dispose().
    })
    const service = new KbLocalOcrService({
      helperPath: fakeHelper,
      concurrency: 2,
      timeoutMs: 10_000,
      execFileImpl: impl,
    })

    const batchPromise = Promise.all(
      Array.from({ length: 6 }, () => service.ocrBuffer(VALID_PNG_BYTES)),
    )
    await new Promise((r) => setTimeout(r, 40))
    service.dispose()
    const results = await batchPromise
    expect(results.every((r) => !r.ok && r.status === 'aborted')).toBe(true)
    expect(service.getActiveChildPids()).toEqual([])
    expect(service.snapshot().queued).toBe(0)
  })
})

describe('kb-folder-watcher incremental sync & adversarial guards', () => {
  it('blocks symlink escapes outside watched root', async () => {
    const root = await makeTempDir('kb-watch-root-')
    const outside = await makeTempDir('kb-watch-outside-')
    const secretFile = join(outside, 'secret.txt')
    const linkFile = join(root, 'escape.txt')
    await writeFile(secretFile, 'top secret content')

    let symlinkCreated = false
    try {
      await symlink(secretFile, linkFile, 'file')
      symlinkCreated = true
    } catch {
      // Windows without Developer Mode may disallow file symlinks; still verify guard directly.
    }

    expect(await defaultKbWatchPathAllows(secretFile, [root])).toBe(false)
    if (symlinkCreated) {
      expect(await defaultKbWatchPathAllows(linkFile, [root])).toBe(false)
    }

    const upserted: string[] = []
    const watcher = new KbFolderWatcher({
      roots: [root],
      debounceMs: 20,
      pollIntervalMs: 0,
      extractText: async (p) => await readFile(p, 'utf8'),
      upsert: async (meta) => {
        upserted.push(meta.path)
      },
      remove: async () => undefined,
    })

    const summary = await watcher.syncNow()
    expect(upserted).toEqual([])
    if (symlinkCreated) {
      expect(summary.blockedEscapes).toBeGreaterThanOrEqual(1)
    }
    watcher.dispose()
    expect(watcher.activeWatcherCount()).toBe(0)
  })

  it('indexes filenames with spaces, Unicode, #, &, and shell metachars safely', async () => {
    const root = await makeTempDir('kb-watch-special-')
    const realRoot = await realpath(root)
    const trickyNames = [
      'hello world #1 & report.txt',
      'contract $(id) `echo`.txt',
      '\u6d4b\u8bd5_\u65e5\u672c\u8a9e_\u{1f4c4}.md',
    ]
    for (const name of trickyNames) {
      await writeFile(join(root, name), `content of ${name}`)
    }

    const indexed = new Map<string, string | null>()
    const watcher = new KbFolderWatcher({
      roots: [root],
      debounceMs: 20,
      pollIntervalMs: 0,
      extractText: async (p) => await readFile(p, 'utf8'),
      upsert: async (meta, text) => {
        indexed.set(meta.path, text)
      },
      remove: async () => undefined,
    })

    const summary = await watcher.syncNow()
    expect(summary.indexed).toBe(trickyNames.length)
    expect(summary.errors).toBe(0)
    for (const name of trickyNames) {
      expect(indexed.get(join(realRoot, name))).toBe(`content of ${name}`)
    }
    watcher.dispose()
  })

  it('skips redundant reindex/OCR when saving identical content 3x', async () => {
    const root = await makeTempDir('kb-watch-idemp-')
    const docPath = join(root, 'note.txt')
    await writeFile(docPath, 'stable identical content')

    const upsert = vi.fn(async () => undefined)
    const remove = vi.fn(async () => undefined)
    const watcher = new KbFolderWatcher({
      roots: [root],
      debounceMs: 20,
      pollIntervalMs: 0,
      extractText: async (p) => await readFile(p, 'utf8'),
      upsert,
      remove,
    })

    const s1 = await watcher.syncNow()
    expect(s1.indexed).toBe(1)
    expect(upsert).toHaveBeenCalledTimes(1)

    // Save 2 & 3: bump mtime with identical bytes -> SHA-256 matches, 0 redundant upserts.
    const now = new Date()
    await writeFile(docPath, 'stable identical content')
    await utimes(docPath, now, new Date(now.getTime() + 5_000))
    const s2 = await watcher.syncNow()

    await writeFile(docPath, 'stable identical content')
    await utimes(docPath, now, new Date(now.getTime() + 10_000))
    const s3 = await watcher.syncNow()

    expect(s2.indexed).toBe(0)
    expect(s2.skippedUnchanged).toBe(1)
    expect(s3.indexed).toBe(0)
    expect(s3.skippedUnchanged).toBe(1)
    expect(upsert).toHaveBeenCalledTimes(1)

    // Deleting and syncing twice: second delete is a complete no-op.
    await unlink(docPath)
    const r1 = await watcher.syncNow()
    const r2 = await watcher.syncNow()
    expect(r1.removed).toBe(1)
    expect(r2.removed).toBe(0)
    expect(remove).toHaveBeenCalledTimes(1)
    watcher.dispose()
  })

  it('handles 50-file burst rename/delete cleanly', async () => {
    const root = await makeTempDir('kb-watch-burst-')
    const sub = join(root, 'batch')
    await mkdir(sub, { recursive: true })
    for (let i = 0; i < 50; i++) {
      await writeFile(join(sub, `doc-${i}.txt`), `body ${i}`)
    }

    const stored = new Set<string>()
    const watcher = new KbFolderWatcher({
      roots: [root],
      debounceMs: 30,
      pollIntervalMs: 0,
      extractText: async (p) => await readFile(p, 'utf8'),
      upsert: async (meta) => {
        stored.add(meta.path)
      },
      remove: async (paths) => {
        for (const p of paths) stored.delete(p)
      },
    })

    const initial = await watcher.syncNow()
    expect(initial.indexed).toBe(50)
    expect(stored.size).toBe(50)

    // Rename 25 files and delete 25 files in a burst.
    await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        rename(join(sub, `doc-${i}.txt`), join(sub, `renamed-${i}.txt`)),
      ),
    )
    await Promise.all(Array.from({ length: 25 }, (_, i) => unlink(join(sub, `doc-${i + 25}.txt`))))

    const afterBurst = await watcher.syncNow()
    expect(afterBurst.removed).toBe(50)
    expect(afterBurst.indexed).toBe(25)
    expect(stored.size).toBe(25)
    watcher.dispose()
  })

  it('handles rapid start/stop cycles and corrupt images cleanly', async () => {
    const root = await makeTempDir('kb-watch-cycles-')
    await writeFile(join(root, 'corrupt.png'), 'not really a png')

    for (let i = 0; i < 10; i++) {
      const w = new KbFolderWatcher({
        roots: [root],
        debounceMs: 15,
        pollIntervalMs: 50,
        ocr: new KbLocalOcrService({ disableAutoDiscovery: true }),
        upsert: async () => undefined,
        remove: async () => undefined,
      })
      if (i === 9) {
        const res = await w.syncNow()
        expect(res.errors).toBe(1)
      }
      w.dispose()
      w.dispose() // idempotent double dispose
      expect(w.activeWatcherCount()).toBe(0)
      expect(w.isDisposed()).toBe(true)
    }

    const digest = await computeFileSha256(join(root, 'corrupt.png'))
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('cancels pending debounced sync cleanly on dispose() mid-debounce', async () => {
    const root = await makeTempDir('kb-watch-mid-debounce-')
    const upsert = vi.fn(async () => undefined)
    const watcher = new KbFolderWatcher({
      roots: [root],
      debounceMs: 150,
      pollIntervalMs: 0,
      extractText: async (p) => await readFile(p, 'utf8'),
      upsert,
      remove: async () => undefined,
      onStatusChange: () => {
        throw new Error('listener failure must not break watcher')
      },
    })

    await writeFile(join(root, 'pending-doc.txt'), 'never indexed after dispose')
    await new Promise((r) => setTimeout(r, 30))
    watcher.dispose()
    await new Promise((r) => setTimeout(r, 260))
    expect(upsert).not.toHaveBeenCalled()
    expect(watcher.activeWatcherCount()).toBe(0)
  })

  it('auto-syncs newly created files via real fs.watch debounce', async () => {
    const root = await makeTempDir('kb-watch-live-')
    const realRoot = await realpath(root)
    const upserted: string[] = []
    const watcher = new KbFolderWatcher({
      roots: [root],
      debounceMs: 60,
      pollIntervalMs: 0,
      extractText: async (p) => await readFile(p, 'utf8'),
      upsert: async (meta) => {
        upserted.push(meta.path)
      },
      remove: async () => undefined,
    })

    const target = join(realRoot, 'live-note.txt')
    await writeFile(target, 'live watch payload')
    const deadline = Date.now() + 2500
    while (upserted.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40))
    }
    expect(upserted).toContain(target)
    expect(watcher.getStatus().pendingEvents).toBe(0)
    watcher.dispose()
  })

  it('rejects corrupt PDFs cleanly without crashing or loading full file', async () => {
    const root = await makeTempDir('kb-watch-badpdf-')
    const badPdf = join(root, 'corrupt.pdf')
    await writeFile(badPdf, 'not a real pdf binary stream')
    const service = new KbLocalOcrService({ disableAutoDiscovery: true })
    const res = await service.ocrPdfPages(badPdf, ['[Page 1]\n'])
    expect(res.ok).toBe(false)
    expect(res.status).toBe('corrupt-pdf')
    service.dispose()
  })

  it('guards NaN minChars and preserves leading text before first page marker', async () => {
    expect(isTextlessPdfPage('', Number.NaN)).toBe(true)
    expect(isTextlessPdfPage('   ', Number.NaN)).toBe(true)
    expect(isTextlessPdfPage('This page clearly has enough text content.', Number.NaN)).toBe(false)

    const split = splitPdfPageTexts('Page 1 intro text before marker\n#page=2\nPage 2 body')
    expect(split).toEqual([
      { page: 1, text: 'Page 1 intro text before marker' },
      { page: 2, text: 'Page 2 body' },
    ])

    const dir = await makeTempDir('kb-ocr-nan-minchars-')
    const pdfPath = join(dir, 'empty.pdf')
    await writeFile(pdfPath, MINIMAL_PDF_BYTES)
    const service = new KbLocalOcrService({ disableAutoDiscovery: true })
    const res = await service.ocrPdfPages(pdfPath, [''], { minChars: Number.NaN })
    expect(res.textlessPages).toEqual([1])
    expect(res.status).toBe('ocr-unavailable')
    service.dispose()
  })

  it('rejects symlinks in ocrImageFile() and ocrPdfPages()', async () => {
    const inside = await makeTempDir('kb-ocr-sym-in-')
    const outside = await makeTempDir('kb-ocr-sym-out-')
    const secretPng = join(outside, 'secret.png')
    const secretPdf = join(outside, 'secret.pdf')
    const linkPng = join(inside, 'link.png')
    const linkPdf = join(inside, 'link.pdf')
    await writeFile(secretPng, VALID_PNG_BYTES)
    await writeFile(secretPdf, MINIMAL_PDF_BYTES)

    let created = false
    try {
      await symlink(secretPng, linkPng, 'file')
      await symlink(secretPdf, linkPdf, 'file')
      created = true
    } catch {
      // Windows without Developer Mode may disallow file symlinks.
    }

    const service = new KbLocalOcrService({ disableAutoDiscovery: true })
    if (created) {
      const imgRes = await service.ocrImageFile(linkPng)
      expect(imgRes.ok).toBe(false)
      expect(imgRes.status).toBe('corrupt-image')
      expect(imgRes.error).toMatch(/symlink/i)

      const pdfRes = await service.ocrPdfPages(linkPdf, ['[Page 1]\n'])
      expect(pdfRes.ok).toBe(false)
      expect(pdfRes.status).toBe('corrupt-pdf')
      expect(pdfRes.error).toMatch(/symlink/i)
    }
    service.dispose()
  })

  it('retains fingerprints when removeFn fails so next sync retries ghost cleanup', async () => {
    const root = await makeTempDir('kb-watch-remove-retry-')
    const docPath = join(root, 'ephemeral.txt')
    await writeFile(docPath, 'temporary content')

    let failRemove = true
    const removeCalls: string[][] = []
    const watcher = new KbFolderWatcher({
      roots: [root],
      debounceMs: 20,
      pollIntervalMs: 0,
      extractText: async (p) => await readFile(p, 'utf8'),
      upsert: async () => undefined,
      remove: async (paths) => {
        removeCalls.push([...paths])
        if (failRemove) throw new Error('transient store failure')
      },
    })

    const s1 = await watcher.syncNow()
    expect(s1.indexed).toBe(1)

    await unlink(docPath)
    const s2 = await watcher.syncNow()
    expect(s2.errors).toBe(1)
    expect(s2.removed).toBe(0)
    expect(removeCalls).toHaveLength(1)

    // Store recovers -> next sync MUST retry removing the ghost entry.
    failRemove = false
    const s3 = await watcher.syncNow()
    expect(s3.errors).toBe(0)
    expect(s3.removed).toBe(1)
    expect(removeCalls).toHaveLength(2)

    // Third sync is now an idempotent no-op.
    const s4 = await watcher.syncNow()
    expect(s4.removed).toBe(0)
    expect(removeCalls).toHaveLength(2)
    watcher.dispose()
  })
})

describe('kb-watch-ocr i18n invariant', () => {
  it('defines strictly 21 locales with zero tr/hu entries', () => {
    const keys = Object.keys(KB_WATCH_OCR_STRINGS).sort()
    expect(keys).toHaveLength(21)
    expect(keys).not.toContain('tr')
    expect(keys).not.toContain('hu')
    const enKeys = Object.keys(KB_WATCH_OCR_STRINGS.en).sort()
    for (const lang of keys) {
      const entry = KB_WATCH_OCR_STRINGS[lang as keyof typeof KB_WATCH_OCR_STRINGS]
      expect(Object.keys(entry).sort()).toEqual(enKeys)
    }
  })
})
