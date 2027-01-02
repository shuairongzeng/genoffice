import { describe, expect, it } from 'vitest'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { foldCase } from '@genoffice/ui'
import {
  buildSearchIndex,
  findPatternsInIndex,
  rangeRects,
  searchInIndex,
  type SearchIndex,
} from '../src/renderer/search'

interface FakeItem {
  str?: string
  transform?: number[]
  width?: number
  height?: number
  hasEOL?: boolean
}

function fakeDoc(pages: FakeItem[][]): PDFDocumentProxy {
  return {
    numPages: pages.length,
    getPage: async (n: number) => ({
      getTextContent: async () => ({ items: pages[n - 1] }),
    }),
  } as unknown as PDFDocumentProxy
}

const item = (str: string, x: number, y: number, w: number, h: number): FakeItem => ({
  str,
  transform: [1, 0, 0, 1, x, y],
  width: w,
  height: h,
})

describe('buildSearchIndex', () => {
  it('concatenates item text per page and records char ranges', async () => {
    const doc = fakeDoc([[item('Hello ', 10, 700, 60, 12), item('World', 70, 700, 50, 12)]])
    const index = await buildSearchIndex(doc)
    expect(index).toHaveLength(1)
    expect(index[0]!.text).toBe('Hello World')
    expect(index[0]!.lower).toBe('hello world')
    expect(index[0]!.items).toEqual([
      { start: 0, end: 6, x: 10, y: 700, w: 60, h: 12 },
      { start: 6, end: 11, x: 70, y: 700, w: 50, h: 12 },
    ])
  })

  it('inserts newlines for hasEOL and skips empty/invalid items', async () => {
    const doc = fakeDoc([
      [
        { ...item('line1', 0, 0, 10, 10), hasEOL: true },
        { str: '', hasEOL: true }, // empty text still contributes the EOL
        { transform: [1, 0, 0, 1, 0, 0] }, // no str -> skipped entirely
        item('line2', 0, 0, 10, 10),
      ],
    ])
    const index = await buildSearchIndex(doc)
    expect(index[0]!.text).toBe('line1\n\nline2')
  })

  it('keeps text from an item that carries no transform', async () => {
    // Geometry is missing but the glyphs are real: dropping the text made the
    // item unsearchable while its hasEOL newline still shifted the line breaks.
    const doc = fakeDoc([
      [{ str: 'invisible', width: 40, height: 12, hasEOL: true }, item('Visible', 10, 700, 60, 12)],
    ])
    const index = await buildSearchIndex(doc)

    expect(index[0]!.text).toBe('invisible\nVisible')
    expect(index[0]!.lower).toBe('invisible\nvisible')
    // No box to highlight for the geometry-less item, but the following item's
    // char range still accounts for the text that was kept.
    expect(index[0]!.items).toEqual([{ start: 10, end: 17, x: 10, y: 700, w: 60, h: 12 }])
    expect(searchInIndex(index, 'Visible')).toHaveLength(1)
  })

  it('derives height from the transform when height is missing', async () => {
    const doc = fakeDoc([[{ str: 'x', transform: [1, 0, 3, 4, 0, 0], width: 5 }]])
    const index = await buildSearchIndex(doc)
    expect(index[0]!.items[0]!.h).toBe(5) // hypot(3, 4)
  })

  it('flags rotated runs and leaves upright ones unflagged', async () => {
    const doc = fakeDoc([
      [
        item('upright', 10, 700, 60, 12),
        { str: 'rotated', transform: [0, 12, -12, 0, 200, 400], width: 60, height: 12 },
      ],
    ])
    const index = await buildSearchIndex(doc)
    expect(index[0]!.items[0]!.rot).toBeUndefined()
    expect(index[0]!.items[1]!.rot).toBe(true)
  })

  it('synthetic italic shear (c \u2260 0, horizontal baseline) is not flagged as rotated', async () => {
    // ~12\u00b0 shear as writers emit for fake italics: b = 0, c = tan(12\u00b0) \u00d7 size
    const doc = fakeDoc([
      [{ str: 'emphasis', transform: [12, 0, 2.55, 12, 100, 700], width: 48, height: 12 }],
    ])
    const index = await buildSearchIndex(doc)
    expect(index[0]!.items[0]!.rot).toBeUndefined()
  })
})

