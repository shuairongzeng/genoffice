/**
 * SQLite FTS5 backend for AI Butler long-term memories (Memory Engine 2.5).
 *
 * Uses Node 24's built-in `node:sqlite` module with zero native npm dependencies
 * and degrades cleanly when `node:sqlite` or FTS5 is unavailable.
 *
 * Capabilities:
 *  - Dual-stream FTS5 index (CJK bigram + unigram/word shadow columns) with
 *    emoji and RTL token preservation and strict query-injection neutralization.
 *  - Hybrid ranking combining FTS5 BM25 relevance, exact-phrase bonus, kind
 *    weight, exponential recency decay, and pin boost.
 *  - Lossless, idempotent, AbortSignal-aware migration from legacy
 *    `butler-memories.json` with `0o600` backup preservation.
 *  - Corrupt database detection and quarantine recovery (including sidecar cleanup).
 *  - Exact-hash and FTS-bounded Jaccard similarity deduplication/merge.
 *  - Preference-conflict superseding via `supersededBy` lineage without deletion.
 *  - Auto-archiving of stale ephemeral memories while protecting pinned/durable facts.
 */

import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'

import type { DatabaseSync } from 'node:sqlite'
import type {
  ButlerMemoryEntry,
  ButlerMemoryKind,
} from '../../shared/butler-orchestrator-api'
import {
  BUTLER_MEMORY_MAX_ARTIFACT_LEN,
  BUTLER_MEMORY_MAX_ARTIFACTS,
  BUTLER_MEMORY_MAX_KEYWORD_LEN,
  BUTLER_MEMORY_MAX_KEYWORDS,
  BUTLER_MEMORY_MAX_QUERY_LEN,
  BUTLER_MEMORY_MAX_SUMMARY_LEN,
  BUTLER_MEMORY_MAX_TITLE_LEN,
  type ButlerMemoryListQuery,
  type ButlerMemoryStats,
} from '../../shared/butler-v2-api'

const SCHEMA_VERSION = 1
const TOKENIZER_VERSION = 1
const SECURE_FILE_MODE = 0o600
const DEFAULT_RECENCY_HALF_LIFE_DAYS = 30
const DEFAULT_EPHEMERAL_MAX_AGE_DAYS = 30
const DEFAULT_SIMILARITY_THRESHOLD = 0.82
const DEFAULT_MAX_STORED = 10_000
const MAX_INDEXABLE_FIELD_LEN = 120_000
const MAX_SOURCE_KEY_LEN = 160
const MAX_ID_LEN = 128
const MAX_QUERY_TERMS = 24
const MATCH_CANDIDATE_CAP = 500
const DAY_MS = 86_400_000

const VALID_KINDS = new Set<ButlerMemoryKind>(['mission', 'conversation', 'fact'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SIR_LEFTOVER_RE = /(?:^|[\s,，。！？!?])[，,]?\s*\bsir\b[，,]?/gi
const CONTROL_AND_BIDI_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g
const SQLITE_CORRUPT_RE =
  /SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|file is not a database|malformed database schema|corrupt/i

const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x2e80, 0x2fdf],
  [0x3005, 0x3007],
  [0x3040, 0x30ff],
  [0x3100, 0x312f],
  [0x3130, 0x318f],
  [0x31a0, 0x31ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa960, 0xa97f],
  [0xac00, 0xd7ff],
  [0xf900, 0xfaff],
  [0xff66, 0xff9f],
  [0x1100, 0x11ff],
  [0x20000, 0x323af],
]

const WORD_CHAR_RE = /^[\p{L}\p{N}\p{M}]$/u
const EMOJI_RUN_RE = /(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/gu

const EPHEMERAL_KEYWORD_SET = new Set([
  'temp',
  'temporary',
  'ephemeral',
  'transient',
  'weather',
  'forecast',
  'reminder',
  'today',
  'tomorrow',
  '临时',
  '暂存',
  '天气',
  '提醒',
  '今天',
  '明天',
  '一次性',
])

const PREF_ZH_RE = /^(?:用户)?(?:偏好|默认|设置|喜欢用?|习惯用?)\s*([\u4e00-\u9fffa-zA-Z0-9_-]{1,20})\s*(?:[:：为是=]\s*)(.+)$/
const PREF_EN_RE = /^(?:user\s+)?(?:prefers?|default|setting|preference)\s+([a-z0-9_ -]{1,24}?)\s*(?:[:=]|is|to)\s+(.+)$/i
const PREF_COLON_RE = /^(language|theme|timezone|tone|format|font|locale|editor|model|voice|output|style|indent|tab_size|语言|主题|时区|语气|格式|字体|模型|风格)\s*[:：=]\s*(.+)$/i

const EPHEMERAL_TEXT_RE = /(?:明天|今天|临时|一次性|天气预报|weather forecast|temp(?:orary)? note|ephemeral)/i

type NodeSqliteModule = typeof import('node:sqlite')

/** Extended memory entry carrying SQLite lifecycle and conflict-lineage metadata. */
export interface ButlerMemorySqliteRecord extends ButlerMemoryEntry {
  readonly supersededBy?: string
  readonly archived?: boolean
  readonly archivedAt?: number
  readonly ephemeral?: boolean
  readonly preferenceKey?: string
  readonly contentHash?: string
}

/** Score components returned alongside hybrid search hits for diagnostics and tests. */
export interface ButlerMemoryScoreBreakdown {
  readonly bm25: number
  readonly bm25Norm: number
  readonly phraseBonus: number
  readonly kindBonus: number
  readonly recency: number
  readonly pinBoost: number
  readonly matchBoost: number
  readonly hybrid: number
  readonly matchMode: 'and' | 'or' | 'scan' | 'exact-emoji'
}

export interface ButlerMemorySearchHit {
  readonly entry: ButlerMemorySqliteRecord
  readonly score: number
  readonly breakdown: ButlerMemoryScoreBreakdown
}

export interface ButlerMemorySearchOptions extends ButlerMemoryListQuery {
  readonly nowMs?: number
  readonly includeSuperseded?: boolean
  readonly includeArchived?: boolean
  readonly recencyHalfLifeDays?: number
}

export interface ButlerMemoryUpsertOptions {
  readonly deduplicate?: boolean
  readonly similarityThreshold?: number
  readonly detectPreferenceConflicts?: boolean
  readonly signal?: AbortSignal
  readonly nowMs?: number
}

export interface ButlerMemoryUpsertResult {
  readonly inserted: number
  readonly updated: number
  readonly merged: number
  readonly superseded: number
  readonly rejected: number
  readonly totalActive: number
  readonly aborted: boolean
}

export interface ButlerMemoryMigrationResult {
  readonly migrated: boolean
  readonly skipped: boolean
  readonly reason: 'ok' | 'already-migrated' | 'missing' | 'corrupt' | 'aborted' | 'error'
  readonly imported: number
  readonly backupPath?: string
  readonly error?: string
}

export interface ButlerMemoryArchiveOptions {
  readonly nowMs?: number
  readonly maxAgeDays?: number
  readonly signal?: AbortSignal
}

export interface ButlerMemoryExtendedStats extends ButlerMemoryStats {
  readonly active: number
  readonly archived: number
  readonly superseded: number
}

export interface ButlerSqliteProbeResult {
  readonly available: boolean
  readonly sqliteVersion: string | null
  readonly error?: string
}

export interface ButlerMemorySqliteStoreOptions {
  readonly maxStored?: number
  readonly legacyJsonPath?: string
  readonly disableFallbackCheck?: boolean
}

interface RawDbRow {
  rowid: number
  id: string
  kind: string
  source_key: string
  title: string
  summary: string
  keywords_json: string
  artifacts_json: string | null
  pinned: number
  superseded_by: string | null
  archived: number
  archived_at: number | null
  ephemeral: number
  preference_key: string | null
  content_hash: string
  created_at: number
  updated_at: number
}

interface TokenizedStreams {
  readonly bi: string[]
  readonly uni: string[]
  readonly emojis: string[]
}

interface ParsedQueryTerm {
  readonly folded: string
  readonly bigramSafe: boolean
  readonly tokens: TokenizedStreams
}

let cachedSqliteModule: NodeSqliteModule | null | undefined

function loadNodeSqlite(): NodeSqliteModule | null {
  if (cachedSqliteModule !== undefined) return cachedSqliteModule
  try {
    const anchor =
      typeof __filename === 'string' ? __filename : resolve(process.cwd(), 'package.json')
    const req = createRequire(anchor)
    cachedSqliteModule = req('node:sqlite') as NodeSqliteModule
  } catch {
    cachedSqliteModule = null
  }
  return cachedSqliteModule
}

/** Probe whether Node built-in `node:sqlite` and FTS5 virtual tables work in this runtime. */
export function probeSqliteFts5(): ButlerSqliteProbeResult {
  const sqlite = loadNodeSqlite()
  if (!sqlite) {
    return { available: false, sqliteVersion: null, error: 'node:sqlite unavailable' }
  }
  let db: DatabaseSync | null = null
  try {
    db = new sqlite.DatabaseSync(':memory:')
    const verRow = db.prepare('SELECT sqlite_version() AS v').get() as { v?: string } | undefined
    const sqliteVersion = typeof verRow?.v === 'string' ? verRow.v : null
    db.exec("CREATE VIRTUAL TABLE _fts_probe USING fts5(a, content='', contentless_delete=1)")
    db.prepare('INSERT INTO _fts_probe(rowid, a) VALUES (1, ?)').run('genoffice')
    const hit = db.prepare('SELECT rowid FROM _fts_probe WHERE _fts_probe MATCH ?').get('"genoffice"')
    if (!hit) {
      return { available: false, sqliteVersion, error: 'FTS5 probe query returned no rows' }
    }
    return { available: true, sqliteVersion }
  } catch (err) {
    return {
      available: false,
      sqliteVersion: null,
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    try {
      db?.close()
    } catch {
      // Ignore probe cleanup errors.
    }
  }
}

/** Derive the SQLite DB path sibling to a legacy `butler-memories.json` path. */
export function resolveButlerMemoryDbPath(jsonOrDbPath: string): string {
  if (/\.(sqlite|sqlite3|db)$/i.test(jsonOrDbPath)) return jsonOrDbPath
  if (/\.json$/i.test(jsonOrDbPath)) return jsonOrDbPath.replace(/\.json$/i, '.sqlite')
  return `${jsonOrDbPath}.sqlite`
}

/** Derive the lossless backup path for legacy JSON migration. */
export function resolveButlerMemoryBackupPath(jsonPath: string): string {
  return `${jsonPath}.legacy-backup.json`
}

function enforceSecureMode(filePath: string): void {
  try {
    if (existsSync(filePath)) chmodSync(filePath, SECURE_FILE_MODE)
  } catch {
    // Best-effort on Windows NTFS or restricted filesystems.
  }
}

function enforceDbSidecarModes(dbPath: string): void {
  enforceSecureMode(dbPath)
  enforceSecureMode(`${dbPath}-wal`)
  enforceSecureMode(`${dbPath}-shm`)
}

function removeDbSidecars(dbPath: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      rmSync(`${dbPath}${suffix}`, { force: true })
    } catch {
      // Ignore missing or locked sidecars during recovery cleanup.
    }
  }
}

