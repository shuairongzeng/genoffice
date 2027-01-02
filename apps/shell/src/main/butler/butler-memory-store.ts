import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type {
  ButlerConversationEntry,
  ButlerMemoryEntry,
  ButlerMemoryKind,
  ButlerMission,
  ButlerSubTask,
} from '../../shared/butler-orchestrator-api'
import {
  BUTLER_MEMORY_MAX_ARTIFACT_LEN,
  BUTLER_MEMORY_MAX_ARTIFACTS,
  BUTLER_MEMORY_MAX_IMPORT_BYTES,
  BUTLER_MEMORY_MAX_IMPORT_ENTRIES,
  BUTLER_MEMORY_MAX_KEYWORD_LEN,
  BUTLER_MEMORY_MAX_KEYWORDS,
  BUTLER_MEMORY_MAX_QUERY_LEN,
  BUTLER_MEMORY_MAX_STORED,
  BUTLER_MEMORY_MAX_SUMMARY_LEN,
  BUTLER_MEMORY_MAX_TITLE_LEN,
  type ButlerMemoryExportEnvelope,
  type ButlerMemoryExportResult,
  type ButlerMemoryImportResult,
  type ButlerMemoryListQuery,
  type ButlerMemoryMutationResult,
  type ButlerMemoryStats,
  type ButlerMemoryUpdateRequest,
} from '../../shared/butler-v2-api'
import { atomicWriteSecureFile } from './butler-secure-write'
import { listButlerMemoriesViaSqlite, syncButlerMemoriesToSqlite } from './butler-memory-sqlite'

const BUTLER_MEMORIES_FILENAME = 'butler-memories.json'
const MAX_STORED_MEMORIES = BUTLER_MEMORY_MAX_STORED
const MAX_MEMORY_TITLE_LEN = BUTLER_MEMORY_MAX_TITLE_LEN
const MAX_MEMORY_SUMMARY_LEN = BUTLER_MEMORY_MAX_SUMMARY_LEN
const MAX_SOURCE_KEY_LEN = 160
const MAX_ID_LEN = 128

const VALID_MEMORY_KINDS = new Set<ButlerMemoryKind>(['mission', 'conversation', 'fact'])
const SIR_LEFTOVER_RE = /(?:^|[\s,，。！？!?])[，,]?\s*\bsir\b[，,]?/gi
const DISMISS_CLAUSE_RE =
  /^(?:嗯|哦|噢|好|好的|好了|行|行了|行吧|可以|可以了|谢谢|多谢|谢了|辛苦|辛苦了|麻烦|麻烦了|那|那好|算了|不用|不用了|退下|退下吧|先退下|退下待命|去休息|休息|休息吧|休息一下|先这样|就这样|就这些|没事|没事了|没别的事|挂了|挂断|挂掉|再见|拜拜|回头见|回见|结束|结束对话|结束通话|停止对话|停止倾听|关闭语音|ok|okay|thanks|thank you|alright|all right|dismiss|stop listening|end call|hang up|that'?s all|that is all|nothing else|no thanks|bye|goodbye)[吧啦呀啊呢喔哦了嘛哈\s]*$/i
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const fileLocks = new Map<string, Promise<unknown>>()

/** Serialize async mutations targeting the same memories file so rapid edits never lose updates. */
function withMemoryFileLock<T>(filePath: string, work: () => Promise<T>): Promise<T> {
  const prev = fileLocks.get(filePath) ?? Promise.resolve()
  const run = prev.catch(() => {}).then(work)
  const settled = run.then(
    () => undefined,
    () => undefined,
  )
  fileLocks.set(filePath, settled)
  void settled.finally(() => {
    if (fileLocks.get(filePath) === settled) {
      fileLocks.delete(filePath)
    }
  })
  return run
}

function safeJsonReviver(key: string, value: unknown): unknown {
  if (FORBIDDEN_KEYS.has(key)) return undefined
  return value
}

function isDismissChatterText(text: string): boolean {
  const clean = text.replace(/[\s,，。！？!?;；、]+$/g, '').trim()
  if (!clean) return true
  if (DISMISS_CLAUSE_RE.test(clean)) return true
  const clauses = clean
    .split(/[,，。！？!?;；、]+/)
    .map((c) => c.trim())
    .filter(Boolean)
  return clauses.length > 0 && clauses.every((c) => DISMISS_CLAUSE_RE.test(c))
}

interface PersistedMemoriesFile {
  readonly version: 1
  readonly memories: readonly ButlerMemoryEntry[]
  readonly updatedAt: number
}

/** Resolve the persisted Butler long-term memories file path inside `userDataDir`. */
export function butlerMemoriesPath(userDataDir: string): string {
  return join(userDataDir, BUTLER_MEMORIES_FILENAME)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripControlChars(text: string): string {
  // Strip C0 controls plus Unicode bidi override/isolate chars to prevent visual spoofing.
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
}

function stripLegacyAddress(text: string): string {
  return stripControlChars(text)
    .replace(SIR_LEFTOVER_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，、.。:：—-]+/, '')
    .trim()
}

function clipText(text: string, maxLen: number): string {
  const clean = stripControlChars(text).replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  if (clean.length <= maxLen) return clean
  const codePoints = Array.from(clean)
  if (codePoints.length <= maxLen) return clean
  return `${codePoints.slice(0, maxLen - 1).join('').trimEnd()}…`
}

function normalizeKeywords(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = stripControlChars(item).trim().toLowerCase()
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

  const latinMatches = joined.match(/[a-z0-9._-]{2,24}/g) ?? []
  for (const tok of latinMatches) {
    if (!seen.has(tok)) {
      seen.add(tok)
      out.push(tok)
      if (out.length >= BUTLER_MEMORY_MAX_KEYWORDS) return out
    }
  }

  const cjkSpans = joined.match(/[\u4e00-\u9fff]{2,8}/g) ?? []
  for (const span of cjkSpans) {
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
    const clean = stripControlChars(item).trim()
    if (!clean || clean.length > BUTLER_MEMORY_MAX_ARTIFACT_LEN || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= BUTLER_MEMORY_MAX_ARTIFACTS) break
  }
  return out.length > 0 ? out : undefined
}

function hasForbiddenOwnKey(obj: Record<string, unknown>): boolean {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key)) return true
  }
  return false
}

