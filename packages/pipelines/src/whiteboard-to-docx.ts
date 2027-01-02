/**
 * Cross-modal pipeline: Whiteboard JSON / `.board` → structured Docs report
 * (report outline + Markdown + deterministic OOXML `.docx`).
 * Reuses `@genoffice/docx-engine` blank package and XML escaping helpers.
 */
import JSZip from 'jszip'
import { buildBlankDocx } from '@genoffice/docx-engine'
import { assertNotAborted, hasRtlText, sanitizeGeneratedTitle, stripIllegalXml } from './io'
import {
  parseWhiteboard,
  type BoardEdge,
  type BoardNode,
  type BoardPageModel,
  type DiagramKind,
  type HierarchyNode,
  type ParsedWhiteboard,
} from './whiteboard-common'

export interface WhiteboardToDocxOptions {
  /** Override report title when the board title is absent. */
  title?: string
  /** Build binary DOCX bytes (default true). Set false for fast dry-run. */
  buildDocx?: boolean
  /** Cancellation signal checked between pages and before packaging. */
  signal?: AbortSignal
}

export interface DocxReportSection {
  heading: string
  level: number
  bullets: string[]
  table?: { headers: string[]; rows: string[][] }
  callout?: string
}

export interface DocxReportOutline {
  title: string
  diagramKind: DiagramKind
  summary: string
  sections: DocxReportSection[]
}

export interface WhiteboardToDocxStats {
  boardPages: number
  sections: number
  nodes: number
  edges: number
  lanes: number
  cyclesDetected: number
  diagramKind: DiagramKind
}

export interface WhiteboardToDocxResult {
  outline: DocxReportOutline
  markdown: string
  docx?: Uint8Array
  stats: WhiteboardToDocxStats
  warnings: string[]
  board: ParsedWhiteboard
}

const FIXED_CREATED_AT = new Date(0)

