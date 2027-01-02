/**
 * Pure, dependency-free ranking and query parsing engine for GenOffice Spotlight
 * (`Ctrl+K` / `Cmd+K`). Handles:
 * - Literal, regex-free matching (metacharacters like `.*+?^${}()|[]\` are safe)
 * - English prefix / word-boundary / substring / subsequence matching
 * - Unicode NFKC normalization, combining diacritic stripping, CJK substring,
 *   and built-in Pinyin / initialism aliases for common suite actions
 * - Bounded Damerau-Levenshtein typo tolerance for Latin queries (3..32 chars)
 * - Logarithmic recency boost and keyboard shortcut metadata
 * - `> ` prefix routing directly to AI Butler
 * - Hard query clamp so 10,000-char payloads never stall the UI thread
 */

export const MAX_QUERY_LENGTH = 512

export const MAX_TYPO_QUERY_LENGTH = 32

export const MIN_TYPO_QUERY_LENGTH = 3

const MAX_RECENCY_BOOST = 40

const HOUR_MS = 3_600_000

const ZERO_WIDTH_RE = /[\u0000\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g
const DIACRITIC_RE = /\p{Diacritic}/gu
const HAN_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/
const ASCII_WORD_RE = /^[a-z0-9]+$/
const EMPTY_RANGES: readonly [number, number][] = []
// Reusable scratch buffers for zero-allocation bounded Damerau-Levenshtein DP.
const DL_MAX_WORD_LEN = 64
const dlPrev2 = new Int16Array(DL_MAX_WORD_LEN + 1)
const dlPrev = new Int16Array(DL_MAX_WORD_LEN + 1)
const dlCurr = new Int16Array(DL_MAX_WORD_LEN + 1)

interface CachedNorm {
  readonly rawTitle: string
  readonly rawDetail: string
  readonly rawKeywords: readonly string[] | undefined
  readonly titleAscii: boolean
  readonly normTitle: string
  readonly normDetail: string
  readonly normKeywords: readonly string[]
  readonly kwJoined: string
  readonly hasHanTitle: boolean
}

const EMPTY_STRINGS: readonly string[] = []
const normCache = new WeakMap<RankableItem, CachedNorm>()

function getCachedNorm(item: RankableItem): CachedNorm {
  const rawTitle = typeof item.title === 'string' ? item.title : ''
  const rawDetail = typeof item.detail === 'string' ? item.detail : ''
  const rawKeywords = item.keywords
  const hit = normCache.get(item)
  if (
    hit &&
    hit.rawTitle === rawTitle &&
    hit.rawDetail === rawDetail &&
    hit.rawKeywords === rawKeywords
  ) {
    return hit
  }
  const titleAscii = isPureAscii(rawTitle)
  const normTitle = titleAscii ? rawTitle.toLowerCase() : normalizeForSearch(rawTitle)
  const normDetail =
    rawDetail.length === 0 ? '' : isPureAscii(rawDetail) ? rawDetail.toLowerCase() : normalizeForSearch(rawDetail)
  let normKeywords: readonly string[] = EMPTY_STRINGS
  let kwJoined = ''
  if (rawKeywords && rawKeywords.length > 0) {
    const arr: string[] = new Array(rawKeywords.length)
    for (let i = 0; i < rawKeywords.length; i++) {
      const kw = rawKeywords[i]!
      arr[i] = isPureAscii(kw) ? kw.toLowerCase() : normalizeForSearch(kw)
    }
    normKeywords = arr
    kwJoined = arr.join(' ')
  }
  const hasHanTitle = !titleAscii && HAN_RE.test(normTitle)
  const next: CachedNorm = {
    rawTitle,
    rawDetail,
    rawKeywords,
    titleAscii,
    normTitle,
    normDetail,
    normKeywords,
    kwJoined,
    hasHanTitle,
  }
  normCache.set(item, next)
  return next
}

export type PaletteQueryMode = 'all' | 'butler'

export interface ParsedPaletteQuery {
  readonly mode: PaletteQueryMode
  /** Raw input string as typed by the user (trimmed only for empty check). */
  readonly raw: string
  /** Effective query text with any leading `> ` Butler prefix removed and trimmed. */
  readonly text: string
  /** Normalized, length-bounded string safe for fast matching. */
  readonly normalized: string
  /** True when the input exceeded MAX_QUERY_LENGTH and was clamped for matching. */
  readonly truncated: boolean
  /** Space-separated normalized tokens (capped at 12 for bounded scoring). */
  readonly tokens: readonly string[]
  /** True when the normalized query contains CJK/Kana/Hangul characters. */
  readonly hasCjk: boolean
  /** True when normalized query is ASCII alphanumeric for fast typo checking. */
  readonly isAsciiTypoEligible: boolean
}

export interface RankableItem {
  readonly id: string
  readonly title: string
  readonly detail?: string
  readonly keywords?: readonly string[]
  readonly shortcut?: string
  readonly recencyMs?: number
  readonly groupBoost?: number
}

export type MatchKind =
  | 'empty'
  | 'exact'
  | 'prefix'
  | 'word-prefix'
  | 'substring'
  | 'cjk'
  | 'pinyin'
  | 'keyword'
  | 'subsequence'
  | 'typo'

export interface MatchScore {
  readonly score: number
  readonly matchKind: MatchKind
  /** Inclusive-start, exclusive-end ranges inside the original `title` string. */
  readonly titleMatches: readonly [number, number][]
}

export interface RankedResult<T extends RankableItem> extends MatchScore {
  readonly item: T
}

export interface HighlightSegment {
  readonly text: string
  readonly match: boolean
}

/**
 * Compact Pinyin / abbreviation aliases keyed by normalized Han terms.
 * Functional CJK string literals let users type Pinyin (e.g. `wendang`, `bg`,
 * `baiban`, `zsk`, `daiban`) when searching Chinese-localized palette rows.
 */
const CJK_PINYIN_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['文档', ['wendang', 'wd', 'doc', 'docs']],
  ['表格', ['biaoge', 'bg', 'sheet', 'sheets', 'excel']],
  ['演示', ['yanshi', 'ys', 'slide', 'slides', 'ppt']],
  ['幻灯片', ['huandengpian', 'hdp', 'slides', 'ppt']],
  ['白板', ['baiban', 'bb', 'whiteboard', 'board', 'wb']],
  ['浏览器', ['liulanqi', 'llq', 'browser', 'web']],
  ['终端', ['zhongduan', 'zd', 'terminal', 'shell', 'cli']],
  ['待办', ['daiban', 'db', 'todo', 'todos', 'task']],
  ['收藏', ['shoucang', 'sc', 'starred', 'star', 'fav']],
  ['星标', ['xingbiao', 'xb', 'starred', 'star']],
  ['知识库', ['zhishiku', 'zsk', 'kb', 'knowledge']],
  ['工作流', ['gongzuoliu', 'gzl', 'workflow', 'recipe']],
  ['管家', ['guanjia', 'gj', 'butler']],
  ['设置', ['shezhi', 'sz', 'settings', 'prefs']],
  ['新建', ['xinjian', 'xj', 'new', 'create']],
  ['打开', ['dakai', 'dk', 'open']],
  ['保存', ['baocun', 'bc', 'save']],
  ['另存为', ['lingcunwei', 'lcw', 'save as']],
  ['打印', ['dayin', 'dy', 'print']],
  ['导出', ['daochu', 'dc', 'export']],
  ['搜索', ['sousuo', 'ss', 'search', 'find']],
  ['查找', ['chazhao', 'cz', 'find']],
  ['撤销', ['chexiao', 'cx', 'undo']],
  ['重做', ['chongzuo', 'cz', 'redo']],
  ['放大', ['fangda', 'fd', 'zoom in']],
  ['缩小', ['suoxiao', 'sx', 'zoom out']],
  ['技能', ['jineng', 'jn', 'skill', 'skills']],
  ['插件', ['chajian', 'cj', 'plugin', 'plugins']],
  ['帮助', ['bangzhu', 'bz', 'help', 'manual']],
  ['标签页', ['biaoqianye', 'bqy', 'tab', 'tabs']],
]