function normalizeMemoryEntry(
  raw: unknown,
  opts?: { readonly allowGeneratedId?: boolean; readonly rejectForbiddenKeys?: boolean },
): ButlerMemoryEntry | null {
  if (!isRecord(raw)) return null
  if (opts?.rejectForbiddenKeys && hasForbiddenOwnKey(raw)) return null

  const rawId = typeof raw.id === 'string' ? stripControlChars(raw.id).trim() : ''
  const id =
    rawId && rawId.length <= MAX_ID_LEN
      ? rawId
      : opts?.allowGeneratedId
        ? `mem-${randomBytes(4).toString('hex')}`
        : ''
  const sourceKey =
    typeof raw.sourceKey === 'string' ? stripControlChars(raw.sourceKey).trim() : ''
  const title = typeof raw.title === 'string' ? stripControlChars(raw.title).trim() : ''
  const summary = typeof raw.summary === 'string' ? stripControlChars(raw.summary).trim() : ''
  const kind =
    typeof raw.kind === 'string' && VALID_MEMORY_KINDS.has(raw.kind as ButlerMemoryKind)
      ? (raw.kind as ButlerMemoryKind)
      : null
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
      ? raw.createdAt
      : null
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? raw.updatedAt
      : null

  if (
    !id ||
    !sourceKey ||
    sourceKey.length > MAX_SOURCE_KEY_LEN ||
    !title ||
    !summary ||
    !kind ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null
  }

  const sanitizedTitle = clipText(stripLegacyAddress(title), MAX_MEMORY_TITLE_LEN)
  const sanitizedSummary = clipText(stripLegacyAddress(summary), MAX_MEMORY_SUMMARY_LEN)
  if (!sanitizedTitle || !sanitizedSummary) return null

  const artifacts = normalizeArtifacts(raw.artifacts)
  const keywords = normalizeKeywords(raw.keywords)
  const pinned = raw.pinned === true

  return {
    id,
    kind,
    sourceKey,
    title: sanitizedTitle,
    summary: sanitizedSummary,
    keywords: keywords.length > 0 ? keywords : extractKeywordsFromText(sanitizedTitle, sanitizedSummary),
    ...(artifacts ? { artifacts } : {}),
    ...(pinned ? { pinned: true } : {}),
    createdAt,
    updatedAt,
  }
}

