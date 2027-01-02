/**
 * Cross-modal pipeline: PDF structured tables → clean multi-sheet `.xlsx`.
 *
 * Reuses `@genoffice/pdf2docx` extraction & table-analysis IR (`extractIrDocument`
 * + `rebuild-xlsx` style/number/workbook builders), adds formula-injection
 * neutralization (on by default), deterministic sheet naming, and a `_Metadata`
 * worksheet tracing every table back to its source PDF page and bounding box.
 */
import {
  extractIrDocument,
  PdfLoadError,
  type IrPage,
  type PdfiumModule,
  type TableBlock,
  type TableCellBlock,
} from '@genoffice/pdf2docx'
import { parseCellValue } from '../../pdf2docx/src/rebuild-xlsx/numbers'
import { flattenBlockText, ptToColumnChars } from '../../pdf2docx/src/rebuild-xlsx/rebuild'
import {
  buildXlsxPackage,
  normalizeSheetSpec,
  StylePool,
  type CellStyleSpec,
  type SheetCell,
  type SheetSpec,
} from '../../pdf2docx/src/rebuild-xlsx/workbook'
import {
  assertNotAborted,
  neutralizeFormulaCell,
  PipelineError,
  sanitizeSheetName,
  stripIllegalXml,
} from './io'

export interface PdfTablesToXlsxOptions {
  /** Initialized PDFium module (required when input is raw PDF bytes). */
  pdfium?: PdfiumModule
  /** Password for encrypted PDFs. */
  password?: string
  /** Optional display filename recorded in `_Metadata`. */
  sourceName?: string
  /** Neutralize spreadsheet formula/DDE injection payloads (default true). */
  neutralizeFormulas?: boolean
  /** Include `_Metadata` summary worksheet (default true). */
  includeMetadataSheet?: boolean
  /** Build binary XLSX bytes (default true). Set false for fast dry-run. */
  buildXlsx?: boolean
  /** Optional page extraction progress callback (1-based page). */
  onProgress?: (page: number, total: number) => void
  /** Cancellation signal checked between pages and tables. */
  signal?: AbortSignal
}

export interface ExtractedTableMeta {
  sheetName: string
  /** 1-based PDF page number */
  sourcePage: number
  /** 1-based table index on that page */
  tableIndexOnPage: number
  rows: number
  cols: number
  mergedCells: number
  neutralizedCells: number
  confidence?: number
  detectionMode: 'lattice' | 'stream'
  headerPreview: string
  bboxPt: { x0: number; y0: number; x1: number; y1: number }
}

export interface PdfTablesToXlsxStats {
  pages: number
  tablesExtracted: number
  sheetsGenerated: number
  neutralizedCells: number
  totalCells: number
}

export interface PdfTablesToXlsxResult {
  xlsx?: Uint8Array
  tables: ExtractedTableMeta[]
  stats: PdfTablesToXlsxStats
  warnings: string[]
}

function colStartsOfRow(row: TableCellBlock[]): number[] {
  const starts: number[] = []
  let col = 0
  for (const cell of row) {
    starts.push(col)
    col += Math.max(1, cell.gridSpan)
  }
  return starts
}

function rowSpanOfCell(table: TableBlock, rowIdx: number, colStart: number): number {
  let span = 1
  for (let r = rowIdx + 1; r < table.rows.length; r++) {
    const row = table.rows[r]!
    const starts = colStartsOfRow(row)
    const idx = starts.indexOf(colStart)
    if (idx < 0 || row[idx]!.vMerge !== 'continue') break
    span++
  }
  return span
}

