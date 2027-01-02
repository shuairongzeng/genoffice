/**
 * Cross-modal pipeline: Whiteboard JSON / `.board` → structured Slides deck
 * (DeckOutline + DeckSpec + PPTX + layout audit). Preserves hierarchy,
 * swimlane groupings, connector semantics, and safely reports cyclic graphs.
 */
import { HeuristicMetrics, type FontMetricsProvider } from '@genoffice/pptx-render'
import {
  assertNotAborted,
  clampInt,
  hasRtlText,
  sanitizeGeneratedTitle,
  truncateByVisualWidth,
  wrapTextToVisualWidth,
} from './io'
import { auditDeck, type DeckAuditPage } from './slides/audit-deck'
import { buildDeckPptx, MAX_DECK_PAGES, type DeckSpec } from './slides/deck-spec'
import { parseOutline, type DeckOutline, type OutlineIssue, type OutlinePage } from './slides/outline'
import { SPEC_CANVAS_H, SPEC_CANVAS_W, type PageSpec, type SpecElement } from './slides/page-spec'
import { checkPageAgainstOutline, offPaletteColors, stylePalette } from './slides/stage-check'
import {
  parseWhiteboard,
  type BoardEdge,
  type BoardNode,
  type BoardPageModel,
  type DiagramKind,
  type HierarchyNode,
  type ParsedWhiteboard,
} from './whiteboard-common'

export interface WhiteboardToSlidesOptions {
  /** Override deck title when the board title is absent or generic. */
  title?: string
  /** Maximum number of slides to emit (clamped to MAX_DECK_PAGES = 60). */
  maxSlides?: number
  /** Build binary PPTX bytes (default true). Set false for fast dry-run. */
  buildPptx?: boolean
  /** Run layout audit on built PPTX (default true when buildPptx is true). */
  audit?: boolean
  /** Optional style sheet markdown whose #RRGGBB colors are checked via stage-check. */
  styleMarkdown?: string
  /** Optional font metrics provider; defaults to HeuristicMetrics. */
  fontMetrics?: FontMetricsProvider
  /** Cancellation signal checked between slide generation stages. */
  signal?: AbortSignal
}

export interface WhiteboardToSlidesStats {
  pages: number
  boardPages: number
  nodes: number
  edges: number
  lanes: number
  cyclesDetected: number
  diagramKind: DiagramKind
  truncatedItems: number
}

export interface WhiteboardToSlidesResult {
  outline: DeckOutline
  deckSpec: DeckSpec
  pptx?: Uint8Array
  audit?: DeckAuditPage[]
  outlineIssues: OutlineIssue[]
  stageCheckIssues: OutlineIssue[]
  offPalette: string[][]
  stats: WhiteboardToSlidesStats
  warnings: string[]
  board: ParsedWhiteboard
}

const PALETTE = {
  coverBg: '#0F172A',
  bodyBg: '#F8FAFC',
  surface: '#FFFFFF',
  border: '#CBD5E1',
  primary: '#1E293B',
  secondary: '#475569',
  muted: '#64748B',
  accent: '#2563EB',
  accentSoft: '#DBEAFE',
  darkBorder: '#334155',
  darkAccentText: '#93C5FD',
  darkBodyText: '#E2E8F0',
  warningBg: '#FEF3C7',
  warningBorder: '#F59E0B',
  warningText: '#92400E',
  white: '#FFFFFF',
} as const

const STYLE_SHEET_FALLBACK = Object.values(PALETTE).join(' ')

const BODY_LAYOUTS = ['three_column_cards', 'two_column_comparison', 'timeline_horizontal'] as const
const ITEMS_PER_SLIDE = 6
const MAX_CONNECTOR_SLIDES = 4

interface SlideEntry {
  outline: OutlinePage
  spec: PageSpec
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
          },
        ],
      },
    ],
  }
}

function makeCard(
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string = PALETTE.surface,
  strokeColor: string = PALETTE.border,
): SpecElement {
  return {
    type: 'shape',
    shape: 'roundRect',
    x,
    y,
    w,
    h,
    fill,
    stroke: { color: strokeColor, widthPt: 1 },
  }
}