function sortAndTrimMemories(items: readonly ButlerMemoryEntry[]): readonly ButlerMemoryEntry[] {
  const sorted = [...items].sort((a, b) => {
    const pinA = a.pinned === true ? 1 : 0
    const pinB = b.pinned === true ? 1 : 0
    if (pinA !== pinB) return pinB - pinA
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt
    return a.id.localeCompare(b.id)
  })
  // Never evict pinned memories ahead of older unpinned ones.
  if (sorted.length <= MAX_STORED_MEMORIES) return sorted
  const pinned = sorted.filter((item) => item.pinned === true)
  if (pinned.length >= MAX_STORED_MEMORIES) return pinned.slice(0, MAX_STORED_MEMORIES)
  const unpinned = sorted.filter((item) => item.pinned !== true)
  return [...pinned, ...unpinned.slice(0, MAX_STORED_MEMORIES - pinned.length)]
}

/** Compute aggregate counts across memory entries for filter pills and telemetry. */
export function computeButlerMemoryStats(
  memories: readonly ButlerMemoryEntry[],
): ButlerMemoryStats {
  let pinned = 0
  let mission = 0
  let conversation = 0
  let fact = 0
  for (const item of memories) {
    if (item.pinned === true) pinned += 1
    if (item.kind === 'mission') mission += 1
    else if (item.kind === 'conversation') conversation += 1
    else if (item.kind === 'fact') fact += 1
  }
  return {
    total: memories.length,
    pinned,
    mission,
    conversation,
    fact,
  }
}

/** Sanitize and bound a search query string so oversized input never stalls search. */
export function sanitizeMemoryQuery(raw: string | undefined): {
  readonly query: string
  readonly truncated: boolean
} {
  if (!raw) return { query: '', truncated: false }
  const cleaned = stripControlChars(raw).trim()
  if (cleaned.length <= BUTLER_MEMORY_MAX_QUERY_LEN) {
    return { query: cleaned, truncated: false }
  }
  const codePoints = Array.from(cleaned)
  if (codePoints.length <= BUTLER_MEMORY_MAX_QUERY_LEN) {
    return { query: cleaned, truncated: false }
  }
  return {
    query: codePoints.slice(0, BUTLER_MEMORY_MAX_QUERY_LEN).join('').trim(),
    truncated: true,
  }
}

/** Read persisted Butler long-term memories from `<userDataDir>/butler-memories.json`. */
export async function readButlerMemories(filePath: string): Promise<readonly ButlerMemoryEntry[]> {
  let rawText: string
  try {
    rawText = await readFile(filePath, 'utf8')
  } catch {
    return []
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText, safeJsonReviver)
  } catch {
    return []
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.memories)) {
    return []
  }

  const bySource = new Map<string, ButlerMemoryEntry>()
  for (const item of parsed.memories) {
    const normalized = normalizeMemoryEntry(item)
    if (!normalized) continue
    const prev = bySource.get(normalized.sourceKey)
    if (!prev || normalized.updatedAt >= prev.updatedAt) {
      bySource.set(normalized.sourceKey, normalized)
    }
  }
  return sortAndTrimMemories([...bySource.values()])
}

/** Atomically write normalized Butler long-term memories with `0o600` owner-only permissions. */
export async function writeButlerMemories(
  filePath: string,
  memories: readonly ButlerMemoryEntry[],
): Promise<readonly ButlerMemoryEntry[]> {
  const trimmed = sortAndTrimMemories(memories)
  const payload: PersistedMemoriesFile = {
    version: 1,
    memories: trimmed,
    updatedAt: Date.now(),
  }
  const json = `${JSON.stringify(payload, null, 2)}\n`
  await atomicWriteSecureFile(filePath, json)
  syncButlerMemoriesToSqlite(filePath, trimmed, json)
  return trimmed
}