function colLetter(colIdx: number): string {
  let n = colIdx + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

function cellA1(row: number, col: number): string {
  return `${colLetter(col)}${row + 1}`
}

function tableCellText(cell: TableCellBlock): string {
  return stripIllegalXml(cell.blocks.map(flattenBlockText).join('\n'))
}

function buildTableSheet(
  table: TableBlock,
  pageNumber: number,
  tableIdx: number,
  sheetName: string,
  styles: StylePool,
  neutralizeFormulas: boolean,
): { sheet: SheetSpec; meta: ExtractedTableMeta; cellCount: number } {
  const cells: SheetCell[] = []
  const merges: string[] = []
  const colWidths = table.colWidthsPt.map((w) => Math.min(80, Math.max(8, ptToColumnChars(w))))
  let neutralizedCells = 0
  let cellCount = 0

  const headerBorderColor = table.borderColor ?? 'CBD5E1'
  const baseBorder = {
    top: headerBorderColor,
    right: headerBorderColor,
    bottom: headerBorderColor,
    left: headerBorderColor,
  }

  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r]!
    const starts = colStartsOfRow(row)
    for (let ci = 0; ci < row.length; ci++) {
      const cell = row[ci]!
      if (cell.vMerge === 'continue') continue
      const colStart = starts[ci]!
      const colSpan = Math.max(1, cell.gridSpan)
      const rowSpan = cell.vMerge === 'restart' ? rowSpanOfCell(table, r, colStart) : 1
      if (colSpan > 1 || rowSpan > 1) {
        merges.push(`${cellA1(r, colStart)}:${cellA1(r + rowSpan - 1, colStart + colSpan - 1)}`)
      }

      const rawText = tableCellText(cell)
      const trimmed = rawText.trim()
      const styleSpec: CellStyleSpec = {
        border: baseBorder,
        align: {
          vertical: cell.vAlign ?? 'center',
          wrapText: rawText.includes('\n') || rawText.length > 36,
        },
        ...(r === 0 ? { fill: cell.fill ?? 'E2E8F0', font: { bold: true } } : cell.fill ? { fill: cell.fill } : {}),
      }

      if (!trimmed) {
        cells.push({ row: r, col: colStart, styleId: styles.cellXf(styleSpec) })
        continue
      }

      // Always check formula injection on the raw untrimmed cell text BEFORE
      // numeric parsing so payloads like `=1+1`, `+SUM(A1)`, `-1+HYPERLINK(...)`,
      // `@CMD(...)`, and `\t=EVIL()` / `\r=EVIL()` stay safe literal text.
      if (neutralizeFormulas) {
        const guarded = neutralizeFormulaCell(rawText)
        if (guarded.neutralized) {
          neutralizedCells++
          cells.push({
            row: r,
            col: colStart,
            value: { kind: 'text', text: guarded.value },
            styleId: styles.cellXf(styleSpec),
          })
          cellCount++
          continue
        }
      }

      const parsed = parseCellValue(trimmed)
      if (parsed.kind === 'number') {
        cells.push({
          row: r,
          col: colStart,
          value: { kind: 'number', value: parsed.value },
          styleId: styles.cellXf({ ...styleSpec, numFmt: parsed.numFmt }),
        })
      } else {
        cells.push({
          row: r,
          col: colStart,
          value: { kind: 'text', text: rawText },
          styleId: styles.cellXf(styleSpec),
        })
      }
      cellCount++
    }
  }

  const headerPreview = (table.rows[0] ?? [])
    .map((c) => tableCellText(c).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 6)
    .join(' | ')
    .slice(0, 120)

  const sheet: SheetSpec = {
    name: sheetName,
    cells,
    colWidths,
    ...(merges.length > 0 ? { merges } : {}),
  }

  let maxCols = table.colWidthsPt.length
  for (const row of table.rows) {
    let rowCols = 0
    for (const c of row) rowCols += Math.max(1, c.gridSpan)
    if (rowCols > maxCols) maxCols = rowCols
  }
  const meta: ExtractedTableMeta = {
    sheetName,
    sourcePage: pageNumber,
    tableIndexOnPage: tableIdx,
    rows: table.rows.length,
    cols: maxCols,
    mergedCells: merges.length,
    neutralizedCells,
    ...(table.confidence !== undefined ? { confidence: Math.round(table.confidence * 1000) / 1000 } : {}),
    detectionMode: table.confidence !== undefined ? 'stream' : 'lattice',
    headerPreview,
    bboxPt: {
      x0: Math.round(table.box.x0 * 100) / 100,
      y0: Math.round(table.box.y0 * 100) / 100,
      x1: Math.round(table.box.x1 * 100) / 100,
      y1: Math.round(table.box.y1 * 100) / 100,
    },
  }
  return { sheet, meta, cellCount }
}

