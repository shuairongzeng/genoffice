import { randomBytes } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import type {
  ButlerConversationEntry,
  ButlerMemoryEntry,
  ButlerMemoryKind,
  ButlerMission,
  ButlerSubTask,
} from '../../shared/butler-orchestrator-api'
import { atomicWriteFile } from '../atomic-write'

const BUTLER_MEMORIES_FILENAME = 'butler-memories.json'
const MAX_STORED_MEMORIES = 200
const MAX_MEMORY_TITLE_LEN = 80
const MAX_MEMORY_SUMMARY_LEN = 360

const VALID_MEMORY_KINDS = new Set<ButlerMemoryKind>(['mission', 'conversation', 'fact'])
const SIR_LEFTOVER_RE = /(?:^|[\s,，。！？!?])[，,]?\s*\bsir\b[，,]?/gi
const DISMISS_CLAUSE_RE =
  /^(?:嗯|哦|噢|好|好的|好了|行|行了|行吧|可以|可以了|谢谢|多谢|谢了|辛苦|辛苦了|麻烦|麻烦了|那|那好|算了|不用|不用了|退下|退下吧|先退下|退下待命|去休息|休息|休息吧|休息一下|先这样|就这样|就这些|没事|没事了|没别的事|挂了|挂断|挂掉|再见|拜拜|回头见|回见|结束|结束对话|结束通话|停止对话|停止倾听|关闭语音|ok|okay|thanks|thank you|alright|all right|dismiss|stop listening|end call|hang up|that'?s all|that is all|nothing else|no thanks|bye|goodbye)[吧啦呀啊呢喔哦了嘛哈\s]*$/i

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

function stripLegacyAddress(text: string): string {
  return text
    .replace(SIR_LEFTOVER_RE, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,，、.。:：—-]+/, '')
    .trim()
}

function clipText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

function normalizeKeywords(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const clean = item.trim().toLowerCase()
    if (!clean || clean.length > 32 || seen.has(clean)) continue
    seen.add(clean)
    out.push(clean)
    if (out.length >= 16) break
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
      if (out.length >= 16) return out
    }
  }

  const cjkSpans = joined.match(/[\u4e00-\u9fff]{2,8}/g) ?? []
  for (const span of cjkSpans) {
    if (!seen.has(span)) {
      seen.add(span)
      out.push(span)
      if (out.length >= 16) return out
    }
  }
  return out
}

function normalizeMemoryEntry(raw: unknown): ButlerMemoryEntry | null {
  if (!isRecord(raw)) return null
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : ''
  const sourceKey = typeof raw.sourceKey === 'string' && raw.sourceKey.trim() ? raw.sourceKey.trim() : ''
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : ''
  const summary = typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : ''
  const kind =
    typeof raw.kind === 'string' && VALID_MEMORY_KINDS.has(raw.kind as ButlerMemoryKind)
      ? (raw.kind as ButlerMemoryKind)
      : null
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : null
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : null

  if (!id || !sourceKey || !title || !summary || !kind || createdAt === null || updatedAt === null) {
    return null
  }

  const artifacts = Array.isArray(raw.artifacts)
    ? raw.artifacts.filter((a): a is string => typeof a === 'string' && a.trim().length > 0).slice(0, 12)
    : undefined

  return {
    id,
    kind,
    sourceKey,
    title: clipText(stripLegacyAddress(title) || title, MAX_MEMORY_TITLE_LEN),
    summary: clipText(stripLegacyAddress(summary) || summary, MAX_MEMORY_SUMMARY_LEN),
    keywords: normalizeKeywords(raw.keywords),
    ...(artifacts && artifacts.length > 0 ? { artifacts } : {}),
    createdAt,
    updatedAt,
  }
}

function sortAndTrimMemories(items: readonly ButlerMemoryEntry[]): readonly ButlerMemoryEntry[] {
  return [...items]
    .sort((a, b) => (b.updatedAt !== a.updatedAt ? b.updatedAt - a.updatedAt : b.createdAt - a.createdAt))
    .slice(0, MAX_STORED_MEMORIES)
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
    parsed = JSON.parse(rawText)
  } catch {
    return []
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.memories)) {
    return []
  }

  const list: ButlerMemoryEntry[] = []
  const bySource = new Map<string, ButlerMemoryEntry>()
  for (const item of parsed.memories) {
    const normalized = normalizeMemoryEntry(item)
    if (!normalized) continue
    const prev = bySource.get(normalized.sourceKey)
    if (!prev || normalized.updatedAt >= prev.updatedAt) {
      bySource.set(normalized.sourceKey, normalized)
    }
  }
  for (const item of bySource.values()) {
    list.push(item)
  }
  return sortAndTrimMemories(list)
}

