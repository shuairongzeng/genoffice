import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encryptOoxml } from '@genoffice/electron-utils'
import {
  LiveLinkService,
  createGrantBasedPathPolicy,
  sanitizeSnapshotRows,
} from './live-link-service'

async function buildSampleXlsx(
  sheets: Array<{
    name: string
    rows: Array<Array<string | number>>
    chart?: { id: string; title: string; categories: string[]; seriesName: string; values: number[] }
  }>,
): Promise<Buffer> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('\n')}
</Types>`,
  )
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  )
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('\n')}
  </sheets>
</workbook>`,
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join('\n')}
</Relationships>`,
  )

  const escapeXml = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  const colLetter = (col: number): string => {
    let s = ''
    let n = col + 1
    while (n > 0) {
      n -= 1
      s = String.fromCharCode(65 + (n % 26)) + s
      n = Math.floor(n / 26)
    }
    return s
  }

  for (let i = 0; i < sheets.length; i += 1) {
    const sheet = sheets[i]!
    const rowXml = sheet.rows
      .map((row, rIdx) => {
        const cells = row
          .map((val, cIdx) => {
            const ref = `${colLetter(cIdx)}${rIdx + 1}`
            if (typeof val === 'number') {
              return `<c r="${ref}"><v>${val}</v></c>`
            }
            return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`
          })
          .join('')
        return `<row r="${rIdx + 1}">${cells}</row>`
      })
      .join('')
    zip.file(
      `xl/worksheets/sheet${i + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData></worksheet>`,
    )

    if (sheet.chart) {
      const c = sheet.chart
      zip.file(
        `xl/charts/${c.id}.xml`,
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>${escapeXml(c.title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser>
          <c:idx val="0"/>
          <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>${escapeXml(c.seriesName)}</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:cat><c:strRef><c:strCache>${c.categories.map((cat, idx) => `<c:pt idx="${idx}"><c:v>${escapeXml(cat)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache>${c.values.map((v, idx) => `<c:pt idx="${idx}"><c:v>${v}</c:v></c:pt>`).join('')}</c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`,
      )
    }
  }
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('LiveLinkService', () => {
  let workDir: string
  let storePath: string
  let xlsxPath: string

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'genoffice-live-link-'))
    storePath = join(workDir, 'live-links.json')
    xlsxPath = join(workDir, 'budget.xlsx')
  })

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true })
  })

  it('registers, detects staleness, and atomically refreshes a linked range and chart', async () => {
    writeFileSync(
      xlsxPath,
      await buildSampleXlsx([
        {
          name: 'Summary',
          rows: [
            ['Region', 'Q1'],
            ['North', 120],
            ['South', 85],
          ],
          chart: {
            id: 'chart1',
            title: 'Regional Revenue',
            categories: ['North', 'South'],
            seriesName: 'Q1',
            values: [120, 85],
          },
        },
      ]),
    )

    const svc = new LiveLinkService({ storePath })
    const rangeReg = await svc.register({
      documentKey: 'doc-1',
      hostKind: 'docs',
      label: 'Q1 Table',
      sourcePath: xlsxPath,
      sheetName: 'Summary',
      targetType: 'range',
      range: 'B3:A1',
    })
    expect(rangeReg.ok).toBe(true)
    expect(rangeReg.entry?.range).toBe('A1:B3')
    expect(rangeReg.entry?.rows).toEqual([
      ['Region', 'Q1'],
      ['North', '120'],
      ['South', '85'],
    ])

    const chartReg = await svc.register({
      documentKey: 'doc-1',
      hostKind: 'slides',
      label: 'Revenue Chart',
      sourcePath: xlsxPath,
      sheetName: 'Summary',
      targetType: 'chart',
      chartId: 'chart1',
    })
    expect(chartReg.ok).toBe(true)
    expect(chartReg.entry?.rows[0]?.[0]).toBe('Regional Revenue')

    // Modify source workbook -> stale check detects change without overwriting cached rows.
    writeFileSync(
      xlsxPath,
      await buildSampleXlsx([
        {
          name: 'Summary',
          rows: [
            ['Region', 'Q1'],
            ['North', 250],
            ['South', 99],
          ],
          chart: {
            id: 'chart1',
            title: 'Regional Revenue',
            categories: ['North', 'South'],
            seriesName: 'Q1',
            values: [250, 99],
          },
        },
      ]),
    )

    const check = await svc.checkAll('doc-1')
    expect(check.summary.stale).toBe(2)
    expect(check.manifest.links[0]?.rows[1]?.[1]).toBe('120')

    const refreshed = await svc.refreshAll('doc-1')
    expect(refreshed.updatedCount).toBe(2)
    expect(refreshed.aborted).toBe(false)
    expect(refreshed.manifest.links[0]?.rows[1]?.[1]).toBe('250')
    expect(refreshed.manifest.links[1]?.rows[2]?.[1]).toBe('250')
    expect(refreshed.manifest.links[1]?.rows[3]?.[1]).toBe('99')
  })

  it('neutralizes CSV/formula injection payloads while recording risk counts', async () => {
    const clean = sanitizeSnapshotRows([
      [
        "=CMD|' /C calc'!A0",
        '+1+WEBSERVICE("http://evil")',
        '\r=SUM(1+1)',
        '\n=1+1',
        '+1+1',
        '-1+2',
        "cmd|' /C calc'!A0",
        '\u00A0=1+1',
        'Safe text',
        '-12.34',
        '$1,250.00',
        '+14.2%',
        '@handle',
        '- item',
      ],
    ])
    expect(clean.formulaRiskCount).toBe(8)
    expect(clean.rows[0]?.[0]).toBe("'=CMD|' /C calc'!A0")
    expect(clean.rows[0]?.[1]).toBe("'+1+WEBSERVICE(\"http://evil\")")
    expect(clean.rows[0]?.[2]).toBe("'\r=SUM(1+1)")
    expect(clean.rows[0]?.[3]).toBe("'\n=1+1")
    expect(clean.rows[0]?.[4]).toBe("'+1+1")
    expect(clean.rows[0]?.[5]).toBe("'-1+2")
    expect(clean.rows[0]?.[6]).toBe("'cmd|' /C calc'!A0")
    expect(clean.rows[0]?.[7]).toBe("'\u00A0=1+1")
    expect(clean.rows[0]?.[8]).toBe('Safe text')
    expect(clean.rows[0]?.[9]).toBe('-12.34')
    expect(clean.rows[0]?.[10]).toBe('$1,250.00')
    expect(clean.rows[0]?.[11]).toBe('+14.2%')
    expect(clean.rows[0]?.[12]).toBe('@handle')
    expect(clean.rows[0]?.[13]).toBe('- item')

    writeFileSync(
      xlsxPath,
      await buildSampleXlsx([
        {
          name: 'Data',
          rows: [['Payload'], ["=CMD|' /C calc'!A0"]],
        },
      ]),
    )
    const svc = new LiveLinkService({ storePath })
    const reg = await svc.register({
      documentKey: 'doc-inj',
      hostKind: 'docs',
      sourcePath: xlsxPath,
      sheetName: 'Data',
      targetType: 'range',
      range: 'A1:A2',
    })
    expect(reg.ok).toBe(true)
    expect(reg.entry?.formulaRiskCount).toBe(1)
    expect(reg.entry?.rows[1]?.[0]).toBe("'=CMD|' /C calc'!A0")
  })

  it('handles invalid ranges, path traversal, 50k cap, missing/corrupt/encrypted sources without wiping cache', async () => {
    const plainBytes = await buildSampleXlsx([
      { name: 'Sheet1', rows: [['Item', 'Value'], ['Alpha', 42]] },
    ])
    writeFileSync(xlsxPath, plainBytes)

    const svc = new LiveLinkService({ storePath })

    // Invalid range
    const badRange = await svc.register({
      documentKey: 'doc-err',
      hostKind: 'docs',
      sourcePath: xlsxPath,
      sheetName: 'Sheet1',
      targetType: 'range',
      range: 'Z99999:A-1',
    })
    expect(badRange.ok).toBe(false)
    expect(badRange.errorCode).toBe('INVALID_RANGE')

    // 50,000-cell cap
    const overCap = await svc.register({
      documentKey: 'doc-err',
      hostKind: 'docs',
      sourcePath: xlsxPath,
      sheetName: 'Sheet1',
      targetType: 'range',
      range: 'A1:E10001',
    })
    expect(overCap.ok).toBe(false)
    expect(overCap.errorCode).toBe('RANGE_TOO_LARGE')

    // Path traversal (raw unnormalized `..` segment so path.join does not strip it)
    const traversal = await svc.register({
      documentKey: 'doc-err',
      hostKind: 'docs',
      sourcePath: `${workDir}\\..\\escape.xlsx`,
      sheetName: 'Sheet1',
      targetType: 'range',
      range: 'A1:B2',
    })
    expect(traversal.ok).toBe(false)
    expect(traversal.errorCode).toBe('PATH_TRAVERSAL')

    // Register valid snapshot first
    const valid = await svc.register({
      documentKey: 'doc-err',
      hostKind: 'whiteboard',
      sourcePath: xlsxPath,
      sheetName: 'Sheet1',
      targetType: 'range',
      range: 'A1:B2',
    })
    expect(valid.ok).toBe(true)
    const linkId = valid.entry!.id
    const originalHash = valid.entry!.contentHash

    // Delete source -> missing, cached snapshot preserved
    unlinkSync(xlsxPath)
    const missingRes = await svc.refreshOne('doc-err', linkId)
    expect(missingRes.ok).toBe(false)
    expect(missingRes.errorCode).toBe('FILE_MISSING')
    expect(missingRes.preservedSnapshot).toBe(true)
    expect(missingRes.entry.rows).toEqual([['Item', 'Value'], ['Alpha', '42']])
    expect(missingRes.entry.contentHash).toBe(originalHash)

    // Corrupt workbook -> error, cached snapshot still preserved
    writeFileSync(xlsxPath, Buffer.from('not-a-zip-archive'))
    const corruptRes = await svc.refreshOne('doc-err', linkId)
    expect(corruptRes.ok).toBe(false)
    expect(corruptRes.errorCode).toBe('CORRUPT_WORKBOOK')
    expect(corruptRes.entry.rows).toEqual([['Item', 'Value'], ['Alpha', '42']])

    // Encrypted OOXML -> ENCRYPTED_WORKBOOK, cached snapshot still preserved
    writeFileSync(xlsxPath, encryptOoxml(plainBytes, 'secret123'))
    const encRes = await svc.refreshOne('doc-err', linkId)
    expect(encRes.ok).toBe(false)
    expect(encRes.errorCode).toBe('ENCRYPTED_WORKBOOK')
    expect(encRes.entry.rows).toEqual([['Item', 'Value'], ['Alpha', '42']])

    // Renamed/missing sheet -> SHEET_NOT_FOUND, cached snapshot still preserved
    writeFileSync(
      xlsxPath,
      await buildSampleXlsx([{ name: 'RenamedSheet', rows: [['X', 'Y']] }]),
    )
    const missingSheetRes = await svc.refreshOne('doc-err', linkId)
    expect(missingSheetRes.ok).toBe(false)
    expect(missingSheetRes.errorCode).toBe('SHEET_NOT_FOUND')
    expect(missingSheetRes.entry.rows).toEqual([['Item', 'Value'], ['Alpha', '42']])

    // Oversized source workbook -> FILE_TOO_LARGE, cached snapshot still preserved
    const tinySvc = new LiveLinkService({ storePath, maxFileBytes: 64 })
    const bigRes = await tinySvc.refreshOne('doc-err', linkId)
    expect(bigRes.ok).toBe(false)
    expect(bigRes.errorCode).toBe('FILE_TOO_LARGE')
    expect(bigRes.entry.rows).toEqual([['Item', 'Value'], ['Alpha', '42']])
  })

  it('enforces AbortSignal mid-refresh, preserves previous valid snapshot, and releases file handles', async () => {
    writeFileSync(
      xlsxPath,
      await buildSampleXlsx([
        { name: 'Sheet1', rows: [['K', 'V'], ['Initial', 1]] },
      ]),
    )

    const hookState: { release?: () => void } = {}
    let reachedHook = false
    const svc = new LiveLinkService({
      storePath,
      beforeReadLink: async (_entry, signal) => {
        if (!reachedHook) {
          reachedHook = true
          await new Promise<void>((resolve, reject) => {
            hookState.release = resolve
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          })
        }
      },
    })

    const reg = await svc.register({
      documentKey: 'doc-abort',
      hostKind: 'docs',
      sourcePath: xlsxPath,
      sheetName: 'Sheet1',
      targetType: 'range',
      range: 'A1:B2',
    })
    expect(reg.ok).toBe(true)
    const oldHash = reg.entry!.contentHash

    writeFileSync(
      xlsxPath,
      await buildSampleXlsx([
        { name: 'Sheet1', rows: [['K', 'V'], ['Updated', 999]] },
      ]),
    )

    const controller = new AbortController()
    const pending = svc.refreshAll('doc-abort', { signal: controller.signal })
    await new Promise((r) => setTimeout(r, 15))
    controller.abort()
    hookState.release?.()

    await expect(pending).rejects.toThrow(/aborted/i)

    // Snapshot remains intact and file is unlocked (can be overwritten and deleted).
    const after = svc.list('doc-abort')
    expect(after.links[0]?.contentHash).toBe(oldHash)
    expect(after.links[0]?.rows[1]?.[0]).toBe('Initial')

    unlinkSync(xlsxPath)
  })

  it('is idempotent with zero redundant writes and coalesces concurrent refreshAll calls', async () => {
    writeFileSync(
      xlsxPath,
      await buildSampleXlsx([
        { name: 'Sheet1', rows: [['A', 'B'], [1, 2]] },
      ]),
    )

    let readCalls = 0
    const svc = new LiveLinkService({
      storePath,
      beforeReadLink: async () => {
        readCalls += 1
        await new Promise((r) => setTimeout(r, 25))
      },
    })

    const reg = await svc.register({
      documentKey: 'doc-idem',
      hostKind: 'docs',
      sourcePath: xlsxPath,
      sheetName: 'Sheet1',
      targetType: 'range',
      range: 'A1:B2',
    })
    expect(reg.ok).toBe(true)
    const writesAfterReg = svc.getWriteCount()

    const r1 = await svc.refreshAll('doc-idem')
    const r2 = await svc.refreshAll('doc-idem')
    expect(r1.writes).toBe(0)
    expect(r2.writes).toBe(0)
    expect(r1.unchangedCount).toBe(1)
    expect(r2.manifest.links[0]?.contentHash).toBe(reg.entry!.contentHash)
    expect(svc.getWriteCount()).toBe(writesAfterReg)

    // Concurrent refreshAll coalesces into a single disk read pass.
    readCalls = 0
    const [c1, c2] = await Promise.all([
      svc.refreshAll('doc-idem'),
      svc.refreshAll('doc-idem'),
    ])
    expect(readCalls).toBe(1)
    expect(c1.coalesced || c2.coalesced).toBe(true)

    // Persisted store parses cleanly as valid JSON.
    const rawStore = JSON.parse(readFileSync(storePath, 'utf8')) as { version: number }
    expect(rawStore.version).toBe(1)
  })

  it('enforces path grants and denies ungranted reads', async () => {
    const otherDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'genoffice-ungranted-')))
    const secretXlsx = join(otherDir, 'secret.xlsx')
    try {
      writeFileSync(
        secretXlsx,
        await buildSampleXlsx([{ name: 'Sheet1', rows: [['Secret']] }]),
      )
      const grantedSet = new Set<string>()
      const policy = createGrantBasedPathPolicy({
        has: (wcId, p) => wcId === 7 && grantedSet.has(p),
      })
      const svc = new LiveLinkService({ storePath, pathPolicy: policy })
      const denied = await svc.register(
        {
          documentKey: 'doc-grant',
          hostKind: 'docs',
          sourcePath: secretXlsx,
          sheetName: 'Sheet1',
          targetType: 'range',
          range: 'A1',
        },
        { wcId: 7 },
      )
      expect(denied.ok).toBe(false)
      expect(denied.errorCode).toBe('PATH_DENIED')

      // Granting unlocks read access.
      grantedSet.add(secretXlsx)
      const allowed = await svc.register(
        {
          documentKey: 'doc-grant',
          hostKind: 'docs',
          sourcePath: secretXlsx,
          sheetName: 'Sheet1',
          targetType: 'range',
          range: 'A1',
        },
        { wcId: 7 },
      )
      expect(allowed.ok, JSON.stringify(allowed)).toBe(true)

      // Symlink test (best effort on Windows without Developer Mode).
      const linkPath = join(workDir, 'alias.xlsx')
      try {
        symlinkSync(secretXlsx, linkPath)
        grantedSet.delete(secretXlsx)
        grantedSet.add(linkPath)
        const symlinkDenied = await svc.register(
          {
            documentKey: 'doc-grant',
            hostKind: 'docs',
            sourcePath: linkPath,
            sheetName: 'Sheet1',
            targetType: 'range',
            range: 'A1',
          },
          { wcId: 7 },
        )
        expect(symlinkDenied.ok).toBe(false)
        expect(symlinkDenied.errorCode).toBe('PATH_DENIED')
      } catch {
        // Symlink creation may require elevation on Windows; skip cleanly.
      }
    } finally {
      rmSync(otherDir, { recursive: true, force: true })
    }
  })

  it('prevents lost updates and deleted-link resurrection across concurrent refreshAll, refreshOne, and remove', async () => {
    const pathA = join(workDir, 'a.xlsx')
    const pathB = join(workDir, 'b.xlsx')
    writeFileSync(pathA, await buildSampleXlsx([{ name: 'S', rows: [['A-v1']] }]))
    writeFileSync(pathB, await buildSampleXlsx([{ name: 'S', rows: [['B-v1']] }]))

    const gate: { releaseB?: () => void; reachedB: boolean; pausedOnce: boolean } = {
      reachedB: false,
      pausedOnce: false,
    }
    const svc = new LiveLinkService({
      storePath,
      beforeReadLink: async (entry) => {
        if (entry.sourcePath === pathB && !gate.pausedOnce) {
          gate.pausedOnce = true
          gate.reachedB = true
          await new Promise<void>((resolve) => {
            gate.releaseB = resolve
          })
        }
      },
    })

    const regA = await svc.register({
      documentKey: 'd1',
      hostKind: 'docs',
      sourcePath: pathA,
      sheetName: 'S',
      targetType: 'range',
      range: 'A1',
    })
    const regB = await svc.register({
      documentKey: 'd1',
      hostKind: 'slides',
      sourcePath: pathB,
      sheetName: 'S',
      targetType: 'range',
      range: 'A1',
    })
    expect(regA.ok && regB.ok).toBe(true)
    const idA = regA.entry!.id
    const idB = regB.entry!.id

    // Case 1: refreshAll reads A-v2, pauses on B; refreshOne updates A-v3; refreshAll resumes -> A-v3 wins.
    writeFileSync(pathA, await buildSampleXlsx([{ name: 'S', rows: [['A-v2']] }]))
    writeFileSync(pathB, await buildSampleXlsx([{ name: 'S', rows: [['B-v2']] }]))
    const batch1 = svc.refreshAll('d1')
    for (let i = 0; i < 40 && !gate.reachedB; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(gate.reachedB).toBe(true)

    writeFileSync(pathA, await buildSampleXlsx([{ name: 'S', rows: [['A-v3']] }]))
    const oneRes = await svc.refreshOne('d1', idA)
    expect(oneRes.entry.rows[0]?.[0]).toBe('A-v3')

    gate.releaseB?.()
    const allRes = await batch1
    expect(allRes.manifest.links.find((l) => l.id === idA)?.rows[0]?.[0]).toBe('A-v3')
    expect(allRes.manifest.links.find((l) => l.id === idB)?.rows[0]?.[0]).toBe('B-v2')

    // Case 2: refreshAll pauses on B; remove deletes A; B updates; refreshAll resumes -> A stays deleted.
    gate.reachedB = false
    gate.pausedOnce = false
    writeFileSync(pathB, await buildSampleXlsx([{ name: 'S', rows: [['B-v3']] }]))
    const batch2 = svc.refreshAll('d1')
    for (let i = 0; i < 40 && !gate.reachedB; i += 1) {
      await new Promise((r) => setTimeout(r, 10))
    }
    expect(gate.reachedB).toBe(true)

    svc.remove('d1', idA)
    gate.releaseB?.()
    const allRes2 = await batch2
    expect(allRes2.manifest.links.some((l) => l.id === idA)).toBe(false)
    expect(allRes2.manifest.links.find((l) => l.id === idB)?.rows[0]?.[0]).toBe('B-v3')
  })
})