/** Query memories via SQLite FTS5 hybrid backend, falling back cleanly to legacy JSON scan. */
export async function queryButlerMemories(
  filePath: string,
  opts?: ButlerMemoryListQuery,
): Promise<{ readonly items: readonly ButlerMemoryEntry[]; readonly queryTruncated: boolean }> {
  const sqliteResult = listButlerMemoriesViaSqlite(filePath, opts)
  if (sqliteResult) return sqliteResult
  return listButlerMemories(await readButlerMemories(filePath), opts)
}

/** Idempotently insert or update long-term memories keyed by `sourceKey`. */
export async function upsertButlerMemories(
  filePath: string,
  incoming: readonly Omit<ButlerMemoryEntry, 'id'>[],
): Promise<readonly ButlerMemoryEntry[]> {
  return withMemoryFileLock(filePath, async () => {
    const existing = await readButlerMemories(filePath)
    const bySource = new Map<string, ButlerMemoryEntry>()
    for (const entry of existing) {
      bySource.set(entry.sourceKey, entry)
    }

    for (const candidate of incoming) {
      const cleanSourceKey = stripControlChars(candidate.sourceKey).trim().slice(0, MAX_SOURCE_KEY_LEN)
      const cleanTitle = clipText(stripLegacyAddress(candidate.title), MAX_MEMORY_TITLE_LEN)
      const cleanSummary = clipText(stripLegacyAddress(candidate.summary), MAX_MEMORY_SUMMARY_LEN)
      if (!cleanSourceKey || !cleanTitle || !cleanSummary) continue

      const prev = bySource.get(cleanSourceKey)
      const artifacts = normalizeArtifacts(candidate.artifacts)
      const pinned = candidate.pinned === true || prev?.pinned === true
      const nextEntry: ButlerMemoryEntry = {
        id: prev?.id ?? `mem-${randomBytes(4).toString('hex')}`,
        kind: candidate.kind,
        sourceKey: cleanSourceKey,
        title: cleanTitle,
        summary: cleanSummary,
        keywords:
          candidate.keywords.length > 0
            ? normalizeKeywords(candidate.keywords)
            : extractKeywordsFromText(cleanTitle, cleanSummary),
        ...(artifacts ? { artifacts } : {}),
        ...(pinned ? { pinned: true } : {}),
        createdAt: prev ? Math.min(prev.createdAt, candidate.createdAt) : candidate.createdAt,
        updatedAt: candidate.updatedAt,
      }
      bySource.set(cleanSourceKey, nextEntry)
    }

    return writeButlerMemories(filePath, [...bySource.values()])
  })
}

function tokenizeSearchQuery(query: string): readonly string[] {
  const lower = query.toLowerCase().trim()
  if (!lower) return []
  const tokens = new Set<string>()
  for (const word of lower.match(/[a-z0-9._-]{2,}/g) ?? []) {
    tokens.add(word)
    if (tokens.size >= 48) return [...tokens]
  }
  for (const span of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (span.length <= 2) {
      tokens.add(span)
      if (tokens.size >= 48) return [...tokens]
      continue
    }
    tokens.add(span)
    for (let i = 0; i <= span.length - 2; i += 1) {
      tokens.add(span.slice(i, i + 2))
      if (tokens.size >= 48) return [...tokens]
    }
  }
  return [...tokens]
}

