import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { createPathGrants, isBesideDocument, sharedPathGrants } from '../src/path-grants'

describe('path-grants', () => {
  it('grants and checks resolved paths per view and releases on close', () => {
    const grants = createPathGrants()
    const doc = join(process.cwd(), 'sample.docx')
    grants.grant(10, [doc])
    expect(grants.has(10, doc)).toBe(true)
    expect(grants.has(11, doc)).toBe(false)
    grants.release(10)
    expect(grants.has(10, doc)).toBe(false)
  })

  it('rejects empty, overlong, NUL-bearing paths, and invalid webContents ids', () => {
    const grants = createPathGrants()
    grants.grant(-1, ['/tmp/a.docx'])
    grants.grant(1, ['', 'x'.repeat(5000), '/tmp/evil\0.docx'])
    expect(grants.has(-1, '/tmp/a.docx')).toBe(false)
    expect(grants.has(1, '/tmp/evil\0.docx')).toBe(false)
    expect(grants.has(1, '')).toBe(false)
  })

  it('evicts oldest entries past the per-view cap', () => {
    const grants = createPathGrants()
    for (let i = 0; i < 205; i++) {
      grants.grant(7, [`/tmp/file-${i}.docx`])
    }
    expect(grants.has(7, '/tmp/file-0.docx')).toBe(false)
    expect(grants.has(7, '/tmp/file-4.docx')).toBe(false)
    expect(grants.has(7, '/tmp/file-5.docx')).toBe(true)
    expect(grants.has(7, '/tmp/file-204.docx')).toBe(true)
  })

  it('shares a single process-wide ledger via globalThis symbol', () => {
    const a = sharedPathGrants()
    const b = sharedPathGrants()
    expect(a).toBe(b)
  })

  it('checks whether a path sits inside the open document directory tree', () => {
    const base = join(process.cwd(), 'folder')
    const doc = join(base, 'note.md')
    expect(isBesideDocument(doc, join(base, 'img.png'))).toBe(true)
    expect(isBesideDocument(doc, join(base, '..foo.png'))).toBe(true)
    expect(isBesideDocument(doc, join(base, 'sub', '..bar.md'))).toBe(true)
    expect(isBesideDocument(doc, join(base, 'sub', 'other.md'))).toBe(true)
    expect(isBesideDocument(doc, base)).toBe(false)
    expect(isBesideDocument(doc, join(base, '..'))).toBe(false)
    expect(isBesideDocument(doc, join(base, '..', 'outside.md'))).toBe(false)
    expect(isBesideDocument(doc, join(base, 'evil\0.png'))).toBe(false)
    expect(isBesideDocument(undefined, join(base, 'img.png'))).toBe(false)
  })
})
