import type { FormCatalog } from './form-catalog'
import type { RedactPattern } from './redact-patterns'
import type { StringKey } from './i18n/locale'
import type { FormWidgetEditInput } from '../shared/ipc'
import {
  IconArrow,
  IconCaret,
  IconEllipse,
  IconInk,
  IconMeasure,
  IconNote,
  IconPolygon,
  IconRect,
} from './icons'

export type Arrange =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'centerH'
  | 'centerV'
  | 'distributeH'
  | 'distributeV'
  | 'sameWidth'
  | 'sameHeight'
  | 'sameSize'

export const PASTE_OFFSET_PTS = 12
/** Auto-detect stops here so a long scanned form cannot flood the document with fields */
export const DETECT_FIELD_CAP = 300

export const REDACT_PATTERN_LABELS: Record<RedactPattern, StringKey> = {
  phone: 'redactPatternPhone',
  email: 'redactPatternEmail',
  'credit-card': 'redactPatternCreditCard',
  ssn: 'redactPatternSsn',
  date: 'redactPatternDate',
  iban: 'redactPatternIban',
}

/** Field names still taken once pending widget removals are applied (a fully removed field frees its name) */
export function liveFieldNames(
  catalog: FormCatalog | null,
  edits: Map<string, FormWidgetEditInput>,
): string[] {
  if (!catalog) return []
  const alive = new Set<string>()
  for (const w of catalog.widgets) if (!edits.get(w.id)?.remove) alive.add(w.fieldName)
  const names = [
    ...[...catalog.fields.keys()].filter((name) => alive.has(name)),
    ...catalog.otherFieldNames,
  ]
  // Every ancestor of a dotted name is a field group: generators and validation treat it as taken
  const groups = names.flatMap((name) => {
    const parts = name.split('.')
    return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('.'))
  })
  return [...names, ...groups]
}

export interface CssBox {
  left: number
  top: number
  width: number
  height: number
}

/** Pure display-space align/distribute/size math for a page's selected form fields */
export function computeArrangedBoxes(boxes: readonly CssBox[], how: Arrange): CssBox[] {
  if (boxes.length < 2) return boxes.map((b) => ({ ...b }))
  const anchor = boxes[0]!
  const minL = Math.min(...boxes.map((b) => b.left))
  const maxR = Math.max(...boxes.map((b) => b.left + b.width))
  const minT = Math.min(...boxes.map((b) => b.top))
  const maxB = Math.max(...boxes.map((b) => b.top + b.height))
  const next = boxes.map((b) => ({ ...b }))
  switch (how) {
    case 'left':
      next.forEach((b) => (b.left = minL))
      break
    case 'right':
      next.forEach((b) => (b.left = maxR - b.width))
      break
    case 'top':
      next.forEach((b) => (b.top = minT))
      break
    case 'bottom':
      next.forEach((b) => (b.top = maxB - b.height))
      break
    case 'centerH':
      next.forEach((b) => (b.left = (minL + maxR) / 2 - b.width / 2))
      break
    case 'centerV':
      next.forEach((b) => (b.top = (minT + maxB) / 2 - b.height / 2))
      break
    case 'sameWidth':
      next.forEach((b) => (b.width = anchor.width))
      break
    case 'sameHeight':
      next.forEach((b) => (b.height = anchor.height))
      break
    case 'sameSize':
      next.forEach((b) => {
        b.width = anchor.width
        b.height = anchor.height
      })
      break
    case 'distributeH':
    case 'distributeV': {
      if (next.length < 3) break
      const horizontal = how === 'distributeH'
      const order = next
        .map((_, i) => i)
        .sort((i, j) =>
          horizontal ? next[i]!.left - next[j]!.left : next[i]!.top - next[j]!.top,
        )
      const total = next.reduce((acc, b) => acc + (horizontal ? b.width : b.height), 0)
      const span = horizontal ? maxR - minL : maxB - minT
      const gap = (span - total) / (next.length - 1)
      let cursor = horizontal ? minL : minT
      for (const i of order) {
        const b = next[i]!
        if (horizontal) b.left = cursor
        else b.top = cursor
        cursor += (horizontal ? b.width : b.height) + gap
      }
      break
    }
  }
  return next
}

export const DRAW_TOOLS = [
  { tool: 'ink' as const, icon: IconInk, key: 'drawInk' as const },
  { tool: 'measure' as const, icon: IconMeasure, key: 'drawMeasure' as const },
  { tool: 'rect' as const, icon: IconRect, key: 'drawRect' as const },
  { tool: 'ellipse' as const, icon: IconEllipse, key: 'drawEllipse' as const },
  { tool: 'arrow' as const, icon: IconArrow, key: 'drawArrow' as const },
  { tool: 'polygon' as const, icon: IconPolygon, key: 'drawPolygon' as const },
  { tool: 'caret' as const, icon: IconCaret, key: 'drawCaret' as const },
  { tool: 'note' as const, icon: IconNote, key: 'drawNote' as const },
]

// Ribbon tabs (docs-style tab strip over a fixed 80px band)
export const RIBBON_TABS = [
  { id: 'home', labelKey: 'ribbonTabHome' },
  { id: 'annotate', labelKey: 'ribbonTabAnnotate' },
  { id: 'edit', labelKey: 'ribbonTabEdit' },
  { id: 'page', labelKey: 'ribbonTabPage' },
  { id: 'view', labelKey: 'ribbonTabView' },
] as const
export type RibbonTab = (typeof RIBBON_TABS)[number]['id'] | 'fillForm' | 'formDesign'

/** The file's bytes before and after a change written to it at once */
export interface WrittenStep {
  before: Uint8Array
  after: Uint8Array
}
export interface WrittenSteps {
  undo: WrittenStep[]
  redo: WrittenStep[]
}
/** Each step holds the whole file twice: a long history of them would hold that much memory */
export const MAX_WRITTEN_STEPS = 10
