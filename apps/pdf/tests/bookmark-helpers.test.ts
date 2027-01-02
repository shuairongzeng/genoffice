import { describe, expect, it } from 'vitest'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { mutateBookmark, resolveOutlineForEdit, type BookmarkNode } from '../src/renderer/bookmark-helpers'

describe('mutateBookmark', () => {
  const sample: BookmarkNode[] = [
    {
      title: 'Chapter 1',
      pageIndex: 0,
      children: [
        { title: 'Section 1.1', pageIndex: 1 },
        { title: 'Section 1.2', pageIndex: 2 },
      ],
    },
    { title: 'Chapter 2', pageIndex: 3 },
  ]

  it('renames nested nodes immutably', () => {
    const next = mutateBookmark(sample, [0, 1], (n) => ({ ...n, title: 'Updated' }))
    expect(next[0]!.children![1]!.title).toBe('Updated')
    expect(sample[0]!.children![1]!.title).toBe('Section 1.2')
  })

  it('deletes nodes when fn returns null and leaves empty paths untouched', () => {
    const next = mutateBookmark(sample, [0, 0], () => null)
    expect(next[0]!.children).toHaveLength(1)
    expect(next[0]!.children![0]!.title).toBe('Section 1.2')
    expect(mutateBookmark(sample, [], () => null)).toEqual(sample)
  })
})

describe('resolveOutlineForEdit', () => {
  it('returns unresolvable for null document', async () => {
    expect(await resolveOutlineForEdit(null, [])).toEqual({ tree: [], unresolvable: true })
  })

  it('resolves numeric dests and flags URL/broken dests as unresolvable', async () => {
    const doc = {
      getPageIndex: async () => 2,
      getDestination: async () => null,
    } as unknown as PDFDocumentProxy
    const res = await resolveOutlineForEdit(doc, [
      { title: 'Good', dest: [4, { name: 'XYZ' }, 0, 720, null] },
      { title: 'External', url: 'https://example.com' },
      { title: 'Missing', dest: 'named-missing' },
    ])
    expect(res.unresolvable).toBe(true)
    expect(res.tree[0]!.pageIndex).toBe(4)
    expect(res.tree[0]!.top).toBe(720)
    expect(res.tree[1]!.pageIndex).toBe(0)
    expect(res.tree[2]!.pageIndex).toBe(0)
  })
})
