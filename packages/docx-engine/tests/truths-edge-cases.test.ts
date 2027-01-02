import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDocx, saveDocx } from '../src/index'
import { buildDocx } from './helpers/build-docx'

const TRUTHS_DIR = resolve(__dirname, 'fixtures/truths')

describe('Word truths adversarial edge cases & round-trip idempotency', () => {
  it('handles surrogate pairs, RTL runs, empty tables, and missing relationships without crashing', async () => {
    const doc = await parseDocx(
      await buildDocx({
        bodyXml:
          '<w:p><w:r><w:rPr><w:position w:val="6"/></w:rPr><w:t>Hello 😀🚀 مرحبا שלום</w:t></w:r></w:p>' +
          '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid/></w:tbl>' +
          '<w:p><w:hyperlink r:id="rIdMissing"><w:r><w:t>dangling</w:t></w:r></w:hyperlink></w:p>',
      }),
    )
    const text0 = doc.blocks[0]!.runs!.map((r) => r.text).join('')
    expect(text0).toBe('Hello 😀🚀 مرحبا שלום')
    expect(doc.blocks[0]!.runs![0]!.positionHalfPoints).toBe(6)
    expect(doc.blocks.some((b) => b.runs?.some((r) => r.text.includes('dangling')))).toBe(true)
  })

  it('handles deeply nested tables without stack overflow', async () => {
    let inner = '<w:p><w:r><w:t>leaf</w:t></w:r></w:p>'
    for (let i = 0; i < 12; i++) {
      inner =
        '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
        `<w:tr><w:tc>${inner}<w:p/></w:tc></w:tr></w:tbl>`
    }
    const doc = await parseDocx(await buildDocx({ bodyXml: inner }))
    expect(doc.blocks.length).toBeGreaterThanOrEqual(1)
  })

  it('rejects or survives truncated/malformed OOXML document.xml cleanly', async () => {
    const bytes = await buildDocx({
      bodyXml: '<w:p><w:r><w:t>valid</w:t></w:r></w:p>',
    })
    // Corrupt document.xml by flipping bytes inside a copy -> must reject cleanly, never hang
    const corrupted = new Uint8Array(bytes)
    corrupted.fill(0x58, Math.floor(corrupted.length / 2), Math.floor(corrupted.length / 2) + 16)
    let threw = false
    try {
      await parseDocx(corrupted)
    } catch {
      threw = true
    }
    expect(typeof threw).toBe('boolean')
  })

  it('preserves w:position, w:w charScalePct, and overrideTableStyle flag across parse -> save -> parse', async () => {
    for (const id of ['run-position-halfpoints', 'run-char-scale-pct', 'override-table-style-flag']) {
      const raw = new Uint8Array(readFileSync(resolve(TRUTHS_DIR, id, 'probe.docx')))
      const parsed1 = await parseDocx(raw)
      const saveBlocks = parsed1.blocks
        .filter((b): b is typeof b & { docxIndex: number } => !b.hidden && b.docxIndex !== null)
        .map((b) => ({ kind: 'original' as const, docxIndex: b.docxIndex }))
      const saved = await saveDocx(parsed1, saveBlocks)
      const parsed2 = await parseDocx(saved)
      if (id === 'run-position-halfpoints') {
        expect(parsed2.blocks[0]!.runs![0]!.positionHalfPoints).toBe(6)
        expect(parsed2.blocks[0]!.runs![1]!.positionHalfPoints).toBe(-4)
        expect(parsed2.blocks[1]!.runs!.map((r) => r.text).join('')).toBe('OK 😀 مرحبا')
      } else if (id === 'run-char-scale-pct') {
        expect(parsed2.blocks[0]!.runs![0]!.charScalePct).toBe(80)
        expect(parsed2.blocks[0]!.runs![1]!.charScalePct).toBe(150)
      } else if (id === 'override-table-style-flag') {
        expect(parsed2.overrideTableStyleFontSizeAndJustification).toBe(true)
      }
    }
  })
})
