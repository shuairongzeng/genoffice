/**
 * Cross-modal pipeline: Markdown document → balanced Slides deck
 * (DeckOutline + DeckSpec + PPTX + stage-check + layout-audit).
 *
 * Splits sections by headings/bullets, estimates visual line budgets (CJK-aware),
 * automatically chunks overflowing sections (including 100KB single-heading docs),
 * and runs the existing `outline`, `stage-check`, and `auditDeck`/`layout-audit` checks.
 */
import { HeuristicMetrics, type FontMetricsProvider } from '@genoffice/pptx-render'
import {
  assertNotAborted,
  clampInt,
  hasRtlText,
  sanitizeGeneratedTitle,
  stripIllegalXml,
  truncateByVisualWidth,
  visualWidth,
  wrapTextToVisualWidth,
} from './io'
import { auditDeck, type DeckAuditPage } from './slides/audit-deck'
import { buildDeckPptx, MAX_DECK_PAGES, type DeckSpec } from './slides/deck-spec'
import { parseOutline, type DeckOutline, type OutlineIssue, type OutlinePage } from './slides/outline'
import { SPEC_CANVAS_H, SPEC_CANVAS_W, type PageSpec, type SpecElement } from './slides/page-spec'
import { checkPageAgainstOutline, offPaletteColors, stylePalette } from './slides/stage-check'

export interface MarkdownToSlidesOptions {
  /** Override deck title (defaults to first H1 heading or fallback). */
  title?: string
  /** Heading depth that triggers a new slide section (default 2: # and ##). */
  splitLevel?: number
  /** Maximum slides including cover and closing (clamped to MAX_DECK_PAGES = 60). */
  maxSlides?: number
  /** Maximum visual lines per slide body before chunking (default 14). */
  maxLinesPerSlide?: number
  /** Maximum bullet/block items per slide body before chunking (default 6). */
  maxItemsPerSlide?: number
  /** Build binary PPTX bytes (default true). Set false for fast dry-run. */
  buildPptx?: boolean
  /** Run layout audit on built PPTX (default true when buildPptx is true). */
  audit?: boolean
  /** Optional style sheet markdown whose #RRGGBB colors are checked via stage-check. */
  styleMarkdown?: string
  /** Optional font metrics provider; defaults to HeuristicMetrics. */
  fontMetrics?: FontMetricsProvider
  /** Cancellation signal checked during parsing, chunking, building, and auditing. */
  signal?: AbortSignal
}

export interface MarkdownSection {
  title: string
  level: number
  items: MarkdownItem[]
}

export type MarkdownItem =
  | { kind: 'bullet'; text: string; depth: number }
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; text: string; lang?: string }
  | { kind: 'quote'; text: string }
  | { kind: 'subheading'; text: string; level: number }

export interface MarkdownToSlidesStats {
  pages: number
  sections: number
  chunksCreated: number
  sourceChars: number
  sourceItems: number
  truncatedItems: number
  auditIssuesCount: number
}

export interface MarkdownToSlidesResult {
  outline: DeckOutline
  deckSpec: DeckSpec
  pptx?: Uint8Array
  audit?: DeckAuditPage[]
  outlineIssues: OutlineIssue[]
  stageCheckIssues: OutlineIssue[]
  offPalette: string[][]
  stats: MarkdownToSlidesStats
  warnings: string[]
}

const PALETTE = {
  coverBg: '#0F172A',
  bodyBg: '#FFFFFF',
  surface: '#F8FAFC',
  border: '#E2E8F0',
  primary: '#0F172A',
  secondary: '#334155',
  muted: '#64748B',
  subtitle: '#CBD5E1',
  accent: '#0EA5E9',
  codeBg: '#F1F5F9',
  white: '#FFFFFF',
} as const