function atomicWriteSync0600(filePath: string, content: string): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmp = join(dir, `.${basename(filePath)}.${randomBytes(6).toString('hex')}.tmp`)
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', mode: SECURE_FILE_MODE })
    enforceSecureMode(tmp)
    renameSync(tmp, filePath)
    enforceSecureMode(filePath)
  } catch (err) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      // Ignore temp cleanup failure.
    }
    throw err
  }
}

function stripControlAndBidi(text: string): string {
  return text.replace(CONTROL_AND_BIDI_RE, '')
}

function stripLegacySir(text: string): string {
  return stripControlAndBidi(text)
    .replace(SIR_LEFTOVER_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，、.。:：—-]+/, '')
    .trim()
}

function clipCodePoints(text: string, maxLen: number): string {
  const clean = stripControlAndBidi(text).replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  if (clean.length <= maxLen) return clean
  const cps = Array.from(clean)
  if (cps.length <= maxLen) return clean
  return `${cps.slice(0, maxLen - 1).join('').trimEnd()}…`
}

function isCjk(cp: number): boolean {
  for (const [lo, hi] of CJK_RANGES) {
    if (cp >= lo && cp <= hi) return true
  }
  return false
}

function foldText(text: string): string {
  return stripControlAndBidi(text).normalize('NFKC').toLowerCase()
}

function encodeEmojiToken(emoji: string): string {
  const hex = Array.from(emoji)
    .map((ch) => ch.codePointAt(0)!.toString(16))
    .join('_')
  return `emj_${hex}`
}

function extractEmojiTokens(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const matches = text.match(EMOJI_RUN_RE)
  if (!matches) return out
  for (const m of matches) {
    const encoded = encodeEmojiToken(m)
    if (!seen.has(encoded)) {
      seen.add(encoded)
      out.push(encoded)
    }
  }
  return out
}

/**
 * Dual-stream pre-tokenizer for FTS5 `unicode61`:
 *  - `bi`: CJK character bigrams (single char if run length is 1), Latin/RTL words, and encoded emoji tokens.
 *  - `uni`: CJK single characters, Latin/RTL words, and encoded emoji tokens.
 */
export function tokenizeForMemoryFts(rawText: string): TokenizedStreams {
  const bounded = rawText.length > MAX_INDEXABLE_FIELD_LEN ? rawText.slice(0, MAX_INDEXABLE_FIELD_LEN) : rawText
  const folded = foldText(bounded)
  const bi: string[] = []
  const uni: string[] = []
  const emojis = extractEmojiTokens(folded)

  let runKind: 'cjk' | 'word' | null = null
  let runChars: string[] = []

  const flushRun = (): void => {
    if (runKind === null || runChars.length === 0) return
    if (runKind === 'word') {
      const word = runChars.join('')
      bi.push(word)
      uni.push(word)
    } else {
      for (const ch of runChars) uni.push(ch)
      if (runChars.length === 1) {
        bi.push(runChars[0]!)
      } else {
        for (let i = 0; i + 1 < runChars.length; i += 1) {
          bi.push(`${runChars[i]!}${runChars[i + 1]!}`)
        }
      }
    }
    runKind = null
    runChars = []
  }

  for (const ch of folded) {
    const cp = ch.codePointAt(0)!
    let kind: 'cjk' | 'word' | null = null
    if (isCjk(cp)) kind = 'cjk'
    else if (WORD_CHAR_RE.test(ch)) kind = 'word'
    if (kind === null) {
      flushRun()
      continue
    }
    if (runKind === kind) {
      runChars.push(ch)
    } else {
      flushRun()
      runKind = kind
      runChars.push(ch)
    }
  }
  flushRun()

  if (emojis.length > 0) {
    bi.push(...emojis)
    uni.push(...emojis)
  }

  return { bi, uni, emojis }
}

function buildSimilarityTokenSet(title: string, summary: string): Set<string> {
  const tokens = tokenizeForMemoryFts(`${title} ${summary}`)
  return new Set(tokens.bi)
}

function computeJaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1
  if (a.size === 0 || b.size === 0) return 0
  const smaller = a.size <= b.size ? a : b
  const larger = a.size <= b.size ? b : a
  let intersection = 0
  for (const tok of smaller) {
    if (larger.has(tok)) intersection += 1
  }
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

function computeContentHash(kind: ButlerMemoryKind, title: string, summary: string): string {
  const norm = `${kind}\0${foldText(title).replace(/\s+/g, ' ').trim()}\0${foldText(summary).replace(/\s+/g, ' ').trim()}`
  return createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 32)
}

function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function escapeFtsPhrase(tokens: readonly string[]): string {
  return `"${tokens.map((t) => t.replace(/"/g, '')).join(' ')}"`
}

function hasCjkSingleRun(text: string): boolean {
  let cjkCount = 0
  for (const ch of foldText(text)) {
    const cp = ch.codePointAt(0)!
    if (isCjk(cp)) {
      cjkCount += 1
    } else {
      if (cjkCount === 1) return true
      cjkCount = 0
    }
  }
  return cjkCount === 1
}

/**
 * Parse untrusted user query input into strictly sanitized, quoted FTS5 terms.
 * Neutralizes FTS5 operators (`OR`, `NOT`, `NEAR/0`), column filters (`col:`),
 * wildcards (`*`), unbalanced quotes, SQL injection payloads, and null bytes.
 */
