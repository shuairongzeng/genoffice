/// Knowledge-base channel: the user's local files as AI can search and read,
/// so an answer can cite the folder and file it came from. Lives in the shell
/// main process because that is the one place that already holds both halves —
/// the starred list (readStarredFiles, docs-main) and the full-text index
/// (file-index). The handlers are app-agnostic IPC; docs wires them into its
/// AI panel first, the other apps can follow.
///
/// The corpus is a scope: 'indexed' (the default) is every file the local
/// index covers — the save folder, the added folder roots, recents and the
/// starred set — 'starred' is the original hand-picked set, and 'folders'
/// narrows the index to the folders in `kbScopeFolders` (an empty list is an
/// empty corpus: the settings page and the panel's empty state both say so).
/// kb:list stays a bounded prompt window either way (starred first, then the
/// most recently touched indexed files); search and read are what reach the
/// whole corpus.
///
/// On top of that sits the round scope: an explicit file selection (the
/// desktop's multi-select → Ask AI) handed over as one conversation's corpus.
/// The scopes stack by priority — onlyPaths (this round's selection) >
/// 'starred' > 'folders' > 'indexed' — so while a request carries `onlyPaths`,
/// it replaces whatever the settings say for that call: search intersects the
/// index with that list and reports the paths the index does not cover
/// (`notIndexed`), and read narrows the same way — a selected path is the only
/// thing readable that call, corpus or not. A selected file the index missed
/// still reads when its location is one a desktop selection can genuinely come
/// from (inside a folder root, on the stored alias list, or a recent/starred
/// file — the caller's verdict) and it exists as a readable office type: an
/// office-named file anywhere else on disk is refused, so the scope cannot
/// turn the read channel into an arbitrary-file reader. No ad-hoc indexing
/// happens for the selection (v1 boundary: an unindexed selected file that
/// fails the location gate is simply not answerable, and the panel's chip
/// says so).
///
/// Why the starred search still filters in JS rather than in SQLite: the FTS
/// index's path column stores tokenized FOLDER names (see store.ts upsert),
/// not real paths, so a `path IN (...)` cannot express "within the starred
/// set". Starred corpora are small, so fetching a bounded pool and filtering
/// by real path is the cheap, correct filter. The indexed scope needs no
/// post-filter at all, so it takes the store's own ranked page directly.

import { realpathSync, statSync } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute } from 'node:path'
import { parseFileToText } from '@genoffice/file-parse'
import { isSupportedTreeFile } from './folder-tree'
import type { IndexedFile } from './file-index/store'

/** characters of parsed text one read_knowledge_file page returns (aligned
 *  with the chat-attachment reader, files-skill.ts, so models meet one paging
 *  convention everywhere) */
export const KB_READ_CHUNK_CHARS = 24_000

/** byte cap per corpus file, aligned with the chat-attachment reader's
 *  ATTACHMENT_MAX_BYTES: a larger file is refused before parse rather than
 *  parsed and held in the text cache */
export const KB_READ_MAX_BYTES = 50 * 1024 * 1024

/** query cap, same as the home search box */
const KB_QUERY_MAX_CHARS = 200

/** how many indexed hits to fetch before filtering to the starred set */
const KB_SEARCH_POOL = 200

/**
 * How many files kb:list returns for the indexed scope: the listing is a
 * prompt window (the model searches first; the system prompt says so), and a
 * hundred rows is about what the knowledge-base skill's context budget shows
 * before it degrades to names only.
 */
export const KB_LIST_CAP = 100

/**
 * The knowledge-base corpus scope (app-settings.json `kbScope`); default: the
 * whole index. `'folders'` narrows to the folders in `kbScopeFolders` — the
 * corpus is then the indexed (and starred) files under those roots.
 */
export type KbScope = 'indexed' | 'starred' | 'folders'

/** how many distinct roots the 'folders' scope accepts, matching the round
 *  scope's KB_ONLY_PATHS_MAX: both bound the corpus one settings field or one
 *  request can define, so neither can grow into an unbounded read surface */
