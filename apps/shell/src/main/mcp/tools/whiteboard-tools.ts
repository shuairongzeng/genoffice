import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path'
import { z } from 'zod'
import { applyBoardOps } from '../../../../../whiteboard/src/ops/page-ops'
import { describeBoard } from '../../../../../whiteboard/src/ops/describe-board'
import {
  OP_CATALOG,
  PAGE_OP_CATALOG,
  opCatalogText,
  pageOpCatalogText,
} from '../../../../../whiteboard/src/ops/op-catalog'
import { parseBoardPicture } from '../../../../../whiteboard/src/main/board-picture'
import { boardToVisio } from '../../../../../whiteboard/src/main/board-to-visio'
import { bounds } from '../../../../../whiteboard/src/renderer/geometry'
import { layoutOf, rulesPath, sectionsOf } from '../../../../../whiteboard/src/renderer/shape-layout'
import { glyphBox } from '../../../../../whiteboard/src/renderer/shape-library'
import { LANE_HEADER } from '../../../../../whiteboard/src/renderer/swimlanes'
import {
  MAX_BOARD_BYTES,
  MAX_PAGE_OBJECTS,
  MAX_PAGES,
  blankBoard,
  boardSchema,
  encodeBoard,
  lineEnds,
  pageOf,
  textOf,
  turnOf,
  type ArrowShape,
  type Board,
  type Page,
  type Shape,
} from '../../../../../whiteboard/src/shared/board'
import { writeVsdx } from '../../../../../../packages/vsdx-reader/src/index'
import { redactStringSecrets } from '../mcp-audit-log'
import type { McpToolDefinition } from '../mcp-server'

/**
 * Local-only MCP tools for @genoffice/whiteboard.
 *
 * Reuses the whiteboard op catalog, board/page op reducers, outline describer,
 * board validation, and Visio converter directly in Node. All exports enforce
 * strict safe-path containment, byte/dimension bounds, per-board locking,
 * AbortSignal rollback/temp cleanup, and requestId idempotency.
 */

export const MAX_WB_BOARDS = 50
export const MAX_WB_OPS_BYTES = 2 * 1024 * 1024
export const MAX_WB_EXPORT_BYTES = 16 * 1024 * 1024
export const MAX_WB_SIDE = 4096
export const MAX_WB_TITLE_CHARS = 200
export const MAX_WB_ID_CHARS = 100
export const MAX_WB_OUTLINE_OBJECTS = 500
export const MAX_WB_OUTLINE_TEXT = 24_000
const MAX_IDEMPOTENCY_KEYS = 500

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const WIN_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i
const OUTLINE_PATH_RE = /^[MLCZ0-9 .-]+$/
const DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/
const VALID_COLOR_RE = /^#[0-9a-f]{6}$/i
const DEFAULT_INK = '#253247'
const DEFAULT_STROKE = '#334155'
const MARGIN = 32

export type WhiteboardExportFormat = 'svg' | 'png' | 'vsdx'

export interface WhiteboardExportOptions {
  readonly svg: string
  readonly width: number
  readonly height: number
  readonly signal?: AbortSignal
}

export interface WhiteboardToolsDeps {
  /** Base folder for exports and board saves when caller gives a relative or omitted path. */
  readonly defaultSaveDir: () => string
  /** Optional explicit allowlist of root directories; defaults to [defaultSaveDir()]. */
  readonly allowedRoots?: () => readonly string[]
  /** Optional board store; a fresh local store is created when omitted. */
  readonly store?: WhiteboardStore
  /** Optional SVG->PNG rasterizer (wired to Electron offscreen renderer in shell runtime). */
  readonly renderSvgToPng?: (options: WhiteboardExportOptions) => Promise<Buffer>
}

interface StoredBoard {
  boardId: string
  board: Board
  activePageId: string
  revision: number
  filePath?: string
  updatedAt: number
  aliases: Map<string, string>
  idempotency: Map<string, unknown>
}

