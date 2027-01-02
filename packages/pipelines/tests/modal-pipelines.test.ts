import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import type { IrPage, TableBlock, TextBlock } from '@genoffice/pdf2docx'
import {
  atomicWriteFile,
  convertIrPagesTablesToXlsx,
  convertMarkdownToSlides,
  convertPdfTablesToXlsx,
  convertWhiteboardToDocx,
  convertWhiteboardToSlides,
  hasRtlText,
  isAbortError,
  neutralizeFormulaCell,
  parseWhiteboard,
  PipelineError,
  sanitizeOutputPath,
  sanitizeSheetName,
  stripIllegalXml,
  wrapTextToVisualWidth,
} from '../src/index'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'genoffice-modal-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function textBlock(text: string, x0 = 0, y0 = 0, x1 = 100, y1 = 12): TextBlock {
  return {
    kind: 'text',
    box: { x0, y0, x1, y1 },
    align: 'left',
    firstLineIndentPt: 0,
    dir: 'ltr',
    lines: [
      {
        box: { x0, y0, x1, y1 },
        baseline: y0 + 2,
        endsWithHyphen: false,
        spans: [
          {
            text,
            box: { x0, y0, x1, y1 },
            fontSize: 10,
            bold: false,
            italic: false,
            color: '000000',
            fontFamily: 'Arial',
            dir: 'ltr',
            script: 'latin',
          },
        ],
      },
    ],
  }
}

function makeTable(
  rows: string[][],
  opts: {
    confidence?: number
    colWidthsPt?: number[]
    headerSpanFirst?: number
    vMergeSecondCol?: boolean
    x0?: number
    y0?: number
  } = {},
): TableBlock {
  const colCount = Math.max(1, ...rows.map((r) => r.length))
  const colWidthsPt = opts.colWidthsPt ?? Array.from({ length: colCount }, () => 100)
  const x0 = opts.x0 ?? 50
  const y0 = opts.y0 ?? 500
  return {
    kind: 'table',
    box: { x0, y0, x1: x0 + colWidthsPt.reduce((a, b) => a + b, 0), y1: y0 + rows.length * 24 },
    colWidthsPt,
    ...(opts.confidence !== undefined ? { confidence: opts.confidence } : {}),
    rows: rows.map((row, r) =>
      row.map((cellText, c) => {
        const isMergedHeader = r === 0 && c === 0 && (opts.headerSpanFirst ?? 1) > 1
        const isVMergeStart = opts.vMergeSecondCol && r === 1 && c === 1
        const isVMergeCont = opts.vMergeSecondCol && r === 2 && c === 1
        return {
          box: { x0: x0 + c * 100, y0: y0 + (rows.length - r - 1) * 24, x1: x0 + (c + 1) * 100, y1: y0 + (rows.length - r) * 24 },
          gridSpan: isMergedHeader ? opts.headerSpanFirst! : 1,
          ...(isVMergeStart ? { vMerge: 'restart' as const } : {}),
          ...(isVMergeCont ? { vMerge: 'continue' as const } : {}),
          blocks: isVMergeCont ? [] : [textBlock(cellText)],
        }
      }),
    ),
  }
}

function makeIrPage(index: number, blocks: TableBlock[]): IrPage {
  return {
    index,
    widthPt: 612,
    heightPt: 792,
    rotation: 0,
    blocks,
    degraded: false,
    scanned: false,
    hasStructTree: false,
  }
}