export const KB_SCOPE_FOLDERS_MAX = 50

export function normalizeKbScope(raw: unknown): KbScope {
  return raw === 'starred' || raw === 'folders' ? raw : 'indexed'
}

/**
 * The `kbScopeFolders` list, normalized: string entries only, de-duplicated,
 * sorted (so the settings file and the UI see one stable shape regardless of
 * the order the folders were picked in). More than KB_SCOPE_FOLDERS_MAX
 * distinct entries is refused outright rather than trimmed: a hand-edited
 * settings file cannot widen the corpus roots this way, and the add channel
 * inherits the same refusal for the pick that would exceed the cap.
 */
export function normalizeKbScopeFolders(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out = new Set<string>()
  for (const entry of raw) {
    if (typeof entry === 'string' && entry.length > 0) out.add(entry)
  }
  if (out.size > KB_SCOPE_FOLDERS_MAX) {
    throw new Error(`kbScopeFolders accepts at most ${KB_SCOPE_FOLDERS_MAX} folders`)
  }
  return [...out].sort()
}

/**
 * Real-path prefix membership: `path` is under `roots` when it equals a root
 * or sits below it (either separator, matching the renderer's isUnder in
 * home-shared.tsx). A root may arrive with a trailing separator — hand-edited
 * settings values, windows dialogs — so both spellings of the same root
 * match; the filesystem root stays a lone separator, and its children must
 * not double it.
 *
 * The scope roots are realpath'd (kb:add-scope-folder), but the index and the
 * starred list keep the spelling they were picked with — a symlinked or
 * junctioned folder can therefore appear under its alias on one side and its
 * target on the other. When the raw prefix test fails, the candidate is
 * retried through its own realpath so a file physically under a scope folder
 * matches regardless of the spelling it was recorded under. Raw-first keeps
 * the no-symlink common case syscall-free.
 */
export function isUnderAnyRoot(path: string, roots: readonly string[]): boolean {
  if (underAnyRootRaw(path, roots)) return true
  try {
    return underAnyRootRaw(realpathSync(path), roots)
  } catch {
    // a path that does not exist (or cannot be resolved) is simply not under
    return false
  }
}

/** the pure string test isUnderAnyRoot falls back from */
function underAnyRootRaw(path: string, roots: readonly string[]): boolean {
  for (const raw of roots) {
    if (raw === '') continue
    const root = raw.replace(/[\\/]+$/, '')
    if (root === '') {
      // the filesystem root ("/" or "\\"): everything absolute is under it
      if (path.startsWith('/') || path.startsWith('\\')) return true
      continue
    }
    if (path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)) return true
  }
  return false
}

// ── the round scope: an explicit file selection as one conversation's corpus ──

/** how many paths one scoped kb request may carry; a desktop multi-select is a handful, the cap keeps a hostile payload bounded */
export const KB_ONLY_PATHS_MAX = 50

/** per-path length cap, same as the open-path channel */
const KB_PATH_MAX_CHARS = 4096

/**
 * Validate an `onlyPaths` payload (kb:search / kb:read): null when the field
 * is absent or empty — the default kbScope corpus applies — and a deduped
 * path list otherwise. Throws a plain message on a non-array, a non-string
 * entry, a relative path, an over-long path, or too many paths: a renderer
 * cannot widen the round scope into an unbounded read surface.
 */
export function parseKbOnlyPaths(raw: unknown): readonly string[] | null {
  if (raw === undefined || raw === null) return null
  if (!Array.isArray(raw)) throw new Error('onlyPaths must be an array of absolute paths')
  if (raw.length > KB_ONLY_PATHS_MAX) {
    throw new Error(`onlyPaths accepts at most ${KB_ONLY_PATHS_MAX} paths`)
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') throw new Error('onlyPaths entries must be strings')
    if (!isAbsolute(entry)) throw new Error(`onlyPaths entries must be absolute: ${entry}`)
    if (entry.length > KB_PATH_MAX_CHARS) {
      throw new Error(`onlyPaths entry is too long (${entry.length} > ${KB_PATH_MAX_CHARS})`)
    }
    if (seen.has(entry)) continue
    seen.add(entry)
    out.push(entry)
  }
  return out.length > 0 ? out : null
}