describe('searchInIndex', () => {
  const entry = (text: string, items: SearchIndex[number]['items']): SearchIndex[number] => ({
    text,
    lower: foldCase(text),
    items,
  })

  it('returns empty for an empty query', () => {
    const index = [entry('abc', [{ start: 0, end: 3, x: 0, y: 0, w: 30, h: 10 }])]
    expect(searchInIndex(index, '')).toEqual([])
  })

  it('finds case-insensitive matches with interpolated rects', () => {
    const index = [entry('Hello World', [{ start: 0, end: 11, x: 0, y: 700, w: 110, h: 12 }])]
    const matches = searchInIndex(index, 'WORLD')
    expect(matches).toHaveLength(1)
    expect(matches[0]!.pageIndex).toBe(0)
    // 'World' spans chars 6..11 of 11 -> x from 60 to 110
    expect(matches[0]!.rects).toHaveLength(1)
    const [x1, y1, x2, y2] = matches[0]!.rects[0]!
    expect(x1).toBeCloseTo(60)
    expect(y1).toBe(700)
    expect(x2).toBeCloseTo(110)
    expect(y2).toBe(712)
  })

  it('spans multiple items with one rect per item', () => {
    const index = [
      entry('abcdef', [
        { start: 0, end: 3, x: 0, y: 0, w: 30, h: 10 },
        { start: 3, end: 6, x: 30, y: 0, w: 30, h: 10 },
      ]),
    ]
    const matches = searchInIndex(index, 'cd')
    expect(matches).toHaveLength(1)
    expect(matches[0]!.rects).toHaveLength(2)
    expect(matches[0]!.rects[0]).toEqual([20, 0, 30, 10])
    expect(matches[0]!.rects[1]).toEqual([30, 0, 40, 10])
  })

  it('reports every occurrence and the correct page index', () => {
    const index = [
      entry('nothing here', [{ start: 0, end: 12, x: 0, y: 0, w: 120, h: 10 }]),
      entry('foo bar foo', [{ start: 0, end: 11, x: 0, y: 0, w: 110, h: 10 }]),
    ]
    const matches = searchInIndex(index, 'foo')
    expect(matches).toHaveLength(2)
    expect(matches.every((m) => m.pageIndex === 1)).toBe(true)
  })

  it('skips matches falling in EOL-only gaps with no item coverage', () => {
    // '\n' at chars 5..6 belongs to no item -> no rects -> match dropped
    const index = [
      entry('hello\nworld', [
        { start: 0, end: 5, x: 0, y: 0, w: 50, h: 10 },
        { start: 6, end: 11, x: 0, y: -20, w: 50, h: 10 },
      ]),
    ]
    expect(searchInIndex(index, 'hello')).toHaveLength(1)
    expect(searchInIndex(index, 'world')).toHaveLength(1)
    // The match itself spans the newline; rects come from both surrounding items
    expect(searchInIndex(index, 'hello\nworld')[0]!.rects).toHaveLength(2)
  })

  it('caps results at 1000 matches', () => {
    const text = 'a'.repeat(2000)
    const index = [entry(text, [{ start: 0, end: 2000, x: 0, y: 0, w: 2000, h: 10 }])]
    expect(searchInIndex(index, 'a')).toHaveLength(1000)
  })

  it('keeps folded text the same length so rects stay aligned (dotted capital)', async () => {
    const doc = fakeDoc([[item('\u0130', 10, 700, 10, 12)]])
    const index = await buildSearchIndex(doc)
    expect(index[0]!.lower.length).toBe(index[0]!.text.length)
    const matches = searchInIndex(index, 'i')
    expect(matches).toHaveLength(0)
    expect(searchInIndex(index, '\u0130')).toHaveLength(1)
  })

  // issue #56 P1 #6: case-sensitive + whole-word find options (backward-compat alias)
  const page = (text: string): SearchIndex[number] =>
    entry(text, [{ start: 0, end: text.length, x: 0, y: 0, w: text.length * 10, h: 10 }])

  it('defaults keep the folded substring behavior with no options argument', () => {
    const index = [page('Contract contract CONTRACT')]
    expect(searchInIndex(index, 'contract')).toHaveLength(3)
    expect(searchInIndex(index, 'CONTRACT')).toHaveLength(3)
    expect(searchInIndex(index, 'contract', {})).toHaveLength(3)
  })

  it('caseSensitive matches only the exact case and still emits rects', () => {
    const index = [page('Contract contract CONTRACT')]
    const hits = searchInIndex(index, 'Contract', { caseSensitive: true })
    expect(hits).toHaveLength(1)
    expect(hits[0]!.rects).toHaveLength(1)
    expect(searchInIndex(index, 'contract', { caseSensitive: true })).toHaveLength(1)
    expect(searchInIndex(index, 'CONTRACT', { caseSensitive: true })).toHaveLength(1)
    expect(searchInIndex(index, 'Missing', { caseSensitive: true })).toHaveLength(0)
  })

  it('wholeWord rejects hits with letter/digit neighbors and accepts real boundaries', () => {
    const index = [page('cat catalog scat cat. concat cat')]
    expect(searchInIndex(index, 'cat', { wholeWord: true })).toHaveLength(3)
    expect(searchInIndex(index, 'cat')).toHaveLength(6)
  })

  it('wholeWord rejects digit neighbors too, not just letters', () => {
    const index = [page('cat 9cat cat7')]
    expect(searchInIndex(index, 'cat', { wholeWord: true })).toHaveLength(1)
  })

  it('wholeWord steps one char past a rejected hit so an overlapping valid hit still lands', () => {
    const index = [page('xa.a.a')]
    expect(searchInIndex(index, 'a.a', { wholeWord: true })).toHaveLength(1)
    const versions = [page('v1.1.1')]
    expect(searchInIndex(versions, '1.1', { wholeWord: true })).toHaveLength(1)
  })

  it('wholeWord treats underscore as a word character (Word-style boundary)', () => {
    const index = [page('cat_')]
    expect(searchInIndex(index, 'cat', { wholeWord: true })).toHaveLength(0)
    expect(searchInIndex(index, 'cat')).toHaveLength(1)
  })

  it('caseSensitive and wholeWord compose', () => {
    const index = [page('Cat cat CAT catcat')]
    expect(searchInIndex(index, 'cat', { caseSensitive: true, wholeWord: true })).toHaveLength(1)
    expect(searchInIndex(index, 'Cat', { caseSensitive: true, wholeWord: true })).toHaveLength(1)
    expect(searchInIndex(index, 'cat', { wholeWord: true })).toHaveLength(3)
  })
})

