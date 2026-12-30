import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import {
  blankWorkbook,
  cacheEmptyFormulaStrings,
  scanFormulaCaches,
} from '../src/formats/xlsx'

async function buildArchive(opts: { sheetXml: string; uppercaseRels?: boolean }): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await blankWorkbook('Data'))
  const sheetPath = Object.keys(zip.files).find((name) =>
    /^xl\/worksheets\/sheet\d+\.xml$/i.test(name),
  )!
  const sheet = await zip.file(sheetPath)!.async('string')
  zip.file(
    sheetPath,
    sheet.replace(/<sheetData\s*\/>|<sheetData>[\s\S]*?<\/sheetData>/, opts.sheetXml),
  )
  if (opts.uppercaseRels) {
    const rels = await zip.file('xl/_rels/workbook.xml.rels')!.async('string')
    zip.remove('xl/_rels/workbook.xml.rels')
    zip.file('xl/_rels/workbook.xml.RELS', rels)
  }
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }))
}

describe('xlsx recalc cache helpers (adversarial edge cases)', () => {
  it('treats self-closing <v/> on a t="str" formula cell as cached empty string', async () => {
    const buf = await buildArchive({
      sheetXml:
        '<sheetData><row r="1">' +
        '<c r="A1" t="str"><f>IF(1=0,"x","")</f><v/></c>' +
        '<c r="B1" t="str"><f>IF(1=0,"x","")</f><v></v></c>' +
        '<c r="C1"><f>1+1</f><v/></c>' +
        '<c r="D1" t="e"><f>1/0</f><v>#DIV/0!</v></c>' +
        '</row></sheetData>',
    })
    const scan = await scanFormulaCaches(buf)
    expect(scan.formulas).toBe(4)
    expect(scan.uncached).toEqual(['Data!C1'])
    expect(scan.errors).toEqual({ '#DIV/0!': ['Data!D1'] })
  })

  it('caches empty string formulas without corrupting adjacent self-closing cells and is idempotent', async () => {
    const buf = await buildArchive({
      sheetXml:
        '<sheetData><row r="1">' +
        '<c r="A1"/>' +
        '<c r="B1"><f>IF(1=0,"x","")</f><v></v></c>' +
        '<c r="C1"/>' +
        '<c r="D1" s="1"><f>IF(1=0,"y","")</f><v/></c>' +
        '</row></sheetData>',
    })
    const values = [
      {
        sheetName: 'Data',
        cells: [
          { row: 0, column: 1, value: '' },
          { row: 0, column: 3, value: '' },
        ],
      },
    ]
    const first = await cacheEmptyFormulaStrings(buf, values)
    expect(first).not.toBeNull()
    const scan1 = await scanFormulaCaches(first!)
    expect(scan1.formulas).toBe(2)
    expect(scan1.uncached).toEqual([])
    const zip1 = await JSZip.loadAsync(first!)
    const xml1 = await zip1.file('xl/worksheets/sheet1.xml')!.async('string')
    expect(xml1).toContain('<c r="A1"/>')
    expect(xml1).toContain('<c r="C1"/>')
    expect(xml1).toContain('<c r="B1" t="str"><f>IF(1=0,"x","")</f><v></v></c>')
    expect(xml1).toContain('<c r="D1" s="1" t="str"><f>IF(1=0,"y","")</f><v></v></c>')

    // Running a second time produces identical logical XML and keeps cache valid
    const second = await cacheEmptyFormulaStrings(first!, values)
    expect(second).not.toBeNull()
    const zip2 = await JSZip.loadAsync(second!)
    const xml2 = await zip2.file('xl/worksheets/sheet1.xml')!.async('string')
    expect(xml2).toBe(xml1)
    expect((await scanFormulaCaches(second!)).uncached).toEqual([])
  })

  it('handles uppercase workbook.xml.RELS in both scanFormulaCaches and cacheEmptyFormulaStrings', async () => {
    const buf = await buildArchive({
      uppercaseRels: true,
      sheetXml:
        '<sheetData><row r="1">' +
        '<c r="A1"><f>IF(1=0,"x","")</f><v></v></c>' +
        '<c r="B1"><f>2+2</f><v>4</v></c>' +
        '</row></sheetData>',
    })
    expect((await scanFormulaCaches(buf)).uncached).toEqual(['Data!A1'])
    const patched = await cacheEmptyFormulaStrings(buf, [
      { sheetName: 'Data', cells: [{ row: 0, column: 0, value: '' }] },
    ])
    expect(patched).not.toBeNull()
    const scan = await scanFormulaCaches(patched!)
    expect(scan.formulas).toBe(2)
    expect(scan.uncached).toEqual([])
  })
})