/**
 * A round-scope path the index missed stays readable when its location is
 * one the caller whitelists — inside a folder root, on the desktop's stored
 * alias list, or a tracked recent/starred file (the locations a desktop
 * selection can genuinely hold) — and it exists, is a regular file, and
 * carries one of the tree's supported office extensions. Location plus type
 * keeps the scope from turning the read channel into an arbitrary-file
 * reader: an office-named file anywhere on disk is not enough on its own.
 */
export function isReadableScopePath(
  path: string,
  opts: {
    /** the location verdict (root / alias / recent / starred), computed by the caller */
    locationAllowed: boolean
    statFile: (path: string) => { isFile: () => boolean } | null
  },
): boolean {
  if (!opts.locationAllowed) return false
  if (!isSupportedTreeFile(basename(path))) return false
  return opts.statFile(path)?.isFile() ?? false
}

/**
 * The kb:read gate, pure so it is unit-testable. Without a round scope the
 * kbScope corpus verdict is the whole gate (starred, under the folders
 * scope's roots, or in the index) — the read surface the channel always had.
 * With a round scope attached the scope narrows instead of widening: only a
 * selected path is readable that call (search already intersects with the
 * selection; read must too, or a corpus file outside the chip would still
 * leak through), and a selected path the corpus does not cover reads when
 * its location is whitelisted and it is a readable office type.
 */
export function kbReadAllows(
  path: string,
  opts: {
    /** the kbScope-side verdict (starred / index membership), computed by the caller */
    inCorpus: boolean
    /** this request's validated onlyPaths; null = no round scope */
    scopePaths: readonly string[] | null
    /** the round-scope location verdict (root / alias / recent / starred), computed by the caller */
    locationAllowed: boolean
    statFile: (path: string) => { isFile: () => boolean } | null
  },
): boolean {
  if (opts.scopePaths === null) return opts.inCorpus
  if (!opts.scopePaths.includes(path)) return false
  if (opts.inCorpus) return true
  return isReadableScopePath(path, {
    locationAllowed: opts.locationAllowed,
    statFile: opts.statFile,
  })
}

/**
 * Which requested scope paths the index does not cover — the answer's
 * `notIndexed` list and the chip's "not indexed" hint. A path without the
 * store is unanswerable, so the whole selection reports as not indexed.
 */
export async function notIndexedPaths(
  store: { has(path: string): Promise<boolean> } | null,
  paths: readonly string[],
): Promise<string[]> {
  if (!store) return [...paths]
  const indexed = await Promise.all(paths.map((p) => store.has(p).catch(() => false)))
  return paths.filter((_, i) => !indexed[i])
}

/**
 * The shell operator open_path gate: the kb:read verdicts applied to the one
 * path the tool was asked to open. The request itself stands in for a round
 * scope (the path is the selection), so the verdict is the corpus's — starred,
 * indexed, or under the folders scope's roots — and, off-corpus, the location
 * whitelist a desktop selection can genuinely come from (a folder root, a
 * desktop alias, a recent, a star) with a supported office type on disk. The
 * agent cannot open an arbitrary absolute path the desktop never surfaced;
 * the caller re-runs this on the realpath so a symlink cannot smuggle an
 * out-of-scope target past the location verdict.
 */
