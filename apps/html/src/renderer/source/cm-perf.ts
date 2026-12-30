import {
  Compartment,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
  type Range,
  type Text,
} from '@codemirror/state'
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view'
import {
  HighlightStyle,
  bracketMatching,
  foldGutter,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language'
import { highlightSelectionMatches } from '@codemirror/search'
import { html } from '@codemirror/lang-html'
import { t } from '../i18n/locale'

export const CM_LARGE_DOC_BYTES = 300_000

const BASE64_MARKER = ';base64,'
const MIN_BASE64_PAYLOAD_LEN = 256
const MIN_BASE64_LINE_LEN = MIN_BASE64_PAYLOAD_LEN + BASE64_MARKER.length

export const refreshBase64Decorations = StateEffect.define<null>()

function isBase64Code(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 47 ||
    code === 61
  )
}

function formatByteSize(charCount: number): string {
  const approxBytes = Math.round((charCount * 3) / 4)
  if (approxBytes >= 1024 * 1024) return `${(approxBytes / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.max(1, Math.round(approxBytes / 1024))} KB`
}

class Base64Widget extends WidgetType {
  constructor(
    readonly len: number,
    readonly badgeText: string,
    readonly tooltipText: string,
  ) {
    super()
  }

  eq(other: Base64Widget): boolean {
    return (
      other.len === this.len &&
      other.badgeText === this.badgeText &&
      other.tooltipText === this.tooltipText
    )
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-base64-badge'
    span.title = this.tooltipText
    span.textContent = this.badgeText
    return span
  }

  ignoreEvent(): boolean {
    return false
  }
}

function buildBase64Decorations(doc: Text): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  let offset = 0
  const iter = doc.iterLines()
  while (!iter.next().done) {
    const line = iter.value
    if (line.length >= MIN_BASE64_LINE_LEN) {
      let searchAt = 0
      while (searchAt < line.length) {
        const idx = line.indexOf(BASE64_MARKER, searchAt)
        if (idx === -1) break
        const start = idx + BASE64_MARKER.length
        let end = start
        while (end < line.length && isBase64Code(line.charCodeAt(end))) {
          end++
        }
        const len = end - start
        if (len >= MIN_BASE64_PAYLOAD_LEN) {
          const size = formatByteSize(len)
          builder.add(
            offset + start,
            offset + end,
            Decoration.replace({
              widget: new Base64Widget(
                len,
                t('base64Badge', { size }),
                t('base64Tooltip', { size }),
              ),
              inclusive: false,
            }),
          )
        }
        searchAt = Math.max(start + 1, end)
      }
    }
    offset += line.length + 1
  }
  return builder.finish()
}

function scanBase64Lines(
  doc: Text,
  startLine: number,
  endLine: number,
  out: Range<Decoration>[],
): void {
  const clampedStart = Math.max(1, startLine)
  const clampedEnd = Math.min(doc.lines, endLine)
  for (let ln = clampedStart; ln <= clampedEnd; ln++) {
    const line = doc.line(ln)
    const text = line.text
    if (text.length < MIN_BASE64_LINE_LEN) continue
    let searchAt = 0
    while (searchAt < text.length) {
      const idx = text.indexOf(BASE64_MARKER, searchAt)
      if (idx === -1) break
      const start = idx + BASE64_MARKER.length
      let end = start
      while (end < text.length && isBase64Code(text.charCodeAt(end))) {
        end++
      }
      const len = end - start
      if (len >= MIN_BASE64_PAYLOAD_LEN) {
        const size = formatByteSize(len)
        out.push(
          Decoration.replace({
            widget: new Base64Widget(
              len,
              t('base64Badge', { size }),
              t('base64Tooltip', { size }),
            ),
            inclusive: false,
          }).range(line.from + start, line.from + end),
        )
      }
      searchAt = Math.max(start + 1, end)
    }
  }
}