/** Default keyboard shortcut badges shown on built-in palette items. */
export const SHORTCUT_HINTS: Readonly<Record<string, string>> = {
  'create:doc': 'Ctrl+N',
  'create:terminal': 'Ctrl+`',
  'create:browse': 'Ctrl+O',
  'command:save': 'Ctrl+S',
  'command:save-as': 'Ctrl+Shift+S',
  'command:print': 'Ctrl+P',
  'command:undo': 'Ctrl+Z',
  'command:redo': 'Ctrl+Y',
  'command:zoom-in': 'Ctrl+=',
  'command:zoom-out': 'Ctrl+-',
  'command:zoom-reset': 'Ctrl+0',
  'command:find': 'Ctrl+F',
  'butler:ask': 'Enter',
}

/** Resolve a display shortcut hint for a row ID or explicit command verb. */
export function shortcutForRow(rowId: string): string {
  if (typeof rowId !== 'string' || !rowId) return ''
  if (Object.prototype.hasOwnProperty.call(SHORTCUT_HINTS, rowId)) {
    const direct = SHORTCUT_HINTS[rowId]
    if (typeof direct === 'string') return direct
  }
  if (rowId.startsWith('command:')) {
    const parts = rowId.split(':')
    const verb = parts[parts.length - 1]
    if (verb) {
      const key = `command:${verb}`
      if (Object.prototype.hasOwnProperty.call(SHORTCUT_HINTS, key)) {
        const val = SHORTCUT_HINTS[key]
        if (typeof val === 'string') return val
      }
    }
  }
  return ''
}