function flattenHierarchyLines(nodes: HierarchyNode[], maxLines: number): {
  lines: string[]
  truncated: number
} {
  const out: string[] = []
  let truncated = 0
  const walk = (item: HierarchyNode, depth: number) => {
    if (out.length >= maxLines) {
      truncated++
      return
    }
    const indent = '  '.repeat(Math.min(depth, 3))
    const edgePrefix = item.edgeLabel ? `[${truncateByVisualWidth(item.edgeLabel, 18)}] ` : ''
    const laneTag = item.lane && depth === 0 ? ` (${truncateByVisualWidth(item.lane, 18)})` : ''
    out.push(`${indent}• ${edgePrefix}${truncateByVisualWidth(item.text, 56)}${laneTag}`)
    for (const child of item.children) walk(child, depth + 1)
  }
  for (const root of nodes) walk(root, 0)
  return { lines: out, truncated }
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  if (items.length === 0) return []
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize))
  }
  return chunks
}

function pickLayout(bodyIdx: number): (typeof BODY_LAYOUTS)[number] {
  return BODY_LAYOUTS[bodyIdx % BODY_LAYOUTS.length]!
}

function relationLabel(rel: BoardEdge['relation']): string {
  switch (rel) {
    case 'flows_to':
      return 'flows to'
    case 'branches_to':
      return 'branches to'
    case 'depends_on':
      return 'depends on'
    case 'relates_to':
      return 'relates to'
  }
}

function buildCoverSlide(title: string, subtitle: string, statsLine: string): SlideEntry {
  const safeTitle = truncateByVisualWidth(title, 54)
  const elements: SpecElement[] = [
    { type: 'shape', shape: 'rect', x: 0, y: 0, w: 18, h: SPEC_CANVAS_H, fill: PALETTE.accent },
    makeTextEl(84, 180, 1080, 120, safeTitle, {
      sizePt: 40,
      bold: true,
      color: PALETTE.white,
      valign: 'middle',
    }),
    makeTextEl(84, 326, 980, 72, subtitle, {
      sizePt: 20,
      color: '#CBD5E1',
    }),
    makeCard(84, 460, 760, 64, '#1E293B', '#334155'),
    makeTextEl(108, 474, 712, 36, statsLine, {
      sizePt: 14,
      color: '#93C5FD',
      valign: 'middle',
    }),
  ]
  return {
    outline: {
      title: safeTitle,
      type: 'cover',
      layout: 'cover_dark_minimal',
      brief: `Cover slide introducing ${safeTitle}. ${subtitle}. Summary metrics: ${statsLine}.`,
      image_queries: [],
    },
    spec: { background: PALETTE.coverBg, elements },
  }
}

function buildBodyCardSlide(
  title: string,
  tag: string,
  items: Array<{ heading: string; body: string; badge?: string }>,
  layout: (typeof BODY_LAYOUTS)[number],
  warningNote?: string,
): SlideEntry {
  const safeTitle = truncateByVisualWidth(title, 58)
  const elements: SpecElement[] = [
    { type: 'shape', shape: 'rect', x: 0, y: 0, w: SPEC_CANVAS_W, h: 6, fill: PALETTE.accent },
    makeTextEl(64, 32, 360, 26, tag.toUpperCase(), {
      sizePt: 11,
      bold: true,
      color: PALETTE.accent,
    }),
    makeTextEl(64, 58, 1140, 56, safeTitle, {
      sizePt: 26,
      bold: true,
      color: PALETTE.primary,
    }),
  ]

  const contentTop = 136
  const contentBottom = warningNote ? 604 : 660
  const areaH = contentBottom - contentTop
  const areaW = SPEC_CANVAS_W - 128

  const cols = items.length <= 2 ? Math.max(1, items.length) : layout === 'two_column_comparison' ? 2 : 3
  const rows = Math.ceil(Math.max(1, items.length) / cols)
  const gapX = 20
  const gapY = 18
  const cardW = Math.floor((areaW - gapX * (cols - 1)) / cols)
  const cardH = Math.floor((areaH - gapY * (rows - 1)) / rows)

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    const col = i % cols
    const row = Math.floor(i / cols)
    const cx = 64 + col * (cardW + gapX)
    const cy = contentTop + row * (cardH + gapY)
    elements.push(makeCard(cx, cy, cardW, cardH))
    const headingText = truncateByVisualWidth(item.heading, Math.max(18, Math.floor(cardW / 12)))
    let textY = cy + 16
    if (item.badge) {
      elements.push(
        makeTextEl(cx + 18, textY, cardW - 36, 22, truncateByVisualWidth(item.badge, 24), {
          sizePt: 10,
          bold: true,
          color: PALETTE.accent,
        }),
      )
      textY += 24
    }
    elements.push(
      makeTextEl(cx + 18, textY, cardW - 36, 36, headingText, {
        sizePt: 15,
        bold: true,
        color: PALETTE.primary,
      }),
    )
    const bodyAvailH = Math.max(32, cy + cardH - (textY + 42) - 14)
    const maxLineUnits = Math.max(16, Math.floor((cardW - 36) / 8.5))
    const maxLines = Math.max(1, Math.floor(bodyAvailH / 22))
    const wrapped = wrapTextToVisualWidth(item.body, maxLineUnits).slice(0, maxLines)
    if (wrapped.length > 0) {
      elements.push(
        makeTextEl(cx + 18, textY + 40, cardW - 36, bodyAvailH, wrapped.join('\n'), {
          sizePt: 12,
          color: PALETTE.secondary,
        }),
      )
    }
  }

  if (warningNote) {
    elements.push(makeCard(64, 616, areaW, 50, PALETTE.warningBg, '#F59E0B'))
    elements.push(
      makeTextEl(84, 626, areaW - 40, 30, truncateByVisualWidth(warningNote, 110), {
        sizePt: 12,
        bold: true,
        color: PALETTE.warningText,
        valign: 'middle',
      }),
    )
  }

  const brief = `${safeTitle}: ${items
    .map((it) => it.heading)
    .join(', ')}. Structured into ${items.length} visual card(s) under ${tag}.`
  return {
    outline: {
      title: safeTitle,
      type: 'content',
      layout,
      brief: brief.length >= 40 ? brief : `${brief} Extracted directly from the whiteboard model.`,
      image_queries: [],
    },
    spec: { background: PALETTE.bodyBg, elements },
  }
}