/** Query long-term memories with optional kind, pinnedOnly, and capped search query. */
export function listButlerMemories(
  memories: readonly ButlerMemoryEntry[],
  opts?: ButlerMemoryListQuery,
): { readonly items: readonly ButlerMemoryEntry[]; readonly queryTruncated: boolean } {
  const limitRaw = opts?.limit
  const limit =
    typeof limitRaw === 'number' && Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(MAX_STORED_MEMORIES, Math.floor(limitRaw)))
      : MAX_STORED_MEMORIES

  let filtered = opts?.kind ? memories.filter((m) => m.kind === opts.kind) : [...memories]
  if (opts?.pinnedOnly === true) {
    filtered = filtered.filter((m) => m.pinned === true)
  }

  const { query: rawQuery, truncated: queryTruncated } = sanitizeMemoryQuery(opts?.query)
  if (!rawQuery) {
    return {
      items: sortAndTrimMemories(filtered).slice(0, limit),
      queryTruncated,
    }
  }

  const tokens = tokenizeSearchQuery(rawQuery)
  const lowerQuery = rawQuery.toLowerCase()
  const scored = filtered
    .map((entry) => {
      const titleLower = entry.title.toLowerCase()
      const summaryLower = entry.summary.toLowerCase()
      const kwJoined = entry.keywords.join(' ')
      const artifactJoined = (entry.artifacts ?? []).join(' ').toLowerCase()

      let score = 0
      if (titleLower.includes(lowerQuery)) score += 10
      if (summaryLower.includes(lowerQuery)) score += 8
      if (artifactJoined.includes(lowerQuery)) score += 6

      for (const tok of tokens) {
        if (titleLower.includes(tok)) score += 3
        if (summaryLower.includes(tok)) score += 2
        if (kwJoined.includes(tok)) score += 2
        if (artifactJoined.includes(tok)) score += 1
      }
      if (score > 0 && entry.pinned === true) {
        score += 1
      }
      return { entry, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      const pinA = a.entry.pinned === true ? 1 : 0
      const pinB = b.entry.pinned === true ? 1 : 0
      if (pinA !== pinB) return pinB - pinA
      if (b.entry.updatedAt !== a.entry.updatedAt) return b.entry.updatedAt - a.entry.updatedAt
      return a.entry.id.localeCompare(b.entry.id)
    })

  return {
    items: scored.slice(0, limit).map((item) => item.entry),
    queryTruncated,
  }
}

/** Query long-term memories by optional kind and keyword match (chief tool cap: 15). */
export function searchButlerMemories(
  memories: readonly ButlerMemoryEntry[],
  opts?: { readonly query?: string; readonly kind?: ButlerMemoryKind; readonly limit?: number },
): readonly ButlerMemoryEntry[] {
  const limitRaw = opts?.limit
  const limit =
    typeof limitRaw === 'number' && Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(15, Math.floor(limitRaw)))
      : 8
  return listButlerMemories(memories, { ...opts, limit }).items
}

/** Edit or pin/unpin a single memory entry atomically under a per-file lock. */
export async function updateButlerMemory(
  filePath: string,
  req: ButlerMemoryUpdateRequest,
): Promise<ButlerMemoryMutationResult> {
  return withMemoryFileLock(filePath, async () => {
    const existing = await readButlerMemories(filePath)
    const idx = existing.findIndex((entry) => entry.id === req.id)
    if (idx === -1) {
      return {
        ok: false,
        stats: computeButlerMemoryStats(existing),
        error: `Memory "${req.id}" not found`,
      }
    }

    const current = existing[idx]!
    const nextTitle =
      req.title !== undefined
        ? clipText(stripLegacyAddress(req.title), MAX_MEMORY_TITLE_LEN)
        : current.title
    const nextSummary =
      req.summary !== undefined
        ? clipText(stripLegacyAddress(req.summary), MAX_MEMORY_SUMMARY_LEN)
        : current.summary
    if (!nextTitle || !nextSummary) {
      return {
        ok: false,
        stats: computeButlerMemoryStats(existing),
        error: 'Memory title and summary must not be empty',
      }
    }

    const nextKind =
      req.kind !== undefined && VALID_MEMORY_KINDS.has(req.kind) ? req.kind : current.kind
    const nextKeywords =
      req.keywords !== undefined
        ? normalizeKeywords(req.keywords)
        : current.keywords
    const nextPinned = req.pinned !== undefined ? req.pinned : current.pinned === true
    const contentChanged =
      req.title !== undefined ||
      req.summary !== undefined ||
      req.kind !== undefined ||
      req.keywords !== undefined

    const updated: ButlerMemoryEntry = {
      id: current.id,
      kind: nextKind,
      sourceKey: current.sourceKey,
      title: nextTitle,
      summary: nextSummary,
      keywords:
        nextKeywords.length > 0 ? nextKeywords : extractKeywordsFromText(nextTitle, nextSummary),
      ...(current.artifacts && current.artifacts.length > 0 ? { artifacts: current.artifacts } : {}),
      ...(nextPinned ? { pinned: true } : {}),
      createdAt: current.createdAt,
      updatedAt: contentChanged ? Math.max(Date.now(), current.updatedAt) : current.updatedAt,
    }

    const nextList = [...existing]
    nextList[idx] = updated
    const saved = await writeButlerMemories(filePath, nextList)
    return {
      ok: true,
      entry: saved.find((m) => m.id === updated.id) ?? updated,
      stats: computeButlerMemoryStats(saved),
    }
  })
}