/** Normalize a string for safe, case-insensitive, diacritic-insensitive matching. */
export function normalizeForSearch(input: string): string {
  if (typeof input !== 'string' || input.length === 0) return ''
  // NFKC folds full-width ASCII letters/digits and compatibility forms.
  let out = input.replace(ZERO_WIDTH_RE, '')
  if (typeof out.normalize === 'function') {
    out = out.normalize('NFKC')
    // Strip combining marks only when non-ASCII chars exist (fast path for ASCII).
    if (/[^\u0000-\u007f]/.test(out)) {
      out = out.normalize('NFD').replace(DIACRITIC_RE, '').normalize('NFC')
    }
  }
  return out.toLowerCase().trim()
}

/** Parse a raw palette input string, detecting `> ` Butler routing and bounds. */
export function parsePaletteQuery(rawInput: string): ParsedPaletteQuery {
  const raw = typeof rawInput === 'string' ? rawInput : ''
  // Strip leading whitespace and null/zero-width bytes before checking `>`.
  const cleanedLeading = raw.replace(ZERO_WIDTH_RE, '').trimStart()
  let mode: PaletteQueryMode = 'all'
  let body = cleanedLeading
  if (cleanedLeading.startsWith('>')) {
    mode = 'butler'
    body = cleanedLeading.slice(1).trimStart()
  }
  const trimmedBody = body.trim()
  const truncated = trimmedBody.length > MAX_QUERY_LENGTH
  const text = truncated ? trimmedBody.slice(0, MAX_QUERY_LENGTH) : trimmedBody
  const normalized = normalizeForSearch(text)
  const tokens = normalized
    ? normalized.split(/\s+/).filter(Boolean).slice(0, 12)
    : []
  const hasCjk = normalized.length > 0 && HAN_RE.test(normalized)
  const isAsciiTypoEligible =
    normalized.length >= MIN_TYPO_QUERY_LENGTH &&
    normalized.length <= MAX_TYPO_QUERY_LENGTH &&
    ASCII_WORD_RE.test(normalized)

  return {
    mode,
    raw,
    text,
    normalized,
    truncated,
    tokens,
    hasCjk,
    isAsciiTypoEligible,
  }
}

/** Logarithmic recency boost in [0, 40] ms-safe range. */
export function recencyBoost(recencyMs: number | undefined, nowMs: number): number {
  if (!recencyMs || !Number.isFinite(recencyMs) || recencyMs <= 0) return 0
  const ageHours = Math.max(0, (nowMs - recencyMs) / HOUR_MS)
  if (!Number.isFinite(ageHours)) return 0
  // Within 1 hour -> ~40; 1 day -> ~26; 7 days -> ~14; 30 days -> ~6.
  const boost = MAX_RECENCY_BOOST / (1 + Math.log2(1 + ageHours / 4))
  return Math.max(0, Math.min(MAX_RECENCY_BOOST, Math.round(boost * 10) / 10))
}

/**
 * Score a single item against a parsed or raw query. Returns null when the
 * item does not match (empty query always matches with recency + groupBoost).
 */
export function scoreItem(
  queryInput: string | ParsedPaletteQuery,
  item: RankableItem,
  nowMs: number = Date.now(),
): MatchScore | null {
  const pq = typeof queryInput === 'string' ? parsePaletteQuery(queryInput) : queryInput
  return scoreItemInternal(pq, item, nowMs, true)
}