export async function kbOpenPathAllows(
  path: string,
  sources: {
    /** async index membership; false when the index is unavailable */
    indexHas: (path: string) => boolean | Promise<boolean>
    starred: readonly string[]
    recents: readonly string[]
    aliases: readonly string[]
    insideAnyRoot: (path: string) => boolean
    scope: KbScope
    scopeFolders: readonly string[]
    statFile: (path: string) => { isFile: () => boolean } | null
  },
): Promise<boolean> {
  const starred = sources.starred.includes(path)
  const indexed = await Promise.resolve(sources.indexHas(path)).catch(() => false)
  const inCorpus =
    sources.scope === 'starred'
      ? starred
      : sources.scope === 'folders'
        ? isUnderAnyRoot(path, sources.scopeFolders) && (starred || indexed)
        : starred || indexed
  const locationAllowed =
    sources.insideAnyRoot(path) ||
    sources.aliases.includes(path) ||
    sources.recents.includes(path) ||
    starred
  return kbReadAllows(path, {
    inCorpus,
    scopePaths: [path],
    locationAllowed,
    statFile: sources.statFile,
  })
}

const WIN32_SHORT_NAME_RE = /~[0-9]+(?:[\\/]|$)/

/**
 * Shared agent write/edit/delete/open path gate used by both `home-ipc.ts` and
 * `index.ts`. Re-runs `kbOpenPathAllows` against `realpath(path)` so symlinks
 * and junctions cannot escape the desktop's file scope. On Windows, allows a
 * genuine 8.3 short-name expansion (e.g. `ADMINI~1` -> `Administrator`) only
 * when the raw path is an explicit entry in `starred`/`aliases`/`recents`,
 * contains no symlink/junction segments, shares the exact drive root and
 * directory depth with `resolved` (blocking `subst` drives and mounted volume
 * redirections), and points to the exact same NTFS `(dev, ino)` file.
 */
export async function kbAgentPathAllows(
  path: string,
  sources: Parameters<typeof kbOpenPathAllows>[1],
): Promise<boolean> {
  if (!(await kbOpenPathAllows(path, sources))) return false
  const resolved = await realpath(path).catch(() => null)
  if (resolved === null || resolved === path) return true
  if (await kbOpenPathAllows(resolved, sources)) return true
  if (process.platform !== 'win32' || !WIN32_SHORT_NAME_RE.test(path)) return false
  const explicitMatch =
    sources.starred.includes(path) ||
    sources.aliases.includes(path) ||
    sources.recents.includes(path)
  if (!explicitMatch) return false

  let cursor = path
  let origDepth = 0
  while (true) {
    const st = await lstat(cursor).catch(() => null)
    if (!st || st.isSymbolicLink()) return false
    const parent = dirname(cursor)
    if (parent === cursor) break
    origDepth += 1
    cursor = parent
  }

  let resolvedCursor = resolved
  let resolvedDepth = 0
  while (true) {
    const parent = dirname(resolvedCursor)
    if (parent === resolvedCursor) break
    resolvedDepth += 1
    resolvedCursor = parent
  }

  if (origDepth !== resolvedDepth || cursor.toLowerCase() !== resolvedCursor.toLowerCase()) {
    return false
  }
  const [origStat, realStat] = await Promise.all([
    stat(path, { bigint: true }).catch(() => null),
    stat(resolved, { bigint: true }).catch(() => null),
  ])
  return Boolean(
    origStat && realStat && origStat.dev === realStat.dev && origStat.ino === realStat.ino,
  )
}

/** one corpus entry as the AI (and the panel) sees it */
export interface KbFile {
  /** absolute path — also the citation target (filenav:///abs/path) */
  path: string
  /** owning folder name ("contracts" in /Users/me/contracts/lease.docx) */
  folder: string
  /** absolute folder path */
  folderPath: string
  name: string
  ext: string
  sizeBytes: number
}

/** search result as the model sees it */
export interface KbSearchHit {
  path: string
  name: string
  ext: string
  folder: string
  snippet: string
  /**
   * The exact document text of the first matched run, for a cite link that
   * addresses the match (issue #56). Absent when only the name or folder
   * matched.
   */
  matchText?: string
}

/** text extraction cache, keyed by path, invalidated by mtime+size */
const kbTextCache = new Map<string, { stamp: string; text: string }>()
const KB_TEXT_CACHE_MAX = 8