/** Toggle the pinned flag of a memory entry by id. */
export function pinButlerMemory(
  filePath: string,
  id: string,
  pinned: boolean,
): Promise<ButlerMemoryMutationResult> {
  return updateButlerMemory(filePath, { id, pinned })
}

/** Delete a single memory entry by id atomically under a per-file lock. */
export async function deleteButlerMemory(
  filePath: string,
  id: string,
): Promise<ButlerMemoryMutationResult> {
  return withMemoryFileLock(filePath, async () => {
    const existing = await readButlerMemories(filePath)
    const next = existing.filter((entry) => entry.id !== id)
    if (next.length === existing.length) {
      return {
        ok: false,
        deleted: false,
        stats: computeButlerMemoryStats(existing),
        error: `Memory "${id}" not found`,
      }
    }
    const saved = await writeButlerMemories(filePath, next)
    return {
      ok: true,
      deleted: true,
      stats: computeButlerMemoryStats(saved),
    }
  })
}

/** Serialize long-term memories into a versioned JSON export envelope. */
export function exportButlerMemoriesJson(
  memories: readonly ButlerMemoryEntry[],
  nowMs = Date.now(),
): ButlerMemoryExportResult {
  const sorted = sortAndTrimMemories(memories)
  const envelope: ButlerMemoryExportEnvelope = {
    version: 1,
    exportedAt: nowMs,
    count: sorted.length,
    memories: sorted,
  }
  const json = `${JSON.stringify(envelope, null, 2)}\n`
  const byteLength = Buffer.byteLength(json, 'utf8')
  return {
    ok: true,
    json,
    count: sorted.length,
    byteLength,
  }
}

/**
 * Validate, sanitize, deduplicate, and merge an imported JSON memory backup.
 * Rejects oversized payloads (>2 MiB), malformed JSON, prototype-pollution keys,
 * and schema-invalid entries, then writes atomically with `0o600` permissions.
 */