function scoreItemInternal(
  pq: ParsedPaletteQuery,
  item: RankableItem,
  nowMs: number,
  wantRanges: boolean,
): MatchScore | null {
  const q = pq.normalized
  if (!q) {
    return {
      score: recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
      matchKind: 'empty',
      titleMatches: EMPTY_RANGES,
    }
  }

  const cached = getCachedNorm(item)
  const rawTitle = cached.rawTitle
  const normTitle = cached.normTitle
  const normDetail = cached.normDetail

  if (normTitle === q) {
    return {
      score: 1200 + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
      matchKind: 'exact',
      titleMatches: wantRanges ? findLiteralRange(rawTitle, pq.text) : EMPTY_RANGES,
    }
  }

  const inTitle = normTitle.indexOf(q)
  if (inTitle === 0) {
    const brevity = Math.max(0, 20 - Math.min(20, Math.floor((normTitle.length - q.length) / 3)))
    return {
      score: 1000 + brevity + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
      matchKind: pq.hasCjk ? 'cjk' : 'prefix',
      titleMatches: wantRanges ? findLiteralRange(rawTitle, pq.text) : EMPTY_RANGES,
    }
  }
  if (inTitle > 0) {
    const prev = normTitle.charCodeAt(inTitle - 1)
    const isWordStart =
      prev === 32 || prev === 45 || prev === 95 || prev === 47 || prev === 92 || prev === 46 || prev === 58
    const base = isWordStart && !pq.hasCjk ? 950 - Math.min(inTitle, 50) : 900 - Math.min(inTitle, 100)
    return {
      score: base + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
      matchKind: isWordStart && !pq.hasCjk ? 'word-prefix' : pq.hasCjk ? 'cjk' : 'substring',
      titleMatches: wantRanges ? findLiteralRange(rawTitle, pq.text) : EMPTY_RANGES,
    }
  }

  // Explicit keywords or shortcut match (pre-normalized in WeakMap cache).
  const normKeywords = cached.normKeywords
  if (normKeywords.length > 0) {
    for (let i = 0; i < normKeywords.length; i++) {
      const nkw = normKeywords[i]!
      if (!nkw) continue
      const idx = nkw.indexOf(q)
      if (idx === 0) {
        return {
          score: 870 + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
          matchKind: 'keyword',
          titleMatches: EMPTY_RANGES,
        }
      }
      if (idx > 0) {
        return {
          score: 840 - Math.min(idx, 40) + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
          matchKind: 'keyword',
          titleMatches: EMPTY_RANGES,
        }
      }
    }
  }
  if (item.shortcut) {
    const ns = item.shortcut.toLowerCase()
    if (ns === q || ns.includes(q)) {
      return {
        score: 855 + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
        matchKind: 'keyword',
        titleMatches: EMPTY_RANGES,
      }
    }
  }

  // Built-in Pinyin / abbreviation aliases for Chinese-titled rows (skip for pure ASCII titles).
  if (!pq.hasCjk && cached.hasHanTitle && matchesPinyinAlias(q, normTitle)) {
    return {
      score: 845 + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
      matchKind: 'pinyin',
      titleMatches: EMPTY_RANGES,
    }
  }

  const inDetail = normDetail.indexOf(q)
  if (inDetail === 0) {
    return {
      score: 800 + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
      matchKind: pq.hasCjk ? 'cjk' : 'substring',
      titleMatches: EMPTY_RANGES,
    }
  }
  if (inDetail > 0) {
    return {
      score: 700 - Math.min(inDetail, 100) + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
      matchKind: pq.hasCjk ? 'cjk' : 'substring',
      titleMatches: EMPTY_RANGES,
    }
  }

  // Multi-token AND match across title + detail (helps queries like "new doc").
  if (pq.tokens.length > 1) {
    const kwText = cached.kwJoined
    let matchedAll = true
    let inTitleCount = 0
    for (let i = 0; i < pq.tokens.length; i++) {
      const tok = pq.tokens[i]!
      if (normTitle.includes(tok)) {
        inTitleCount += 1
      } else if (
        !normDetail.includes(tok) &&
        !(kwText && kwText.includes(tok)) &&
        !(cached.hasHanTitle && matchesPinyinAlias(tok, normTitle))
      ) {
        matchedAll = false
        break
      }
    }
    if (matchedAll) {
      return {
        score: 640 + inTitleCount * 15 + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
        matchKind: pq.hasCjk ? 'cjk' : 'substring',
        titleMatches: wantRanges ? findMultiTokenRanges(rawTitle, pq.tokens) : EMPTY_RANGES,
      }
    }
  }

  // Ordered subsequence match (skip huge queries and overly sparse URL-like hits).
  if (q.length <= 64) {
    const maxSpread = Math.max(16, q.length * 4)
    const titleSub = subsequenceMatch(q, normTitle, wantRanges)
    if (titleSub !== null && titleSub.spread <= maxSpread) {
      return {
        score: 600 - Math.min(titleSub.spread, 200) + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
        matchKind: 'subsequence',
        titleMatches: titleSub.ranges,
      }
    }
    if (normDetail.length > 0) {
      const detailSub = subsequenceMatch(q, normDetail, false)
      if (detailSub !== null && detailSub.spread <= maxSpread) {
        return {
          score: 500 - Math.min(detailSub.spread, 200) + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
          matchKind: 'subsequence',
          titleMatches: EMPTY_RANGES,
        }
      }
    }
  }

  // Bounded typo tolerance for short ASCII queries only (prevents CJK false positives).
  if (pq.isAsciiTypoEligible) {
    const maxDist = q.length <= 5 ? 1 : 2
    const dist = bestWordEditDistance(q, normTitle, maxDist)
    if (dist !== null) {
      return {
        score: 420 - dist * 80 + recencyBoost(item.recencyMs, nowMs) + (item.groupBoost ?? 0),
        matchKind: 'typo',
        titleMatches: EMPTY_RANGES,
      }
    }
  }

  return null
}

