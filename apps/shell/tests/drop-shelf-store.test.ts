import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DROP_SHELF_MAX_ITEMS,
  DROP_SHELF_MAX_SNIPPET_BYTES,
} from '../src/shared/desktop-widgets-api'
import { createDropShelfStore, dropShelfFilePath } from '../src/main/drop-shelf-store'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'genoffice-drop-shelf-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('drop-shelf-store', () => {
  it('persists atomically with owner-only mode (0o600 on POSIX) and leaves no temp files', async () => {
    const store = createDropShelfStore(dir)
    const res = await store.add({ content: 'hello world' })
    expect(res.ok).toBe(true)
    expect(res.items).toHaveLength(1)

    const files = readdirSync(dir)
    expect(files).toEqual(['drop-shelf.json'])
    if (process.platform !== 'win32') {
      const mode = statSync(dropShelfFilePath(dir)).mode & 0o777
      expect(mode).toBe(0o600)
    }
  })

  it('recovers cleanly from corrupt JSON, non-object shapes, and prototype pollution keys', async () => {
    const file = dropShelfFilePath(dir)
    writeFileSync(file, '{not valid json!!!', 'utf8')
    const store = createDropShelfStore(dir)
    expect(store.list()).toEqual([])

    writeFileSync(file, '{"__proto__":{"polluted":true},"items":"bad"}', 'utf8')
    expect(store.list()).toEqual([])
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    const addRes = await store.add({ content: 'after recovery' })
    expect(addRes.ok).toBe(true)
    expect(store.list()).toHaveLength(1)
  })

  it('rejects null, empty, whitespace-only, and invalid-kind inputs without crashing', async () => {
    const store = createDropShelfStore(dir)
    expect((await store.add(null)).ok).toBe(false)
    expect((await store.add(undefined)).ok).toBe(false)
    expect((await store.add({ content: '' })).code).toBe('empty')
    expect((await store.add({ content: '   \t\n  ' })).code).toBe('empty')
    expect((await store.add({ content: 123 as unknown as string })).code).toBe('invalid')
    expect((await store.add({ kind: 'script' as 'text', content: 'x' })).code).toBe('invalid')
    expect(store.list()).toEqual([])
  })

  it('blocks javascript:, vbscript:, data:, and file: URLs even when obfuscated', async () => {
    const store = createDropShelfStore(dir)
    const payloads = [
      'javascript:alert(1)',
      '  JaVa\tScRiPt:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
    ]
    for (const payload of payloads) {
      const res = await store.add({ content: payload })
      expect(res.ok, payload).toBe(false)
      expect(res.code, payload).toBe('unsafe_url')
    }
    const explicitBad = await store.add({ kind: 'url', content: 'ftp://example.com/file' })
    expect(explicitBad.ok).toBe(false)
    expect(explicitBad.code).toBe('unsafe_url')

    const validUrl = await store.add({ content: 'https://example.com/docs?q=1' })
    expect(validUrl.ok).toBe(true)
    expect(validUrl.item?.kind).toBe('url')
  })

  it('stores XSS/HTML payloads as inert plain-text snippets (never url/file)', async () => {
    const store = createDropShelfStore(dir)
    const xss = '<script>window.__xss=1</script><img src=x onerror="alert(1)">'
    const res = await store.add({ content: xss })
    expect(res.ok).toBe(true)
    expect(res.item?.kind).toBe('text')
    expect(res.item?.content).toBe(xss)
  })

  it('enforces the exact 500 KB snippet byte cap', async () => {
    const store = createDropShelfStore(dir)
    const exactLimit = 'a'.repeat(DROP_SHELF_MAX_SNIPPET_BYTES)
    const okRes = await store.add({ content: exactLimit })
    expect(okRes.ok).toBe(true)

    const overLimit = 'a'.repeat(DROP_SHELF_MAX_SNIPPET_BYTES + 1)
    const failRes = await store.add({ content: overLimit })
    expect(failRes.ok).toBe(false)
    expect(failRes.code).toBe('too_large')

    // Multi-byte UTF-8 snippet exceeding 500 KB bytes despite fewer chars.
    const multiByteOver = '中'.repeat(Math.ceil((DROP_SHELF_MAX_SNIPPET_BYTES + 3) / 3))
    expect((await store.add({ content: multiByteOver })).code).toBe('too_large')
  })

  it('rejects unsafe and missing file paths, and marks deleted staged files as missing', async () => {
    const store = createDropShelfStore(dir)
    const unsafe = [
      'relative/file.txt',
      '\\\\server\\share\\a.txt',
      'C:\\tmp\\bad\0name.txt',
      'C:\\tmp\\a\\..\\b.txt',
      '/tmp/a/../b.txt',
      'C:\\tmp\\CON.txt',
      'C:\\tmp\\NUL .docx',
      'C:\\tmp\\com0.json',
      'C:\\tmp\\lpt1 .md',
      'C:\\tmp\\note.txt:stream',
    ]
    for (const p of unsafe) {
      const res = await store.add({ kind: 'file', content: p })
      expect(res.ok, p).toBe(false)
      expect(res.code, p).toBe('unsafe_path')
    }

    const missingPath = join(dir, 'does-not-exist.docx')
    const missingRes = await store.add({ kind: 'file', content: missingPath })
    expect(missingRes.ok).toBe(false)
    expect(missingRes.code).toBe('missing_path')

    const existing = join(dir, 'staged.txt')
    writeFileSync(existing, 'hello', 'utf8')
    const okRes = await store.add({ kind: 'file', content: existing })
    expect(okRes.ok).toBe(true)
    expect(okRes.item?.missing).toBeUndefined()

    rmSync(existing)
    const afterDelete = store.list()
    expect(afterDelete).toHaveLength(1)
    expect(afterDelete[0]?.missing).toBe(true)
  })

  it('deduplicates repeated file and snippet drops (3x) and keeps count at 1', async () => {
    const store = createDropShelfStore(dir)
    const r1 = await store.add({ content: 'duplicate snippet' })
    const r2 = await store.add({ content: 'duplicate snippet' })
    const r3 = await store.add({ content: '  duplicate snippet  ' })
    expect(r1.ok && !r1.deduped).toBe(true)
    expect(r2.ok && r2.deduped).toBe(true)
    expect(r3.ok && r3.deduped).toBe(true)
    expect(store.list()).toHaveLength(1)

    const existing = join(dir, 'report.md')
    writeFileSync(existing, '# report', 'utf8')
    const f1 = await store.add({ kind: 'file', content: existing })
    const f2 = await store.add({ kind: 'file', content: existing })
    const f3 = await store.add({ kind: 'file', content: existing })
    expect(f1.ok && !f1.deduped).toBe(true)
    expect(f2.ok && f2.deduped).toBe(true)
    expect(f3.ok && f3.deduped).toBe(true)
    expect(store.list()).toHaveLength(2)
  })

  it('enforces max item cap, supports 50+ items, TTL expiration, and idempotent clear', async () => {
    let now = 1_000_000
    const store = createDropShelfStore(dir, { now: () => now, defaultTtlMs: 120_000 })
    const parallelAdds = Array.from({ length: 60 }, (_, i) =>
      store.add({ content: `snippet-${i}` }),
    )
    await Promise.all(parallelAdds)
    expect(store.list()).toHaveLength(60)

    for (let i = 60; i < DROP_SHELF_MAX_ITEMS; i += 1) {
      expect((await store.add({ content: `snippet-${i}` })).ok).toBe(true)
    }
    expect(store.list()).toHaveLength(DROP_SHELF_MAX_ITEMS)
    const overflow = await store.add({ content: 'one-too-many' })
    expect(overflow.ok).toBe(false)
    expect(overflow.code).toBe('cap_reached')

    // Advance past TTL: items expire automatically and pruneExpired cleans disk.
    now += 200_000
    expect(store.list()).toEqual([])
    const pruned = await store.pruneExpired()
    expect(pruned.removedCount).toBe(DROP_SHELF_MAX_ITEMS)

    await store.add({ content: 'keep-then-clear' })
    const c1 = await store.clear()
    const c2 = await store.clear()
    expect(c1.removedCount).toBe(1)
    expect(c2.removedCount).toBe(0)
    expect(store.list()).toEqual([])
  })
})