export const base64Decorations = StateField.define<DecorationSet>({
  create: (state) => buildBase64Decorations(state.doc),
  update(deco, tr) {
    if (tr.effects.some((e) => e.is(refreshBase64Decorations))) {
      return buildBase64Decorations(tr.newDoc)
    }
    if (!tr.docChanged) return deco

    // Collect only the line intervals touched by the transaction (plus any
    // previously decorated line that overlapped a change), avoiding a full-doc
    // rescan when editing one line inside a multi-image base64 document.
    const dirtyRanges: Array<[number, number]> = []
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      const newStartLine = tr.newDoc.lineAt(fromB)
      const newEndLine = tr.newDoc.lineAt(toB)
      let touchedOld = false
      if (deco.size > 0) {
        const oldStart = tr.startState.doc.lineAt(fromA).from
        const oldEnd = tr.startState.doc.lineAt(toA).to
        deco.between(oldStart, oldEnd, () => {
          touchedOld = true
          return false
        })
      }
      if (!touchedOld) {
        let maybeBase64 = false
        for (let ln = newStartLine.number; ln <= newEndLine.number; ln++) {
          const line = tr.newDoc.line(ln)
          if (line.length >= MIN_BASE64_LINE_LEN || line.text.includes(BASE64_MARKER)) {
            maybeBase64 = true
            break
          }
        }
        if (!maybeBase64) return
      }
      dirtyRanges.push([newStartLine.number, newEndLine.number])
    })

    let mapped = deco.map(tr.changes)
    if (dirtyRanges.length === 0) return mapped

    // Merge adjacent/overlapping line intervals before updating decorations
    dirtyRanges.sort((a, b) => a[0] - b[0])
    const merged: Array<[number, number]> = [dirtyRanges[0]!]
    for (let i = 1; i < dirtyRanges.length; i++) {
      const prev = merged[merged.length - 1]!
      const cur = dirtyRanges[i]!
      if (cur[0] <= prev[1] + 1) {
        prev[1] = Math.max(prev[1], cur[1])
      } else {
        merged.push([cur[0], cur[1]])
      }
    }

    for (const [startLn, endLn] of merged) {
      const from = tr.newDoc.line(startLn).from
      const to = tr.newDoc.line(endLn).to
      const added: Range<Decoration>[] = []
      scanBase64Lines(tr.newDoc, startLn, endLn, added)
      mapped = mapped.update({
        filterFrom: from,
        filterTo: to,
        filter: () => false,
        add: added,
      })
    }
    return mapped
  },
  provide: (f) => EditorView.decorations.from(f),
})

export function base64FoldExtension(): Extension {
  return [
    base64Decorations,
    EditorView.atomicRanges.of((view) => view.state.field(base64Decorations)),
  ]
}

export interface ModeCompartments {
  visible: Compartment
  fullMode: Compartment
  highlight: HighlightStyle
  currentVisible: boolean
  currentLarge: boolean
}

export function createModeCompartments(
  highlight: HighlightStyle,
  initialVisible: boolean,
  initialLarge: boolean,
): ModeCompartments {
  return {
    visible: new Compartment(),
    fullMode: new Compartment(),
    highlight,
    currentVisible: initialVisible,
    currentLarge: initialLarge,
  }
}

export function visibleExtensionFor(visible: boolean): Extension {
  return visible ? [EditorView.lineWrapping, base64FoldExtension()] : []
}

export function fullModeExtensionFor(
  highlight: HighlightStyle,
  visible: boolean,
  large: boolean,
): Extension {
  if (!visible || large) return []
  return [
    html(),
    syntaxHighlighting(highlight),
    foldGutter(),
    bracketMatching(),
    highlightSelectionMatches(),
    indentOnInput(),
  ]
}

export function reconfigureEditorMode(
  view: EditorView,
  compartments: ModeCompartments,
  next: { visible: boolean; large: boolean },
): void {
  const effects = []
  const prevFull = compartments.currentVisible && !compartments.currentLarge
  const nextFull = next.visible && !next.large
  if (next.visible !== compartments.currentVisible) {
    effects.push(compartments.visible.reconfigure(visibleExtensionFor(next.visible)))
  }
  if (nextFull !== prevFull) {
    effects.push(
      compartments.fullMode.reconfigure(
        fullModeExtensionFor(compartments.highlight, next.visible, next.large),
      ),
    )
  }
  compartments.currentVisible = next.visible
  compartments.currentLarge = next.large
  if (effects.length > 0) view.dispatch({ effects })
}