/**
 * Compatibility helper matching the original `scoreMatch(query, title, detail)`
 * contract (prefix > title substring > detail > subsequence, empty => 0, miss => null).
 */
export function scoreMatch(query: string, title: string, detail = ''): number | null {
  const pq = parsePaletteQuery(query)
  if (!pq.normalized) return 0
  // Avoid fuzzy typo hits on legacy scoreMatch calls (e.g. 'nxw' must miss 'New spreadsheet').
  const result = scoreItem(
    { ...pq, isAsciiTypoEligible: false },
    { id: '', title, detail },
    0,
  )
  return result ? result.score : null
}

/**
 * Rank a catalog of items and return the top `limit` matches sorted descending
 * by score, preserving source order on ties.
 */
/**
 * Rank a catalog of items and return the top `limit` matches sorted descending
 * by score, preserving source order on ties. Uses a cached normalization pass
 * and defers highlight range allocation strictly to the winning top-K slice.
 */
export function rankItems<T extends RankableItem>(
  query: string | ParsedPaletteQuery,
  items: readonly T[],
  options?: { readonly limit?: number; readonly nowMs?: number },
): RankedResult<T>[] {
  const pq = typeof query === 'string' ? parsePaletteQuery(query) : query
  const nowMs = options?.nowMs ?? Date.now()
  const limit = options?.limit
  const len = items.length
  if (len === 0) return []
  if (limit !== undefined && limit <= 0) return []

  const useCap = limit !== undefined && limit < len
  const scoredIndices: number[] = []
  const scores: number[] = []
  const kinds: MatchKind[] = []
  let minIdx = 0
  let minScore = Infinity

  for (let i = 0; i < len; i++) {
    const match = scoreItemInternal(pq, items[i]!, nowMs, false)
    if (match === null) continue
    if (!useCap || scoredIndices.length < limit) {
      const slot = scoredIndices.length
      scoredIndices.push(i)
      scores.push(match.score)
      kinds.push(match.matchKind)
      if (match.score < minScore) {
        minScore = match.score
        minIdx = slot
      }
      continue
    }
    // Strictly greater preserves source order on ties without growing the buffer.
    if (match.score <= minScore) continue
    scoredIndices[minIdx] = i
    scores[minIdx] = match.score
    kinds[minIdx] = match.matchKind
    minScore = scores[0]!
    minIdx = 0
    for (let j = 1; j < scores.length; j++) {
      if (scores[j]! < minScore) {
        minScore = scores[j]!
        minIdx = j
      }
    }
  }

  const order = new Int32Array(scoredIndices.length)
  for (let i = 0; i < order.length; i++) order[i] = i
  order.sort((a, b) => scores[b]! - scores[a]! || scoredIndices[a]! - scoredIndices[b]!)

  const take = limit !== undefined && order.length > limit ? limit : order.length
  const out: RankedResult<T>[] = new Array(take)
  for (let i = 0; i < take; i++) {
    const k = order[i]!
    const item = items[scoredIndices[k]!]!
    const full = pq.normalized ? scoreItemInternal(pq, item, nowMs, true) : null
    out[i] = {
      item,
      score: scores[k]!,
      matchKind: kinds[k]!,
      titleMatches: full ? full.titleMatches : EMPTY_RANGES,
    }
  }
  return out
}