const STYLE_SHEET_FALLBACK = `
Palette:
- ${PALETTE.coverBg} cover background
- ${PALETTE.bodyBg} body background
- ${PALETTE.surface} card surface
- ${PALETTE.border} border
- ${PALETTE.primary} primary text
- ${PALETTE.secondary} secondary text
- ${PALETTE.muted} muted text
- ${PALETTE.subtitle} dark-slide subtitle text
- ${PALETTE.accent} accent
- ${PALETTE.codeBg} code block surface
`

const BODY_LAYOUTS = [
  'three_column_cards',
  'two_column_comparison',
  'timeline_horizontal',
] as const

const MAX_ITEM_UNITS = 180
const LINE_WIDTH_UNITS = 74

function stripInlineMarkdown(text: string): string {
  return stripIllegalXml(text)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(?<!\w)__([^_]+)__(?!\w)/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/(?<!\w)_([^_]+)_(?!\w)/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Linear-time Markdown parser designed for safe handling of large or hostile
 * documents (e.g. 100KB single-heading input) without catastrophic regex
 * backtracking.
 */
export function parseMarkdownSections(
  markdown: string,
  opts: { splitLevel?: number; signal?: AbortSignal } = {},
): { docTitle?: string; sections: MarkdownSection[] } {
  assertNotAborted(opts.signal, 'parsing markdown')
  const splitLevel = clampInt(opts.splitLevel, 2, 1, 6)
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')

  let docTitle: string | undefined
  const sections: MarkdownSection[] = []
  let current: MarkdownSection | null = null
  let inFence = false
  let fenceMarker = ''
  let fenceLang = ''
  let fenceLines: string[] = []
  let paragraphBuf: string[] = []

  const ensureSection = (fallbackTitle = 'Overview', level = 1): MarkdownSection => {
    if (!current) {
      current = { title: fallbackTitle, level, items: [] }
      sections.push(current)
    }
    return current
  }

  const flushParagraph = () => {
    if (paragraphBuf.length === 0) return
    const text = stripInlineMarkdown(paragraphBuf.join(' '))
    paragraphBuf = []
    if (!text) return
    ensureSection().items.push({ kind: 'paragraph', text })
  }

  for (let i = 0; i < lines.length; i++) {
    if ((i & 255) === 0) assertNotAborted(opts.signal, 'scanning markdown lines')
    const rawLine = lines[i]!

    // Fenced code blocks: never interpret '#' inside code as headings.
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(rawLine.trimStart())
    if (inFence) {
      if (fenceMatch && fenceMatch[1]![0] === fenceMarker[0] && fenceMatch[1]!.length >= fenceMarker.length) {
        const snippet = fenceLines.slice(0, 6).join('\n')
        if (snippet.trim()) {
          ensureSection().items.push({
            kind: 'code',
            text: snippet,
            ...(fenceLang ? { lang: fenceLang } : {}),
          })
        }
        inFence = false
        fenceMarker = ''
        fenceLang = ''
        fenceLines = []
      } else if (fenceLines.length < 12) {
        fenceLines.push(stripIllegalXml(rawLine))
      }
      continue
    }
    if (fenceMatch) {
      flushParagraph()
      inFence = true
      fenceMarker = fenceMatch[1]!
      fenceLang = fenceMatch[2]!.trim().slice(0, 20)
      fenceLines = []
      continue
    }

    const trimmed = rawLine.trim()
    if (!trimmed) {
      flushParagraph()
      continue
    }

    // Horizontal rule acts as a soft separator.
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      flushParagraph()
      continue
    }

    // ATX heading.
    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed)
    if (headingMatch) {
      flushParagraph()
      const level = headingMatch[1]!.length
      const headingText = stripInlineMarkdown(headingMatch[2]!)
      if (!headingText) continue
      if (level === 1 && !docTitle) docTitle = headingText
      if (level <= splitLevel) {
        current = { title: headingText, level, items: [] }
        sections.push(current)
      } else {
        ensureSection().items.push({ kind: 'subheading', text: headingText, level })
      }
      continue
    }

    // Blockquote.
    const quoteMatch = /^>\s?(.*)$/.exec(trimmed)
    if (quoteMatch) {
      flushParagraph()
      const text = stripInlineMarkdown(quoteMatch[1]!)
      if (text) ensureSection().items.push({ kind: 'quote', text })
      continue
    }

    // Bullet or ordered list item.
    const listMatch = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/.exec(rawLine)
    if (listMatch) {
      flushParagraph()
      const depth = Math.min(3, Math.floor(listMatch[1]!.replace(/\t/g, '  ').length / 2))
      const text = stripInlineMarkdown(listMatch[2]!)
      if (text) ensureSection().items.push({ kind: 'bullet', text, depth })
      continue
    }

    // Table row: keep readable key-value text, skip delimiter rows.
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushParagraph()
      if (/^\|[\s:|-]+\|$/.test(trimmed)) continue
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => stripInlineMarkdown(c))
        .filter(Boolean)
      if (cells.length > 0) {
        ensureSection().items.push({ kind: 'bullet', text: cells.join(' · '), depth: 0 })
      }
      continue
    }

    paragraphBuf.push(trimmed)
  }

  flushParagraph()
  if (inFence && fenceLines.length > 0) {
    ensureSection().items.push({
      kind: 'code',
      text: fenceLines.slice(0, 6).join('\n'),
      ...(fenceLang ? { lang: fenceLang } : {}),
    })
  }

  return { ...(docTitle ? { docTitle } : {}), sections }
}