/** Atomically write normalized Butler long-term memories to disk, keeping the newest 200 items. */
export async function writeButlerMemories(
  filePath: string,
  memories: readonly ButlerMemoryEntry[],
): Promise<readonly ButlerMemoryEntry[]> {
  const trimmed = sortAndTrimMemories(memories)
  await mkdir(dirname(filePath), { recursive: true })
  const payload: PersistedMemoriesFile = {
    version: 1,
    memories: trimmed,
    updatedAt: Date.now(),
  }
  await atomicWriteFile(filePath, Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8'))
  return trimmed
}

/** Idempotently insert or update long-term memories keyed by `sourceKey`. */
export async function upsertButlerMemories(
  filePath: string,
  incoming: readonly Omit<ButlerMemoryEntry, 'id'>[],
): Promise<readonly ButlerMemoryEntry[]> {
  const existing = await readButlerMemories(filePath)
  const bySource = new Map<string, ButlerMemoryEntry>()
  for (const entry of existing) {
    bySource.set(entry.sourceKey, entry)
  }

  for (const candidate of incoming) {
    const cleanSourceKey = candidate.sourceKey.trim()
    const cleanTitle = clipText(stripLegacyAddress(candidate.title) || candidate.title, MAX_MEMORY_TITLE_LEN)
    const cleanSummary = clipText(
      stripLegacyAddress(candidate.summary) || candidate.summary,
      MAX_MEMORY_SUMMARY_LEN,
    )
    if (!cleanSourceKey || !cleanTitle || !cleanSummary) continue

    const prev = bySource.get(cleanSourceKey)
    const artifacts = candidate.artifacts?.filter((a) => a.trim().length > 0).slice(0, 12)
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
      ...(artifacts && artifacts.length > 0 ? { artifacts } : {}),
      createdAt: prev ? Math.min(prev.createdAt, candidate.createdAt) : candidate.createdAt,
      updatedAt: candidate.updatedAt,
    }
    bySource.set(cleanSourceKey, nextEntry)
  }

  return writeButlerMemories(filePath, [...bySource.values()])
}

function tokenizeSearchQuery(query: string): readonly string[] {
  const lower = query.toLowerCase().trim()
  if (!lower) return []
  const tokens = new Set<string>()
  for (const word of lower.match(/[a-z0-9._-]{2,}/g) ?? []) {
    tokens.add(word)
  }
  for (const span of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    if (span.length <= 2) {
      tokens.add(span)
      continue
    }
    tokens.add(span)
    for (let i = 0; i <= span.length - 2; i += 1) {
      tokens.add(span.slice(i, i + 2))
    }
  }
  return [...tokens]
}

/** Query long-term memories by optional kind and keyword match, returning recent matches first. */
export function searchButlerMemories(
  memories: readonly ButlerMemoryEntry[],
  opts?: { readonly query?: string; readonly kind?: ButlerMemoryKind; readonly limit?: number },
): readonly ButlerMemoryEntry[] {
  const limitRaw = opts?.limit
  const limit =
    typeof limitRaw === 'number' && Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(15, Math.floor(limitRaw)))
      : 8

  const byKind = opts?.kind ? memories.filter((m) => m.kind === opts.kind) : [...memories]
  const rawQuery = opts?.query?.trim() ?? ''
  if (!rawQuery) {
    return sortAndTrimMemories(byKind).slice(0, limit)
  }

  const tokens = tokenizeSearchQuery(rawQuery)
  const lowerQuery = rawQuery.toLowerCase()
  const scored = byKind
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
      return { entry, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) =>
      b.score !== a.score ? b.score - a.score : b.entry.updatedAt - a.entry.updatedAt,
    )

  if (scored.length === 0) {
    return []
  }
  return scored.slice(0, limit).map((item) => item.entry)
}

/** Build a compact, `sir`-sanitized long-term memory entry from a completed or terminal mission. */
export function summarizeMissionForMemory(
  mission: ButlerMission,
  missionTasks: readonly ButlerSubTask[] = [],
): Omit<ButlerMemoryEntry, 'id'> {
  const cleanGoal = stripLegacyAddress(mission.goal) || mission.goal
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
  const artifacts = [...artifactSet].slice(0, 12)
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