function buildClosingSlide(title: string, bullets: string[]): SlideEntry {
  const safeTitle = truncateByVisualWidth(title, 54)
  const elements: SpecElement[] = [
    { type: 'shape', shape: 'rect', x: 0, y: 0, w: 18, h: SPEC_CANVAS_H, fill: PALETTE.accent },
    makeTextEl(84, 160, 1080, 76, safeTitle, {
      sizePt: 34,
      bold: true,
      color: PALETTE.white,
    }),
    makeCard(84, 266, 1080, 260, '#1E293B', '#334155'),
    makeTextEl(
      116,
      298,
      1016,
      200,
      bullets.map((b) => `• ${truncateByVisualWidth(b, 92)}`).join('\n'),
      {
        sizePt: 16,
        color: '#E2E8F0',
        valign: 'middle',
      },
    ),
  ]
  return {
    outline: {
      title: safeTitle,
      type: 'closing',
      layout: 'closing_cta',
      brief: `Closing slide summarizing ${bullets.length} key takeaways from ${safeTitle}.`,
      image_queries: [],
    },
    spec: { background: PALETTE.coverBg, elements },
  }
}

function buildSlidesForBoardPage(
  page: BoardPageModel,
  warnings: string[],
): { slides: SlideEntry[]; truncatedItems: number } {
  const slides: SlideEntry[] = []
  let truncatedItems = 0
  let bodyIdx = 0

  if (page.nodes.length === 0) {
    slides.push(
      buildBodyCardSlide(
        `${page.name} Overview`,
        page.diagramKind,
        [
          {
            heading: 'Empty canvas',
            body: 'No shapes or connectors were found on this whiteboard page.',
            badge: 'Info',
          },
        ],
        pickLayout(bodyIdx++),
      ),
    )
    return { slides, truncatedItems }
  }

  const nodeById = new Map<string, BoardNode>(page.nodes.map((n) => [n.id, n]))
  const cycleNote =
    page.cycleEdges.length > 0
      ? `Cycle notice: ${page.cycleEdges.length} cyclic connector(s) detected and broken cleanly during outline traversal.`
      : undefined

  // 1. Swimlane slides: group items by lane when lanes exist.
  if (page.lanes.length > 0) {
    for (const lane of page.lanes) {
      const laneNodes = lane.nodeIds
        .map((id) => nodeById.get(id))
        .filter((n): n is BoardNode => Boolean(n))
      const cards =
        laneNodes.length > 0
          ? laneNodes.map((n) => ({
              heading: n.text,
              body: `Type: ${n.type}${n.isCycleMember ? ' (cycle member)' : ''}${n.link ? ` | Link: ${n.link}` : ''}`,
              badge: lane.title,
            }))
          : [
              {
                heading: 'No assigned items',
                body: `Lane "${lane.title}" contains no shapes.`,
                badge: lane.title,
              },
            ]
      const chunks = chunkArray(cards, ITEMS_PER_SLIDE)
      for (const [ci, chunk] of chunks.entries()) {
        const suffix = chunks.length > 1 ? ` (${ci + 1}/${chunks.length})` : ''
        slides.push(
          buildBodyCardSlide(
            `Lane: ${lane.title}${suffix}`,
            `${page.name} · Swimlane`,
            chunk,
            pickLayout(bodyIdx++),
            ci === 0 ? cycleNote : undefined,
          ),
        )
      }
    }
    const unassigned = page.nodes.filter((n) => !n.lane)
    if (unassigned.length > 0) {
      const chunks = chunkArray(
        unassigned.map((n) => ({ heading: n.text, body: `Type: ${n.type}`, badge: 'Unassigned' })),
        ITEMS_PER_SLIDE,
      )
      for (const [ci, chunk] of chunks.entries()) {
        const suffix = chunks.length > 1 ? ` (${ci + 1}/${chunks.length})` : ''
        slides.push(
          buildBodyCardSlide(
            `${page.name} — Unassigned Items${suffix}`,
            'Swimlane',
            chunk,
            pickLayout(bodyIdx++),
          ),
        )
      }
    }
  } else if (page.hierarchy.length > 0) {
    // 2. Mind-map or flowchart hierarchy slides.
    const cards = page.hierarchy.flatMap((root) => {
      if (root.children.length === 0) {
        return [{ heading: root.text, body: `Node type: ${root.type}`, badge: 'Topic' }]
      }
      return root.children.map((child) => {
        const { lines, truncated } = flattenHierarchyLines(child.children, 6)
        truncatedItems += truncated
        const body =
          lines.length > 0
            ? lines.join('\n')
            : `Connected via ${relationLabel(child.relation ?? 'branches_to')}${child.edgeLabel ? ` (${child.edgeLabel})` : ''}`
        return {
          heading: child.text,
          body,
          badge: `${truncateByVisualWidth(root.text, 16)}`,
        }
      })
    })
    const chunks = chunkArray(cards, ITEMS_PER_SLIDE)
    for (const [ci, chunk] of chunks.entries()) {
      const suffix = chunks.length > 1 ? ` (${ci + 1}/${chunks.length})` : ''
      slides.push(
        buildBodyCardSlide(
          `${page.name} — Hierarchy${suffix}`,
          page.diagramKind,
          chunk,
          pickLayout(bodyIdx++),
          ci === 0 ? cycleNote : undefined,
        ),
      )
    }
  }

  // 3. Connector semantics slides (keeps explicit relationships and cycles visible).
  if (page.edges.length > 0) {
    const edgeCards = page.edges.map((e) => {
      const fromText = nodeById.get(e.from)?.text ?? e.from
      const toText = nodeById.get(e.to)?.text ?? e.to
      return {
        heading: `${truncateByVisualWidth(fromText, 22)} → ${truncateByVisualWidth(toText, 22)}`,
        body: `Relation: ${relationLabel(e.relation)}${e.label ? ` | Label: ${e.label}` : ''}${e.bidirectional ? ' | Bidirectional' : ''}`,
        badge: e.isCycleEdge ? 'Cycle Edge' : e.relation.replace('_', ' '),
      }
    })
    const maxEdges = ITEMS_PER_SLIDE * MAX_CONNECTOR_SLIDES
    const chunks = chunkArray(edgeCards, ITEMS_PER_SLIDE).slice(0, MAX_CONNECTOR_SLIDES)
    if (edgeCards.length > maxEdges) {
      const skipped = edgeCards.length - maxEdges
      truncatedItems += skipped
      warnings.push(
        `[${page.name}] capped connector slides at ${MAX_CONNECTOR_SLIDES} (${skipped} edges omitted)`,
      )
    }
    for (const [ci, chunk] of chunks.entries()) {
      const suffix = chunks.length > 1 ? ` (${ci + 1}/${chunks.length})` : ''
      slides.push(
        buildBodyCardSlide(
          `${page.name} — Connectors${suffix}`,
          'Relationships',
          chunk,
          pickLayout(bodyIdx++),
          ci === 0 ? cycleNote : undefined,
        ),
      )
    }
  }

  return { slides, truncatedItems }
}