export interface WhiteboardStore {
  create(params: {
    boardId?: string
    title: string
    filePath?: string
    requestId?: string
  }): { record: StoredBoard; deduplicated: boolean }
  get(boardId: string): StoredBoard | undefined
  remove(boardId: string, requestId?: string): void
  list(): StoredBoard[]
  withLock<T>(boardId: string, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T>
  hasActiveLock(boardId: string): boolean
  recordIdempotent(record: StoredBoard, key: string, value: unknown): void
  getIdempotent(record: StoredBoard, key: string): unknown | undefined
}

function throwIfAborted(signal?: AbortSignal, stage = 'operation'): void {
  if (signal?.aborted) {
    const err = new Error(`Whiteboard ${stage} aborted`)
    err.name = 'AbortError'
    throw err
  }
}

function makeAbortError(stage: string): Error {
  const err = new Error(`Whiteboard ${stage} aborted`)
  err.name = 'AbortError'
  return err
}

function rememberBounded<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function shortId(prefix: string): string {
  return `${prefix}-${randomBytes(4).toString('hex')}`
}

export function createWhiteboardStore(): WhiteboardStore {
  const boards = new Map<string, StoredBoard>()
  const createRequests = new Map<string, string>()
  const locks = new Map<string, Promise<void>>()
  const activeLockCount = new Map<string, number>()

  return {
    create({ boardId, title, filePath, requestId }) {
      if (requestId && createRequests.has(requestId)) {
        const existingId = createRequests.get(requestId)!
        const existing = boards.get(existingId)
        if (existing) return { record: existing, deduplicated: true }
      }
      if (boardId && boards.has(boardId)) {
        const existing = boards.get(boardId)!
        if (requestId) rememberBounded(createRequests, requestId, existing.boardId, MAX_IDEMPOTENCY_KEYS)
        return { record: existing, deduplicated: true }
      }
      if (boards.size >= MAX_WB_BOARDS) {
        throw new Error(`Whiteboard limit reached (max ${MAX_WB_BOARDS} boards in memory)`)
      }
      const id = boardId ?? shortId('wb')
      if (!SAFE_ID_RE.test(id)) {
        throw new Error('boardId must match /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/')
      }
      const board = blankBoard(title, () => shortId('obj'))
      const record: StoredBoard = {
        boardId: id,
        board,
        activePageId: board.pages[0]!.id,
        revision: 1,
        ...(filePath ? { filePath } : {}),
        updatedAt: Date.now(),
        aliases: new Map(),
        idempotency: new Map(),
      }
      boards.set(id, record)
      if (requestId) rememberBounded(createRequests, requestId, id, MAX_IDEMPOTENCY_KEYS)
      return { record, deduplicated: false }
    },
    get: (boardId) => boards.get(boardId),
    remove(boardId, requestId) {
      boards.delete(boardId)
      if (requestId && createRequests.get(requestId) === boardId) {
        createRequests.delete(requestId)
      }
      for (const [reqKey, id] of createRequests) {
        if (id === boardId) createRequests.delete(reqKey)
      }
    },
    list: () => [...boards.values()],
    hasActiveLock: (boardId) => (activeLockCount.get(boardId) ?? 0) > 0,
    async withLock<T>(boardId: string, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
      throwIfAborted(signal, 'lock acquisition')
      const prev = locks.get(boardId) ?? Promise.resolve()
      let release!: () => void
      const next = new Promise<void>((resolve) => {
        release = resolve
      })
      locks.set(boardId, next)
      activeLockCount.set(boardId, (activeLockCount.get(boardId) ?? 0) + 1)

      let acquired = false
      try {
        await new Promise<void>((resolve, reject) => {
          if (!signal) {
            void prev.then(resolve)
            return
          }
          const onAbort = () => reject(makeAbortError('lock wait'))
          signal.addEventListener('abort', onAbort, { once: true })
          void prev.then(() => {
            signal.removeEventListener('abort', onAbort)
            resolve()
          })
        })
        acquired = true
        throwIfAborted(signal, 'execution')
        return await fn()
      } finally {
        const remaining = (activeLockCount.get(boardId) ?? 1) - 1
        if (remaining <= 0) {
          activeLockCount.delete(boardId)
          if (locks.get(boardId) === next) locks.delete(boardId)
        } else {
          activeLockCount.set(boardId, remaining)
        }
        // Release the queue even if abort fired before acquisition so later callers never stall.
        if (acquired) {
          release()
        } else {
          void prev.then(() => release())
        }
      }
    },
    recordIdempotent(record, key, value) {
      rememberBounded(record.idempotency, key, value, MAX_IDEMPOTENCY_KEYS)
    },
    getIdempotent: (record, key) => record.idempotency.get(key),
  }
}

// ── safe path validation & atomic writes ────────────────────────────────────

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function isInsideRoot(candidate: string, root: string): boolean {
  const normCandidate = process.platform === 'win32' ? candidate.toLowerCase() : candidate
  const normRoot = process.platform === 'win32' ? root.toLowerCase() : root
  const rel = relative(normRoot, normCandidate)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function nearestExistingRealpath(target: string): string {
  let current = resolve(target)
  const suffix: string[] = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) break
    suffix.unshift(relative(parent, current))
    current = parent
  }
  let base = current
  try {
    base = realpathSync.native(current)
  } catch {
    base = resolve(current)
  }
  return suffix.length > 0 ? resolve(base, ...suffix) : base
}

/**
 * Validate a caller-supplied export/save path against strict local root
 * containment, traversal segments, Windows ADS colons, control chars,
 * symlinks, and extension allowlists.
 */
export function resolveSafeWhiteboardPath(opts: {
  readonly requestedPath?: string
  readonly defaultSaveDir: () => string
  readonly allowedRoots?: () => readonly string[]
  readonly defaultFileName: string
  readonly allowedExtensions: readonly string[]
  readonly overwrite: boolean
}): string {
  const rootsRaw = opts.allowedRoots ? opts.allowedRoots() : [opts.defaultSaveDir()]
  if (rootsRaw.length === 0) throw new Error('No allowed save directory is configured')
  const roots = rootsRaw.map((r) => nearestExistingRealpath(r))
  const defaultRoot = resolve(opts.defaultSaveDir())

  const raw = opts.requestedPath?.trim()
  if (raw !== undefined && raw !== '') {
    if (hasControlChars(raw)) throw new Error('path must not contain control characters or NUL bytes')
    if (raw.length > 512) throw new Error('path exceeds maximum length (512 chars)')
    // Reject Windows alternate data stream syntax (colons outside drive prefix like C:\).
    const colonCheck = process.platform === 'win32' ? raw.replace(/^[A-Za-z]:/, '') : raw
    if (colonCheck.includes(':')) throw new Error('path must not contain alternate data stream syntax')
    // Reject explicit parent-directory traversal segments before resolution.
    if (raw.split(/[/\\]+/).includes('..')) {
      throw new Error('path traversal ("..") is not allowed')
    }
    const baseName = raw.split(/[/\\]+/).pop() ?? ''
    if (WIN_RESERVED_NAME_RE.test(baseName)) {
      throw new Error(`path uses reserved Windows device name "${baseName}"`)
    }
  }

  const candidate = raw && raw.length > 0 ? (isAbsolute(raw) ? resolve(raw) : resolve(defaultRoot, raw)) : resolve(defaultRoot, opts.defaultFileName)
  const finalBase = basename(candidate)
  if (WIN_RESERVED_NAME_RE.test(finalBase)) {
    throw new Error(`path uses reserved Windows device name "${finalBase}"`)
  }
  const ext = extname(candidate).toLowerCase()
  const expectedExts = opts.allowedExtensions.map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))
  if (!expectedExts.includes(ext)) {
    throw new Error(`path must use one of [${expectedExts.join(', ')}] (got "${ext || '(none)'}")`)
  }

  const resolvedReal = nearestExistingRealpath(candidate)
  if (!roots.some((root) => isInsideRoot(resolvedReal, root))) {
    throw new Error('path escapes the allowed workspace directory')
  }
  if (existsSync(resolvedReal) && !opts.overwrite) {
    throw new Error(`file already exists: ${resolvedReal} (pass overwrite:true to replace it)`)
  }
  return resolvedReal
}