describe('searchInIndex \u2014 matchCase', () => {
  const entry = (text: string): SearchIndex[number] => ({
    text,
    lower: foldCase(text),
    items: [{ start: 0, end: text.length, x: 0, y: 0, w: text.length * 10, h: 10 }],
  })

  it('off by default: matches ignore case', () => {
    const index = [entry('Hello World')]
    expect(searchInIndex(index, 'hElLo WoRlD')).toHaveLength(1)
  })

  it('on: only exact-case hits are returned', () => {
    const index = [entry('Hello hello HELLO')]
    expect(searchInIndex(index, 'Hello', { matchCase: true })).toHaveLength(1)
    expect(searchInIndex(index, 'hello', { matchCase: true })).toHaveLength(1)
    expect(searchInIndex(index, 'HELLO', { matchCase: true })).toHaveLength(1)
  })

  it('on: the precomputed fold is bypassed (original text is searched)', () => {
    const index = [entry('\u0130stanbul istanbul')]
    // '\u0130'.toLowerCase() grows a dot; the fold keeps it length-stable, so the
    // case-sensitive scan over the original text finds plain 'istanbul' only
    expect(searchInIndex(index, 'istanbul', { matchCase: true })).toHaveLength(1)
    expect(searchInIndex(index, '\u0130stanbul', { matchCase: true })).toHaveLength(1)
  })

  it('combines with wholeWord', () => {
    const index = [entry('Word word Word')]
    expect(searchInIndex(index, 'word', { matchCase: true, wholeWord: true })).toHaveLength(1)
    expect(searchInIndex(index, 'Word', { matchCase: true, wholeWord: true })).toHaveLength(2)
  })
})