function escXml(value: string): string {
  return stripIllegalXml(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escAttr(value: string): string {
  return escXml(value).replace(/"/g, '&quot;')
}

function paraXml(
  text: string,
  opts: { style?: string; bold?: boolean; italic?: boolean; color?: string; bullet?: boolean; level?: number } = {},
): string {
  const rtl = hasRtlText(text)
  const pPrParts: string[] = []
  if (opts.style) pPrParts.push(`<w:pStyle w:val="${escAttr(opts.style)}"/>`)
  if (opts.bullet) {
    const ilvl = Math.max(0, Math.min(8, opts.level ?? 0))
    pPrParts.push(`<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="1"/></w:numPr>`)
  }
  if (rtl) pPrParts.push('<w:bidi/>')
  const pPr = pPrParts.length ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : ''

  const rPrParts: string[] = []
  if (opts.bold) rPrParts.push('<w:b/>')
  if (opts.italic) rPrParts.push('<w:i/>')
  if (opts.color) rPrParts.push(`<w:color w:val="${escAttr(opts.color)}"/>`)
  if (rtl) rPrParts.push('<w:rtl/>')
  const rPr = rPrParts.length ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : ''

  return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escXml(text)}</w:t></w:r></w:p>`
}

function tableXml(headers: string[], rows: string[][]): string {
  const colCount = Math.max(1, headers.length)
  const colWidth = Math.floor(9000 / colCount)
  const gridCols = Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join('')
  const renderRow = (cells: string[], isHeader: boolean) => {
    const trCells = cells.map((cell) => {
      const shd = isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="E2E8F0"/>' : ''
      const tcPr = `<w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/>${shd}</w:tcPr>`
      return `<w:tc>${tcPr}${paraXml(cell, isHeader ? { bold: true } : {})}</w:tc>`
    })
    return `<w:tr>${trCells.join('')}</w:tr>`
  }
  const borders =
    '<w:tblBorders>' +
    '<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
    '<w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
    '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
    '<w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
    '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
    '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>' +
    '</w:tblBorders>'
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/>${borders}</w:tblPr>` +
    `<w:tblGrid>${gridCols}</w:tblGrid>` +
    renderRow(headers, true) +
    rows.map((r) => renderRow(r, false)).join('') +
    '</w:tbl>'
  )
}

function relationText(edge: BoardEdge): string {
  const base = edge.relation.replace('_', ' ')
  return edge.bidirectional ? `${base} (bidirectional)` : base
}

function collectHierarchyBullets(nodes: HierarchyNode[], out: string[], depth = 0): void {
  for (const node of nodes) {
    const indent = '  '.repeat(Math.min(depth, 5))
    const rel = node.edgeLabel ? ` [${node.edgeLabel}]` : ''
    const lane = node.lane && depth === 0 ? ` (${node.lane})` : ''
    out.push(`${indent}- ${node.text}${rel}${lane}`)
    if (node.children.length > 0) {
      collectHierarchyBullets(node.children, out, depth + 1)
    }
  }
}

function buildSectionsForPage(page: BoardPageModel): DocxReportSection[] {
  const sections: DocxReportSection[] = []
  const nodeById = new Map<string, BoardNode>(page.nodes.map((n) => [n.id, n]))

  if (page.nodes.length === 0) {
    sections.push({
      heading: page.name,
      level: 2,
      bullets: ['This whiteboard page contains no diagram nodes.'],
    })
    return sections
  }

  // Hierarchy overview section.
  const hierBullets: string[] = []
  collectHierarchyBullets(page.hierarchy, hierBullets)
  sections.push({
    heading: `${page.name} — Structure (${page.diagramKind})`,
    level: 2,
    bullets: hierBullets,
    ...(page.cycleEdges.length > 0
      ? {
          callout: `Detected ${page.cycleEdges.length} cyclic connector(s). Cycles were broken deterministically during outline traversal so no nodes were dropped or duplicated.`,
        }
      : {}),
  })

  // Swimlane assignment table when lanes exist.
  if (page.lanes.length > 0) {
    const rows = page.lanes.map((lane) => {
      const items = lane.nodeIds
        .map((id) => nodeById.get(id)?.text ?? id)
        .join('; ')
      return [lane.title, lane.orientation, String(lane.nodeIds.length), items || '(empty)']
    })
    sections.push({
      heading: `${page.name} — Swimlanes`,
      level: 3,
      bullets: page.poolTitles.length > 0 ? [`Pool(s): ${page.poolTitles.join(', ')}`] : [],
      table: {
        headers: ['Lane', 'Orientation', 'Items', 'Nodes'],
        rows,
      },
    })
  }

  // Connector semantics table.
  if (page.edges.length > 0) {
    const rows = page.edges.map((e) => [
      nodeById.get(e.from)?.text ?? e.from,
      nodeById.get(e.to)?.text ?? e.to,
      relationText(e),
      e.label ?? '',
      e.isCycleEdge ? 'Yes' : 'No',
    ])
    sections.push({
      heading: `${page.name} — Connectors`,
      level: 3,
      bullets: [`Total directed connectors: ${page.edges.length}.`],
      table: {
        headers: ['From', 'To', 'Relation', 'Label', 'Cycle'],
        rows,
      },
    })
  }

  return sections
}

function outlineToMarkdown(outline: DocxReportOutline): string {
  const lines: string[] = [`# ${outline.title}`, '', outline.summary, '']
  for (const sec of outline.sections) {
    const hashes = '#'.repeat(Math.max(1, Math.min(6, sec.level)))
    lines.push(`${hashes} ${sec.heading}`, '')
    if (sec.callout) {
      lines.push(`> ${sec.callout}`, '')
    }
    for (const b of sec.bullets) {
      lines.push(b.trimStart().startsWith('- ') ? b : `- ${b}`)
    }
    if (sec.bullets.length > 0) lines.push('')
    if (sec.table) {
      const escCell = (s: string) => s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
      lines.push(`| ${sec.table.headers.map(escCell).join(' | ')} |`)
      lines.push(`| ${sec.table.headers.map(() => '---').join(' | ')} |`)
      for (const row of sec.table.rows) {
        lines.push(`| ${row.map(escCell).join(' | ')} |`)
      }
      lines.push('')
    }
  }
  return lines.join('\n').trimEnd() + '\n'
}

async function buildDocxBytes(outline: DocxReportOutline, signal?: AbortSignal): Promise<Uint8Array> {
  assertNotAborted(signal, 'initializing blank DOCX')
  const baseBytes = await buildBlankDocx({ createdAt: FIXED_CREATED_AT })
  const zip = await JSZip.loadAsync(baseBytes)
  const docXml = await zip.file('word/document.xml')!.async('string')
  const sectMatch = /<w:sectPr[\s\S]*?<\/w:sectPr>/.exec(docXml)
  const sectPr = sectMatch ? sectMatch[0] : ''

  const bodyParts: string[] = [
    paraXml(outline.title, { style: 'Title', bold: true }),
    paraXml(outline.summary, { italic: true, color: '475569' }),
  ]

  for (const sec of outline.sections) {
    assertNotAborted(signal, `rendering DOCX section ${sec.heading}`)
    const level = Math.max(1, Math.min(6, sec.level))
    bodyParts.push(paraXml(sec.heading, { style: `Heading${level}` }))
    if (sec.callout) {
      bodyParts.push(paraXml(sec.callout, { italic: true, color: '92400E' }))
    }
    for (const rawBullet of sec.bullets) {
      const leadingSpaces = rawBullet.length - rawBullet.trimStart().length
      const indentLevel = Math.min(5, Math.floor(leadingSpaces / 2))
      const text = rawBullet.trimStart().replace(/^-\s+/, '')
      bodyParts.push(paraXml(text, { bullet: true, level: indentLevel }))
    }
    if (sec.table) {
      bodyParts.push(tableXml(sec.table.headers, sec.table.rows))
      bodyParts.push(paraXml(''))
    }
  }

  const nextDocXml = docXml.replace(
    /<w:body>[\s\S]*<\/w:body>/,
    () => `<w:body>${bodyParts.join('')}${sectPr}</w:body>`,
  )
  zip.file('word/document.xml', nextDocXml, { date: FIXED_CREATED_AT })
  assertNotAborted(signal, 'compressing DOCX package')
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

/**
 * Converts a whiteboard JSON or `.board` document into a structured Docs report
 * outline, Markdown representation, and deterministic OOXML `.docx` bytes.
 */
export async function convertWhiteboardToDocx(
  input: string | unknown,
  opts: WhiteboardToDocxOptions = {},
): Promise<WhiteboardToDocxResult> {
  assertNotAborted(opts.signal, 'whiteboard-to-docx start')
  const board = parseWhiteboard(input, { signal: opts.signal, fallbackTitle: opts.title })
  const title = sanitizeGeneratedTitle(opts.title ?? board.title, 'Whiteboard Report')
  const totalNodes = board.pages.reduce((s, p) => s + p.nodes.length, 0)
  const totalEdges = board.pages.reduce((s, p) => s + p.edges.length, 0)
  const totalLanes = board.pages.reduce((s, p) => s + p.lanes.length, 0)
  const totalCycles = board.pages.reduce((s, p) => s + p.cycleEdges.length, 0)
  const diagramKind: DiagramKind = board.pages[0]?.diagramKind ?? 'empty'

  const sections = board.pages.flatMap((page) => buildSectionsForPage(page))
  const summary =
    `Generated from ${board.pages.length} whiteboard page(s) (${diagramKind}): ` +
    `${totalNodes} node(s), ${totalEdges} connector(s), ${totalLanes} swimlane(s)` +
    (totalCycles > 0 ? `, ${totalCycles} cycle(s) safely broken.` : '.')

  const outline: DocxReportOutline = {
    title,
    diagramKind,
    summary,
    sections,
  }
  const markdown = outlineToMarkdown(outline)
  const docx = opts.buildDocx !== false ? await buildDocxBytes(outline, opts.signal) : undefined

  return {
    outline,
    markdown,
    ...(docx ? { docx } : {}),
    stats: {
      boardPages: board.pages.length,
      sections: sections.length,
      nodes: totalNodes,
      edges: totalEdges,
      lanes: totalLanes,
      cyclesDetected: totalCycles,
      diagramKind,
    },
    warnings: [...board.warnings],
    board,
  }
}