function estimateLines(item: MarkdownItem, maxWidthUnits: number): number {
  if (item.kind === 'code') return Math.min(6, Math.max(1, item.text.split('\n').length))
  return Math.max(1, wrapTextToVisualWidth(item.text, maxWidthUnits).length)
}

/**
 * Splits over-long items (such as a single 100KB paragraph with no newlines)
 * into balanced chunks that always fit on a slide body.
 */
function splitOversizedItem(item: MarkdownItem): MarkdownItem[] {
  if (item.kind === 'code') return [item]
  if (visualWidth(item.text) <= MAX_ITEM_UNITS) return [item]
  const wrapped = wrapTextToVisualWidth(item.text, MAX_ITEM_UNITS)
  return wrapped.map((chunk) => ({ ...item, text: chunk }))
}

interface SlideChunk {
  sectionTitle: string
  partIndex: number
  partCount: number
  items: MarkdownItem[]
}

function chunkSection(
  section: MarkdownSection,
  maxItems: number,
  maxLines: number,
): SlideChunk[] {
  const expanded = section.items.flatMap(splitOversizedItem)
  if (expanded.length === 0) {
    return [
      {
        sectionTitle: section.title,
        partIndex: 0,
        partCount: 1,
        items: [{ kind: 'paragraph', text: section.title }],
      },
    ]
  }
  const groups: MarkdownItem[][] = []
  let bucket: MarkdownItem[] = []
  let usedLines = 0
  for (const item of expanded) {
    const cost = estimateLines(item, LINE_WIDTH_UNITS)
    if (bucket.length > 0 && (bucket.length >= maxItems || usedLines + cost > maxLines)) {
      groups.push(bucket)
      bucket = []
      usedLines = 0
    }
    bucket.push(item)
    usedLines += cost
  }
  if (bucket.length > 0) groups.push(bucket)
  return groups.map((items, idx) => ({
    sectionTitle: section.title,
    partIndex: idx,
    partCount: groups.length,
    items,
  }))
}

function makeTextEl(
  x: number,
  y: number,
  w: number,
  h: number,
  text: string,
  opts: {
    sizePt?: number
    color?: string
    bold?: boolean
    italic?: boolean
    align?: 'left' | 'center' | 'right'
    valign?: 'top' | 'middle' | 'bottom'
  } = {},
): SpecElement {
  const align = opts.align ?? (hasRtlText(text) ? 'right' : 'left')
  return {
    type: 'text',
    x,
    y,
    w,
    h,
    valign: opts.valign ?? 'top',
    paragraphs: [
      {
        align,
        runs: [
          {
            text,
            sizePt: opts.sizePt ?? 15,
            color: opts.color ?? PALETTE.primary,
            ...(opts.bold ? { bold: true } : {}),
            ...(opts.italic ? { italic: true } : {}),
          },
        ],
      },
    ],
  }
}

