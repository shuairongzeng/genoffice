import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { XlsxRangeReadError, readXlsxChartSnapshot, readXlsxRange } from '../src/xlsx'

async function makeWorkbook(opts: { includeChart?: boolean } = {}): Promise<Uint8Array> {
  const zip = new JSZip()
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  )
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Q1" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`,
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`,
  )
  zip.file(
    'xl/sharedStrings.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>Region</t></si>
  <si><t>Revenue</t></si>
  <si><t>EMEA</t></si>
</sst>`,
  )
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
    <row r="3"><c r="A3" t="s"><v>2</v></c><c r="C3"><v>420</v></c></row>
    <row r="4"><c r="A4"><f>SUM(C3:C3)</f></c></row>
  </sheetData>
</worksheet>`,
  )
  if (opts.includeChart) {
    zip.file(
      'xl/charts/chart1.xml',
      `<?xml version="1.0" encoding="UTF-8"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>Sales Breakdown</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser>
          <c:idx val="0"/>
          <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>EMEA</c:v></c:pt><c:pt idx="1"><c:v>APAC</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>420</c:v></c:pt><c:pt idx="1"><c:v>310</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`,
    )
  }
  return zip.generateAsync({ type: 'uint8array' })
}

describe('readXlsxRange and readXlsxChartSnapshot', () => {
  it('reads sparse A1 ranges faithfully including shared strings and uncached formulas', async () => {
    const bytes = await makeWorkbook()
    const result = await readXlsxRange(bytes, {
      sheetName: 'Q1',
      startRow: 0,
      startCol: 0,
      endRow: 3,
      endCol: 2,
    })
    expect(result.rows).toEqual([
      ['Region', '', 'Revenue'],
      ['', '', ''],
      ['EMEA', '', '420'],
      ['=SUM(C3:C3)', '', ''],
    ])
  })

  it('extracts chart XML snapshots and surfaces structured errors', async () => {
    const bytes = await makeWorkbook({ includeChart: true })
    const chart = await readXlsxChartSnapshot(bytes, {
      sheetName: 'Q1',
      chartId: 'chart1',
    })
    expect(chart.rows).toEqual([
      ['Sales Breakdown', ''],
      ['Category', 'Q1'],
      ['EMEA', '420'],
      ['APAC', '310'],
    ])

    await expect(
      readXlsxRange(bytes, {
        sheetName: 'Missing',
        startRow: 0,
        startCol: 0,
        endRow: 0,
        endCol: 0,
      }),
    ).rejects.toMatchObject({ code: 'SHEET_NOT_FOUND' })

    const ac = new AbortController()
    ac.abort()
    await expect(
      readXlsxRange(bytes, {
        sheetName: 'Q1',
        startRow: 0,
        startCol: 0,
        endRow: 0,
        endCol: 0,
        signal: ac.signal,
      }),
    ).rejects.toBeInstanceOf(XlsxRangeReadError)
  })
})