/**
 * Split `text` into plain and matched segments for safe JSX `<mark>` rendering
 * (never emits HTML strings).
 */
export function highlightSegments(
  text: string,
  ranges: readonly [number, number][] | undefined,
): HighlightSegment[] {
  if (!text) return []
  if (!ranges || ranges.length === 0) return [{ text, match: false }]
  const sorted = [...ranges]
    .map(([s, e]) => [Math.max(0, s), Math.min(e, text.length)] as const)
    .filter(([s, e]) => e > s && s < text.length)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (sorted.length === 0) return [{ text, match: false }]

  const merged: [number, number][] = []
  for (const [s, e] of sorted) {
    const last = merged[merged.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else merged.push([s, e])
  }

  const out: HighlightSegment[] = []
  let cursor = 0
  for (const [s, e] of merged) {
    if (s > cursor) out.push({ text: text.slice(cursor, s), match: false })
    out.push({ text: text.slice(s, e), match: true })
    cursor = e
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor), match: false })
  return out
}

// ── internal helpers ──

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) return false
  }
  return true
}

function matchesPinyinAlias(query: string, normTitle: string): boolean {
  if (query.length < 2) return false
  for (let i = 0; i < CJK_PINYIN_ALIASES.length; i++) {
    const [term, aliases] = CJK_PINYIN_ALIASES[i]!
    if (!normTitle.includes(term)) continue
    for (let j = 0; j < aliases.length; j++) {
      const alias = aliases[j]!
      if (alias.startsWith(query) || query === alias) return true
    }
  }
  return false
}

function findLiteralRange(rawTitle: string, needle: string): [number, number][] {
  if (!needle) return []
  const loweredTitle = rawTitle.toLowerCase()
  const loweredNeedle = needle.toLowerCase()
  // Guard against locale/casing expansions (e.g. dotted capital I) shifting UTF-16 indices.
  if (loweredTitle.length !== rawTitle.length || loweredNeedle.length !== needle.length) return []
  const idx = loweredTitle.indexOf(loweredNeedle)
  if (idx === -1 || idx + needle.length > rawTitle.length) return []
  return [[idx, idx + needle.length]]
}

function findMultiTokenRanges(rawTitle: string, tokens: readonly string[]): [number, number][] {
  const loweredTitle = rawTitle.toLowerCase()
  if (loweredTitle.length !== rawTitle.length) return []
  const ranges: [number, number][] = []
  for (const tok of tokens) {
    if (!tok) continue
    const idx = loweredTitle.indexOf(tok)
    if (idx !== -1 && idx + tok.length <= rawTitle.length) ranges.push([idx, idx + tok.length])
  }
  return ranges
}

function subsequenceMatch(
  query: string,
  text: string,
  captureRanges = true,
): { spread: number; ranges: readonly [number, number][] } | null {
  const qLen = query.length
  if (qLen === 0 || text.length < qLen) return null
  // Fast existence + spread pass with zero array allocations on misses.
  let from = 0
  let spread = 0
  for (let i = 0; i < qLen; i++) {
    const at = text.indexOf(query[i]!, from)
    if (at === -1) return null
    spread += at - from
    from = at + 1
  }
  if (!captureRanges) return { spread, ranges: EMPTY_RANGES }
  from = 0
  const ranges: [number, number][] = []
  for (let i = 0; i < qLen; i++) {
    const at = text.indexOf(query[i]!, from)
    const last = ranges[ranges.length - 1]
    if (last && last[1] === at) last[1] = at + 1
    else ranges.push([at, at + 1])
    from = at + 1
  }
  return { spread, ranges }
}