/** Write bytes atomically via a `.part` temp file with 0o600 mode and guaranteed cleanup on abort/failure. */
export function writeFileAtomicSafe(
  targetPath: string,
  bytes: Buffer,
  signal?: AbortSignal,
): void {
  if (bytes.byteLength > MAX_WB_EXPORT_BYTES) {
    throw new Error(`export exceeds maximum size (${MAX_WB_EXPORT_BYTES} bytes)`)
  }
  const dir = dirname(targetPath)
  const tmpPath = `${targetPath}.${process.pid}.${randomBytes(4).toString('hex')}.part`
  try {
    throwIfAborted(signal, 'write')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(tmpPath, bytes, { mode: 0o600 })
    throwIfAborted(signal, 'commit')
    renameSync(tmpPath, targetPath)
    try {
      chmodSync(targetPath, 0o600)
    } catch {
      // Windows NTFS ignores POSIX chmod; parent directory ACLs isolate files.
    }
  } catch (error) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath)
    } catch {
      // best-effort temp cleanup
    }
    throw error
  }
}

function sanitizeFileStem(title: string): string {
  const cleaned = title
    .replace(/./g, (ch) => (ch < ' ' || ch === '\u007f' ? '' : ch))
    .replace(/[/\\:*?"<>|]/g, '_')
    .trim()
    .slice(0, 64)
    .replace(/^\.+|\.+$/g, '')
    .trim()
  const stem = cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'whiteboard'
  return WIN_RESERVED_NAME_RE.test(stem) ? `board-${stem}` : stem
}

// ── pure-Node XSS-safe SVG renderer ─────────────────────────────────────────

function escapeXml(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!
    const code = ch.charCodeAt(0)
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue
    if (ch === '&') out += '&amp;'
    else if (ch === '<') out += '&lt;'
    else if (ch === '>') out += '&gt;'
    else if (ch === '"') out += '&quot;'
    else if (ch === "'") out += '&#39;'
    else out += ch
  }
  return out
}

function safeColor(color: string | undefined, fallback: string): string {
  if (!color) return fallback
  if (color === 'none') return 'none'
  return VALID_COLOR_RE.test(color) ? color : fallback
}

function num(n: number): string {
  if (!Number.isFinite(n)) return '0'
  return String(Math.round(n * 100) / 100)
}

function dashArray(dash: string | undefined): string {
  if (dash === 'dash') return ' stroke-dasharray="8 6"'
  if (dash === 'dot') return ' stroke-dasharray="2 5"'
  if (dash === 'dashDot') return ' stroke-dasharray="8 4 2 4"'
  return ''
}

function renderMultilineText(opts: {
  text: string
  x: number
  y: number
  width: number
  height: number
  fontSize: number
  color: string
  align: 'left' | 'center' | 'right'
  valign: 'top' | 'middle' | 'bottom'
  bold?: boolean
  italic?: boolean
  underline?: boolean
}): string {
  const lines = opts.text.split(/\r?\n/)
  const lineHeight = opts.fontSize * 1.35
  const totalHeight = lines.length * lineHeight
  const anchor = opts.align === 'center' ? 'middle' : opts.align === 'right' ? 'end' : 'start'
  const tx =
    opts.align === 'center'
      ? opts.x + opts.width / 2
      : opts.align === 'right'
        ? opts.x + opts.width
        : opts.x
  const startY =
    opts.valign === 'middle'
      ? opts.y + (opts.height - totalHeight) / 2 + opts.fontSize
      : opts.valign === 'bottom'
        ? opts.y + opts.height - totalHeight + opts.fontSize
        : opts.y + opts.fontSize
  const styleAttrs = [
    opts.bold ? ' font-weight="700"' : '',
    opts.italic ? ' font-style="italic"' : '',
    opts.underline ? ' text-decoration="underline"' : '',
  ].join('')
  const tspans = lines
    .map(
      (line, idx) =>
        `<tspan x="${num(tx)}" y="${num(startY + idx * lineHeight)}">${escapeXml(line)}</tspan>`,
    )
    .join('')
  return `<text font-family="system-ui, -apple-system, sans-serif" font-size="${num(opts.fontSize)}" fill="${safeColor(opts.color, DEFAULT_INK)}" text-anchor="${anchor}"${styleAttrs}>${tspans}</text>`
}

function markerId(mark: string, color: string): string {
  return `mk-${mark}-${color.replace('#', '').toLowerCase()}`
}

function renderArrowShape(arrow: ArrowShape, defs: Map<string, string>): string {
  const pts = arrow.points.map((p) => ({ x: arrow.x + p.x, y: arrow.y + p.y }))
  if (pts.length < 2) return ''
  const color = safeColor(arrow.color, DEFAULT_INK)
  const sw = Math.min(24, Math.max(0.5, arrow.strokeWidth ?? 2))
  const marks = lineEnds(arrow)

  const ensureMarker = (mark: string, side: 'start' | 'end'): string => {
    const id = `${markerId(mark, color)}-${side}`
    if (!defs.has(id)) {
      const shape =
        mark === 'oval'
          ? `<circle cx="5" cy="5" r="3.5" fill="${color}"/>`
          : mark === 'diamond' || mark === 'hollowDiamond'
            ? `<polygon points="1,5 5,1 9,5 5,9" fill="${mark === 'hollowDiamond' ? '#ffffff' : color}" stroke="${color}" stroke-width="1"/>`
            : mark === 'triangle' || mark === 'hollowTriangle'
              ? `<polygon points="0,1 10,5 0,9" fill="${mark === 'hollowTriangle' ? '#ffffff' : color}" stroke="${color}" stroke-width="1"/>`
              : mark === 'one'
                ? `<line x1="7" y1="1" x2="7" y2="9" stroke="${color}" stroke-width="1.5"/>`
                : mark === 'onlyOne'
                  ? `<line x1="5" y1="1" x2="5" y2="9" stroke="${color}" stroke-width="1.4"/><line x1="8" y1="1" x2="8" y2="9" stroke="${color}" stroke-width="1.4"/>`
                  : mark === 'many'
                    ? `<polyline points="9,1 3,5 9,9" fill="none" stroke="${color}" stroke-width="1.4"/>`
                    : mark === 'zeroOrOne'
                      ? `<circle cx="3" cy="5" r="2.2" fill="#ffffff" stroke="${color}" stroke-width="1.3"/><line x1="8" y1="1" x2="8" y2="9" stroke="${color}" stroke-width="1.4"/>`
                      : mark === 'oneOrMany'
                        ? `<line x1="3" y1="1" x2="3" y2="9" stroke="${color}" stroke-width="1.4"/><polyline points="9,1 4,5 9,9" fill="none" stroke="${color}" stroke-width="1.4"/>`
                        : mark === 'zeroOrMany'
                          ? `<circle cx="2.5" cy="5" r="2" fill="#ffffff" stroke="${color}" stroke-width="1.3"/><polyline points="9,1 4.5,5 9,9" fill="none" stroke="${color}" stroke-width="1.4"/>`
                          : `<polyline points="1,1 9,5 1,9" fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`
      defs.set(
        id,
        `<marker id="${id}" markerWidth="10" markerHeight="10" refX="${side === 'end' ? '9' : '1'}" refY="5" orient="auto-start-reverse" markerUnits="strokeWidth">${shape}</marker>`,
      )
    }
    return id
  }

  let d = `M ${num(pts[0]!.x)} ${num(pts[0]!.y)}`
  if (arrow.route === 'curved' && pts.length >= 2) {
    const last = pts[pts.length - 1]!
    const midX = (pts[0]!.x + last.x) / 2
    d += ` C ${num(midX)} ${num(pts[0]!.y)}, ${num(midX)} ${num(last.y)}, ${num(last.x)} ${num(last.y)}`
  } else {
    for (let i = 1; i < pts.length; i += 1) {
      d += ` L ${num(pts[i]!.x)} ${num(pts[i]!.y)}`
    }
  }
  const mStart = marks.start !== 'none' ? ` marker-start="url(#${ensureMarker(marks.start, 'start')})"` : ''
  const mEnd = marks.end !== 'none' ? ` marker-end="url(#${ensureMarker(marks.end, 'end')})"` : ''
  const opacity = arrow.fillOpacity !== undefined ? ` opacity="${num(arrow.fillOpacity)}"` : ''
  let svg = `<path d="${d}" fill="none" stroke="${color}" stroke-width="${num(sw)}"${dashArray(arrow.dash)}${mStart}${mEnd}${opacity}/>`
  if (arrow.label?.trim()) {
    const mid = pts[Math.floor(pts.length / 2)]!
    const text = escapeXml(arrow.label.trim())
    const w = Math.max(36, arrow.label.trim().length * 7.5 + 12)
    svg += `<rect x="${num(mid.x - w / 2)}" y="${num(mid.y - 11)}" width="${num(w)}" height="22" rx="4" fill="#ffffff" opacity="0.92"/>`
    svg += `<text x="${num(mid.x)}" y="${num(mid.y + 4)}" font-family="system-ui, -apple-system, sans-serif" font-size="12" fill="${safeColor(arrow.textColor, DEFAULT_INK)}" text-anchor="middle">${text}</text>`
  }
  return svg
}

function renderShape(shape: Shape, defs: Map<string, string>): string {
  if (shape.type === 'arrow') return renderArrowShape(shape, defs)
  if (shape.type === 'pen') {
    if (shape.points.length < 2) return ''
    const d = shape.points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${num(shape.x + p.x)} ${num(shape.y + p.y)}`)
      .join(' ')
    return `<path d="${d}" fill="none" stroke="${safeColor(shape.color, DEFAULT_INK)}" stroke-width="${num(shape.strokeWidth ?? 3)}" stroke-linecap="round" stroke-linejoin="round"${dashArray(shape.dash)}/>`
  }

  const turn = turnOf(shape)
  const cx = shape.x + shape.width / 2
  const cy = shape.y + shape.height / 2
  const transform = turn ? ` transform="rotate(${num(turn)} ${num(cx)} ${num(cy)})"` : ''
  const fill = shape.noFill ? 'none' : safeColor(shape.color, '#ffffff')
  const stroke = safeColor(shape.stroke, DEFAULT_STROKE)
  const strokeWidth = num(Math.min(24, Math.max(0.5, shape.strokeWidth ?? 1.5)))
  const fillOpacity =
    shape.fillOpacity !== undefined ? ` fill-opacity="${num(shape.fillOpacity)}"` : ''
  const paint = `fill="${fill}"${fillOpacity} stroke="${stroke}" stroke-width="${strokeWidth}"${dashArray(shape.dash)}`

  if (shape.type === 'image') {
    if (!DATA_IMAGE_RE.test(shape.src)) return ''
    return `<g${transform}><image href="${escapeXml(shape.src)}" x="${num(shape.x)}" y="${num(shape.y)}" width="${num(shape.width)}" height="${num(shape.height)}" preserveAspectRatio="xMidYMid meet"/></g>`
  }

  const layout = layoutOf(shape)
  const parts: string[] = []
  const x = shape.x
  const y = shape.y
  const w = shape.width
  const h = shape.height

  if (shape.type === 'ellipse') {
    parts.push(`<ellipse cx="${num(x + w / 2)}" cy="${num(y + h / 2)}" rx="${num(w / 2)}" ry="${num(h / 2)}" ${paint}/>`)
  } else if (shape.type === 'diamond') {
    const pts = `${num(x + w / 2)},${num(y)} ${num(x + w)},${num(y + h / 2)} ${num(x + w / 2)},${num(y + h)} ${num(x)},${num(y + h / 2)}`
    parts.push(`<polygon points="${pts}" ${paint}/>`)
  } else if (shape.type === 'note' || shape.type === 'comment') {
    parts.push(`<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="6" fill="${fill}"${fillOpacity} stroke="none"/>`)
  } else if (shape.type === 'frame') {
    parts.push(`<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="6" fill="${shape.container?.fill ? safeColor(shape.container.fill, '#f8fafc') : 'none'}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-dasharray="6 4"/>`)
  } else if (shape.type === 'lane') {
    parts.push(`<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" fill="none" stroke="${stroke}" stroke-width="1"/>`)
    const hw = shape.vertical ? w : Math.min(LANE_HEADER, w)
    const hh = shape.vertical ? Math.min(LANE_HEADER, h) : h
    parts.push(`<rect x="${num(x)}" y="${num(y)}" width="${num(hw)}" height="${num(hh)}" fill="${fill}" stroke="${stroke}" stroke-width="1"/>`)
  } else if (shape.type === 'text') {
    // text-only box has no outline
  } else if (shape.type === 'rectangle' && shape.outline && shape.outline.length > 0) {
    parts.push(`<g transform="translate(${num(x)} ${num(y)}) scale(${num(w)} ${num(h)})">`)
    for (const part of shape.outline) {
      if (!OUTLINE_PATH_RE.test(part.d)) continue
      const pf = part.fill === undefined ? fill : part.fill === 'none' ? 'none' : safeColor(part.fill, fill)
      const ps = part.stroke === undefined ? stroke : part.stroke === 'none' ? 'none' : safeColor(part.stroke, stroke)
      const po = part.opacity !== undefined ? ` fill-opacity="${num(part.opacity)}"` : fillOpacity
      parts.push(`<path d="${part.d}" fill="${pf}"${po} stroke="${ps}" stroke-width="${num(Number(strokeWidth) / Math.max(1, Math.min(w, h)))}"/>`)
    }
    parts.push('</g>')
  } else if (layout.glyph) {
    const mark = glyphBox(w, h)
    parts.push(`<g transform="translate(${num(x + mark.x)} ${num(y + mark.y)}) scale(${num(mark.scale)})">`)
    parts.push(`<path d="${escapeXml(layout.glyph.fill)}" fill="${fill}"${fillOpacity} stroke="${stroke}" stroke-width="1.5"/>`)
    if (layout.glyph.lines) {
      parts.push(`<path d="${escapeXml(layout.glyph.lines)}" fill="none" stroke="${stroke}" stroke-width="1.5"/>`)
    }
    parts.push('</g>')
  } else if (layout.outline) {
    const split = sectionsOf(shape)
    const detail = split
      ? rulesPath(split.rules.filter((r) => r < h), w)
      : layout.outline.detail?.(w, h)
    parts.push(`<g transform="translate(${num(x)} ${num(y)})">`)
    parts.push(`<path d="${escapeXml(layout.outline.path(w, h))}" ${paint}/>`)
    if (detail) {
      parts.push(`<path d="${escapeXml(detail)}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"/>`)
    }
    parts.push('</g>')
  } else {
    parts.push(`<rect x="${num(x)}" y="${num(y)}" width="${num(w)}" height="${num(h)}" rx="4" ${paint}/>`)
  }

  const label = textOf(shape)
  if (label) {
    const pad = shape.type === 'text' ? 2 : 10
    const align = shape.align ?? (layout.centered ? 'center' : 'left')
    parts.push(
      renderMultilineText({
        text: label,
        x: x + pad,
        y: shape.type === 'frame' ? y - 24 : y + pad,
        width: Math.max(1, w - pad * 2),
        height: shape.type === 'frame' ? 20 : Math.max(1, h - pad * 2),
        fontSize: layout.size,
        color: safeColor(shape.textColor, DEFAULT_INK),
        align,
        valign: layout.vertical,
        bold: shape.bold || shape.type === 'pool' || shape.type === 'lane',
        italic: shape.italic,
        underline: shape.underline,
      }),
    )
  }

  return `<g data-id="${escapeXml(shape.id)}"${transform}>${parts.join('')}</g>`
}

/** Pure-Node SVG export with strict XML escaping and bounded dimensions. */
export function renderBoardPageToSvg(page: Page, title: string): {
  svg: string
  width: number
  height: number
} {
  const box =
    page.shapes.length > 0
      ? bounds(page.shapes)
      : { x: 0, y: 0, width: 320 - MARGIN * 2, height: 200 - MARGIN * 2 }
  const rawW = Math.max(320, box.width + MARGIN * 2)
  const rawH = Math.max(200, box.height + MARGIN * 2)
  const scale = Math.min(1, MAX_WB_SIDE / Math.max(rawW, rawH))
  const pixelWidth = Math.min(MAX_WB_SIDE, Math.ceil(rawW * scale))
  const pixelHeight = Math.min(MAX_WB_SIDE, Math.ceil(rawH * scale))
  const vx = box.x + (box.width - rawW) / 2
  const vy = box.y + (box.height - rawH) / 2

  const defs = new Map<string, string>()
  const body = page.shapes.map((s) => renderShape(s, defs)).join('')
  const defsMarkup = defs.size > 0 ? `<defs>${[...defs.values()].join('')}</defs>` : ''
  const svg =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(vx)} ${num(vy)} ${num(rawW)} ${num(rawH)}" width="${pixelWidth}" height="${pixelHeight}" role="img" aria-label="${escapeXml(title)}">` +
    defsMarkup +
    `<rect x="${num(vx)}" y="${num(vy)}" width="${num(rawW)}" height="${num(rawH)}" fill="#ffffff"/>` +
    body +
    `</svg>`
  return { svg, width: pixelWidth, height: pixelHeight }
}