export function parseSafeMemoryQuery(rawQuery: string | undefined): {
  readonly query: string
  readonly truncated: boolean
  readonly terms: readonly ParsedQueryTerm[]
} {
  if (!rawQuery) return { query: '', truncated: false, terms: [] }
  const cleaned = stripControlAndBidi(rawQuery).trim()
  let query = cleaned
  let truncated = false
  if (cleaned.length > BUTLER_MEMORY_MAX_QUERY_LEN) {
    const cps = Array.from(cleaned)
    if (cps.length > BUTLER_MEMORY_MAX_QUERY_LEN) {
      query = cps.slice(0, BUTLER_MEMORY_MAX_QUERY_LEN).join('').trim()
      truncated = true
    }
  }
  if (!query) return { query: '', truncated, terms: [] }

  const terms: ParsedQueryTerm[] = []
  const seen = new Set<string>()
  const chunks = query.split(/[\s,，;；/\\|()[\]{}"'`]+/).filter(Boolean)
  for (const chunk of chunks) {
    // Strip trailing/leading wildcard and punctuation characters without losing emoji/RTL.
    const tokens = tokenizeForMemoryFts(chunk)
    if (tokens.bi.length === 0 && tokens.uni.length === 0) continue
    const folded = foldText(chunk).replace(/[*^~]/g, '').trim()
    const key = tokens.bi.join('|')
    if (seen.has(key)) continue
    seen.add(key)
    terms.push({
      folded,
      bigramSafe: !hasCjkSingleRun(chunk),
      tokens,
    })
    if (terms.length >= MAX_QUERY_TERMS) break
  }

  return { query, truncated, terms }
}

function termToFtsExpr(term: ParsedQueryTerm): string | null {
  if (term.bigramSafe && term.tokens.bi.length > 0) {
    return `{title_bi summary_bi kw_bi art_bi} : ${escapeFtsPhrase(term.tokens.bi)}`
  }
  if (term.tokens.uni.length > 0) {
    return `{title_u summary_u kw_u art_u} : ${escapeFtsPhrase(term.tokens.uni)}`
  }
  return null
}

function buildFtsMatchExpression(
  terms: readonly ParsedQueryTerm[],
  mode: 'and' | 'or',
): string | null {
  const exprs: string[] = []
  for (const t of terms) {
    const expr = termToFtsExpr(t)
    if (expr) exprs.push(`(${expr})`)
  }
  if (exprs.length === 0) return null
  return exprs.join(mode === 'and' ? ' AND ' : ' OR ')
}

function inferPreferenceKey(
  sourceKey: string,
  kind: ButlerMemoryKind,
  title: string,
  summary: string,
): string | undefined {
  if (kind === 'fact') {
    for (const candidate of [title, summary]) {
      const clean = stripControlAndBidi(candidate).trim()
      const colon = clean.match(PREF_COLON_RE)
      if (colon) return normalizePrefKey(colon[1]!)
      const zh = clean.match(PREF_ZH_RE)
      if (zh) return normalizePrefKey(zh[1]!)
      const en = clean.match(PREF_EN_RE)
      if (en) return normalizePrefKey(en[1]!)
    }
  }

  const lowerSrc = sourceKey.trim().toLowerCase()
  const srcMatch = lowerSrc.match(/^(?:pref|preference):([a-z0-9_.-]{1,64})$/)
  if (srcMatch) return normalizePrefKey(srcMatch[1]!)
  return undefined
}

function normalizePrefKey(raw: string): string {
  const folded = foldText(raw).replace(/\s+/g, '_')
  const aliases: Record<string, string> = {
    '语言': 'language',
    '主题': 'theme',
    '配色': 'theme',
    '时区': 'timezone',
    '语气': 'tone',
    '格式': 'format',
    '输出格式': 'format',
    '字体': 'font',
    '模型': 'model',
    '风格': 'style',
    '语音': 'voice',
  }
  return aliases[folded] ?? folded
}

function inferEphemeral(
  kind: ButlerMemoryKind,
  title: string,
  summary: string,
  keywords: readonly string[],
  pinned: boolean,
): boolean {
  if (pinned) return false
  if (kind === 'conversation') return true
  if (kind === 'fact') {
    // Only explicit ephemeral tags mark a fact transient; preferences stay durable.
    return keywords.some((k) => k === 'temp' || k === 'temporary' || k === 'ephemeral' || k === '临时')
  }
  for (const kw of keywords) {
    if (EPHEMERAL_KEYWORD_SET.has(kw.toLowerCase())) return true
  }
  return EPHEMERAL_TEXT_RE.test(`${title} ${summary}`)
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.message === 'ABORTED')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Operation aborted')
    err.name = 'AbortError'
    throw err
  }
}

function safeJsonReviver(key: string, value: unknown): unknown {
  if (FORBIDDEN_KEYS.has(key)) return undefined
  return value
}

function hasForbiddenOwnKey(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) return true
  }
  return false
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeKeywords(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = stripControlAndBidi(item).trim().toLowerCase()
    if (!clean || clean.length > BUTLER_MEMORY_MAX_KEYWORD_LEN || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= BUTLER_MEMORY_MAX_KEYWORDS) break
  }
  return out
}

function extractKeywordsFromText(...parts: readonly (string | undefined)[]): readonly string[] {
  const joined = parts.filter(Boolean).join(' ').toLowerCase()
  if (!joined) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const tok of joined.match(/[a-z0-9._-]{2,24}/g) ?? []) {
    if (!seen.has(tok)) {
      seen.add(tok)
      out.push(tok)
      if (out.length >= BUTLER_MEMORY_MAX_KEYWORDS) return out
    }
  }
  for (const span of joined.match(/[\u4e00-\u9fff]{2,8}/g) ?? []) {
    if (!seen.has(span)) {
      seen.add(span)
      out.push(span)
      if (out.length >= BUTLER_MEMORY_MAX_KEYWORDS) return out
    }
  }
  return out
}

function normalizeArtifacts(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = stripControlAndBidi(item).trim()
    if (!clean || clean.length > BUTLER_MEMORY_MAX_ARTIFACT_LEN || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= BUTLER_MEMORY_MAX_ARTIFACTS) break
  }
  return out.length > 0 ? out : undefined
}

function normalizeEntry(
  raw: unknown,
  opts?: { readonly allowGeneratedId?: boolean; readonly preserveLongSummary?: boolean },
): ButlerMemorySqliteRecord | null {
  if (!isPlainRecord(raw) || hasForbiddenOwnKey(raw)) return null
  const rawId = typeof raw.id === 'string' ? stripControlAndBidi(raw.id).trim() : ''
  const id =
    rawId && rawId.length <= MAX_ID_LEN
      ? rawId
      : opts?.allowGeneratedId
        ? `mem-${randomBytes(6).toString('hex')}`
        : ''
  const sourceKey =
    typeof raw.sourceKey === 'string'
      ? stripControlAndBidi(raw.sourceKey).trim().slice(0, MAX_SOURCE_KEY_LEN)
      : ''
  const kind =
    typeof raw.kind === 'string' && VALID_KINDS.has(raw.kind as ButlerMemoryKind)
      ? (raw.kind as ButlerMemoryKind)
      : null
  const rawTitle = typeof raw.title === 'string' ? stripLegacySir(raw.title) : ''
  const rawSummary = typeof raw.summary === 'string' ? stripLegacySir(raw.summary) : ''
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
      ? raw.createdAt
      : null
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? raw.updatedAt
      : null

  if (!id || !sourceKey || !kind || !rawTitle || !rawSummary || createdAt === null || updatedAt === null) {
    return null
  }

  const title = clipCodePoints(rawTitle, BUTLER_MEMORY_MAX_TITLE_LEN)
  const summaryCap = opts?.preserveLongSummary ? MAX_INDEXABLE_FIELD_LEN : BUTLER_MEMORY_MAX_SUMMARY_LEN
  const summary = clipCodePoints(rawSummary, summaryCap)
  if (!title || !summary) return null

  const normalizedKw = normalizeKeywords(raw.keywords)
  const keywords = normalizedKw.length > 0 ? normalizedKw : extractKeywordsFromText(title, summary)
  const artifacts = normalizeArtifacts(raw.artifacts)
  const pinned = raw.pinned === true
  const explicitPref =
    typeof raw.preferenceKey === 'string' && raw.preferenceKey.trim()
      ? normalizePrefKey(raw.preferenceKey.trim()).slice(0, 64)
      : undefined
  const preferenceKey = explicitPref ?? inferPreferenceKey(sourceKey, kind, title, summary)
  const ephemeral =
    typeof raw.ephemeral === 'boolean'
      ? raw.ephemeral && !pinned
      : inferEphemeral(kind, title, summary, keywords, pinned)
  const contentHash = computeContentHash(kind, title, summary)

  return {
    id,
    kind,
    sourceKey,
    title,
    summary,
    keywords,
    ...(artifacts ? { artifacts } : {}),
    ...(pinned ? { pinned: true } : {}),
    ...(typeof raw.supersededBy === 'string' && raw.supersededBy.trim()
      ? { supersededBy: raw.supersededBy.trim() }
      : {}),
    ...(raw.archived === true ? { archived: true } : {}),
    ...(typeof raw.archivedAt === 'number' && Number.isFinite(raw.archivedAt)
      ? { archivedAt: raw.archivedAt }
      : {}),
    ...(ephemeral ? { ephemeral: true } : {}),
    ...(preferenceKey ? { preferenceKey } : {}),
    contentHash,
    createdAt,
    updatedAt,
  }
}