describe('searchInIndex \u2014 wholeWord', () => {
  const entry = (text: string): SearchIndex[number] => ({
    text,
    lower: foldCase(text),
    items: [{ start: 0, end: text.length, x: 0, y: 0, w: text.length * 10, h: 10 }],
  })

  it('off by default: substrings inside longer words match', () => {
    const index = [entry('word words wordy')]
    expect(searchInIndex(index, 'word')).toHaveLength(3)
  })

  it('on: hits glued into a longer word are rejected', () => {
    const index = [entry('word words wordy a word')]
    expect(searchInIndex(index, 'word', { wholeWord: true })).toHaveLength(2)
  })

  it('on: punctuation and digits delimit words', () => {
    const index = [entry('foo.bar foo-bar (foo) foo1')]
    expect(searchInIndex(index, 'foo', { wholeWord: true })).toHaveLength(3)
  })

  it('on: an underscore still counts as a word character', () => {
    const index = [entry('foo_bar foo')]
    expect(searchInIndex(index, 'foo', { wholeWord: true })).toHaveLength(1)
  })

  it('degrades to plain matching for CJK sequences (CJK has no word boundaries)', () => {
    const index = [entry('\u4e2d\u6587\u6d4b\u8bd5\u4e2d\u6587\u6d4b\u8bd5\u4e2d\u6587')]
    expect(searchInIndex(index, '\u4e2d\u6587', { wholeWord: true })).toHaveLength(3)
  })

  it('treats a CJK neighbour as a delimiter on the Latin side', () => {
    const index = [entry('\u4e2d\u6587word\u4e2d\u6587 word-word')]
    // 'word' glued between CJK counts as whole, and both halves of the
    // hyphen-delimited 'word-word' are whole words of their own
    expect(searchInIndex(index, 'word', { wholeWord: true })).toHaveLength(3)
  })

  it('still rejects Latin runs glued into longer Latin words next to CJK', () => {
    const index = [entry('\u4e2d\u6587wordy\u4e2d\u6587')]
    expect(searchInIndex(index, 'word', { wholeWord: true })).toHaveLength(0)
  })

  it('works across item boundaries where the hit spans two items', () => {
    const index = [
      {
        text: 'abc def',
        lower: 'abc def',
        items: [
          { start: 0, end: 4, x: 0, y: 0, w: 40, h: 10 },
          { start: 4, end: 7, x: 40, y: 0, w: 30, h: 10 },
        ],
      },
    ]
    expect(searchInIndex(index, 'def', { wholeWord: true })).toHaveLength(1)
    expect(searchInIndex(index, 'c d', { wholeWord: true })).toHaveLength(0)
  })
})

describe('rangeRects binary search & pattern rotation', () => {
  it('handles empty, zero-length, out-of-range, and gap queries safely', () => {
    const items: SearchIndex[number]['items'] = [
      { start: 0, end: 4, x: 0, y: 0, w: 40, h: 10 },
      { start: 6, end: 10, x: 60, y: 0, w: 40, h: 10 },
    ]
    expect(rangeRects([], 0, 5)).toEqual([])
    expect(rangeRects(items, 5, 5)).toEqual([])
    expect(rangeRects(items, 8, 2)).toEqual([])
    expect(rangeRects(items, 4, 6)).toEqual([])
    expect(rangeRects(items, 100, 120)).toEqual([])
    expect(rangeRects(items, -5, 2)).toEqual([[0, 0, 20, 10]])
    expect(rangeRects(items, 2, 8)).toEqual([
      [20, 0, 40, 10],
      [60, 0, 80, 10],
    ])
  })

  it('matches linear scan across 5,000 items with gaps and detects rotated pattern hits', () => {
    const items: SearchIndex[number]['items'] = []
    const chunks: string[] = []
    let pos = 0
    for (let i = 0; i < 5000; i++) {
      const s = i % 10 === 0 ? 'a@b.co' : 'word01'
      items.push({
        start: pos,
        end: pos + s.length,
        x: (i % 80) * 10,
        y: Math.floor(i / 80) * 12,
        w: 36,
        h: 10,
        ...(i === 20 ? { rot: true } : {}),
      })
      chunks.push(s, ' ')
      pos += s.length + 1
    }
    const text = chunks.join('')
    const index: SearchIndex = [{ text, lower: foldCase(text), items }]
    const hits = searchInIndex(index, 'a@b.co')
    expect(hits).toHaveLength(500)
    // Verify last hit matches direct linear formula
    const lastStart = text.lastIndexOf('a@b.co')
    const expected = items.filter((it) => it.end > lastStart && it.start < lastStart + 6)
    expect(hits[hits.length - 1]!.rects).toEqual(expected.map((it) => [it.x, it.y, it.x + it.w, it.y + it.h]))

    const patterns = findPatternsInIndex(index, ['email'])
    expect(patterns.length).toBeGreaterThanOrEqual(500)
    expect(patterns.some((p) => p.rotated === true)).toBe(true)
    expect(patterns.some((p) => !p.rotated)).toBe(true)
  })
})