function formatChunkLines(items: MarkdownItem[], maxLines: number): string {
  const lines: string[] = []
  for (const item of items) {
    if (lines.length >= maxLines) break
    const prefix =
      item.kind === 'bullet'
        ? `${'  '.repeat(item.depth)}• `
        : item.kind === 'quote'
          ? '❝ '
          : item.kind === 'subheading'
            ? '▸ '
            : ''
    const wrapped = wrapTextToVisualWidth(
      item.kind === 'code' ? item.text.replace(/\n/g, ' | ') : item.text,
      LINE_WIDTH_UNITS - prefix.length,
    )
    for (const [li, wline] of wrapped.entries()) {
      if (lines.length >= maxLines) break
      lines.push(li === 0 ? `${prefix}${wline}` : `${' '.repeat(prefix.length)}${wline}`)
    }
  }
  return lines.join('\n')
}

function buildCover(title: string, subtitle: string): { outline: OutlinePage; spec: PageSpec } {
  const safeTitle = truncateByVisualWidth(title, 54)
  return {
    outline: {
      title: safeTitle,
      type: 'cover',
      layout: 'cover_dark_minimal',
      brief: `Cover slide for ${safeTitle}. ${subtitle}.`,
      image_queries: [],
    },
    spec: {
      background: PALETTE.coverBg,
      elements: [
        { type: 'shape', shape: 'rect', x: 0, y: 0, w: 16, h: SPEC_CANVAS_H, fill: PALETTE.accent },
        makeTextEl(84, 210, 1080, 112, safeTitle, {
          sizePt: 40,
          bold: true,
          color: PALETTE.white,
          valign: 'middle',
        }),
        makeTextEl(84, 344, 980, 60, truncateByVisualWidth(subtitle, 96), {
          sizePt: 18,
          color: '#CBD5E1',
        }),
      ],
    },
  }
}

function buildChunkSlide(
  chunk: SlideChunk,
  layout: (typeof BODY_LAYOUTS)[number],
  maxLines: number,
  pageNumber: number,
): { outline: OutlinePage; spec: PageSpec } {
  const suffix = chunk.partCount > 1 ? ` (${chunk.partIndex + 1}/${chunk.partCount})` : ''
  const title = truncateByVisualWidth(`${chunk.sectionTitle}${suffix}`, 58)
  const hasCode = chunk.items.some((it) => it.kind === 'code')

  const elements: SpecElement[] = [
    { type: 'shape', shape: 'rect', x: 0, y: 0, w: SPEC_CANVAS_W, h: 6, fill: PALETTE.accent },
    makeTextEl(68, 42, 1140, 56, title, {
      sizePt: 26,
      bold: true,
      color: PALETTE.primary,
    }),
    {
      type: 'shape',
      shape: 'roundRect',
      x: 68,
      y: 120,
      w: SPEC_CANVAS_W - 136,
      h: 530,
      fill: hasCode ? PALETTE.codeBg : PALETTE.surface,
      stroke: { color: PALETTE.border, widthPt: 1 },
    },
  ]

  if (layout === 'two_column_comparison' && chunk.items.length >= 4 && !hasCode) {
    const mid = Math.ceil(chunk.items.length / 2)
    const leftText = formatChunkLines(chunk.items.slice(0, mid), maxLines)
    const rightText = formatChunkLines(chunk.items.slice(mid), maxLines)
    const colW = Math.floor((SPEC_CANVAS_W - 136 - 48 - 28) / 2)
    elements.push(
      makeTextEl(92, 148, colW, 474, leftText, {
        sizePt: 15,
        color: PALETTE.secondary,
      }),
      {
        type: 'shape',
        shape: 'rect',
        x: 92 + colW + 14,
        y: 152,
        w: 1,
        h: 460,
        fill: PALETTE.border,
      },
      makeTextEl(92 + colW + 28, 148, colW, 474, rightText, {
        sizePt: 15,
        color: PALETTE.secondary,
      }),
    )
  } else {
    const bodyText = formatChunkLines(chunk.items, maxLines)
    elements.push(
      makeTextEl(96, 148, SPEC_CANVAS_W - 192, 474, bodyText, {
        sizePt: 15,
        color: PALETTE.secondary,
      }),
    )
  }

  elements.push(
    makeTextEl(SPEC_CANVAS_W - 140, SPEC_CANVAS_H - 42, 72, 24, String(pageNumber), {
      sizePt: 11,
      color: PALETTE.muted,
      align: 'right',
    }),
  )

  const brief = `${title}: contains ${chunk.items.length} structured content item(s) extracted from Markdown.`
  return {
    outline: {
      title,
      type: 'content',
      layout,
      brief: brief.length >= 40 ? brief : `${brief} Balanced automatically for slide readability.`,
      image_queries: [],
    },
    spec: { background: PALETTE.bodyBg, elements },
  }
}