function rowToRecord(row: RawDbRow): ButlerMemorySqliteRecord {
  let keywords: readonly string[] = []
  try {
    const parsed = JSON.parse(row.keywords_json, safeJsonReviver)
    if (Array.isArray(parsed)) keywords = parsed.filter((k): k is string => typeof k === 'string')
  } catch {
    keywords = []
  }

  let artifacts: readonly string[] | undefined
  if (row.artifacts_json) {
    try {
      const parsed = JSON.parse(row.artifacts_json, safeJsonReviver)
      if (Array.isArray(parsed)) {
        const clean = parsed.filter((a): a is string => typeof a === 'string')
        if (clean.length > 0) artifacts = clean
      }
    } catch {
      artifacts = undefined
    }
  }

  return {
    id: row.id,
    kind: (VALID_KINDS.has(row.kind as ButlerMemoryKind) ? row.kind : 'fact') as ButlerMemoryKind,
    sourceKey: row.source_key,
    title: row.title,
    summary: row.summary,
    keywords,
    ...(artifacts ? { artifacts } : {}),
    ...(row.pinned === 1 ? { pinned: true } : {}),
    ...(row.superseded_by ? { supersededBy: row.superseded_by } : {}),
    ...(row.archived === 1 ? { archived: true } : {}),
    ...(row.archived_at !== null ? { archivedAt: row.archived_at } : {}),
    ...(row.ephemeral === 1 ? { ephemeral: true } : {}),
    ...(row.preference_key ? { preferenceKey: row.preference_key } : {}),
    contentHash: row.content_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      source_key TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      keywords_json TEXT NOT NULL,
      artifacts_json TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      superseded_by TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      archived_at INTEGER,
      ephemeral INTEGER NOT NULL DEFAULT 0,
      preference_key TEXT,
      content_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memories_active_updated
      ON memories(archived, superseded_by, pinned DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_memories_kind
      ON memories(kind, archived);
    CREATE INDEX IF NOT EXISTS idx_memories_pref_key
      ON memories(preference_key, archived, superseded_by);
    CREATE INDEX IF NOT EXISTS idx_memories_content_hash
      ON memories(content_hash);
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      title_bi, summary_bi, kw_bi, art_bi,
      title_u, summary_u, kw_u, art_u,
      content='',
      contentless_delete=1,
      tokenize='unicode61 remove_diacritics 2'
    );
  `)
}

/**
 * Persistent SQLite FTS5 store for Butler long-term memories.
 * Call `close()` when finished to checkpoint WAL and release file handles cleanly.
 */
export class ButlerMemorySqliteStore {
  readonly dbPath: string
  readonly legacyJsonPath?: string
  readonly maxStored: number
  recoveredFromCorruption = false
  quarantinePath?: string

  private db: DatabaseSync | null = null
  private stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  private readonly sqlite: NodeSqliteModule

  private constructor(sqlite: NodeSqliteModule, dbPath: string, opts?: ButlerMemorySqliteStoreOptions) {
    this.sqlite = sqlite
    this.dbPath = dbPath
    this.legacyJsonPath = opts?.legacyJsonPath
    this.maxStored = opts?.maxStored ?? DEFAULT_MAX_STORED
    this.openAndEnsureSchema()
  }

  /** Open or create a SQLite FTS5 memory store; returns null when `node:sqlite` or FTS5 is unavailable. */
  static open(
    jsonOrDbPath: string,
    opts?: ButlerMemorySqliteStoreOptions,
  ): ButlerMemorySqliteStore | null {
    if (!opts?.disableFallbackCheck) {
      const probe = probeSqliteFts5()
      if (!probe.available) return null
    }
    const sqlite = loadNodeSqlite()
    if (!sqlite) return null
    const dbPath = resolveButlerMemoryDbPath(jsonOrDbPath)
    const legacyJsonPath =
      opts?.legacyJsonPath ?? (/\.json$/i.test(jsonOrDbPath) ? jsonOrDbPath : undefined)
    return new ButlerMemorySqliteStore(sqlite, dbPath, { ...opts, legacyJsonPath })
  }

  private openAndEnsureSchema(): void {
    mkdirSync(dirname(this.dbPath), { recursive: true })
    let db: DatabaseSync | null = null
    try {
      db = new this.sqlite.DatabaseSync(this.dbPath)
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA synchronous = NORMAL')
      db.exec('PRAGMA busy_timeout = 3000')
      const check = db.prepare('PRAGMA quick_check(1)').get() as
        | Record<string, unknown>
        | undefined
      const checkVal = check ? String(Object.values(check)[0] ?? '') : ''
      if (checkVal && checkVal.toLowerCase() !== 'ok') {
        throw new Error(`SQLITE_CORRUPT: quick_check returned ${checkVal}`)
      }
      initSchema(db)
      const tokVer = this.readMeta(db, 'tokenizer_version')
      const schemaVer = this.readMeta(db, 'schema_version')
      this.db = db
      if (tokVer !== String(TOKENIZER_VERSION) || schemaVer !== String(SCHEMA_VERSION)) {
        this.writeMeta('schema_version', String(SCHEMA_VERSION))
        this.writeMeta('tokenizer_version', String(TOKENIZER_VERSION))
        if (tokVer !== null && tokVer !== String(TOKENIZER_VERSION)) {
          this.reindex()
        }
      }
      enforceDbSidecarModes(this.dbPath)
    } catch (err) {
      if (db && this.db === null) {
        try {
          db.close()
        } catch {
          // Ignore close errors while recovering from a failed open/init.
        }
      } else if (this.db) {
        try {
          this.db.close()
        } catch {
          // Ignore close errors while recovering from a failed init.
        }
        this.db = null
      }
      const msg = err instanceof Error ? err.message : String(err)
      if (!SQLITE_CORRUPT_RE.test(msg)) {
        throw err
      }
      if (this.tryRepairCorruptFtsOnly()) {
        return
      }
      this.recoverFromCorruptDb()
    }
  }

  /**
   * When only the FTS5 shadow tables are corrupted while the authoritative
   * `memories` table remains readable, rebuild FTS5 in place without losing rows.
   */
  private tryRepairCorruptFtsOnly(): boolean {
    let db: DatabaseSync | null = null
    try {
      db = new this.sqlite.DatabaseSync(this.dbPath)
      db.exec('PRAGMA busy_timeout = 3000')
      const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM memories').get() as
        | { cnt?: number }
        | undefined
      if (!countRow || typeof countRow.cnt !== 'number') {
        db.close()
        return false
      }
      // Verify all rows can be scanned cleanly before trusting the base table.
      db.prepare('SELECT rowid, id, source_key, title, summary FROM memories').all()
      db.exec('DROP TABLE IF EXISTS memories_fts')
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
          title_bi, summary_bi, kw_bi, art_bi,
          title_u, summary_u, kw_u, art_u,
          content='',
          contentless_delete=1,
          tokenize='unicode61 remove_diacritics 2'
        );
      `)
      this.db = db
      this.clearStmtCache()
      const res = this.reindex()
      if (!res.ok) {
        this.db = null
        db.close()
        return false
      }
      enforceDbSidecarModes(this.dbPath)
      return true
    } catch {
      try {
        db?.close()
      } catch {
        // Fall through to full quarantine recovery.
      }
      this.db = null
      return false
    }
  }

  private stmt(db: DatabaseSync, sql: string): ReturnType<DatabaseSync['prepare']> {
    let cached = this.stmtCache.get(sql)
    if (!cached) {
      cached = db.prepare(sql)
      this.stmtCache.set(sql, cached)
    }
    return cached
  }

  private clearStmtCache(): void {
    this.stmtCache.clear()
  }

  private recoverFromCorruptDb(): void {
    this.clearStmtCache()
    try {
      this.db?.close()
    } catch {
      // Ignore close failures on corrupted handle.
    }
    this.db = null

    const stamp = Date.now()
    const quarantine = `${this.dbPath}.corrupt-${stamp}.bak`
    if (existsSync(this.dbPath)) {
      try {
        renameSync(this.dbPath, quarantine)
        enforceSecureMode(quarantine)
        this.quarantinePath = quarantine
      } catch {
        try {
          copyFileSync(this.dbPath, quarantine)
          enforceSecureMode(quarantine)
          rmSync(this.dbPath, { force: true })
          this.quarantinePath = quarantine
        } catch {
          rmSync(this.dbPath, { force: true })
        }
      }
    }
    removeDbSidecars(this.dbPath)

    const fresh = new this.sqlite.DatabaseSync(this.dbPath)
    fresh.exec('PRAGMA journal_mode = WAL')
    fresh.exec('PRAGMA synchronous = NORMAL')
    fresh.exec('PRAGMA busy_timeout = 3000')
    initSchema(fresh)
    this.db = fresh
    this.writeMeta('schema_version', String(SCHEMA_VERSION))
    this.writeMeta('tokenizer_version', String(TOKENIZER_VERSION))
    this.writeMeta('recovered_at', String(stamp))
    this.recoveredFromCorruption = true
    enforceDbSidecarModes(this.dbPath)

    // Restore automatically from primary legacy JSON or its backup snapshot if available.
    if (this.legacyJsonPath) {
      const backupPath = resolveButlerMemoryBackupPath(this.legacyJsonPath)
      const primaryOk = existsSync(this.legacyJsonPath)
        ? this.migrateFromJsonIfNeeded(this.legacyJsonPath).migrated
        : false
      if (!primaryOk && existsSync(backupPath)) {
        this.migrateFromJsonIfNeeded(backupPath)
      }
    }
  }

  private requireDb(): DatabaseSync {
    if (!this.db) {
      throw new Error('ButlerMemorySqliteStore is closed')
    }
    return this.db
  }

  private readMeta(db: DatabaseSync, key: string): string | null {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value?: string }
      | undefined
    return typeof row?.value === 'string' ? row.value : null
  }

  private writeMeta(key: string, value: string): void {
    this.requireDb()
      .prepare(
        'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value)
  }

  private upsertFtsRow(db: DatabaseSync, rowid: number, entry: ButlerMemorySqliteRecord): void {
    const titleTok = tokenizeForMemoryFts(entry.title)
    const summaryTok = tokenizeForMemoryFts(entry.summary)
    const kwTok = tokenizeForMemoryFts(entry.keywords.join(' '))
    const artTok = tokenizeForMemoryFts((entry.artifacts ?? []).join(' '))

    this.stmt(db, 'DELETE FROM memories_fts WHERE rowid = ?').run(rowid)
    this.stmt(
      db,
      `INSERT INTO memories_fts(rowid, title_bi, summary_bi, kw_bi, art_bi, title_u, summary_u, kw_u, art_u)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      rowid,
      titleTok.bi.join(' '),
      summaryTok.bi.join(' '),
      kwTok.bi.join(' '),
      artTok.bi.join(' '),
      titleTok.uni.join(' '),
      summaryTok.uni.join(' '),
      kwTok.uni.join(' '),
      artTok.uni.join(' '),
    )
  }

  private resolveUniqueId(db: DatabaseSync, desiredId: string, sourceKey: string): string {
    const row = this.stmt(db, 'SELECT source_key FROM memories WHERE id = ?').get(desiredId) as
      | { source_key: string }
      | undefined
    if (!row || row.source_key === sourceKey) return desiredId
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = `mem-${randomBytes(6).toString('hex')}`
      const hit = this.stmt(db, 'SELECT 1 FROM memories WHERE id = ?').get(candidate)
      if (!hit) return candidate
    }
    return `mem-${randomBytes(10).toString('hex')}`
  }

  private insertOrUpdateRow(
    db: DatabaseSync,
    entry: ButlerMemorySqliteRecord,
  ): { readonly rowid: number; readonly id: string } {
    const safeId = this.resolveUniqueId(db, entry.id, entry.sourceKey)
    this.stmt(
      db,
      `INSERT INTO memories(
         id, kind, source_key, title, summary, keywords_json, artifacts_json,
         pinned, superseded_by, archived, archived_at, ephemeral, preference_key,
         content_hash, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source_key) DO UPDATE SET
         kind = excluded.kind,
         title = excluded.title,
         summary = excluded.summary,
         keywords_json = excluded.keywords_json,
         artifacts_json = excluded.artifacts_json,
         pinned = excluded.pinned,
         superseded_by = excluded.superseded_by,
         archived = excluded.archived,
         archived_at = excluded.archived_at,
         ephemeral = excluded.ephemeral,
         preference_key = excluded.preference_key,
         content_hash = excluded.content_hash,
         created_at = MIN(memories.created_at, excluded.created_at),
         updated_at = excluded.updated_at`,
    ).run(
      safeId,
      entry.kind,
      entry.sourceKey,
      entry.title,
      entry.summary,
      JSON.stringify(entry.keywords),
      entry.artifacts ? JSON.stringify(entry.artifacts) : null,
      entry.pinned ? 1 : 0,
      entry.supersededBy ?? null,
      entry.archived ? 1 : 0,
      entry.archivedAt ?? null,
      entry.ephemeral ? 1 : 0,
      entry.preferenceKey ?? null,
      entry.contentHash ?? computeContentHash(entry.kind, entry.title, entry.summary),
      entry.createdAt,
      entry.updatedAt,
    )
    const row = this.stmt(db, 'SELECT rowid FROM memories WHERE source_key = ?').get(
      entry.sourceKey,
    ) as { rowid: number }
    this.upsertFtsRow(db, row.rowid, entry)
    return { rowid: row.rowid, id: safeId }
  }

  private clearDanglingSupersededRefs(db: DatabaseSync): void {
    db.exec(
      'UPDATE memories SET superseded_by = NULL WHERE superseded_by IS NOT NULL AND superseded_by NOT IN (SELECT id FROM memories)',
    )
  }

  /**
   * Run a lossless, idempotent migration from legacy `butler-memories.json`.
   * Preserves a `0o600` backup copy before importing and rolls back cleanly on AbortSignal.
   */
  migrateFromJsonIfNeeded(
    jsonPath = this.legacyJsonPath,
    opts?: {
      readonly signal?: AbortSignal
      readonly nowMs?: number
      readonly force?: boolean
      readonly pruneMissingActive?: boolean
    },
  ): ButlerMemoryMigrationResult {
    const db = this.requireDb()
    if (!jsonPath || !existsSync(jsonPath)) {
      return { migrated: false, skipped: true, reason: 'missing', imported: 0 }
    }

    let rawText: string
    try {
      const stat = statSync(jsonPath)
      if (!stat.isFile()) {
        return { migrated: false, skipped: true, reason: 'missing', imported: 0 }
      }
      rawText = readFileSync(jsonPath, 'utf8')
    } catch (err) {
      return {
        migrated: false,
        skipped: false,
        reason: 'error',
        imported: 0,
        error: err instanceof Error ? err.message : String(err),
      }
    }

    const digest = sha256Hex(rawText)
    if (
      !opts?.force &&
      this.readMeta(db, 'migration_status') === 'complete' &&
      this.readMeta(db, 'migrated_from_json_sha256') === digest
    ) {
      return { migrated: false, skipped: true, reason: 'already-migrated', imported: 0 }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawText, (key, value: unknown) => {
        if (FORBIDDEN_KEYS.has(key)) throw new Error('PROTO_POLLUTION_KEY')
        return value
      })
    } catch (err) {
      const corruptBackup = `${jsonPath}.corrupt-${Date.now()}.bak`
      try {
        atomicWriteSync0600(corruptBackup, rawText)
      } catch {
        // Best-effort backup of corrupt source file.
      }
      return {
        migrated: false,
        skipped: false,
        reason: 'corrupt',
        imported: 0,
        backupPath: corruptBackup,
        error: err instanceof Error ? err.message : 'Corrupt JSON',
      }
    }

    if (!isPlainRecord(parsed) || hasForbiddenOwnKey(parsed) || !Array.isArray(parsed.memories)) {
      const corruptBackup = `${jsonPath}.corrupt-${Date.now()}.bak`
      try {
        atomicWriteSync0600(corruptBackup, rawText)
      } catch {
        // Best-effort backup of invalid envelope.
      }
      return {
        migrated: false,
        skipped: false,
        reason: 'corrupt',
        imported: 0,
        backupPath: corruptBackup,
        error: 'Invalid legacy memories envelope',
      }
    }

    const backupPath = resolveButlerMemoryBackupPath(jsonPath)
    if (!existsSync(backupPath) || sha256Hex(readFileSync(backupPath, 'utf8')) !== digest) {
      atomicWriteSync0600(backupPath, rawText)
    }

    const nowMs = opts?.nowMs ?? Date.now()
    let imported = 0
    try {
      throwIfAborted(opts?.signal)
      db.exec('BEGIN IMMEDIATE')
      this.writeMeta('migration_status', 'in_progress')

      const bySource = new Map<string, ButlerMemorySqliteRecord>()
      for (const rawItem of parsed.memories) {
        const entry = normalizeEntry(rawItem, { allowGeneratedId: true, preserveLongSummary: true })
        if (!entry) continue
        const prev = bySource.get(entry.sourceKey)
        if (!prev) {
          bySource.set(entry.sourceKey, entry)
        } else {
          const preferIncoming = entry.updatedAt >= prev.updatedAt
          const base = preferIncoming ? entry : prev
          bySource.set(entry.sourceKey, {
            ...base,
            id: prev.id,
            keywords: mergeStringLists(prev.keywords, entry.keywords, BUTLER_MEMORY_MAX_KEYWORDS),
            artifacts: mergeArtifacts(prev.artifacts, entry.artifacts),
            pinned: prev.pinned === true || entry.pinned === true ? true : undefined,
            createdAt: Math.min(prev.createdAt, entry.createdAt),
            updatedAt: Math.max(prev.updatedAt, entry.updatedAt),
          })
        }
      }

      let idx = 0
      for (const entry of bySource.values()) {
        if (idx % 25 === 0) throwIfAborted(opts?.signal)
        const existingRow = this.stmt(db, 'SELECT rowid, * FROM memories WHERE source_key = ?').get(
          entry.sourceKey,
        ) as unknown as RawDbRow | undefined
        const existing = existingRow ? rowToRecord(existingRow) : undefined
        const merged: ButlerMemorySqliteRecord = existing
          ? {
              ...entry,
              id: existing.id,
              keywords: mergeStringLists(existing.keywords, entry.keywords, BUTLER_MEMORY_MAX_KEYWORDS),
              artifacts: mergeArtifacts(existing.artifacts, entry.artifacts),
              pinned: entry.pinned === true || existing.pinned === true ? true : undefined,
              createdAt: Math.min(existing.createdAt, entry.createdAt),
            }
          : entry
        this.insertOrUpdateRow(db, merged)
        imported += 1
        idx += 1
      }

      if (opts?.pruneMissingActive) {
        const existingActive = db
          .prepare('SELECT rowid, source_key FROM memories WHERE archived = 0 AND superseded_by IS NULL')
          .all() as Array<{ rowid: number; source_key: string }>
        for (const row of existingActive) {
          if (!bySource.has(row.source_key)) {
            this.stmt(db, 'DELETE FROM memories_fts WHERE rowid = ?').run(row.rowid)
            this.stmt(db, 'DELETE FROM memories WHERE rowid = ?').run(row.rowid)
          }
        }
        this.clearDanglingSupersededRefs(db)
      }

      throwIfAborted(opts?.signal)
      this.writeMeta('migration_status', 'complete')
      this.writeMeta('migrated_from_json_sha256', digest)
      this.writeMeta('migrated_at', String(nowMs))
      db.exec('COMMIT')
      enforceDbSidecarModes(this.dbPath)
      return { migrated: true, skipped: false, reason: 'ok', imported, backupPath }
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Transaction may already be inactive.
      }
      this.checkpoint()
      if (isAbortError(err)) {
        return {
          migrated: false,
          skipped: false,
          reason: 'aborted',
          imported: 0,
          backupPath,
          error: 'Migration aborted',
        }
      }
      return {
        migrated: false,
        skipped: false,
        reason: 'error',
        imported: 0,
        backupPath,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /** Rebuild the entire FTS5 index from the authoritative `memories` table. */
  reindex(opts?: { readonly signal?: AbortSignal }): { readonly ok: boolean; readonly indexed: number; readonly aborted: boolean } {
    const db = this.requireDb()
    let indexed = 0
    try {
      throwIfAborted(opts?.signal)
      db.exec('BEGIN IMMEDIATE')
      db.exec('DELETE FROM memories_fts')
      const rows = db.prepare('SELECT rowid, * FROM memories').all() as unknown as RawDbRow[]
      for (let i = 0; i < rows.length; i += 1) {
        if (i % 50 === 0) throwIfAborted(opts?.signal)
        const row = rows[i]!
        this.upsertFtsRow(db, row.rowid, rowToRecord(row))
        indexed += 1
      }
      throwIfAborted(opts?.signal)
      this.writeMeta('tokenizer_version', String(TOKENIZER_VERSION))
      db.exec('COMMIT')
      enforceDbSidecarModes(this.dbPath)
      return { ok: true, indexed, aborted: false }
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Ignore inactive transaction rollback error.
      }
      this.checkpoint()
      if (isAbortError(err)) {
        return { ok: false, indexed: 0, aborted: true }
      }
      throw err
    }
  }

  /**
   * Synchronize a full legacy active snapshot into SQLite while preserving
   * archived and superseded lineage rows.
   */
  syncFromActiveSnapshot(entries: readonly ButlerMemoryEntry[], sourceJson?: string): void {
    const db = this.requireDb()
    db.exec('BEGIN IMMEDIATE')
    try {
      const keepKeys = new Set<string>()
      for (const raw of entries) {
        const entry = normalizeEntry(raw, { allowGeneratedId: true })
        if (!entry) continue
        keepKeys.add(entry.sourceKey)
        const prev = db
          .prepare('SELECT id, archived, archived_at, superseded_by FROM memories WHERE source_key = ?')
          .get(entry.sourceKey) as
          | { id: string; archived: number; archived_at: number | null; superseded_by: string | null }
          | undefined
        const merged: ButlerMemorySqliteRecord = prev
          ? {
              ...entry,
              id: prev.id,
              ...(prev.archived === 1 ? { archived: true } : {}),
              ...(prev.archived_at !== null ? { archivedAt: prev.archived_at } : {}),
              ...(prev.superseded_by ? { supersededBy: prev.superseded_by } : {}),
            }
          : entry
        this.insertOrUpdateRow(db, merged)
      }

      // Remove only non-archived, non-superseded rows dropped from the active JSON store.
      const existingActive = db
        .prepare('SELECT rowid, source_key FROM memories WHERE archived = 0 AND superseded_by IS NULL')
        .all() as Array<{ rowid: number; source_key: string }>
      for (const row of existingActive) {
        if (!keepKeys.has(row.source_key)) {
          this.stmt(db, 'DELETE FROM memories_fts WHERE rowid = ?').run(row.rowid)
          this.stmt(db, 'DELETE FROM memories WHERE rowid = ?').run(row.rowid)
        }
      }
      this.clearDanglingSupersededRefs(db)

      const nowMs = Date.now()
      this.writeMeta('last_sync_at', String(nowMs))
      if (sourceJson !== undefined) {
        this.writeMeta('migration_status', 'complete')
        this.writeMeta('migrated_from_json_sha256', sha256Hex(sourceJson))
        this.writeMeta('migrated_at', String(nowMs))
      }
      db.exec('COMMIT')
      enforceDbSidecarModes(this.dbPath)
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Ignore rollback failure.
      }
      throw err
    }
  }

  /**
   * Insert or update memories with optional similarity deduplication and
   * preference-conflict superseding (`supersededBy`).
   */
  upsertEntries(
    incoming: readonly (Omit<ButlerMemoryEntry, 'id'> & {
      readonly id?: string
      readonly preferenceKey?: string
      readonly ephemeral?: boolean
      readonly preserveLongSummary?: boolean
    })[],
    opts?: ButlerMemoryUpsertOptions,
  ): ButlerMemoryUpsertResult {
    const db = this.requireDb()
    const deduplicate = opts?.deduplicate ?? true
    const simThreshold = opts?.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD
    const detectConflicts = opts?.detectPreferenceConflicts ?? true

    let inserted = 0
    let updated = 0
    let merged = 0
    let superseded = 0
    let rejected = 0

    try {
      throwIfAborted(opts?.signal)
      db.exec('BEGIN IMMEDIATE')

      for (let i = 0; i < incoming.length; i += 1) {
        if (i % 25 === 0) throwIfAborted(opts?.signal)
        const raw = incoming[i]!
        const candidate = normalizeEntry(raw, {
          allowGeneratedId: true,
          preserveLongSummary: raw.preserveLongSummary,
        })
        if (!candidate) {
          rejected += 1
          continue
        }

        // 1. Exact sourceKey match updates in place idempotently without regressing on older replays.
        const bySrc = this.stmt(db, 'SELECT rowid, * FROM memories WHERE source_key = ?').get(
          candidate.sourceKey,
        ) as unknown as RawDbRow | undefined
        if (bySrc) {
          const prev = rowToRecord(bySrc)
          const isIncomingNewer = candidate.updatedAt >= prev.updatedAt
          const base = isIncomingNewer ? candidate : prev
          const nextEntry: ButlerMemorySqliteRecord = {
            ...base,
            id: prev.id,
            keywords: mergeStringLists(prev.keywords, candidate.keywords, BUTLER_MEMORY_MAX_KEYWORDS),
            artifacts: mergeArtifacts(prev.artifacts, candidate.artifacts),
            pinned: prev.pinned === true || candidate.pinned === true ? true : undefined,
            createdAt: Math.min(prev.createdAt, candidate.createdAt),
            updatedAt: Math.max(prev.updatedAt, candidate.updatedAt),
            // Preserve superseded lineage if incoming content did not change or is an older replay.
            supersededBy:
              !isIncomingNewer || prev.contentHash === candidate.contentHash
                ? prev.supersededBy
                : undefined,
          }
          this.insertOrUpdateRow(db, nextEntry)
          updated += 1
          if (detectConflicts && isIncomingNewer && nextEntry.preferenceKey) {
            superseded += this.supersedeConflictingPreferences(db, nextEntry)
          }
          continue
        }

        // 2. Exact normalized content hash deduplication (same kind, active entry).
        if (deduplicate) {
          const byHash = this.stmt(
            db,
            `SELECT rowid, * FROM memories
             WHERE content_hash = ? AND kind = ? AND archived = 0 AND superseded_by IS NULL
             ORDER BY updated_at DESC LIMIT 1`,
          ).get(candidate.contentHash!, candidate.kind) as unknown as RawDbRow | undefined
          if (byHash) {
            const prev = rowToRecord(byHash)
            const mergedEntry: ButlerMemorySqliteRecord = {
              ...prev,
              keywords: mergeStringLists(prev.keywords, candidate.keywords, BUTLER_MEMORY_MAX_KEYWORDS),
              artifacts: mergeArtifacts(prev.artifacts, candidate.artifacts),
              pinned: prev.pinned === true || candidate.pinned === true ? true : undefined,
              createdAt: Math.min(prev.createdAt, candidate.createdAt),
              updatedAt: Math.max(prev.updatedAt, candidate.updatedAt),
            }
            this.insertOrUpdateRow(db, mergedEntry)
            merged += 1
            continue
          }

          // 3. FTS-bounded Jaccard similarity deduplication (avoids O(N^2) scan).
          const dupMatch = this.findSimilarActiveEntry(db, candidate, simThreshold)
          if (dupMatch) {
            const preferNewer = candidate.updatedAt >= dupMatch.updatedAt
            const mergedEntry: ButlerMemorySqliteRecord = {
              ...dupMatch,
              title: preferNewer ? candidate.title : dupMatch.title,
              summary: preferNewer ? candidate.summary : dupMatch.summary,
              keywords: mergeStringLists(dupMatch.keywords, candidate.keywords, BUTLER_MEMORY_MAX_KEYWORDS),
              artifacts: mergeArtifacts(dupMatch.artifacts, candidate.artifacts),
              pinned: dupMatch.pinned === true || candidate.pinned === true ? true : undefined,
              contentHash: preferNewer ? candidate.contentHash : dupMatch.contentHash,
              createdAt: Math.min(dupMatch.createdAt, candidate.createdAt),
              updatedAt: Math.max(dupMatch.updatedAt, candidate.updatedAt),
            }
            this.insertOrUpdateRow(db, mergedEntry)
            merged += 1
            continue
          }
        }

        // 4. Insert new record and supersede conflicting active preference entries if needed.
        const written = this.insertOrUpdateRow(db, candidate)
        inserted += 1
        if (detectConflicts && candidate.preferenceKey) {
          superseded += this.supersedeConflictingPreferences(db, { ...candidate, id: written.id })
        }
      }

      this.trimOverLimit(db)
      throwIfAborted(opts?.signal)
      db.exec('COMMIT')
      enforceDbSidecarModes(this.dbPath)
      const totalActive = this.countActive(db)
      return { inserted, updated, merged, superseded, rejected, totalActive, aborted: false }
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Ignore inactive transaction rollback error.
      }
      this.checkpoint()
      if (isAbortError(err)) {
        return {
          inserted: 0,
          updated: 0,
          merged: 0,
          superseded: 0,
          rejected,
          totalActive: this.countActive(db),
          aborted: true,
        }
      }
      throw err
    }
  }

  private findSimilarActiveEntry(
    db: DatabaseSync,
    candidate: ButlerMemorySqliteRecord,
    threshold: number,
  ): ButlerMemorySqliteRecord | null {
    const queryParsed = parseSafeMemoryQuery(`${candidate.title} ${candidate.summary.slice(0, 80)}`)
    const matchExpr = buildFtsMatchExpression(queryParsed.terms.slice(0, 8), 'or')
    if (!matchExpr) return null

    let rows: RawDbRow[]
    try {
      rows = this.stmt(
        db,
        `SELECT m.rowid, m.* FROM memories_fts f
         JOIN memories m ON m.rowid = f.rowid
         WHERE memories_fts MATCH ? AND m.kind = ? AND m.archived = 0 AND m.superseded_by IS NULL
         ORDER BY bm25(memories_fts) ASC
         LIMIT 12`,
      ).all(matchExpr, candidate.kind) as unknown as RawDbRow[]
    } catch {
      return null
    }

    const candTokens = buildSimilarityTokenSet(candidate.title, candidate.summary)
    let best: ButlerMemorySqliteRecord | null = null
    let bestSim = threshold

    for (const row of rows) {
      const existing = rowToRecord(row)
      // Never merge two entries carrying the same preference key with different content.
      if (
        candidate.preferenceKey &&
        existing.preferenceKey === candidate.preferenceKey &&
        existing.contentHash !== candidate.contentHash
      ) {
        continue
      }
      const sim = computeJaccard(candTokens, buildSimilarityTokenSet(existing.title, existing.summary))
      if (sim >= bestSim) {
        bestSim = sim
        best = existing
      }
    }
    return best
  }

  private supersedeConflictingPreferences(
    db: DatabaseSync,
    winner: ButlerMemorySqliteRecord,
  ): number {
    if (!winner.preferenceKey) return 0
    const conflicts = this.stmt(
      db,
      `SELECT rowid, * FROM memories
       WHERE preference_key = ? AND id != ? AND archived = 0 AND superseded_by IS NULL`,
    ).all(winner.preferenceKey, winner.id) as unknown as RawDbRow[]

    let count = 0
    const markSuperseded = this.stmt(db, 'UPDATE memories SET superseded_by = ? WHERE id = ?')
    for (const row of conflicts) {
      const older = rowToRecord(row)
      if (older.contentHash === winner.contentHash) continue
      if (winner.updatedAt >= older.updatedAt) {
        markSuperseded.run(winner.id, older.id)
        count += 1
      } else {
        markSuperseded.run(older.id, winner.id)
        count += 1
      }
    }
    return count
  }

  /**
   * Auto-archive stale ephemeral memories older than `maxAgeDays`.
   * Pinned memories and durable facts are never auto-archived.
   */
  archiveStaleEphemeral(opts?: ButlerMemoryArchiveOptions): {
    readonly archivedCount: number
    readonly aborted: boolean
  } {
    const db = this.requireDb()
    const nowMs =
      typeof opts?.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()
    const maxAgeDays =
      typeof opts?.maxAgeDays === 'number' && Number.isFinite(opts.maxAgeDays) && opts.maxAgeDays > 0
        ? Math.max(1, opts.maxAgeDays)
        : DEFAULT_EPHEMERAL_MAX_AGE_DAYS
    const cutoffMs = nowMs - maxAgeDays * DAY_MS

    try {
      throwIfAborted(opts?.signal)
      db.exec('BEGIN IMMEDIATE')
      const res = db
        .prepare(
          `UPDATE memories
           SET archived = 1, archived_at = ?
           WHERE ephemeral = 1
             AND pinned = 0
             AND archived = 0
             AND superseded_by IS NULL
             AND updated_at < ?`,
        )
        .run(nowMs, cutoffMs)
      throwIfAborted(opts?.signal)
      db.exec('COMMIT')
      enforceDbSidecarModes(this.dbPath)
      return { archivedCount: Number(res.changes ?? 0), aborted: false }
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // Ignore rollback failure.
      }
      if (isAbortError(err)) return { archivedCount: 0, aborted: true }
      throw err
    }
  }

  /** Inspect full superseding lineage for a preference key (newest first). */
  getPreferenceHistory(preferenceKey: string): readonly ButlerMemorySqliteRecord[] {
    const normalized = normalizePrefKey(preferenceKey.trim())
    if (!normalized) return []
    const rows = this.requireDb()
      .prepare(
        `SELECT rowid, * FROM memories
         WHERE preference_key = ?
         ORDER BY updated_at DESC, created_at DESC, id ASC`,
      )
      .all(normalized) as unknown as RawDbRow[]
    return rows.map(rowToRecord)
  }

  /** Restore a previously archived memory back to the active pool. */
  restoreArchived(id: string): boolean {
    const res = this.requireDb()
      .prepare('UPDATE memories SET archived = 0, archived_at = NULL WHERE id = ? AND archived = 1')
      .run(id)
    return Number(res.changes ?? 0) > 0
  }

  private trimOverLimit(db: DatabaseSync): void {
    const activeCount = this.countActive(db)
    if (activeCount <= this.maxStored) return
    const excess = activeCount - this.maxStored
    const victims = db
      .prepare(
        `SELECT rowid FROM memories
         WHERE archived = 0 AND superseded_by IS NULL AND pinned = 0
         ORDER BY updated_at ASC, created_at ASC
         LIMIT ?`,
      )
      .all(excess) as Array<{ rowid: number }>
    for (const v of victims) {
      db.prepare('DELETE FROM memories_fts WHERE rowid = ?').run(v.rowid)
      db.prepare('DELETE FROM memories WHERE rowid = ?').run(v.rowid)
    }
  }

  private countActive(db: DatabaseSync): number {
    const row = db
      .prepare('SELECT COUNT(*) AS cnt FROM memories WHERE archived = 0 AND superseded_by IS NULL')
      .get() as { cnt?: number } | undefined
    return Number(row?.cnt ?? 0)
  }

  /** Read all active (or filtered) records sorted by pinned desc, updatedAt desc. */
  readAll(opts?: {
    readonly includeSuperseded?: boolean
    readonly includeArchived?: boolean
  }): readonly ButlerMemorySqliteRecord[] {
    const clauses: string[] = []
    if (!opts?.includeArchived) clauses.push('archived = 0')
    if (!opts?.includeSuperseded) clauses.push('superseded_by IS NULL')
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.requireDb()
      .prepare(`SELECT rowid, * FROM memories ${where} ORDER BY pinned DESC, updated_at DESC, created_at DESC, id ASC`)
      .all() as unknown as RawDbRow[]
    return rows.map(rowToRecord)
  }

  /**
   * Hybrid FTS5 search combining BM25, exact phrase bonus, kind weight,
   * exponential recency decay, and pin boost.
   */
  searchHybrid(opts?: ButlerMemorySearchOptions): {
    readonly hits: readonly ButlerMemorySearchHit[]
    readonly queryTruncated: boolean
  } {
    const db = this.requireDb()
    const nowMs =
      typeof opts?.nowMs === 'number' && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()
    const halfLifeDays =
      typeof opts?.recencyHalfLifeDays === 'number' &&
      Number.isFinite(opts.recencyHalfLifeDays) &&
      opts.recencyHalfLifeDays > 0
        ? Math.max(1, opts.recencyHalfLifeDays)
        : DEFAULT_RECENCY_HALF_LIFE_DAYS
    const limitRaw = opts?.limit
    const limit =
      typeof limitRaw === 'number' && Number.isFinite(limitRaw)
        ? Math.max(1, Math.min(this.maxStored, Math.floor(limitRaw)))
        : this.maxStored

    const { query, truncated: queryTruncated, terms } = parseSafeMemoryQuery(opts?.query)

    const filterClauses: string[] = []
    const filterParams: Array<string | number> = []
    if (!opts?.includeArchived) filterClauses.push('m.archived = 0')
    if (!opts?.includeSuperseded) filterClauses.push('m.superseded_by IS NULL')
    if (opts?.kind) {
      filterClauses.push('m.kind = ?')
      filterParams.push(opts.kind)
    }
    if (opts?.pinnedOnly === true) filterClauses.push('m.pinned = 1')

    if (!query || terms.length === 0) {
      const where = filterClauses.length > 0 ? `WHERE ${filterClauses.join(' AND ')}` : ''
      const rows = db
        .prepare(
          `SELECT m.rowid, m.* FROM memories m ${where}
           ORDER BY m.pinned DESC, m.updated_at DESC, m.created_at DESC, m.id ASC
           LIMIT ?`,
        )
        .all(...filterParams, limit) as unknown as RawDbRow[]
      return {
        queryTruncated,
        hits: rows.map((r) => {
          const entry = rowToRecord(r)
          const ageDays = Math.max(0, (nowMs - entry.updatedAt) / DAY_MS)
          const recency = Math.exp((-Math.LN2 * ageDays) / halfLifeDays)
          const pinBoost = entry.pinned ? 0.35 : 0
          const score = recency * 0.28 + pinBoost
          return {
            entry,
            score,
            breakdown: {
              bm25: 0,
              bm25Norm: 0,
              phraseBonus: 0,
              kindBonus: 0,
              recency,
              pinBoost,
              matchBoost: 1,
              hybrid: score,
              matchMode: 'scan' as const,
            },
          }
        }),
      }
    }

    const foldedQuery = foldText(query).trim()
    const scoreById = new Map<string, ButlerMemorySearchHit>()

    const hasEmojiTerms = terms.some((t) => t.tokens.emojis.length > 0)
    const runMatchPhase = (mode: 'and' | 'or'): void => {
      const matchExpr = buildFtsMatchExpression(terms, mode)
      if (!matchExpr) return
      const where = ['memories_fts MATCH ?', ...filterClauses].join(' AND ')
      const cap =
        mode === 'and'
          ? MATCH_CANDIDATE_CAP
          : Math.min(MATCH_CANDIDATE_CAP, Math.max(limit * 8, 120))
      const sql = `SELECT m.rowid, m.*, bm25(memories_fts, 6.0, 2.5, 4.0, 1.5, 3.0, 1.2, 2.0, 0.8) AS bm25_score
             FROM memories_fts
             JOIN memories m ON m.rowid = memories_fts.rowid
             WHERE ${where}
             ORDER BY bm25_score ASC
             LIMIT ?`
      let rows: Array<RawDbRow & { bm25_score: number }>
      try {
        rows = this.stmt(db, sql).all(matchExpr, ...filterParams, cap) as unknown as Array<
          RawDbRow & { bm25_score: number }
        >
      } catch {
        return
      }

      for (const row of rows) {
        if (scoreById.has(row.id)) continue
        const entry = rowToRecord(row)
        const bm25Raw = Number.isFinite(row.bm25_score) ? Math.max(0, -row.bm25_score) : 0
        const bm25Norm = bm25Raw / (bm25Raw + 2.0)

        const titleFold = foldText(entry.title)
        const summaryFold = foldText(entry.summary)
        let phraseBonus = 0
        if (foldedQuery.length >= 2) {
          if (titleFold.includes(foldedQuery)) phraseBonus += 0.35
          if (summaryFold.includes(foldedQuery)) phraseBonus += 0.2
        }

        const kindBonus = entry.kind === 'fact' ? 0.08 : 0
        let matchBoost = 1.0
        if (mode === 'or') {
          let matchedTerms = 0
          const hay = `${titleFold} ${summaryFold} ${entry.keywords.join(' ')} ${(entry.artifacts ?? []).join(' ').toLowerCase()}`
          const hayEmojis = hasEmojiTerms ? extractEmojiTokens(hay) : []
          for (const t of terms) {
            if (t.folded && hay.includes(t.folded)) matchedTerms += 1
            else if (hasEmojiTerms && t.tokens.emojis.some((em) => hayEmojis.includes(em))) {
              matchedTerms += 1
            }
          }
          matchBoost = Math.max(0.25, 0.55 * (matchedTerms / Math.max(1, terms.length)))
        }

        const ageDays = Math.max(0, (nowMs - entry.updatedAt) / DAY_MS)
        const recency = Math.exp((-Math.LN2 * ageDays) / halfLifeDays)
        const pinBoost = entry.pinned ? 0.35 : 0
        const hybrid =
          (bm25Norm * 1.4 + phraseBonus + kindBonus) * matchBoost + recency * 0.28 + pinBoost

        scoreById.set(row.id, {
          entry,
          score: hybrid,
          breakdown: {
            bm25: bm25Raw,
            bm25Norm,
            phraseBonus,
            kindBonus,
            recency,
            pinBoost,
            matchBoost,
            hybrid,
            matchMode: mode,
          },
        })
      }
    }

    runMatchPhase('and')
    if (scoreById.size < limit && terms.length >= 2) {
      runMatchPhase('or')
    }

    const sorted = [...scoreById.values()].sort((a, b) => {
      if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score
      const pinA = a.entry.pinned ? 1 : 0
      const pinB = b.entry.pinned ? 1 : 0
      if (pinA !== pinB) return pinB - pinA
      if (b.entry.updatedAt !== a.entry.updatedAt) return b.entry.updatedAt - a.entry.updatedAt
      return a.entry.id.localeCompare(b.entry.id)
    })

    return { hits: sorted.slice(0, limit), queryTruncated }
  }

  /** Compute full lifecycle and kind statistics across the SQLite store. */
  getExtendedStats(): ButlerMemoryExtendedStats {
    const db = this.requireDb()
    const rows = db
      .prepare(
        `SELECT kind, pinned, archived, superseded_by IS NOT NULL AS is_sup, COUNT(*) AS cnt
         FROM memories
         GROUP BY kind, pinned, archived, is_sup`,
      )
      .all() as Array<{ kind: string; pinned: number; archived: number; is_sup: number; cnt: number }>

    let total = 0
    let active = 0
    let pinned = 0
    let archived = 0
    let superseded = 0
    let mission = 0
    let conversation = 0
    let fact = 0

    for (const r of rows) {
      const cnt = Number(r.cnt)
      total += cnt
      if (r.archived === 1) archived += cnt
      if (r.is_sup === 1) superseded += cnt
      if (r.archived === 0 && r.is_sup === 0) {
        active += cnt
        if (r.pinned === 1) pinned += cnt
        if (r.kind === 'mission') mission += cnt
        else if (r.kind === 'conversation') conversation += cnt
        else if (r.kind === 'fact') fact += cnt
      }
    }

    return { total, active, pinned, archived, superseded, mission, conversation, fact }
  }

  /** Checkpoint the WAL file cleanly so zero unmerged pages or stale locks remain. */
  checkpoint(mode: 'PASSIVE' | 'TRUNCATE' = 'TRUNCATE'): void {
    if (!this.db) return
    try {
      this.db.exec(`PRAGMA wal_checkpoint(${mode})`)
    } catch {
      // Ignore checkpoint errors during shutdown/abort cleanup.
    }
  }

  /** Close the database after flushing WAL pages and enforcing `0o600` permissions. */
  close(): void {
    if (!this.db) return
    this.clearStmtCache()
    try {
      this.checkpoint('TRUNCATE')
    } finally {
      try {
        this.db.close()
      } finally {
        this.db = null
        enforceDbSidecarModes(this.dbPath)
      }
    }
  }
}

function mergeStringLists(
  a: readonly string[],
  b: readonly string[],
  maxLen: number,
): readonly string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of [...a, ...b]) {
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
      if (out.length >= maxLen) break
    }
  }
  return out
}

function mergeArtifacts(
  a?: readonly string[],
  b?: readonly string[],
): readonly string[] | undefined {
  if (!a && !b) return undefined
  const merged = mergeStringLists(a ?? [], b ?? [], BUTLER_MEMORY_MAX_ARTIFACTS)
  return merged.length > 0 ? merged : undefined
}

/**
 * Stateless helper for `butler-memory-store.ts`: mirror an atomic JSON save
 * into the sibling SQLite FTS5 DB without retaining any open handle.
 * Errors are swallowed so legacy JSON persistence is never blocked.
 */
export function syncButlerMemoriesToSqlite(
  jsonFilePath: string,
  entries: readonly ButlerMemoryEntry[],
  sourceJson?: string,
): void {
  let store: ButlerMemorySqliteStore | null = null
  try {
    store = ButlerMemorySqliteStore.open(jsonFilePath)
    if (!store) return
    store.syncFromActiveSnapshot(entries, sourceJson)
  } catch {
    // Fallback gracefully: legacy JSON file remains authoritative.
  } finally {
    store?.close()
  }
}

/**
 * Stateless helper for `butler-memory-store.ts`: execute hybrid FTS5 retrieval
 * against the sibling SQLite DB (auto-migrating from legacy JSON if needed).
 * Returns `null` if SQLite/FTS5 is unavailable so the caller falls back cleanly.
 */
export function listButlerMemoriesViaSqlite(
  jsonFilePath: string,
  opts?: ButlerMemoryListQuery,
): { readonly items: readonly ButlerMemoryEntry[]; readonly queryTruncated: boolean } | null {
  let store: ButlerMemorySqliteStore | null = null
  try {
    store = ButlerMemorySqliteStore.open(jsonFilePath)
    if (!store) return null
    store.migrateFromJsonIfNeeded(jsonFilePath, { pruneMissingActive: true })
    const { hits, queryTruncated } = store.searchHybrid(opts)
    return {
      items: hits.map((h) => h.entry),
      queryTruncated,
    }
  } catch {
    return null
  } finally {
    store?.close()
  }
}