/** shape one KbFile from a path and its known size (stats taken by the caller) */
function kbFileOf(path: string, sizeBytes: number): KbFile {
  const folderPath = dirname(path)
  return {
    path,
    folder: basename(folderPath),
    folderPath,
    name: basename(path),
    ext: basename(path)
      .replace(/^[^.]*./, '')
      .toLowerCase(),
    sizeBytes,
  }
}

/** the starred corpus: every starred file that still exists on disk */
export function listKnowledgeFiles(starredPaths: readonly string[]): KbFile[] {
  const out: KbFile[] = []
  for (const path of starredPaths) {
    try {
      const stat = statSync(path)
      if (!stat.isFile()) continue
      out.push(kbFileOf(path, stat.size))
    } catch {
      // a starred path can outlive its file (r158 keeps the dimmed row in the
      // home UI); for the corpus it simply drops out
    }
  }
  return out
}

/**
 * The prompt's listing window for the indexed scope: the starred files first
 * (the user's deliberate picks), then the most recently touched indexed files
 * that are not already listed, capped at KB_LIST_CAP. Discovery past the
 * window goes through search — the skill's prompt says exactly that. With
 * `roots` (the 'folders' scope) both halves narrow to files under them.
 */
export function listIndexedKnowledgeFiles(
  starredPaths: readonly string[],
  recentIndexed: readonly IndexedFile[],
  cap: number = KB_LIST_CAP,
  roots?: readonly string[],
): KbFile[] {
  const underRoots =
    roots === undefined ? () => true : (path: string) => isUnderAnyRoot(path, roots)
  const out = listKnowledgeFiles(starredPaths.filter(underRoots))
  const listed = new Set(out.map((f) => f.path))
  for (const entry of recentIndexed) {
    if (out.length >= cap) break
    if (listed.has(entry.path) || !underRoots(entry.path)) continue
    out.push(kbFileOf(entry.path, entry.sizeBytes))
    listed.add(entry.path)
  }
  return out
}

/**
 * What the search filters by: `null` is the indexed scope (no post-filter —
 * the store's own ranked page is the answer), a real path set keeps the
 * starred behavior, and roots narrow to files under them. Both narrowing
 * scopes fetch the widened KB_SEARCH_POOL before filtering, because the
 * store's ranking spans the whole index and a scope-restricted "top limit"
 * would silently drop in-scope matches that out-of-scope files outrank.
 */
export type KbSearchScope = null | { paths: readonly string[] } | { roots: readonly string[] }

/**
 * The decision model's ordering rail (issue #56 P1 #4): given the query and
 * the candidate paths, the model's ranked order — or null when reranking is
 * off, the model is unavailable, or the call fails, in which case the
 * caller's local (BM25) order stands. Same rail Home's results and the
 * command palette's files source ride, so all three surfaces order one query
 * identically.
 */
export type KbRerank = (
  q: string,
  paths: readonly string[],
) => Promise<{ order: readonly string[] } | null>

/** the candidate depth the decision model judges (Home's own judge depth) */
const KB_RERANK_POOL = 20

/**
 * Fetch + trim one search page; pure so it is unit-testable. Async because
 * the search runs in the store worker. With a `rerank` rail, the model's
 * ordering replaces the local one before the trim — the citations the model
 * reads then rank exactly like the search panels' results (issue #56 P1 #4),
 * and the pool widens to the judge depth so a hit the model would promote
 * from beyond the caller's limit still reaches it.
 */