// ── helpers ─────────────────────────────────────────────────────────────────

function pageSummary(record: StoredBoard, page: Page) {
  const index = record.board.pages.findIndex((p) => p.id === page.id)
  return {
    pageNumber: index + 1,
    pageId: page.id,
    name: page.name ?? null,
    objectCount: page.shapes.length,
    connectorCount: page.shapes.filter((s) => s.type === 'arrow').length,
  }
}

function resolvePage(board: Board, pageArg: unknown, fallbackId: string): Page {
  if (typeof pageArg === 'number' && Number.isInteger(pageArg)) {
    const found = board.pages[pageArg - 1]
    if (!found) throw new Error(`page ${pageArg} is out of range (1-${board.pages.length})`)
    return found
  }
  if (typeof pageArg === 'string' && pageArg.trim() !== '') {
    const found = board.pages.find((p) => p.id === pageArg.trim() || p.name === pageArg.trim())
    if (!found) throw new Error(`page "${pageArg}" not found`)
    return found
  }
  return pageOf(board, fallbackId)
}

function checkByteSize(value: unknown, limit: number, label: string): number {
  let encoded: string
  try {
    encoded = JSON.stringify(value)
  } catch {
    throw new Error(`${label} could not be serialized`)
  }
  const bytes = Buffer.byteLength(encoded, 'utf8')
  if (bytes > limit) {
    throw new Error(`${label} exceeds maximum size (${bytes} > ${limit} bytes)`)
  }
  return bytes
}