function buildMetadataSheet(
  sourceName: string,
  pageCount: number,
  tables: ExtractedTableMeta[],
  warnings: string[],
  styles: StylePool,
  neutralizeFormulas: boolean,
): SheetSpec {
  const safeText = (text: string) =>
    neutralizeFormulas ? neutralizeFormulaCell(text).value : text
  const headerStyle = styles.cellXf({
    fill: '0F172A',
    font: { bold: true, color: 'FFFFFF' },
    align: { vertical: 'center' },
  })
  const labelStyle = styles.cellXf({
    fill: 'F1F5F9',
    font: { bold: true },
    align: { vertical: 'center' },
  })
  const valueStyle = styles.cellXf({ align: { vertical: 'center', wrapText: true } })
  const numStyle = styles.cellXf({ numFmt: 'General', align: { vertical: 'center' } })

  const cells: SheetCell[] = []
  const putRow = (rowIdx: number, vals: Array<{ v: string | number; s: number }>) => {
    vals.forEach((item, colIdx) => {
      cells.push({
        row: rowIdx,
        col: colIdx,
        value:
          typeof item.v === 'number'
            ? { kind: 'number', value: item.v }
            : { kind: 'text', text: safeText(item.v) },
        styleId: item.s,
      })
    })
  }

  const totalNeutralized = tables.reduce((s, t) => s + t.neutralizedCells, 0)
  let r = 0
  putRow(r++, [
    { v: 'Source Document', s: labelStyle },
    { v: sourceName, s: valueStyle },
  ])
  putRow(r++, [
    { v: 'Total PDF Pages', s: labelStyle },
    { v: pageCount, s: numStyle },
  ])
  putRow(r++, [
    { v: 'Tables Extracted', s: labelStyle },
    { v: tables.length, s: numStyle },
  ])
  putRow(r++, [
    { v: 'Formula Injection Guard', s: labelStyle },
    { v: neutralizeFormulas ? 'Enabled' : 'Disabled', s: valueStyle },
  ])
  putRow(r++, [
    { v: 'Neutralized Cells', s: labelStyle },
    { v: totalNeutralized, s: numStyle },
  ])
  if (warnings.length > 0) {
    putRow(r++, [
      { v: 'Warnings', s: labelStyle },
      { v: warnings.join('; '), s: valueStyle },
    ])
  }
  r++ // Blank separator row.

  putRow(
    r++,
    [
      'Sheet',
      'Source Page',
      'Table #',
      'Rows',
      'Cols',
      'Merges',
      'Neutralized',
      'Mode',
      'Confidence',
      'BBox (pt)',
      'Header Preview',
    ].map((h) => ({ v: h, s: headerStyle })),
  )

  if (tables.length === 0) {
    putRow(r++, [{ v: 'No structured tables detected in source document.', s: valueStyle }])
  } else {
    for (const t of tables) {
      putRow(r++, [
        { v: t.sheetName, s: valueStyle },
        { v: t.sourcePage, s: numStyle },
        { v: t.tableIndexOnPage, s: numStyle },
        { v: t.rows, s: numStyle },
        { v: t.cols, s: numStyle },
        { v: t.mergedCells, s: numStyle },
        { v: t.neutralizedCells, s: numStyle },
        { v: t.detectionMode, s: valueStyle },
        { v: t.confidence !== undefined ? t.confidence : 'lattice', s: valueStyle },
        { v: `${t.bboxPt.x0},${t.bboxPt.y0}-${t.bboxPt.x1},${t.bboxPt.y1}`, s: valueStyle },
        { v: t.headerPreview, s: valueStyle },
      ])
    }
  }

  return {
    name: '_Metadata',
    cells,
    colWidths: [20, 12, 9, 8, 8, 9, 12, 10, 12, 26, 44],
  }
}

/**
 * Converts already-extracted `@genoffice/pdf2docx` IR pages into a multi-sheet
 * XLSX workbook (one worksheet per table plus optional `_Metadata`).
 */