export async function searchKnowledgeBase(
  search: (
    q: string,
    limit: number,
  ) => Promise<
    ReadonlyArray<{
      path: string
      name: string
      ext: string
      snippetText?: string
      matchText?: string
    }>
  >,
  query: string,
  scope: KbSearchScope,
  limit: number,
  rerank?: KbRerank,
): Promise<KbSearchHit[]> {
  const q = query.trim().slice(0, KB_QUERY_MAX_CHARS)
  if (!q) return []
  const scopedPaths = scope !== null && 'paths' in scope ? new Set(scope.paths) : null
  const scopedRoots = scope !== null && 'roots' in scope ? scope.roots : null
  const inScope = (path: string): boolean => {
    if (scopedPaths !== null) return scopedPaths.has(path)
    if (scopedRoots !== null) return isUnderAnyRoot(path, scopedRoots)
    return true
  }
  // the store ranks over the whole index, so a narrowing scope must fetch a
  // widened pool before filtering — the caller's limit would otherwise leave
  // the answer as "globally top-N ∩ in-scope", silently empty when out-of-
  // scope files outrank the in-scope matches (the starred scope's own reason
  // for the 200 pool; the indexed scope applies no post-filter and keeps the
  // store's page as the answer). With a rerank rail the indexed scope also
  // fetches the judge depth: the model orders the candidates before the
  // trim, so a hit it would rank first must be in the pool to be promoted.
  // Without the rail the fetch is exactly the old shape (top-limit), so the
  // no-rerank answer and its search call are byte-identical to before.
  const pool = await search(
    q,
    scope === null ? (rerank ? Math.max(limit, KB_RERANK_POOL) : limit) : KB_SEARCH_POOL,
  )
  const seen = new Set<string>()
  const candidates: KbSearchHit[] = []
  for (const hit of pool) {
    if (!inScope(hit.path)) continue
    if (seen.has(hit.path)) continue
    seen.add(hit.path)
    candidates.push({
      path: hit.path,
      name: hit.name,
      ext: hit.ext,
      folder: basename(dirname(hit.path)),
      snippet: hit.snippetText ?? '',
      // the document text of the first matched run, for a cite that addresses
      // the match (issue #56); undefined when only the name or folder matched
      ...(hit.matchText !== undefined && hit.matchText !== '' ? { matchText: hit.matchText } : {}),
    })
  }
  if (rerank && candidates.length >= 2) {
    const judged = await rerank(
      q,
      candidates.slice(0, KB_RERANK_POOL).map((hit) => hit.path),
    ).catch(() => null)
    if (judged) {
      // Home's ordering rule exactly: judged hits in the model's order, then
      // the unjudged rest in local order (a stable sort keeps them there)
      const rank = new Map(judged.order.map((path, i) => [path, i]))
      candidates.sort((a, b) => (rank.get(a.path) ?? Infinity) - (rank.get(b.path) ?? Infinity))
    }
  }
  return candidates.slice(0, limit)
}

/** parsed text of one corpus file; throws with a plain message the panel can
 *  show — shell main has no i18n channel of its own (unlike the docs
 *  attachment reader, whose errors carry locale strings and a larger budget) */
export async function readKnowledgeFileText(filePath: string): Promise<string> {
  const stat = statSync(filePath)
  const stamp = `${stat.mtimeMs}:${stat.size}`
  const cached = kbTextCache.get(filePath)
  if (cached && cached.stamp === stamp) return cached.text
  if (stat.size > KB_READ_MAX_BYTES) {
    throw new Error(
      `file too large to read (${Math.round(stat.size / 1024 / 1024)}MB, cap ${KB_READ_MAX_BYTES / 1024 / 1024}MB)`,
    )
  }
  const parsed = await parseFileToText(filePath, { pdfPageMarkers: true })
  if (!parsed.ok || parsed.kind !== 'text' || parsed.text == null) {
    throw new Error(parsed.error ?? 'unreadable file')
  }
  kbTextCache.set(filePath, { stamp, text: parsed.text })
  if (kbTextCache.size > KB_TEXT_CACHE_MAX) {
    const oldest = kbTextCache.keys().next().value
    if (oldest) kbTextCache.delete(oldest)
  }
  return parsed.text
}

/** one page of a corpus file's text */
export interface KbReadPage {
  text: string
  /** total parsed characters, so the reader knows whether to page on */
  totalChars: number
  offset: number
}