export async function importButlerMemoriesJson(
  filePath: string,
  rawJson: string,
  opts?: { readonly overwrite?: boolean },
): Promise<ButlerMemoryImportResult> {
  if (typeof rawJson !== 'string') {
    const existing = await readButlerMemories(filePath)
    return {
      ok: false,
      imported: 0,
      updated: 0,
      skipped: 0,
      rejected: 0,
      total: existing.length,
      stats: computeButlerMemoryStats(existing),
      error: 'Import payload must be a JSON string',
    }
  }

  const byteLength = Buffer.byteLength(rawJson, 'utf8')
  if (byteLength === 0) {
    const existing = await readButlerMemories(filePath)
    return {
      ok: false,
      imported: 0,
      updated: 0,
      skipped: 0,
      rejected: 0,
      total: existing.length,
      stats: computeButlerMemoryStats(existing),
      error: 'Import JSON is empty',
    }
  }
  if (byteLength > BUTLER_MEMORY_MAX_IMPORT_BYTES) {
    const existing = await readButlerMemories(filePath)
    return {
      ok: false,
      imported: 0,
      updated: 0,
      skipped: 0,
      rejected: 0,
      total: existing.length,
      stats: computeButlerMemoryStats(existing),
      error: `Import JSON exceeds the ${Math.floor(BUTLER_MEMORY_MAX_IMPORT_BYTES / (1024 * 1024))} MiB limit`,
    }
  }

  let parsedRaw: unknown
  try {
    // Reject literal prototype-pollution keys at any nesting depth during parse.
    parsedRaw = JSON.parse(rawJson, (key, value: unknown) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error('PROTO_POLLUTION_KEY')
      }
      return value
    })
  } catch (err) {
    const existing = await readButlerMemories(filePath)
    const isProto = err instanceof Error && err.message === 'PROTO_POLLUTION_KEY'
    return {
      ok: false,
      imported: 0,
      updated: 0,
      skipped: 0,
      rejected: 0,
      total: existing.length,
      stats: computeButlerMemoryStats(existing),
      error: isProto
        ? 'Import JSON contains forbidden prototype-pollution keys'
        : 'Import payload is not valid JSON',
    }
  }

  if (isRecord(parsedRaw) && hasForbiddenOwnKey(parsedRaw)) {
    const existing = await readButlerMemories(filePath)
    return {
      ok: false,
      imported: 0,
      updated: 0,
      skipped: 0,
      rejected: 0,
      total: existing.length,
      stats: computeButlerMemoryStats(existing),
      error: 'Import JSON contains forbidden prototype-pollution keys',
    }
  }

  let candidateList: unknown[] | null = null
  if (Array.isArray(parsedRaw)) {
    candidateList = parsedRaw
  } else if (
    isRecord(parsedRaw) &&
    (parsedRaw.version === undefined || parsedRaw.version === 1) &&
    Array.isArray(parsedRaw.memories)
  ) {
    candidateList = parsedRaw.memories
  }

  if (!candidateList) {
    const existing = await readButlerMemories(filePath)
    return {
      ok: false,
      imported: 0,
      updated: 0,
      skipped: 0,
      rejected: 0,
      total: existing.length,
      stats: computeButlerMemoryStats(existing),
      error: 'Import JSON must be a version 1 memory envelope or array of memory entries',
    }
  }

  if (candidateList.length > BUTLER_MEMORY_MAX_IMPORT_ENTRIES) {
    const existing = await readButlerMemories(filePath)
    return {
      ok: false,
      imported: 0,
      updated: 0,
      skipped: 0,
      rejected: candidateList.length,
      total: existing.length,
      stats: computeButlerMemoryStats(existing),
      error: `Import contains too many entries (max ${BUTLER_MEMORY_MAX_IMPORT_ENTRIES})`,
    }
  }

  return withMemoryFileLock(filePath, async () => {
    const existing = await readButlerMemories(filePath)
    const bySource = new Map<string, ButlerMemoryEntry>()
    const usedIds = new Set<string>()
    for (const item of existing) {
      bySource.set(item.sourceKey, item)
      usedIds.add(item.id)
    }

    let imported = 0
    let updated = 0
    let skipped = 0
    let rejected = 0
    const incomingBySource = new Map<string, ButlerMemoryEntry>()
    const overwrite = opts?.overwrite === true

    // First pass: validate entries and deduplicate within the incoming batch
    // so every rejected/skipped/imported/updated counter is exact.
    for (const rawItem of candidateList) {
      const normalized = normalizeMemoryEntry(rawItem, {
        allowGeneratedId: true,
        rejectForbiddenKeys: true,
      })
      if (!normalized) {
        rejected += 1
        continue
      }

      const priorIncoming = incomingBySource.get(normalized.sourceKey)
      if (!priorIncoming) {
        incomingBySource.set(normalized.sourceKey, normalized)
        continue
      }

      skipped += 1
      const keepPinned = priorIncoming.pinned === true || normalized.pinned === true
      if (normalized.updatedAt > priorIncoming.updatedAt) {
        incomingBySource.set(normalized.sourceKey, {
          ...normalized,
          id: priorIncoming.id,
          createdAt: Math.min(priorIncoming.createdAt, normalized.createdAt),
          ...(keepPinned ? { pinned: true } : {}),
        })
      } else if (keepPinned && !priorIncoming.pinned) {
        incomingBySource.set(normalized.sourceKey, {
          ...priorIncoming,
          pinned: true,
        })
      }
    }

    // Second pass: merge deduplicated incoming records against persisted store.
    for (const normalized of incomingBySource.values()) {
      const prev = bySource.get(normalized.sourceKey)
      if (!prev) {
        const safeId = usedIds.has(normalized.id) ? `mem-${randomBytes(4).toString('hex')}` : normalized.id
        usedIds.add(safeId)
        bySource.set(normalized.sourceKey, { ...normalized, id: safeId })
        imported += 1
      } else if (overwrite || normalized.updatedAt > prev.updatedAt) {
        bySource.set(normalized.sourceKey, {
          ...normalized,
          id: prev.id,
          createdAt: Math.min(prev.createdAt, normalized.createdAt),
          ...(normalized.pinned === true || prev.pinned === true ? { pinned: true } : {}),
        })
        updated += 1
      } else {
        skipped += 1
      }
    }

    const saved = await writeButlerMemories(filePath, [...bySource.values()])
    return {
      ok: true,
      imported,
      updated,
      skipped,
      rejected,
      total: saved.length,
      stats: computeButlerMemoryStats(saved),
    }
  })
}