describe('io safety helpers', () => {
  it('blocks path traversal, null bytes, and reserved Windows device names', () => {
    const base = makeTempDir()
    expect(() => sanitizeOutputPath('../escape.pptx', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('sub/../../escape.xlsx', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('bad\0name.docx', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('CON.xlsx', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('CON .xlsx', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('NUL .pptx', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('com0.json', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('lpt1 .docx', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('NUL', base)).toThrow(PipelineError)
    expect(() => sanitizeOutputPath('report.pptx:hidden', base)).toThrow(PipelineError)
    expect(sanitizeOutputPath('nested/report.docx', base)).toBe(join(base, 'nested/report.docx'))
  })

  it('writes atomically and cleans up .part files on abort without corrupting existing target', () => {
    const dir = makeTempDir()
    const target = join(dir, 'output.txt')
    writeFileSync(target, 'original-content', 'utf8')

    const controller = new AbortController()
    controller.abort('user cancelled')
    expect(() => atomicWriteFile(target, 'partial-corrupt', { signal: controller.signal, baseDir: dir })).toThrow()
    expect(readFileSync(target, 'utf8')).toBe('original-content')
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([])

    atomicWriteFile(target, 'fresh-content', { baseDir: dir })
    expect(readFileSync(target, 'utf8')).toBe('fresh-content')
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([])
  })

  it('neutralizes formula/DDE injection payloads while preserving ordinary values', () => {
    const dangerous = [
      '=1+1',
      '=SUM(A1:A10)',
      '  =HYPERLINK("https://evil.example")',
      "+cmd|' /C calc'!A0",
      '+1+WEBSERVICE(A1)',
      '-1+HYPERLINK(A1)',
      '-(HYPERLINK(A1))',
      '@SUM(A1)',
      '\t=1+1',
      '\r=1+1',
      '\n=1+1',
      '+1+1',
      '-1+2',
      '+A1+B1',
      "cmd|' /C calc'!A0",
      '\u00A0=1+1',
      '\uFEFF=1+1',
    ]
    for (const payload of dangerous) {
      const res = neutralizeFormulaCell(payload)
      expect(res.neutralized, `expected neutralized: ${JSON.stringify(payload)}`).toBe(true)
      expect(res.value).toBe(`'${payload}`)
    }

    const safe = ['-$1,234.50', '-42.5', '- item', '@handle', '+86 138 0013 8000', 'Q3 Revenue']
    for (const value of safe) {
      const res = neutralizeFormulaCell(value)
      expect(res.neutralized, `expected safe: ${JSON.stringify(value)}`).toBe(false)
      expect(res.value).toBe(value)
    }
  })

  it('sanitizes and deduplicates Excel sheet names within 31 characters', () => {
    const used = new Set<string>()
    expect(sanitizeSheetName("Q3/Q4: Sales*Report? [2026]", used)).toBe('Q3_Q4_ Sales_Report_ _2026_')
    const long1 = sanitizeSheetName('A'.repeat(40), used)
    const long2 = sanitizeSheetName('A'.repeat(40), used)
    expect(long1.length).toBeLessThanOrEqual(31)
    expect(long2.length).toBeLessThanOrEqual(31)
    expect(long1).not.toBe(long2)
    expect(sanitizeSheetName("'''", used, 'Fallback')).toBe('Fallback')
  })

  it('strips illegal XML control chars and preserves Unicode/CJK/RTL', () => {
    expect(stripIllegalXml('Hello\u0000World\u0008!')).toBe('HelloWorld!')
    expect(hasRtlText('مرحبا بالعالم')).toBe(true)
    expect(hasRtlText('שלום עולם')).toBe(true)
    expect(hasRtlText('中文与 English')).toBe(false)
    const wrapped = wrapTextToVisualWidth('这是一段非常长的中文文本用于测试自动换行与切片能力', 12)
    expect(wrapped.length).toBeGreaterThan(2)
    expect(wrapped.join('')).toContain('中文文本')
  })
})

describe('whiteboard pipelines', () => {
  const mindmapBoard = {
    format: 'genoffice-whiteboard',
    version: 2,
    title: 'Product Roadmap 2026',
    pages: [
      {
        id: 'p1',
        name: 'Strategy Map',
        shapes: [
          { id: 'root', type: 'ellipse', x: 400, y: 200, width: 180, height: 80, color: '#dbeafe', text: 'Core Platform' },
          { id: 'b1', type: 'rectangle', x: 100, y: 100, width: 160, height: 60, color: '#bbf7d0', text: 'AI Copilot' },
          { id: 'b2', type: 'rectangle', x: 700, y: 100, width: 160, height: 60, color: '#fef08a', text: 'Enterprise Sync' },
          { id: 'c1', type: 'note', x: 100, y: 240, width: 160, height: 60, color: '#fed7aa', text: 'Citations & Memory' },
          { id: 'e1', type: 'arrow', x: 0, y: 0, width: 100, height: 10, color: '#334155', points: [{ x: 400, y: 200 }, { x: 260, y: 130 }], from: 'root', to: 'b1', ends: 'none' },
          { id: 'e2', type: 'arrow', x: 0, y: 0, width: 100, height: 10, color: '#334155', points: [{ x: 580, y: 200 }, { x: 700, y: 130 }], from: 'root', to: 'b2', ends: 'none' },
          { id: 'e3', type: 'arrow', x: 0, y: 0, width: 100, height: 10, color: '#334155', points: [{ x: 180, y: 160 }, { x: 180, y: 240 }], from: 'b1', to: 'c1', ends: 'none' },
        ],
      },
    ],
  }

  const swimlaneBoard = {
    format: 'genoffice-whiteboard',
    version: 2,
    title: 'Release Approval Flow',
    pages: [
      {
        id: 'p1',
        name: 'Approval Process',
        shapes: [
          { id: 'pool1', type: 'pool', group: 'g1', x: 0, y: 0, width: 900, height: 40, color: '#e2e8f0', text: 'Release Pipeline' },
          { id: 'lane1', type: 'lane', group: 'g1', x: 0, y: 40, width: 900, height: 160, color: '#f1f5f9', text: 'Engineering' },
          { id: 'lane2', type: 'lane', group: 'g1', x: 0, y: 200, width: 900, height: 160, color: '#f1f5f9', text: 'Security' },
          { id: 'n1', type: 'rectangle', x: 100, y: 90, width: 160, height: 60, color: '#dbeafe', text: 'Build Artifact' },
          { id: 'n2', type: 'rectangle', x: 400, y: 250, width: 160, height: 60, color: '#fecdd3', text: 'Audit Scan' },
          { id: 'n3', type: 'diamond', x: 660, y: 90, width: 120, height: 60, color: '#bbf7d0', text: 'Ship Release' },
          { id: 'a1', type: 'arrow', x: 0, y: 0, width: 10, height: 10, color: '#1e293b', points: [{ x: 260, y: 120 }, { x: 400, y: 280 }], from: 'n1', to: 'n2', label: 'submit' },
          { id: 'a2', type: 'arrow', x: 0, y: 0, width: 10, height: 10, color: '#1e293b', points: [{ x: 560, y: 280 }, { x: 660, y: 120 }], from: 'n2', to: 'n3', label: 'depends on approval' },
        ],
      },
    ],
  }

  const cyclicBoard = {
    title: 'Cyclic State Machine',
    nodes: [
      { id: 'a', text: 'Draft' },
      { id: 'b', text: 'Review' },
      { id: 'c', text: 'Revise' },
      { id: 'd', text: 'Self Check' },
    ],
    edges: [
      { from: 'a', to: 'b', label: 'submit' },
      { from: 'b', to: 'c', label: 'reject' },
      { from: 'c', to: 'a', label: 'retry' },
      { from: 'd', to: 'd', label: 'loop' },
    ],
  }

  it('converts mind-map and swimlane .board files to valid PPTX and DOCX', async () => {
    const slidesRes = await convertWhiteboardToSlides(mindmapBoard)
    expect(slidesRes.stats.diagramKind).toBe('mindmap')
    expect(slidesRes.stats.nodes).toBe(4)
    expect(slidesRes.stats.edges).toBe(3)
    expect(slidesRes.pptx).toBeDefined()
    expect(slidesRes.pptx!.byteLength).toBeGreaterThan(1000)
    expect(slidesRes.outlineIssues.filter((i) => i.level === 'error')).toEqual([])

    const swimSlides = await convertWhiteboardToSlides(swimlaneBoard)
    expect(swimSlides.stats.diagramKind).toBe('swimlane')
    expect(swimSlides.stats.lanes).toBe(2)
    expect(swimSlides.outline.pages.some((p) => p.title.includes('Engineering'))).toBe(true)
    expect(swimSlides.outline.pages.some((p) => p.title.includes('Security'))).toBe(true)

    const docxRes = await convertWhiteboardToDocx(swimlaneBoard)
    expect(docxRes.docx).toBeDefined()
    expect(docxRes.markdown).toContain('## Approval Process')
    expect(docxRes.markdown).toContain('Engineering')
    expect(docxRes.markdown).toContain('depends on approval')
    const zip = await JSZip.loadAsync(docxRes.docx!)
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toContain('Release Approval Flow')
    expect(xml).toContain('<w:tbl>')
    expect(xml).toContain('depends on')
  })

  it('breaks cyclic connector graphs and self-loops deterministically without losing nodes', async () => {
    const parsed = parseWhiteboard(cyclicBoard)
    const page = parsed.pages[0]!
    expect(page.nodes.length).toBe(4)
    expect(page.cycleEdges.length).toBeGreaterThanOrEqual(2)
    expect(page.orderedNodeIds.length).toBe(4)
    expect(parsed.warnings.some((w) => w.includes('cyclic'))).toBe(true)

    const slidesRes = await convertWhiteboardToSlides(cyclicBoard, { buildPptx: false })
    expect(slidesRes.stats.cyclesDetected).toBeGreaterThanOrEqual(2)
    expect(slidesRes.stats.nodes).toBe(4)

    const docxRes = await convertWhiteboardToDocx(cyclicBoard)
    expect(docxRes.markdown).toContain('Detected')
    expect(docxRes.markdown).toContain('Yes')
  })

  it('handles CJK, emoji, RTL, and empty boards gracefully', async () => {
    const rtlBoard = {
      title: 'خطة المشروع 项目路线图 🚀',
      nodes: [
        { id: 'n1', text: 'المرحلة الأولى 第一阶段' },
        { id: 'n2', text: 'تقييم الجودة 质量评审' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'next' }],
    }
    const docxRes = await convertWhiteboardToDocx(rtlBoard)
    const zip = await JSZip.loadAsync(docxRes.docx!)
    const xml = await zip.file('word/document.xml')!.async('string')
    expect(xml).toContain('<w:bidi/>')
    expect(xml).toContain('第一阶段')

    const emptySlides = await convertWhiteboardToSlides({ title: 'Empty', shapes: [] })
    expect(emptySlides.stats.diagramKind).toBe('empty')
    expect(emptySlides.stats.pages).toBe(3)

    // Replacement meta-sequences ($&, $', $`, $$) must not corrupt DOCX XML structure.
    const dollarBoard = {
      title: 'Finance $& Test',
      nodes: [
        { id: 'n1', text: "Cost $'evil$&here$$50" },
        { id: 'n2', text: 'Price $`prefix' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: '$&' }],
    }
    const dollarDocx = await convertWhiteboardToDocx(dollarBoard)
    const dollarZip = await JSZip.loadAsync(dollarDocx.docx!)
    const dollarXml = await dollarZip.file('word/document.xml')!.async('string')
    expect(dollarXml.match(/<w:body>/g)?.length).toBe(1)
    expect(dollarXml.match(/<\/w:document>/g)?.length).toBe(1)
    expect(dollarXml).toContain('Finance $&amp; Test')
    expect(dollarXml).toContain("Cost $'evil$&amp;here$$50")
    expect(dollarXml).toContain('Price $`prefix')

    await expect(convertWhiteboardToSlides('{bad json')).rejects.toThrow(PipelineError)
  })

  it('is idempotent across repeated executions and respects AbortSignal', async () => {
    const r1 = await convertWhiteboardToDocx(swimlaneBoard)
    const r2 = await convertWhiteboardToDocx(swimlaneBoard)
    expect(r1.markdown).toBe(r2.markdown)
    const z1 = await JSZip.loadAsync(r1.docx!)
    const z2 = await JSZip.loadAsync(r2.docx!)
    expect(await z1.file('word/document.xml')!.async('string')).toBe(
      await z2.file('word/document.xml')!.async('string'),
    )

    const s1 = await convertWhiteboardToSlides(mindmapBoard, { buildPptx: false })
    const s2 = await convertWhiteboardToSlides(mindmapBoard, { buildPptx: false })
    expect(s1.outline).toEqual(s2.outline)
    expect(s1.deckSpec).toEqual(s2.deckSpec)

    const ac = new AbortController()
    ac.abort('stop now')
    let caught: unknown
    try {
      await convertWhiteboardToSlides(mindmapBoard, { signal: ac.signal })
    } catch (err) {
      caught = err
    }
    expect(isAbortError(caught)).toBe(true)
  })
})

describe('markdown-to-slides pipeline', () => {
  it('splits balanced sections, ignores headings inside code fences, and runs stage/layout checks', async () => {
    const md = [
      '# Quarterly Engineering Review',
      '',
      '## Key Achievements',
      '- Shipped cross-modal pipelines',
      '- Reduced build latency by 35%',
      '- Improved Unicode and RTL rendering',
      '',
      '## Code Sample',
      '```bash',
      '# this comment is NOT a heading',
      'genoffice convert-pipeline board.board --format pptx',
      '```',
      '',
      '## Next Quarter',
      '| Initiative | Owner | Target |',
      '| --- | --- | --- |',
      '| PDF Tables | Core | Q2 |',
      '| Whiteboard Sync | App | Q2 |',
    ].join('\n')

    const res = await convertMarkdownToSlides(md)
    expect(res.stats.sections).toBe(4)
    expect(res.stats.pages).toBe(6)
    expect(res.outlineIssues.filter((i) => i.level === 'error')).toEqual([])
    expect(res.offPalette.every((p) => p.length === 0)).toBe(true)
    expect(res.audit).toBeDefined()
    expect(res.audit!.length).toBe(res.stats.pages)
    expect(res.pptx!.byteLength).toBeGreaterThan(1000)
  })

  it('handles empty Markdown and 100KB single-heading documents without hanging', async () => {
    const empty = await convertMarkdownToSlides('   \n\n  ')
    expect(empty.stats.pages).toBe(3)
    expect(empty.warnings.some((w) => w.includes('empty'))).toBe(true)

    const hugeLine = 'Performance tuning and deterministic layout chunking. '.repeat(2000)
    expect(hugeLine.length).toBeGreaterThan(100_000)
    const hugeDoc = `# Massive Single Heading\n\n${hugeLine}`
    const start = Date.now()
    const res = await convertMarkdownToSlides(hugeDoc, { maxSlides: 10, buildPptx: false })
    const elapsedMs = Date.now() - start
    expect(elapsedMs).toBeLessThan(5000)
    expect(res.stats.pages).toBeLessThanOrEqual(10)
    expect(res.stats.chunksCreated).toBeGreaterThan(1)
    expect(res.warnings.some((w) => w.includes('cap'))).toBe(true)
  })

  it('is idempotent and respects AbortSignal', async () => {
    const md = '# Title\n\n## Section\n- Alpha\n- Beta\n- Gamma\n- Delta\n'
    const a = await convertMarkdownToSlides(md, { buildPptx: false })
    const b = await convertMarkdownToSlides(md, { buildPptx: false })
    expect(a.outline).toEqual(b.outline)
    expect(a.deckSpec).toEqual(b.deckSpec)

    const ac = new AbortController()
    ac.abort('cancelled mid markdown')
    await expect(convertMarkdownToSlides(md, { signal: ac.signal })).rejects.toSatisfy(isAbortError)

    // Non-finite numeric options must fall back cleanly instead of producing NaN slide counts.
    const nanSafe = await convertMarkdownToSlides(md, {
      maxSlides: Number.NaN,
      maxItemsPerSlide: Number.POSITIVE_INFINITY,
      maxLinesPerSlide: Number.NaN,
      splitLevel: Number.NaN,
      buildPptx: false,
    })
    expect(Number.isFinite(nanSafe.stats.pages)).toBe(true)
    expect(nanSafe.stats.pages).toBeGreaterThanOrEqual(3)
  })
})

describe('pdf-tables-to-xlsx pipeline', () => {
  it('extracts multi-page tables with merges, neutralizes formula injections, and writes _Metadata', async () => {
    const page1 = makeIrPage(0, [
      makeTable(
        [
          ['Metric', 'Q1', 'Q2'],
          ['Revenue', '$1,250.00', '1850.5'],
          ['Discount', 'merged', '-42.5'],
          ['Rate', '12%', '0.5'],
          ['RiskFormula', '=1+1', "+cmd|' /C calc'!A0"],
          ['Sneaky', '-1+HYPERLINK("https://evil")', '@SUM(A1)'],
        ],
        { headerSpanFirst: 1, vMergeSecondCol: true },
      ),
    ])
    const page2 = makeIrPage(1, [
      makeTable(
        [
          ['区域', '说明', 'Payload'],
          ['华东', '正常文本 مرحبا 🚀', '\t=EVIL()'],
        ],
        { confidence: 0.91 },
      ),
    ])

    const res = await convertIrPagesTablesToXlsx([page1, page2], { sourceName: 'financial.pdf' })
    expect(res.xlsx).toBeDefined()
    expect(res.stats.pages).toBe(2)
    expect(res.stats.tablesExtracted).toBe(2)
    expect(res.stats.sheetsGenerated).toBe(3)
    expect(res.stats.neutralizedCells).toBe(5)
    expect(res.tables[0]?.detectionMode).toBe('lattice')
    expect(res.tables[0]?.mergedCells).toBe(1)
    expect(res.tables[1]?.detectionMode).toBe('stream')
    expect(res.tables[1]?.confidence).toBe(0.91)

    const zip = await JSZip.loadAsync(res.xlsx!)
    const workbookXml = await zip.file('xl/workbook.xml')!.async('string')
    expect(workbookXml).toContain('name="_Metadata"')
    expect(workbookXml).toContain('name="P1_T1"')
    expect(workbookXml).toContain('name="P2_T1"')

    const metaXml = await zip.file('xl/worksheets/sheet1.xml')!.async('string')
    expect(metaXml).toContain('financial.pdf')
    expect(metaXml).toContain('P1_T1')
    expect(metaXml).toContain('P2_T1')

    const sheet2Xml = await zip.file('xl/worksheets/sheet2.xml')!.async('string')
    // Neutralized payloads must appear as inline strings prefixed with apostrophe, NOT <f> formulas.
    expect(sheet2Xml).not.toContain('<f>')
    expect(sheet2Xml).toContain("'=1+1")
    expect(sheet2Xml).toContain("'+cmd|")
    expect(sheet2Xml).toContain("'-1+HYPERLINK")
    expect(sheet2Xml).toContain("'@SUM(A1)")
    // Ordinary numeric values remain numeric cells, and vMerge emits mergeCells.
    expect(sheet2Xml).toContain('<mergeCell ref="B2:B3"/>')
    expect(sheet2Xml).toContain('<v>1250</v>')
    expect(sheet2Xml).toContain('<v>1850.5</v>')
    expect(sheet2Xml).toContain('<v>-42.5</v>')
    expect(sheet2Xml).toContain('<v>0.12</v>')

    const sheet3Xml = await zip.file('xl/worksheets/sheet3.xml')!.async('string')
    expect(sheet3Xml).toContain('华东')
    expect(sheet3Xml).toContain('مرحبا')
    expect(sheet3Xml).toContain("'\t=EVIL()")
  })

  it('handles zero-table IR pages, corrupt/empty PDFs, idempotency, and AbortSignal', async () => {
    const emptyRes = await convertIrPagesTablesToXlsx([makeIrPage(0, [])])
    expect(emptyRes.stats.tablesExtracted).toBe(0)
    expect(emptyRes.stats.sheetsGenerated).toBe(1)
    expect(emptyRes.warnings.some((w) => w.includes('no tables'))).toBe(true)

    await expect(convertPdfTablesToXlsx(new Uint8Array(0))).rejects.toMatchObject({
      code: 'corrupt_pdf',
    })
    await expect(convertPdfTablesToXlsx(new Uint8Array([1, 2, 3]))).rejects.toMatchObject({
      code: 'missing_pdfium',
    })

    const ir = [makeIrPage(0, [makeTable([['A', 'B'], ['1', '2']])])]
    const r1 = await convertIrPagesTablesToXlsx(ir, { sourceName: 'same.pdf' })
    const r2 = await convertIrPagesTablesToXlsx(ir, { sourceName: 'same.pdf' })
    expect(r1.tables).toEqual(r2.tables)
    const z1 = await JSZip.loadAsync(r1.xlsx!)
    const z2 = await JSZip.loadAsync(r2.xlsx!)
    expect(await z1.file('xl/workbook.xml')!.async('string')).toBe(
      await z2.file('xl/workbook.xml')!.async('string'),
    )
    expect(await z1.file('xl/worksheets/sheet2.xml')!.async('string')).toBe(
      await z2.file('xl/worksheets/sheet2.xml')!.async('string'),
    )

    const ac = new AbortController()
    ac.abort('stop xlsx')
    await expect(convertIrPagesTablesToXlsx(ir, { signal: ac.signal })).rejects.toSatisfy(isAbortError)

    // Leading newline + bare DDE payloads must be neutralized cleanly.
    const sneakyIr = [makeIrPage(0, [makeTable([['A', 'B'], ['\n=1+1', "cmd|' /C calc'!A0"]])])]
    const sneakyRes = await convertIrPagesTablesToXlsx(sneakyIr, { buildXlsx: false })
    expect(sneakyRes.stats.neutralizedCells).toBe(2)

    // Very large tables (150k rows) must not overflow the call stack when computing column counts.
    const bigRow = [{ box: { x0: 0, y0: 0, x1: 100, y1: 12 }, gridSpan: 1, blocks: [] }]
    const bigTable: TableBlock = {
      kind: 'table',
      box: { x0: 0, y0: 0, x1: 100, y1: 12 },
      colWidthsPt: [100],
      rows: Array.from({ length: 150_000 }, () => bigRow),
    }
    const bigRes = await convertIrPagesTablesToXlsx([makeIrPage(0, [bigTable])], { buildXlsx: false })
    expect(bigRes.tables[0]?.rows).toBe(150_000)
    expect(bigRes.tables[0]?.cols).toBe(1)
  })
})