export async function readKnowledgeFilePage(filePath: string, offset: number): Promise<KbReadPage> {
  const text = await readKnowledgeFileText(filePath)
  const start = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
  if (start >= text.length) return { text: '', totalChars: text.length, offset: start }
  return {
    text: text.slice(start, start + KB_READ_CHUNK_CHARS),
    totalChars: text.length,
    offset: start,
  }
}

// ---- create_document: the ask panel's one write path ----

export type KbCreateFormat = 'md' | 'docx'

export interface KbCreateRequest {
  title: string
  format: KbCreateFormat
  content: string
}

/** keep in step with CREATE_DOCUMENT_MAX_CHARS in agent-core */
export const KB_CREATE_MAX_CHARS = 2_000_000

/** validate the renderer's payload; throws a plain message for the panel */
export function parseKbCreateRequest(raw: unknown): KbCreateRequest {
  const req = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const format = req.format
  if (format !== 'md' && format !== 'docx') throw new Error('format must be "md" or "docx"')
  const content = typeof req.content === 'string' ? req.content : ''
  if (!content.trim()) throw new Error('content must not be empty')
  if (content.length > KB_CREATE_MAX_CHARS) throw new Error('content is too long')
  return { title: typeof req.title === 'string' ? req.title : '', format, content }
}

export interface KbCreateDeps {
  /** folder new files land in */
  dir: () => string
  /** `${sanitized title}${ext}` → first free absolute path in dir */
  uniquePath: (dir: string, fileName: string) => string
  sanitizeBase: (title: string) => string
  writeText: (path: string, text: string) => Promise<void>
  /** markdown → .docx at `out` (the bundled CLI) */
  markdownToDocx: (markdown: string, out: string) => Promise<void>
  recordRecent: (path: string) => void
}

export async function createKnowledgeDocument(
  deps: KbCreateDeps,
  req: KbCreateRequest,
): Promise<{ path: string }> {
  const path = deps.uniquePath(deps.dir(), `${deps.sanitizeBase(req.title)}.${req.format}`)
  if (req.format === 'md') await deps.writeText(path, req.content)
  else await deps.markdownToDocx(req.content, path)
  deps.recordRecent(path)
  return { path }
}

// ---- edit_file / delete_file: the ask panel's write powers over the corpus ----

/** one patch-style edit: the exact text to replace, and its replacement */
export interface KbEditRequest {
  path: string
  oldString: string
  newString: string
  /** replace every occurrence instead of requiring exactly one */
  replaceAll?: boolean
}

/** keep in step with MAX_EDIT_PATCH_CHARS in agent-core's file-ops skill */
export const KB_EDIT_MAX_PATCH_CHARS = 100_000

/** biggest text file the edit tool loads and rewrites whole */
export const KB_EDIT_MAX_FILE_BYTES = 1024 * 1024

/** validate the renderer's payload; throws the plain message the model sees as the tool result */
export function parseKbEditRequest(raw: unknown): KbEditRequest {
  const req = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const path = typeof req.path === 'string' ? req.path : ''
  if (!path) throw new Error('path must be a non-empty string')
  if (!isAbsolute(path)) throw new Error(`path must be absolute: ${path.slice(0, 120)}`)
  if (path.length > KB_PATH_MAX_CHARS) {
    throw new Error(`path is too long (${path.length} > ${KB_PATH_MAX_CHARS})`)
  }
  const oldString = req.old_string
  if (typeof oldString !== 'string' || oldString === '') {
    throw new Error('old_string must be a non-empty string (quote the file exactly)')
  }
  if (oldString.length > KB_EDIT_MAX_PATCH_CHARS) {
    throw new Error(`old_string is too long (${oldString.length} > ${KB_EDIT_MAX_PATCH_CHARS})`)
  }
  const newString = req.new_string
  if (typeof newString !== 'string')
    throw new Error('new_string must be a string (it may be empty)')
  if (newString.length > KB_EDIT_MAX_PATCH_CHARS) {
    throw new Error(`new_string is too long (${newString.length} > ${KB_EDIT_MAX_PATCH_CHARS})`)
  }
  if (oldString === newString) {
    throw new Error('old_string and new_string are identical — an edit must change the text')
  }
  const replaceAll = req.replace_all === true
  return { path, oldString, newString, ...(replaceAll ? { replaceAll: true } : {}) }
}