function isWordDelimiter(code: number): boolean {
  return (
    code <= 32 ||
    code === 47 || // /
    code === 92 || // \
    code === 46 || // .
    code === 95 || // _
    code === 58 || // :
    code === 45 || // -
    code === 43 || // +
    code === 40 || // (
    code === 41 || // )
    code === 91 || // [
    code === 93 || // ]
    code === 123 || // {
    code === 125 // }
  )
}

function asciiLetterMask(str: string, offset: number, len: number): number {
  let mask = 0
  for (let i = 0; i < len; i++) {
    const c = str.charCodeAt(offset + i)
    if (c >= 97 && c <= 122) mask |= 1 << (c - 97)
  }
  return mask
}

function popcount32(x: number): number {
  let v = x - ((x >>> 1) & 0x55555555)
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333)
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

/**
 * Bounded Damerau-Levenshtein distance against ASCII words in `normTitle`.
 * Uses a zero-allocation index scan, 26-bit letter mask pre-filter, and
 * reusable scratch row buffers so 5,000 items stay well under 16ms p95.
 */
function bestWordEditDistance(query: string, normTitle: string, maxDist: number): number | null {
  const tLen = normTitle.length
  if (tLen === 0) return null
  let best = maxDist + 1
  const qLen = query.length
  const qMask = asciiLetterMask(query, 0, qLen)
  const q0 = query.charCodeAt(0)
  const q1 = qLen > 1 ? query.charCodeAt(1) : -1
  let start = 0
  while (start < tLen) {
    while (start < tLen && isWordDelimiter(normTitle.charCodeAt(start))) start++
    if (start >= tLen) break
    let end = start
    let ascii = true
    while (end < tLen) {
      const code = normTitle.charCodeAt(end)
      if (isWordDelimiter(code)) break
      if (code > 127) ascii = false
      end++
    }
    const wLen = end - start
    if (ascii && wLen <= DL_MAX_WORD_LEN && Math.abs(wLen - qLen) <= maxDist) {
      const w0 = normTitle.charCodeAt(start)
      const w1 = wLen > 1 ? normTitle.charCodeAt(start + 1) : -1
      // Quick first-two-char + 26-bit letter-mask filter skips ~99% of DP calls.
      if (qLen < 3 || wLen < 3 || q0 === w0 || q1 === w1 || q0 === w1) {
        const wMask = asciiLetterMask(normTitle, start, wLen)
        if (popcount32(qMask & ~wMask) <= Math.min(maxDist, best - 1)) {
          const dist = boundedDamerauLevenshteinSlice(
            query,
            normTitle,
            start,
            wLen,
            Math.min(maxDist, best - 1),
          )
          if (dist !== null && dist < best) {
            best = dist
            if (best <= 1) return best
          }
        }
      }
    }
    start = end + 1
  }
  return best <= maxDist ? best : null
}

function boundedDamerauLevenshteinSlice(
  a: string,
  b: string,
  bOffset: number,
  n: number,
  maxDist: number,
): number | null {
  const m = a.length
  if (Math.abs(m - n) > maxDist) return null
  for (let j = 0; j <= n; j++) dlPrev[j] = j

  for (let i = 1; i <= m; i++) {
    dlCurr[0] = i
    let rowMin = i
    const ai = a.charCodeAt(i - 1)
    for (let j = 1; j <= n; j++) {
      const bj = b.charCodeAt(bOffset + j - 1)
      const cost = ai === bj ? 0 : 1
      let val = dlPrev[j]! + 1
      const ins = dlCurr[j - 1]! + 1
      if (ins < val) val = ins
      const sub = dlPrev[j - 1]! + cost
      if (sub < val) val = sub
      // Optimal string alignment transposition for adjacent swapped chars.
      if (
        i > 1 &&
        j > 1 &&
        ai === b.charCodeAt(bOffset + j - 2) &&
        a.charCodeAt(i - 2) === bj
      ) {
        const trans = dlPrev2[j - 2]! + cost
        if (trans < val) val = trans
      }
      dlCurr[j] = val
      if (val < rowMin) rowMin = val
    }
    if (rowMin > maxDist) return null
    for (let j = 0; j <= n; j++) {
      dlPrev2[j] = dlPrev[j]!
      dlPrev[j] = dlCurr[j]!
    }
  }
  const result = dlPrev[n]!
  return result <= maxDist ? result : null
}