function buildClosing(title: string, summary: string): { outline: OutlinePage; spec: PageSpec } {
  const safeTitle = truncateByVisualWidth(title, 54)
  return {
    outline: {
      title: safeTitle,
      type: 'closing',
      layout: 'closing_thank_you',
      brief: `Closing slide summarizing the converted Markdown document: ${summary}.`,
      image_queries: [],
    },
    spec: {
      background: PALETTE.coverBg,
      elements: [
        { type: 'shape', shape: 'rect', x: 0, y: 0, w: 16, h: SPEC_CANVAS_H, fill: PALETTE.accent },
        makeTextEl(84, 240, 1080, 90, safeTitle, {
          sizePt: 36,
          bold: true,
          color: PALETTE.white,
          valign: 'middle',
        }),
        makeTextEl(84, 350, 980, 80, truncateByVisualWidth(summary, 110), {
          sizePt: 16,
          color: '#CBD5E1',
        }),
      ],
    },
  }
}

/**
 * Converts a Markdown document into balanced Slides with automatic overflow
 * chunking, running `parseOutline`, `checkPageAgainstOutline`,
 * `offPaletteColors`, and `auditDeck` (`layout-audit`).
 */
export async function convertMarkdownToSlides(
  markdown: string,
  opts: MarkdownToSlidesOptions = {},
): Promise<MarkdownToSlidesResult> {
  assertNotAborted(opts.signal, 'markdown-to-slides start')
  const source = typeof markdown === 'string' ? markdown : ''
  const maxSlides = clampInt(opts.maxSlides, MAX_DECK_PAGES, 2, MAX_DECK_PAGES)
  const maxItems = clampInt(opts.maxItemsPerSlide, 6, 1, 12)
  const maxLines = clampInt(opts.maxLinesPerSlide, 14, 4, 20)
  const warnings: string[] = []

  const parsed = parseMarkdownSections(source, {
    splitLevel: opts.splitLevel,
    signal: opts.signal,
  })
  const title = sanitizeGeneratedTitle(
    opts.title ?? parsed.docTitle ?? '',
    'Markdown Presentation',
  )

  if (parsed.sections.length === 0) {
    warnings.push('markdown input was empty; generated a minimal notice slide')
    parsed.sections.push({
      title: 'Empty Document',
      level: 2,
      items: [{ kind: 'paragraph', text: 'The source Markdown file contained no readable content.' }],
    })
  }

  const allChunks: SlideChunk[] = []
  let sourceItems = 0
  for (const section of parsed.sections) {
    assertNotAborted(opts.signal, `chunking section ${section.title}`)
    sourceItems += section.items.length
    allChunks.push(...chunkSection(section, maxItems, maxLines))
  }

  const maxBodySlides = maxSlides - 2
  let truncatedItems = 0
  if (allChunks.length > maxBodySlides) {
    const dropped = allChunks.slice(maxBodySlides)
    truncatedItems = dropped.reduce((s, c) => s + c.items.length, 0)
    warnings.push(
      `content exceeded ${maxSlides}-slide cap; kept first ${maxBodySlides} body slide(s) and omitted ${dropped.length} overflow chunk(s) (${truncatedItems} item(s))`,
    )
    allChunks.length = maxBodySlides
  }

  const cover = buildCover(
    title,
    `${parsed.sections.length} section(s) · ${allChunks.length} content slide(s) · ${source.length} source chars`,
  )
  const bodySlides = allChunks.map((chunk, i) =>
    buildChunkSlide(chunk, BODY_LAYOUTS[i % BODY_LAYOUTS.length]!, maxLines, i + 2),
  )
  const closing = buildClosing(
    'Document Summary',
    `${parsed.sections.length} section(s) organized into ${allChunks.length + 2} slide(s)` +
      (truncatedItems > 0 ? ` (${truncatedItems} item(s) omitted due to slide cap)` : ''),
  )

  const allSlides = [cover, ...bodySlides, closing]
  const outlineObj: DeckOutline = {
    topic: title,
    core_hook: `${title} transforms ${source.length} chars of Markdown into ${allSlides.length} balanced slides.`,
    pages: allSlides.map((s) => s.outline),
  }
  const outlineCheck = parseOutline(JSON.stringify(outlineObj))
  const outlineIssues = outlineCheck.ok
    ? outlineCheck.issues
    : [{ level: 'error' as const, message: outlineCheck.error }]

  const palette = stylePalette(opts.styleMarkdown ?? STYLE_SHEET_FALLBACK)
  const stageCheckIssues: OutlineIssue[] = []
  const offPalette: string[][] = []
  for (const [i, slide] of allSlides.entries()) {
    stageCheckIssues.push(
      ...checkPageAgainstOutline(
        { title: slide.outline.title, type: slide.outline.type, layout: slide.outline.layout },
        slide.spec,
        slide.outline,
        i,
      ),
    )
    offPalette.push(offPaletteColors(slide.spec, palette))
  }

  const deckSpec: DeckSpec = { pages: allSlides.map((s) => s.spec) }
  const shouldBuild = opts.buildPptx !== false
  let pptx: Uint8Array | undefined
  let audit: DeckAuditPage[] | undefined
  let auditIssuesCount = 0

  if (shouldBuild) {
    assertNotAborted(opts.signal, 'building markdown PPTX')
    const metrics = opts.fontMetrics ?? new HeuristicMetrics()
    const built = await buildDeckPptx(deckSpec, {
      fetchImage: async () => null,
      fontMetrics: metrics,
    })
    pptx = built.bytes
    assertNotAborted(opts.signal, 'auditing markdown PPTX')
    if (opts.audit !== false) {
      audit = await auditDeck(pptx, { metrics })
      auditIssuesCount = audit.reduce((sum, page) => sum + page.findings.length, 0)
      if (auditIssuesCount > 0) {
        warnings.push(`layout audit reported ${auditIssuesCount} issue(s) across ${audit.length} slide(s)`)
      }
    }
  }

  return {
    outline: outlineObj,
    deckSpec,
    ...(pptx ? { pptx } : {}),
    ...(audit ? { audit } : {}),
    outlineIssues,
    stageCheckIssues,
    offPalette,
    stats: {
      pages: allSlides.length,
      sections: parsed.sections.length,
      chunksCreated: allChunks.length,
      sourceChars: source.length,
      sourceItems,
      truncatedItems,
      auditIssuesCount,
    },
    warnings,
  }
}