export interface KbEditDeps {
  /** size is optional only for the host's narrow type: the real wiring passes fs.Stats */
  statFile: (path: string) => { size?: number; isFile(): boolean } | null
  /** the file's current text (utf8) */
  readFile: (path: string) => Promise<string>
  /** write the whole patched text back */
  writeFile: (path: string, text: string) => Promise<void>
}

/** count non-overlapping occurrences of one literal needle */
function countOccurrences(text: string, needle: string): number {
  let count = 0
  let at = text.indexOf(needle)
  while (at !== -1) {
    count++
    at = text.indexOf(needle, at + needle.length)
  }
  return count
}

/**
 * Apply one patch-style edit: the exact old-string must occur (once by
 * default — more is ambiguous unless replace_all; none means the file moved
 * under the model and it must re-read), and the patched text is written back
 * as one atomic whole. The result reports what actually changed, so the
 * model's claim about the edit is checkable.
 */
export async function applyKnowledgeFileEdit(
  deps: KbEditDeps,
  req: KbEditRequest,
): Promise<{ path: string; occurrences: number; bytes: number }> {
  const name = basename(req.path)
  const stat = deps.statFile(req.path)
  if (!stat || !stat.isFile()) {
    throw new Error(`"${name}" is not an editable file — it may be missing; check the path`)
  }
  const size = stat.size ?? 0
  if (size > KB_EDIT_MAX_FILE_BYTES) {
    throw new Error(
      `"${name}" is too large to edit (${Math.round(size / 1024)}KB, cap ${
        KB_EDIT_MAX_FILE_BYTES / 1024
      }KB)`,
    )
  }
  const text = await deps.readFile(req.path)
  if (text.includes('\0')) {
    throw new Error(`"${name}" is not editable text (binary content)`)
  }
  const occurrences = countOccurrences(text, req.oldString)
  if (occurrences === 0) {
    throw new Error(
      `old_string was not found in "${name}" — read the file again (read_knowledge_file) and ` +
        'quote the current text exactly',
    )
  }
  if (occurrences > 1 && req.replaceAll !== true) {
    throw new Error(
      `old_string matches ${occurrences} places in "${name}" — include more surrounding text so ` +
        'it matches exactly one, or pass replace_all: true to change all of them',
    )
  }
  const next =
    req.replaceAll === true
      ? text.split(req.oldString).join(req.newString)
      : text.replace(req.oldString, req.newString)
  // a patch that would leave the file empty (or blank) is a deletion wearing
  // an edit's clothes: an empty new_string over the whole content, or the old
  // string being the entire text. The person approved an EDIT card; a
  // deletion gets the delete_file card with its every-time confirmation
  if (!next.trim()) {
    throw new Error(
      `"${name}" would become empty — that is a deletion, not an edit. Use delete_file ` +
        'instead (its confirmation covers deleting)',
    )
  }
  await deps.writeFile(req.path, next)
  return { path: req.path, occurrences, bytes: Buffer.byteLength(next, 'utf8') }
}

/** validate a delete payload: the path rules above, plus the confirmation fact */
export function parseKbDeleteRequest(raw: unknown): { path: string; confirmed: boolean } {
  const req = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const path = typeof req.path === 'string' ? req.path : ''
  if (!path) throw new Error('path must be a non-empty string')
  if (!isAbsolute(path)) throw new Error(`path must be absolute: ${path.slice(0, 120)}`)
  if (path.length > KB_PATH_MAX_CHARS) {
    throw new Error(`path is too long (${path.length} > ${KB_PATH_MAX_CHARS})`)
  }
  return { path, confirmed: req.confirmed === true }
}

export type { KbWatchOcrStatus } from '../shared/kb-watch-ocr'
export { emptyKbWatchOcrStatus } from '../shared/kb-watch-ocr'