export function createWhiteboardTools(deps: WhiteboardToolsDeps): McpToolDefinition[] {
  const store = deps.store ?? createWhiteboardStore()

  const tools: McpToolDefinition[] = [
    {
      name: 'whiteboard_create',
      description:
        'Create a new local GenOffice whiteboard document. Optionally pass a safe `path` inside ' +
        'the workspace to persist it as a `.board` file, and `requestId` for idempotent retries.',
      inputSchema: {
        title: z.string().min(1).max(MAX_WB_TITLE_CHARS).describe('board title'),
        boardId: z.string().min(1).max(MAX_WB_ID_CHARS).optional().describe('optional stable board id'),
        path: z.string().optional().describe('optional save path inside the workspace (.board)'),
        overwrite: z.boolean().optional().describe('allow overwriting existing .board file'),
        requestId: z.string().min(1).max(100).optional().describe('optional idempotency key'),
      },
      handler: async (args, extra) => {
        throwIfAborted(extra?.signal, 'create')
        const title = typeof args.title === 'string' ? args.title.trim() : ''
        if (!title) throw new Error('title must be a non-empty string')
        if (title.length > MAX_WB_TITLE_CHARS) {
          throw new Error(`title exceeds ${MAX_WB_TITLE_CHARS} characters`)
        }
        const boardId = typeof args.boardId === 'string' ? args.boardId.trim() : undefined
        const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : undefined
        const requestedPath = typeof args.path === 'string' ? args.path.trim() : undefined
        const filePath = requestedPath
          ? resolveSafeWhiteboardPath({
              requestedPath,
              defaultSaveDir: deps.defaultSaveDir,
              allowedRoots: deps.allowedRoots,
              defaultFileName: `${sanitizeFileStem(title)}.board`,
              allowedExtensions: ['.board'],
              overwrite: args.overwrite === true,
            })
          : undefined

        const { record, deduplicated } = store.create({ boardId, title, filePath, requestId })
        if (!deduplicated && filePath) {
          try {
            await store.withLock(record.boardId, extra?.signal, async () => {
              const bytes = Buffer.from(encodeBoard(record.board), 'utf8')
              writeFileAtomicSafe(filePath, bytes, extra?.signal)
            })
          } catch (error) {
            // Roll back the in-memory entry when initial file persistence fails or aborts.
            store.remove(record.boardId, requestId)
            throw error
          }
        }
        return {
          boardId: record.boardId,
          title: record.board.title,
          pageId: record.activePageId,
          pageCount: record.board.pages.length,
          objectCount: pageOf(record.board, record.activePageId).shapes.length,
          revision: record.revision,
          path: record.filePath ?? null,
          deduplicated,
          catalogOps: OP_CATALOG.map((e) => e.name),
          pageOps: PAGE_OP_CATALOG.map((e) => e.name),
        }
      },
    },
    {
      name: 'whiteboard_apply_ops',
      description:
        'Apply structured diagram operations to a whiteboard (add/update/move/resize/rotate/delete ' +
        'nodes, connect/disconnect arrows, style/align/distribute/group/layout, and page ops). ' +
        `${opCatalogText()} ${pageOpCatalogText()} ` +
        'Pass `requestId` for idempotent retries; aborted calls roll back cleanly.',
      inputSchema: {
        boardId: z.string().min(1).max(MAX_WB_ID_CHARS).describe('target board id'),
        ops: z.array(z.record(z.string(), z.unknown())).describe('ordered list of board/page operations'),
        page: z.union([z.number().int().min(1).max(MAX_PAGES), z.string().min(1)]).optional()
          .describe('optional 1-based page number or page id to start on'),
        requestId: z.string().min(1).max(100).optional().describe('optional idempotency key'),
      },
      handler: async (args, extra) => {
        throwIfAborted(extra?.signal, 'apply_ops')
        const boardId = typeof args.boardId === 'string' ? args.boardId.trim() : ''
        const record = store.get(boardId)
        if (!record) throw new Error(`whiteboard "${boardId}" not found`)
        if (!Array.isArray(args.ops)) throw new Error('ops must be an array')
        checkByteSize(args.ops, MAX_WB_OPS_BYTES, 'ops payload')

        const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : undefined
        return store.withLock(boardId, extra?.signal, async () => {
          if (requestId) {
            const cached = store.getIdempotent(record, `ops:${requestId}`)
            if (cached) return { ...(cached as Record<string, unknown>), deduplicated: true }
          }
          const startPage = resolvePage(record.board, args.page, record.activePageId)
          throwIfAborted(extra?.signal, 'apply_ops')

          // Work against cloned aliases and immutable board copy so abort/error leaves zero partial state.
          const nextAliases = new Map(record.aliases)
          const result = applyBoardOps(record.board, startPage.id, args.ops as readonly unknown[], {
            id: () => shortId('obj'),
            alias: nextAliases,
          })
          throwIfAborted(extra?.signal, 'apply_ops commit')

          const validated = boardSchema.safeParse(result.board)
          if (!validated.success) {
            throw new Error(`resulting whiteboard failed validation: ${validated.error.issues[0]?.message ?? 'invalid'}`)
          }
          const encoded = encodeBoard(validated.data)
          if (Buffer.byteLength(encoded, 'utf8') > MAX_BOARD_BYTES) {
            throw new Error('whiteboard exceeds maximum serialized size (32 MB)')
          }
          const targetPage = pageOf(validated.data, result.page)
          if (targetPage.shapes.length > MAX_PAGE_OBJECTS) {
            throw new Error(`page exceeds maximum object count (${MAX_PAGE_OBJECTS})`)
          }

          if (record.filePath) {
            writeFileAtomicSafe(record.filePath, Buffer.from(encoded, 'utf8'), extra?.signal)
          }

          // Commit in-memory state only after validation, abort check, and optional persistence succeed.
          record.board = validated.data
          record.activePageId = result.page
          record.aliases = nextAliases
          record.revision += 1
          record.updatedAt = Date.now()

          const payload = {
            boardId: record.boardId,
            revision: record.revision,
            activePageId: record.activePageId,
            appliedCount: result.applied.length,
            rejectedCount: result.rejected.length,
            applied: result.applied,
            rejected: result.rejected,
            pages: record.board.pages.map((p) => pageSummary(record, p)),
            deduplicated: false,
          }
          if (requestId) store.recordIdempotent(record, `ops:${requestId}`, payload)
          return payload
        })
      },
    },
    {
      name: 'whiteboard_outline',
      description:
        'Query the structured outline of a whiteboard (pages, objects, positions, text, and ' +
        'connector topology) within bounded object/text limits.',
      inputSchema: {
        boardId: z.string().min(1).max(MAX_WB_ID_CHARS).describe('target board id'),
        page: z.union([z.number().int().min(1).max(MAX_PAGES), z.string().min(1)]).optional()
          .describe('optional 1-based page number or page id'),
        maxObjects: z.number().int().min(1).max(MAX_WB_OUTLINE_OBJECTS).optional(),
        maxText: z.number().int().min(0).max(MAX_WB_OUTLINE_TEXT).optional(),
      },
      handler: async (args, extra) => {
        throwIfAborted(extra?.signal, 'outline')
        const boardId = typeof args.boardId === 'string' ? args.boardId.trim() : ''
        const record = store.get(boardId)
        if (!record) throw new Error(`whiteboard "${boardId}" not found`)
        const page = resolvePage(record.board, args.page, record.activePageId)
        const maxObjects =
          typeof args.maxObjects === 'number' && Number.isFinite(args.maxObjects)
            ? Math.min(MAX_WB_OUTLINE_OBJECTS, Math.max(1, Math.floor(args.maxObjects)))
            : 200
        const maxText =
          typeof args.maxText === 'number' && Number.isFinite(args.maxText)
            ? Math.min(MAX_WB_OUTLINE_TEXT, Math.max(0, Math.floor(args.maxText)))
            : 12_000
        const objects = describeBoard(page, { maxObjects, maxText })
        const connectors = page.shapes
          .filter((s): s is ArrowShape => s.type === 'arrow' && (Boolean(s.from) || Boolean(s.to)))
          .slice(0, maxObjects)
          .map((arrow) => ({
            id: arrow.id,
            ...(arrow.from ? { from: arrow.from } : {}),
            ...(arrow.to ? { to: arrow.to } : {}),
            ...(arrow.label?.trim() ? { label: arrow.label.trim().slice(0, 200) } : {}),
          }))
        return {
          boardId: record.boardId,
          title: record.board.title,
          revision: record.revision,
          page: pageSummary(record, page),
          pages: record.board.pages.map((p) => pageSummary(record, p)),
          objects,
          connectors,
          truncated: page.shapes.length > objects.length,
        }
      },
    },
    {
      name: 'whiteboard_export',
      description:
        'Export a whiteboard to SVG, PNG, or Visio VSDX inside the workspace directory with strict ' +
        'safe-path validation, size bounds, atomic temp-file writes, and AbortSignal cleanup.',
      inputSchema: {
        boardId: z.string().min(1).max(MAX_WB_ID_CHARS).describe('target board id'),
        format: z.enum(['svg', 'png', 'vsdx']).describe('export format'),
        path: z.string().optional().describe('optional output path inside allowed workspace root'),
        page: z.union([z.number().int().min(1).max(MAX_PAGES), z.string().min(1)]).optional()
          .describe('optional 1-based page number or page id (svg/png export one page; vsdx exports all)'),
        overwrite: z.boolean().optional().describe('allow overwriting an existing file'),
        requestId: z.string().min(1).max(100).optional().describe('optional idempotency key'),
      },
      handler: async (args, extra) => {
        throwIfAborted(extra?.signal, 'export')
        const boardId = typeof args.boardId === 'string' ? args.boardId.trim() : ''
        const record = store.get(boardId)
        if (!record) throw new Error(`whiteboard "${boardId}" not found`)
        const format = args.format
        if (format !== 'svg' && format !== 'png' && format !== 'vsdx') {
          throw new Error('format must be one of "svg", "png", or "vsdx"')
        }
        const requestId = typeof args.requestId === 'string' ? args.requestId.trim() : undefined

        return store.withLock(boardId, extra?.signal, async () => {
          const ext = `.${format}`
          const defaultName = `${sanitizeFileStem(record.board.title)}${ext}`
          const requestedPath = typeof args.path === 'string' ? args.path.trim() : undefined
          const targetPage =
            format === 'vsdx' ? undefined : resolvePage(record.board, args.page, record.activePageId)
          const fingerprint = JSON.stringify({
            format,
            page: targetPage?.id ?? 'ALL',
            path: requestedPath ?? defaultName,
          })
          if (requestId) {
            const cached = store.getIdempotent(record, `export:${requestId}`) as
              | { fingerprint: string; payload: Record<string, unknown> }
              | undefined
            if (cached) {
              if (cached.fingerprint !== fingerprint) {
                throw new Error(`requestId "${requestId}" was already used with different export parameters`)
              }
              return { ...cached.payload, deduplicated: true }
            }
          }

          const targetPath = resolveSafeWhiteboardPath({
            requestedPath,
            defaultSaveDir: deps.defaultSaveDir,
            allowedRoots: deps.allowedRoots,
            defaultFileName: defaultName,
            allowedExtensions: [ext],
            overwrite: args.overwrite === true,
          })

          let bytes: Buffer
          let width: number | undefined
          let height: number | undefined
          let skippedPictures = 0

          if (format === 'svg' || format === 'png') {
            const rendered = renderBoardPageToSvg(targetPage!, record.board.title)
            width = rendered.width
            height = rendered.height
            throwIfAborted(extra?.signal, `${format} render`)
            if (format === 'svg') {
              bytes = Buffer.from(rendered.svg, 'utf8')
            } else {
              if (!deps.renderSvgToPng) {
                throw new Error('PNG rasterization is unavailable in headless mode; export SVG or VSDX, or wire renderSvgToPng')
              }
              const png = await deps.renderSvgToPng({
                svg: rendered.svg,
                width: rendered.width,
                height: rendered.height,
                signal: extra?.signal,
              })
              throwIfAborted(extra?.signal, 'png validation')
              const parsed = parseBoardPicture(
                `data:image/png;base64,${png.toString('base64')}`,
                rendered.width,
                rendered.height,
              )
              bytes = Buffer.from(parsed.base64, 'base64')
            }
          } else {
            const visio = boardToVisio(record.board)
            skippedPictures = visio.skippedPictures
            throwIfAborted(extra?.signal, 'vsdx encode')
            const vsdxBytes = await writeVsdx(visio.pages)
            bytes = Buffer.from(vsdxBytes)
          }

          if (bytes.byteLength > MAX_WB_EXPORT_BYTES) {
            throw new Error(`exported ${format.toUpperCase()} exceeds ${MAX_WB_EXPORT_BYTES} bytes`)
          }
          writeFileAtomicSafe(targetPath, bytes, extra?.signal)
          const sha256 = createHash('sha256').update(bytes).digest('hex')
          const payload = {
            boardId: record.boardId,
            format,
            path: targetPath,
            bytes: bytes.byteLength,
            sha256,
            ...(width !== undefined ? { width } : {}),
            ...(height !== undefined ? { height } : {}),
            ...(format === 'vsdx' ? { pageCount: record.board.pages.length, skippedPictures } : {}),
            revision: record.revision,
            deduplicated: false,
          }
          if (requestId) store.recordIdempotent(record, `export:${requestId}`, { fingerprint, payload })
          return payload
        })
      },
    },
  ]
  return tools.map((tool) => ({
    ...tool,
    handler: async (args, extra) => {
      try {
        return await tool.handler(args, extra)
      } catch (error) {
        const message = redactStringSecrets(error instanceof Error ? error.message : String(error))
        throw new Error(message, { cause: error })
      }
    },
  }))
}