/**
 * Converts a whiteboard JSON or `.board` document into a structured deck
 * outline, validated PageSpec array, optional binary PPTX, and layout audit.
 */
export async function convertWhiteboardToSlides(
  input: string | unknown,
  opts: WhiteboardToSlidesOptions = {},
): Promise<WhiteboardToSlidesResult> {
  assertNotAborted(opts.signal, 'whiteboard-to-slides start')
  const board = parseWhiteboard(input, { signal: opts.signal, fallbackTitle: opts.title })
  const title = sanitizeGeneratedTitle(opts.title ?? board.title, 'Whiteboard Deck')
  const maxSlides = clampInt(opts.maxSlides, MAX_DECK_PAGES, 2, MAX_DECK_PAGES)
  const warnings = [...board.warnings]

  const totalNodes = board.pages.reduce((s, p) => s + p.nodes.length, 0)
  const totalEdges = board.pages.reduce((s, p) => s + p.edges.length, 0)
  const totalLanes = board.pages.reduce((s, p) => s + p.lanes.length, 0)
  const totalCycles = board.pages.reduce((s, p) => s + p.cycleEdges.length, 0)
  const primaryKind: DiagramKind = board.pages[0]?.diagramKind ?? 'empty'

  const cover = buildCoverSlide(
    title,
    `Structured ${primaryKind} presentation generated from whiteboard`,
    `${board.pages.length} board page(s) · ${totalNodes} node(s) · ${totalEdges} connector(s) · ${totalLanes} lane(s)${totalCycles > 0 ? ` · ${totalCycles} cycle(s)` : ''}`,
  )

  const bodySlides: SlideEntry[] = []
  let truncatedItems = 0
  for (const page of board.pages) {
    assertNotAborted(opts.signal, `building slides for ${page.name}`)
    const built = buildSlidesForBoardPage(page, warnings)
    bodySlides.push(...built.slides)
    truncatedItems += built.truncatedItems
  }

  const maxBody = maxSlides - 2
  if (bodySlides.length > maxBody) {
    const dropped = bodySlides.length - maxBody
    warnings.push(`deck capped at ${maxSlides} slides; omitted ${dropped} overflow slide(s)`)
    truncatedItems += dropped
    bodySlides.length = maxBody
  }

  const closing = buildClosingSlide('Summary & Structure', [
    `Source diagram type: ${primaryKind} across ${board.pages.length} page(s)`,
    `Captured ${totalNodes} node(s), ${totalEdges} connector(s), and ${totalLanes} swimlane(s)`,
    totalCycles > 0
      ? `Resolved ${totalCycles} cyclic connector(s) safely without losing nodes`
      : 'No cyclic connectors detected; graph forms a clean directed flow',
    truncatedItems > 0
      ? `${truncatedItems} item(s) summarized or omitted to stay within slide budget`
      : 'All board elements mapped cleanly into slides',
  ])

  const allSlides = [cover, ...bodySlides, closing]
  const outlineObj: DeckOutline = {
    topic: title,
    core_hook: `${title} organizes ${totalNodes} whiteboard nodes and ${totalEdges} relationships into ${allSlides.length} structured slides.`,
    pages: allSlides.map((s) => s.outline),
  }
  const outlineCheck = parseOutline(JSON.stringify(outlineObj))
  const outlineIssues = outlineCheck.ok ? outlineCheck.issues : [{ level: 'error' as const, message: outlineCheck.error }]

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
  if (shouldBuild) {
    assertNotAborted(opts.signal, 'building PPTX package')
    const metrics = opts.fontMetrics ?? new HeuristicMetrics()
    const built = await buildDeckPptx(deckSpec, {
      fetchImage: async () => null,
      fontMetrics: metrics,
    })
    pptx = built.bytes
    assertNotAborted(opts.signal, 'auditing generated PPTX')
    if (opts.audit !== false) {
      audit = await auditDeck(pptx, { metrics })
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
      boardPages: board.pages.length,
      nodes: totalNodes,
      edges: totalEdges,
      lanes: totalLanes,
      cyclesDetected: totalCycles,
      diagramKind: primaryKind,
      truncatedItems,
    },
    warnings,
    board,
  }
}