/** Build a compact, `sir`-sanitized long-term memory entry from a completed or terminal mission. */
export function summarizeMissionForMemory(
  mission: ButlerMission,
  missionTasks: readonly ButlerSubTask[] = [],
): Omit<ButlerMemoryEntry, 'id'> {
  const cleanGoal = stripLegacyAddress(mission.goal) || 'Untitled goal'
  const cleanTitle = clipText(stripLegacyAddress(mission.title) || cleanGoal, MAX_MEMORY_TITLE_LEN)
  const outcomePart = stripLegacyAddress(
    mission.report?.summary ||
      missionTasks
        .map((t) => (t.outputSummary ? `${t.title}: ${t.outputSummary}` : ''))
        .filter(Boolean)
        .join('; ') ||
      mission.error ||
      cleanGoal,
  )

  const artifactSet = new Set<string>()
  for (const ref of mission.report?.artifacts ?? []) {
    if (ref.path.trim()) artifactSet.add(ref.path.trim())
  }
  for (const t of missionTasks) {
    for (const ref of t.artifacts) {
      if (ref.path.trim()) artifactSet.add(ref.path.trim())
    }
  }
  const artifacts = [...artifactSet].slice(0, BUTLER_MEMORY_MAX_ARTIFACTS)
  const summaryText = clipText(
    `[${mission.status}] ${cleanGoal !== cleanTitle ? `目标: ${cleanGoal}; ` : ''}结果: ${outcomePart}`,
    MAX_MEMORY_SUMMARY_LEN,
  )

  return {
    kind: 'mission',
    sourceKey: `mission:${mission.id}`,
    title: cleanTitle,
    summary: summaryText,
    keywords: extractKeywordsFromText(cleanTitle, cleanGoal, outcomePart, ...artifacts),
    ...(artifacts.length > 0 ? { artifacts } : {}),
    createdAt: mission.createdAt,
    updatedAt: mission.finishedAt ?? mission.updatedAt,
  }
}

/**
 * Summarize a slice of standalone conversational feed entries into a long-term
 * memory record, skipping pure dismiss phrases or noise-only turns.
 */
export function summarizeConversationForMemory(
  entries: readonly ButlerConversationEntry[],
): Omit<ButlerMemoryEntry, 'id'> | null {
  const substantive = entries.filter((entry) => {
    if (entry.role === 'system') return false
    const clean = stripLegacyAddress(entry.text)
    if (!clean || isDismissChatterText(clean)) return false
    if (entry.role === 'butler' && /我退下待命/.test(clean) && clean.length < 30) return false
    return true
  })

  if (substantive.length === 0) return null

  const first = substantive[0]!
  const last = substantive[substantive.length - 1]!
  const userSnippets = substantive
    .filter((e) => e.role === 'user')
    .map((e) => stripLegacyAddress(e.text))
    .filter(Boolean)
  const butlerSnippets = substantive
    .filter((e) => e.role === 'butler')
    .map((e) => stripLegacyAddress(e.text))
    .filter(Boolean)

  if (userSnippets.length === 0 && butlerSnippets.length === 0) return null

  const rawTitle = userSnippets[0] ?? butlerSnippets[0] ?? 'Archived chat'
  const title = clipText(rawTitle, MAX_MEMORY_TITLE_LEN)
  const snippetLines = substantive.slice(-6).map((e) => {
    const speaker = e.role === 'user' ? 'User' : 'Butler'
    return `${speaker}: ${clipText(stripLegacyAddress(e.text), 90)}`
  })
  const summary = clipText(snippetLines.join(' | '), MAX_MEMORY_SUMMARY_LEN)

  return {
    kind: 'conversation',
    sourceKey: `convo:${first.id}:${last.id}`,
    title,
    summary,
    keywords: extractKeywordsFromText(title, ...userSnippets.slice(0, 4), ...butlerSnippets.slice(0, 4)),
    createdAt: first.createdAt,
    updatedAt: last.createdAt,
  }
}