export async function convertIrPagesTablesToXlsx(
  irPages: IrPage[],
  opts: Omit<PdfTablesToXlsxOptions, 'pdfium' | 'password' | 'onProgress'> = {},
): Promise<PdfTablesToXlsxResult> {
  assertNotAborted(opts.signal, 'pdf-tables-to-xlsx start')
  const neutralizeFormulas = opts.neutralizeFormulas !== false
  const includeMetadata = opts.includeMetadataSheet !== false
  const sourceName = opts.sourceName?.trim() || 'document.pdf'

  const styles = new StylePool()
  const usedNames = new Set<string>(includeMetadata ? ['_metadata'] : [])
  const tableSheets: SheetSpec[] = []
  const tables: ExtractedTableMeta[] = []
  const warnings: string[] = []
  let totalCells = 0

  for (const page of irPages) {
    assertNotAborted(opts.signal, `scanning tables on page ${page.index + 1}`)
    let tableIdx = 0
    for (const block of page.blocks) {
      if (block.kind !== 'table') continue
      tableIdx++
      const rawName = `P${page.index + 1}_T${tableIdx}`
      const sheetName = sanitizeSheetName(rawName, usedNames, 'Table')
      const { sheet, meta, cellCount } = buildTableSheet(
        block,
        page.index + 1,
        tableIdx,
        sheetName,
        styles,
        neutralizeFormulas,
      )
      tableSheets.push(sheet)
      tables.push(meta)
      totalCells += cellCount
    }
  }

  if (tables.length === 0) {
    warnings.push('no tables detected in PDF pages')
  }

  let sheets: SheetSpec[] = []
  if (includeMetadata) {
    sheets.push(
      buildMetadataSheet(sourceName, irPages.length, tables, warnings, styles, neutralizeFormulas),
    )
  }
  sheets.push(...tableSheets)
  if (sheets.length === 0) {
    // An OOXML workbook must contain at least one worksheet.
    sheets.push({ name: 'Empty', cells: [] })
  }

  const normalizedSheets = sheets.map((s) => {
    const res = normalizeSheetSpec(s)
    for (const w of res.warnings) warnings.push(`${s.name}: ${w}`)
    return res.sheet
  })
  sheets = normalizedSheets

  const neutralizedCells = tables.reduce((s, t) => s + t.neutralizedCells, 0)
  let xlsx: Uint8Array | undefined
  if (opts.buildXlsx !== false) {
    assertNotAborted(opts.signal, 'packaging XLSX workbook')
    xlsx = await buildXlsxPackage(sheets, styles)
  }

  return {
    ...(xlsx ? { xlsx } : {}),
    tables,
    stats: {
      pages: irPages.length,
      tablesExtracted: tables.length,
      sheetsGenerated: sheets.length,
      neutralizedCells,
      totalCells,
    },
    warnings,
  }
}

/**
 * Extracts structured tables from raw PDF bytes via `@genoffice/pdf2docx`
 * (`extractIrDocument`) and emits a clean multi-sheet `.xlsx` with formula
 * injection neutralization and source page metadata.
 */
export async function convertPdfTablesToXlsx(
  pdf: Uint8Array,
  opts: PdfTablesToXlsxOptions = {},
): Promise<PdfTablesToXlsxResult> {
  assertNotAborted(opts.signal, 'pdf-tables-to-xlsx start')
  if (!(pdf instanceof Uint8Array) || pdf.byteLength === 0) {
    throw new PipelineError('corrupt_pdf', 'PDF input is empty or not a valid byte buffer')
  }
  if (!opts.pdfium) {
    throw new PipelineError(
      'missing_pdfium',
      'A PDFium module instance is required to parse raw PDF bytes',
    )
  }

  let extracted
  try {
    extracted = extractIrDocument(pdf, {
      pdfium: opts.pdfium,
      cellData: true,
      ...(opts.password !== undefined ? { password: opts.password } : {}),
      onProgress: (page, total) => {
        assertNotAborted(opts.signal, `extracting PDF page ${page}/${total}`)
        opts.onProgress?.(page, total)
      },
    })
  } catch (err) {
    if (err instanceof PdfLoadError) {
      const code = err.code === 'password-required' ? 'password_required' : 'corrupt_pdf'
      throw new PipelineError(code, err.message, { cause: err })
    }
    throw err
  }

  const result = await convertIrPagesTablesToXlsx(extracted.irPages, opts)
  return {
    ...result,
    warnings: [...extracted.warnings, ...result.warnings],
  }
}
