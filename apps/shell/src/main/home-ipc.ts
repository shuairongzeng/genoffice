import { existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { readFile as readFileText, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { isSafeRevealPath } from './reveal-path-guard'
import { openTrash } from './trash'
import {
  DEFAULT_SAVE_DIR_KEY,
  GITHUB_REPO_URL,
  isUsableSaveDir,
  sharedPathGrants,
  showOpenDialogWithMemory,
  showSaveDialogWithMemory,
} from '@genoffice/electron-utils'
import type { ProjectStore } from '@genoffice/project-store'
import {
  buildConversationExport,
  buildConversationsZip,
  safeExportBase,
  timestampStamp,
} from './kb-export'
import { atomicWriteFile } from './atomic-write'
import { openEditorOf as openEditorGuard } from './open-editor-guard'
import { readAppSettings, writeAppSetting } from './app-settings'
import { TabManager } from './tab-manager'
import { handleDroppedFiles, type DroppedFilesDeps } from './dropped-files'
import type { DocumentTabKind } from '../shared/tabs-api'
import type { EditorCommandId } from '../shared/editor-commands'
import { isValidEditorCommand } from './editor-command-dispatch'
import type { IndexStore } from './file-index/index-store'
import { FileIndexer } from './file-index/indexer'
import { normalizeFileSearchSettings, probeDecision, SearchReranker } from './file-index/rerank'
import {
  capStatPaths,
  matchesExtFamily,
  normalizeRecentQuery,
  pageRecentPaths,
  statPathEntriesAsync,
} from './recent-files'
import { isUserVisibleFile, isMoveSource, type FileTargetSources } from './file-targets'
import { MEDIA_EXTS } from './media-main'
import { renameStaysInApp } from './app-routing'
import { isSameFile, isValidRawRenameName } from './rename-validation'
import {
  createFolder,
  describeRoot,
  listFolder,
  movePathsInto,
  rebasePath,
  renameFolder,
  type FolderErrors,
} from './folder-tree'
import {
  describeExtraRoot,
  withExtraRoot,
  withoutExtraRoot,
  FOLDER_ROOTS_KEY,
} from './folder-roots'
import {
  isDriveRootPath,
  listSystemDirectory,
  listSystemDrives,
  searchSystemDirectory,
} from './system-drives'
import { previewSystemFile } from './system-preview'
import { createDefaultAppService, execFileRunner } from './default-app'
import {
  createKnowledgeDocument,
  isUnderAnyRoot,
  KB_LIST_CAP,
  kbAgentPathAllows,
  kbReadAllows,
  applyKnowledgeFileEdit,
  listIndexedKnowledgeFiles,
  listKnowledgeFiles,
  normalizeKbScope,
  normalizeKbScopeFolders,
  notIndexedPaths,
  parseKbEditRequest,
  parseKbDeleteRequest,
  parseKbOnlyPaths,
  parseKbCreateRequest,
  readKnowledgeFilePage,
  searchKnowledgeBase,
} from './knowledge-base'
import { homeCliContext, runHomeCli, type HomeCliDeps } from './home-cli'
import { createFileViaCli } from './mcp/headless-cli'
import { sanitizeFileBase } from './mcp/tools/document-tools'
import { createCliRunner } from './mcp/cli-runner'
import {
  cloudProjectExternalUrl,
  readCloudProjectsStore,
  syncCloudProjects,
} from './cloud-projects'
import {
  defaultSaveDir,
  projectFileRenamed,
  readRecentFiles,
  readStarredFiles,
  readStarredGroupMap,
  readStarredGroups,
  recordRecentFile,
  removeRecentFiles,
  removeStarredFiles,
  setStarredGroup,
  toggleStarredFile,
  uniquePathIn,
} from './app-registry'
import { showErrorDialog } from './error-dialog'
import type {
  FileSearchPage,
  FileSearchQuery,
  FileSearchRerank,
  FileSearchSettings,
  FolderListing,
  FolderRoot,
  MoveConflictPolicy,
  MoveResult,
  NewFileOpts,
  RecentEntry,
  RecentPage,
  RenameResult,
  SystemDirListing,
  SystemDrivesSnapshot,
  SystemPreviewResult,
  SystemSearchOpts,
  SystemSearchResult,
} from '../shared/home-api'
import { HOME_CHANNELS } from '../shared/home-api'
import { MAX_SYSTEM_SEARCH_QUERY_LEN } from '../shared/system-search-matcher'

/**
 * The Home file domain's IPC: the paged recents/starred lists, the local file
 * search and its knowledge-base (Ask AI) readers, new-file creation, the
 * rename/move/delete family, the folder tree over the save folder, and the
 * outgoing links. Extracted from index.ts's registerHomeIpc — the handlers
 * that stayed there are the ones pinned to index's own state (the account
 * login pair, duplicate/delete, the settings-cache family and the star
 * prompt).
 */

/** the locale keys this module resolves through the host (index's tm) */
export type HomeFileString =
  | 'dlgOpenTitle'
  | 'filterSupported'
  | 'filterWord'
  | 'filterExcel'
  | 'filterPpt'
  | 'filterPdf'
  | 'filterMarkdown'
  | 'filterHtml'
  | 'filterMedia'
  | 'errBadArgs'
  | 'errBadName'
  | 'errBadExtension'
  | 'errMissing'
  | 'errExists'
  | 'errRenameFailed'
  | 'dlgAddFolderRoot'
  | 'dlgAddKbFiles'
  | 'errFolderRootUnusable'
  | 'dlgPickSaveDir'
  | 'errSaveDirUnusable'

export interface HomeFileIpcHost {
  translate: (key: HomeFileString, params?: Record<string, string | number>) => string
  appSettingsPath: () => string
  getShellWindow: () => BrowserWindow | null
  getTabManager: () => TabManager | null
  // the search index singletons stay owned by index.ts
  ensureFileIndexer: () => FileIndexer | null
  indexStore: () => IndexStore | null
  refreshIndexer: () => void
  /** bring specific first-sight files into the index now (star/open paths) */
  indexNow: (paths: readonly string[]) => Promise<void>
  /** optional live snapshot from the KB folder watcher & local OCR pipeline */
  getKbWatchOcrStatus?: () => import('../shared/kb-watch-ocr').KbWatchOcrStatus | null
  readFileSearchSettings: () => FileSearchSettings
  ensureSearchReranker: () => SearchReranker | null
  // routing and new-file creation stay owned by index.ts
  openDocumentPath: (path: string) => boolean
  /** the search deep link's reveal half (issue #56): after openDocumentPath
   * opens/focuses the file, jump to the first text match in it */
  openDocumentAtText: (path: string, text: string) => void
  /** PDF citation deep link (#3228): after openDocumentPath opens/focuses the
   * PDF tab, jump to the requested 1-based page */
  openDocumentAtPage?: (path: string, page: number) => void
  rememberPendingDir: (kind: string, opts?: NewFileOpts) => void
  newDocTab: () => void
  newSheetTab: () => void | Promise<void>
  newSlideTab: () => void
  newMarkdownTab: () => void
  newHtmlTab: () => void
  newWhiteboardTab: () => void
  newBrowserTab: () => void
  newPdfTab: () => void | Promise<void>
  openMediaPlayerTab?: () => void
  openMediaInTab?: (filePath?: string) => void
  // the file-follow plumbing (recents/stars/tabs re-keying) stays in index.ts
  afterFileMoved: (oldPath: string, newPath: string) => void
  afterFolderMoved: (oldDir: string, newDir: string, filesBefore: readonly string[]) => void
  trackedFilesUnder: (dir: string) => string[]
  fileTargetSources: () => FileTargetSources
  statMaybeFile: (path: string) => { isFile: () => boolean } | null
  /**
   * Every file path an app has open right now (strip tabs plus detached
   * editor windows) with its app kind — the edit_file open-document guard's
   * truth. Injected because only index.ts holds the live tab and window
   * lists; an empty answer is honest for a shell with nothing open.
   */
  openDocumentPaths():
    | Promise<readonly { path: string; kind: string }[]>
    | readonly {
        path: string
        kind: string
      }[]
  // the folder-root set is derived from app-settings plus the registry
  extraFolderRoots: () => string[]
  insideAnyRoot: (path: string) => boolean
  isAnyRoot: (path: string) => boolean
  /** the desktop's stored alias paths (desktop-layout.json), for the kb read gate's location whitelist */
  desktopAliases: () => readonly string[]
  /** shared project store for knowledge-base conversation exports */
  getProjectStore?: () => ProjectStore | null
  ensureFolderWatchers: () => void
  droppedFilesDeps: () => DroppedFilesDeps
  /** the bundled genoffice CLI runner (index's lazy singleton) */
  cliRunner: () => ReturnType<typeof createCliRunner>
  fetchGithubStars: () => Promise<number | null>
  openDialogExtensions: readonly string[]
  /**
   * Run one palette editor command (issue #56 P0 #2) in the family's focused
   * view — owned by index.ts, which holds the app-registry dispatch.
   */
  runEditorCommand: (kind: DocumentTabKind, command: EditorCommandId, tabId?: string) => void
}

// GenTeam community page opened from the onboarding's second slide. Stable
// short link served by the genoffice.ai site; it 302s to the tokened invite
// link, which stays out of this repo and rotates server-side.
const GENTEAM_URL = 'https://genoffice.ai/join'

// Genspark credit-usage page opened from the account menu's credits row.
// Kept main-side so the renderer never supplies the URL.
const CREDIT_USAGE_URL = 'https://www.genspark.ai/credit-usage'

/** keys the sidebar filter families stand for, mirroring recent-files.ts */
const SEARCH_EXT_FAMILY: Record<string, readonly string[]> = {
  docx: ['docx', 'doc', 'odt', 'ott'],
  xlsx: ['xlsx', 'xlsm', 'xls', 'csv', 'tsv', 'ods', 'ots'],
  pptx: ['pptx', 'ppt', 'odp', 'otp'],
  md: [
    'md',
    'markdown',
    'txt',
    'json',
    'log',
    'yaml',
    'yml',
    'xml',
    'ini',
    'toml',
    'py',
    'ts',
    'tsx',
    'js',
    'jsx',
    'css',
    'sql',
    'sh',
    'bat',
  ],
  html: ['html', 'htm'],
  media: [
    'png',
    'jpg',
    'jpeg',
    'webp',
    'gif',
    'svg',
    'bmp',
    'ico',
    'avif',
    'mp3',
    'wav',
    'm4a',
    'aac',
    'ogg',
    'flac',
    'opus',
    'mp4',
    'webm',
    'mov',
    'm4v',
    'mkv',
  ],
}

export function stringPaths(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((p): p is string => typeof p === 'string') : []
}

function statEntries(paths: string[]): Promise<RecentEntry[]> {
  return statPathEntriesAsync(paths, new Set(readStarredFiles()))
}

export interface KbWorkbenchHandlers {
  list: () => Promise<unknown>
  search: (raw: unknown) => Promise<unknown>
  read: (raw: unknown, senderId?: number) => Promise<unknown>
  createDocument: (raw: unknown) => Promise<unknown>
  editFile: (raw: unknown) => Promise<unknown>
  deleteFile: (raw: unknown) => Promise<unknown>
  cliContext: (sessionId: unknown) => unknown
  runCli: (raw: unknown) => Promise<unknown>
}

let registeredKbWorkbenchHandlers: KbWorkbenchHandlers | null = null

export function getRegisteredKbWorkbenchHandlers(): KbWorkbenchHandlers | null {
  return registeredKbWorkbenchHandlers
}

/**
 * Shared Knowledge-Base, file-edit/delete, and CLI workbench handlers invoked
 * by both legacy renderer IPC (`kb:*`) and the embedded Pi runtime's workbench
 * tools service.
 */
export function createKbWorkbenchHandlers(host: HomeFileIpcHost): KbWorkbenchHandlers {
  const kbScope = () => normalizeKbScope(readAppSettings(host.appSettingsPath()).kbScope)
  const kbFolders = () =>
    normalizeKbScopeFolders(readAppSettings(host.appSettingsPath()).kbScopeFolders)

  const agentFileScopeAllows = async (path: string): Promise<boolean> => {
    const sources = {
      indexHas: (p: string) => host.indexStore()?.has(p) ?? false,
      starred: readStarredFiles(),
      recents: readRecentFiles(),
      aliases: host.desktopAliases(),
      insideAnyRoot: (p: string) => host.insideAnyRoot(p),
      scope: kbScope(),
      scopeFolders: kbFolders(),
      statFile: host.statMaybeFile,
    }
    return kbAgentPathAllows(path, sources)
  }

  const refuseOutOfScope = (path: string): Error =>
    new Error(
      `"${path.slice(0, 120)}" is outside the desktop's file scope — the AI may change files the ` +
        'person has surfaced (starred or recent, inside a knowledge folder, or indexed). Ask the ' +
        'person to handle this one themselves',
    )

  const openEditorOf = async (path: string): Promise<string | null> =>
    openEditorGuard(path, host.openDocumentPaths ? await host.openDocumentPaths() : [])

  const homeCliDeps: HomeCliDeps = {
    runner: host.cliRunner,
    workRoot: () => join(app.getPath('userData'), 'ask-ai-work'),
    outDir: defaultSaveDir,
    sourcePaths: readStarredFiles,
    recordRecent: recordRecentFile,
  }

  return {
    list: async (): Promise<unknown> => {
      const starred = readStarredFiles()
      const store = host.indexStore()
      const scope = kbScope()
      if (scope === 'starred' || !store) {
        const roots = scope === 'folders' ? kbFolders() : undefined
        return listKnowledgeFiles(roots ? starred.filter((p) => isUnderAnyRoot(p, roots)) : starred)
      }
      const recent = await store
        .recentFiles(KB_LIST_CAP)
        .catch(() => [] as Awaited<ReturnType<IndexStore['recentFiles']>>)
      return listIndexedKnowledgeFiles(
        starred,
        recent,
        KB_LIST_CAP,
        scope === 'folders' ? kbFolders() : undefined,
      )
    },

    search: async (raw: unknown): Promise<unknown> => {
      const query = (raw && typeof raw === 'object' ? raw : {}) as {
        q?: unknown
        limit?: unknown
        onlyPaths?: unknown
      }
      const q = typeof query.q === 'string' ? query.q : ''
      const limitRaw = Number(query.limit)
      const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.floor(limitRaw)) : 8
      const onlyPaths = parseKbOnlyPaths(query.onlyPaths)
      const store = host.indexStore()
      if (!q.trim() || !store) {
        return onlyPaths ? { hits: [], notIndexed: await notIndexedPaths(store, onlyPaths) } : []
      }
      host.ensureFileIndexer()?.refreshIfStale(60_000)
      await host.ensureFileIndexer()?.settle(2_000)
      const starred = readStarredFiles()
      const scope = onlyPaths
        ? { paths: onlyPaths }
        : kbScope() === 'starred'
          ? { paths: starred }
          : kbScope() === 'folders'
            ? { roots: kbFolders() }
            : null
      const searchSettings = host.readFileSearchSettings()
      const reranker = searchSettings.rerank ? host.ensureSearchReranker() : null
      const hits = await searchKnowledgeBase(
        async (qq, pool) =>
          store
            .search(qq, { limit: pool })
            .then((r) =>
              r.hits.map((h) => ({
                path: h.path,
                name: h.name,
                ext: h.ext,
                snippetText: (h.snippet ?? []).map((part) => part.text).join(''),
                matchText: (h.snippet ?? []).find((part) => part.hit)?.text,
              })),
            )
            .catch(() => []),
        q,
        scope,
        Math.min(limit, 20),
        reranker ? (qq, paths) => reranker.rerank(qq, paths, searchSettings) : undefined,
      )
      return onlyPaths ? { hits, notIndexed: await notIndexedPaths(store, onlyPaths) } : hits
    },

    read: async (raw: unknown, senderId?: number): Promise<unknown> => {
      const req = (raw && typeof raw === 'object' ? raw : {}) as {
        path?: unknown
        offset?: unknown
        onlyPaths?: unknown
      }
      const path = typeof req.path === 'string' ? req.path : ''
      const granted = typeof senderId === 'number' && sharedPathGrants().has(senderId, path)
      // Reject ungranted UNC/device paths before any filesystem or index lookup can stall on SMB.
      if (!path || (!isSafeRevealPath(path) && !granted)) {
        throw new Error('path is not in the knowledge base')
      }
      const offsetRaw = Number(req.offset)
      const offset = Number.isFinite(offsetRaw) ? Math.floor(offsetRaw) : 0
      const onlyPaths = parseKbOnlyPaths(req.onlyPaths)
      const starred = readStarredFiles().includes(path)
      const scope = kbScope()
      const inCorpus =
        scope === 'starred'
          ? starred
          : scope === 'folders'
            ? isUnderAnyRoot(path, kbFolders()) &&
              (starred ||
                ((await host
                  .indexStore()
                  ?.has(path)
                  .catch(() => false)) ??
                  false))
            : starred ||
              ((await host
                .indexStore()
                ?.has(path)
                .catch(() => false)) ??
                false)
      const locationAllowed =
        onlyPaths !== null && !inCorpus
          ? granted ||
            host.insideAnyRoot(path) ||
            host.desktopAliases().includes(path) ||
            readRecentFiles().includes(path) ||
            starred
          : false
      const readable = kbReadAllows(path, {
        inCorpus,
        scopePaths: onlyPaths,
        locationAllowed,
        statFile: host.statMaybeFile,
      })
      if (!path || !readable) {
        throw new Error('path is not in the knowledge base')
      }
      return readKnowledgeFilePage(path, offset)
    },

    createDocument: async (raw: unknown): Promise<unknown> => {
      const req = parseKbCreateRequest(raw)
      return createKnowledgeDocument(
        {
          dir: defaultSaveDir,
          uniquePath: uniquePathIn,
          sanitizeBase: sanitizeFileBase,
          writeText: (path, text) => atomicWriteFile(path, Buffer.from(text, 'utf8')),
          markdownToDocx: async (markdown, out) => {
            await createFileViaCli(host.cliRunner(), {
              type: 'docx',
              input: { name: 'content.md', content: markdown },
              out,
            })
          },
          recordRecent: recordRecentFile,
        },
        req,
      )
    },

    editFile: async (raw: unknown): Promise<unknown> => {
      const req = parseKbEditRequest(raw)
      const openIn = await openEditorOf(req.path)
      if (openIn !== null) {
        throw new Error(
          `"${basename(req.path)}" is open in the ${openIn} app right now — editing the file ` +
            'behind the app would fork it from what the person is looking at. Use `document_agent` ' +
            'instead (switch to that tab first with `shell:switch_tab` if it is not active).',
        )
      }
      if (!host.statMaybeFile(req.path)?.isFile()) {
        throw new Error(
          `"${basename(req.path)}" is not an editable file — it may be missing; check the path`,
        )
      }
      if (!(await agentFileScopeAllows(req.path))) throw refuseOutOfScope(req.path)
      const realBefore = await realpath(req.path).catch(() => null)
      const text = await readFileText(req.path, 'utf8')
      const realAfter = await realpath(req.path).catch(() => null)
      if (realBefore === null || realAfter === null || realBefore !== realAfter) {
        throw new Error(
          `"${basename(req.path)}" moved while the edit was being prepared (its real path ` +
            'changed) — read it again and retry',
        )
      }
      return applyKnowledgeFileEdit(
        {
          statFile: host.statMaybeFile,
          readFile: async () => text,
          writeFile: (path, next) => atomicWriteFile(path, Buffer.from(next, 'utf8')),
        },
        req,
      )
    },

    deleteFile: async (raw: unknown): Promise<unknown> => {
      const req = parseKbDeleteRequest(raw)
      if (!req.confirmed) {
        throw new Error(
          "delete refused: this call did not come through the panel's confirmation card",
        )
      }
      const openIn = await openEditorOf(req.path)
      if (openIn !== null) {
        throw new Error(
          `"${basename(req.path)}" is open in the ${openIn} app right now — deleting the file ` +
            'under the app would throw away the document the person is looking at. Ask the person ' +
            'to close it first (to edit its content instead, use `document_agent`).',
        )
      }
      if (!host.statMaybeFile(req.path)?.isFile()) {
        throw new Error(
          `"${basename(req.path)}" is not a file (or is already gone) — nothing was deleted`,
        )
      }
      if (!(await agentFileScopeAllows(req.path))) throw refuseOutOfScope(req.path)
      await shell.trashItem(req.path)
      return { path: req.path }
    },

    cliContext: (sessionId: unknown): unknown =>
      homeCliContext(homeCliDeps, typeof sessionId === 'string' ? sessionId : ''),

    runCli: async (raw: unknown): Promise<unknown> => {
      const req = (raw && typeof raw === 'object' ? raw : {}) as {
        sessionId?: unknown
        args?: unknown
        files?: unknown
        sources?: unknown
      }
      return runHomeCli(homeCliDeps, typeof req.sessionId === 'string' ? req.sessionId : '', {
        args: Array.isArray(req.args) ? (req.args as string[]) : [],
        files: Array.isArray(req.files) ? (req.files as { name: string; content: string }[]) : [],
        sources: Array.isArray(req.sources) ? (req.sources as string[]) : [],
      })
    },
  }
}

export function registerHomeFileIpc(host: HomeFileIpcHost): void {
  const kbHandlers = createKbWorkbenchHandlers(host)
  registeredKbWorkbenchHandlers = kbHandlers
  ipcMain.handle(HOME_CHANNELS.recents, (_event, query: unknown): Promise<RecentPage> =>
    pageRecentPaths(readRecentFiles(), query, new Set(readStarredFiles())),
  )

  ipcMain.handle(
    HOME_CHANNELS.searchFiles,
    async (_event, raw: unknown): Promise<FileSearchPage> => {
      const query = (raw && typeof raw === 'object' ? raw : {}) as Partial<FileSearchQuery>
      const indexer = host.ensureFileIndexer()
      const store = host.indexStore()
      if (!indexer || !store) {
        return { hits: [], total: 0, index: { indexed: 0, pending: 0, scanning: false } }
      }
      // an open search box is the moment a stale index shows; rescan at most once a minute
      indexer.refreshIfStale(60_000)
      // the query rides out an in-flight incremental scan (a save the watcher
      // just reported) so a just-saved file is findable on the first try; the
      // cap must outlive the watcher's rescan debounce (1.5s) or the wait
      // resolves before the scan even starts
      await indexer.settle(2_000)
      const q = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : ''
      const filter = typeof query.ext === 'string' ? query.ext : ''
      const exts = filter && filter !== 'all' ? (SEARCH_EXT_FAMILY[filter] ?? [filter]) : undefined
      const offset = Number.isFinite(query.offset) ? Math.max(0, Math.floor(query.offset!)) : 0
      const limit = Number.isFinite(query.limit) ? Math.max(0, Math.floor(query.limit!)) : 50
      const starred = new Set(readStarredFiles())
      // the search runs in the store worker; a failure answers the page the
      // caller can already render (an unanswerable store, an empty result)
      const result = q
        ? await store.search(q, { exts, offset, limit }).catch(() => ({
            hits: [],
            total: 0,
          }))
        : { hits: [], total: 0 }
      return {
        hits: result.hits.map((h) => ({ ...h, starred: starred.has(h.path) })),
        total: result.total,
        index: await indexer.progress(),
      }
    },
  )

  // Knowledge-base channel: the AI-side read access to the user's local corpus
  // (docs wires these into its panel; see knowledge-base.ts). The corpus is the
  // app-settings `kbScope`: 'indexed' (default) is every file the local index
  // covers, 'starred' the original hand-picked set, 'folders' the files under
  // the roots in `kbScopeFolders`. Path arguments are validated against the
  // scope — a corpus file is the only thing a knowledge tool may read. A
  // request carrying `onlyPaths` (the round scope: an explicit desktop
  // selection) outranks the settings for that call — the scopes resolve in
  // priority order onlyPaths > starred > folders > indexed: search intersects
  // with the selection and reports the paths the index missed as
  // `notIndexed`; read narrows the same way — a corpus file outside the
  // selection is refused, and a selected one the index missed still reads
  // when it sits at a location a desktop selection can genuinely hold
  // (inside a folder root, on the stored alias list, or among the
  // recents/stars). The answer keeps the bare-array shape for unscoped calls
  // so a renderer that predates onlyPaths (docs' panel) reads it unchanged.
  ipcMain.handle('kb:list', () => kbHandlers.list())

  ipcMain.handle('kb:search', (_event, raw: unknown) => kbHandlers.search(raw))

  /** the sources report's entry cap: the center lists the index's own truth, bounded like the kb list */
  const KB_SOURCES_CAP = 5000

  // ── the Knowledge Base center: the management surface for the
  // corpus the AI answers from. Three verbs the Home view drives: the
  // sources report (every folder root plus every indexed file outside the
  // roots, each with its readiness), the recall test (a full-index search
  // with the matched excerpt, so the person can verify retrieval quality
  // before trusting the corpus — no scope narrowing: the center tests the
  // whole KB, whatever the panel's current scope), and the reindex (a
  // genuine rebuild of a source, not a no-op rescan). All three validate
  // their payloads whole like every kb channel.
  ipcMain.handle('kb:sources', async (): Promise<unknown> => {
    const store = host.indexStore()
    const indexer = host.ensureFileIndexer()
    const progress = indexer ? await indexer.progress().catch(() => null) : null
    const roots = [
      describeRoot(defaultSaveDir()),
      ...host.extraFolderRoots().map(describeExtraRoot),
    ]
    // every indexed entry, one bounded query: the center's file list is the
    // index's own truth (recents and stars only matter as the extra-path
    // sources that put a file here)
    const entries = store
      ? await store
          .recentFiles(KB_SOURCES_CAP)
          .catch(() => [] as Awaited<ReturnType<IndexStore['recentFiles']>>)
      : []
    const truncated = entries.length >= KB_SOURCES_CAP
    const underRoot = (path: string, root: string): boolean =>
      path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)
    const sources: Array<{
      kind: 'folder' | 'file'
      path: string
      name: string
      indexed: number
      errors: number
      status: 'ready' | 'indexing' | 'error' | 'empty'
    }> = []
    const rootPaths = roots.map((root) => root.path)
    for (const root of roots) {
      let indexed = 0
      let errors = 0
      for (const entry of entries) {
        if (!underRoot(entry.path, root.path)) continue
        if (entry.status === 'error' || entry.status === 'name-only') errors += 1
        else indexed += 1
      }
      // a scan in flight is global, so a root with nothing yet shows the
      // honest "indexing" while one the walk already reached shows what it
      // holds; the pipeline's own counters ride the answer's top level
      const status =
        indexed + errors === 0 && (progress?.scanning ?? false)
          ? 'indexing'
          : errors > 0 && indexed === 0
            ? 'error'
            : indexed + errors === 0
              ? 'empty'
              : errors > 0
                ? 'error'
                : 'ready'
      sources.push({
        kind: 'folder',
        path: root.path,
        name: root.name,
        indexed,
        errors,
        status,
      })
    }
    for (const entry of entries) {
      if (rootPaths.some((root) => underRoot(entry.path, root))) continue
      sources.push({
        kind: 'file',
        path: entry.path,
        name: entry.path.split(/[\\/]/).pop() ?? entry.path,
        indexed: entry.status === 'error' || entry.status === 'name-only' ? 0 : 1,
        errors: entry.status === 'error' || entry.status === 'name-only' ? 1 : 0,
        status: entry.status === 'error' || entry.status === 'name-only' ? 'error' : 'ready',
      })
    }
    return {
      scanning: progress?.scanning ?? false,
      pending: progress?.pending ?? 0,
      sources,
      truncated,
      watchOcr: host.getKbWatchOcrStatus?.() ?? undefined,
    }
  })

  ipcMain.handle('kb:recall', async (_event, raw: unknown): Promise<unknown> => {
    const req = (raw ?? {}) as { q?: unknown; limit?: unknown }
    const q = typeof req.q === 'string' ? req.q : ''
    const limitRaw = Number(req.limit)
    const limit = Number.isFinite(limitRaw) ? Math.min(10, Math.max(1, Math.floor(limitRaw))) : 5
    const store = host.indexStore()
    if (!q.trim() || !store) return []
    // like kb:search: let an in-flight scan settle so a just-added source's
    // files answer the test
    host.ensureFileIndexer()?.refreshIfStale(60_000)
    await host.ensureFileIndexer()?.settle(2_000)
    return searchKnowledgeBase(
      async (qq, pool) =>
        store
          .search(qq, { limit: pool })
          .then((r) =>
            r.hits.map((h) => ({
              path: h.path,
              name: h.name,
              ext: h.ext,
              snippetText: (h.snippet ?? []).map((part) => part.text).join(''),
            })),
          )
          .catch(() => []),
      q,
      // scope null: the recall test reads the whole KB — the person is
      // verifying the corpus itself, not the panel's current narrowing
      null,
      limit,
    )
  })

  ipcMain.handle('kb:reindex', async (_event, raw: unknown): Promise<unknown> => {
    const req = (raw ?? {}) as { path?: unknown }
    const store = host.indexStore()
    const path = typeof req.path === 'string' && req.path.trim() ? req.path : null
    const drop = async (paths: readonly string[]): Promise<number> => {
      if (paths.length === 0 || !store) return 0
      await store.remove(paths).catch(() => undefined)
      return paths.length
    }
    if (path === null) {
      // the global rebuild: every errored entry is dropped (the scan's diff
      // only re-extracts changed files, so an errored one would otherwise
      // stay errored forever), then a full re-walk re-extracts them
      const entries = store
        ? await store
            .recentFiles(KB_SOURCES_CAP)
            .catch(() => [] as Awaited<ReturnType<IndexStore['recentFiles']>>)
        : []
      const errored = entries
        .filter((entry) => entry.status === 'error' || entry.status === 'name-only')
        .map((entry) => entry.path)
      const removed = await drop(errored)
      host.refreshIndexer()
      return { removed }
    }
    if (!isAbsolute(path)) {
      throw new Error('`path` must be absolute when present')
    }
    // a folder source: drop every entry under it, then the re-walk rebuilds
    // them from disk (a genuine rebuild of that source)
    const entries = store
      ? await store
          .recentFiles(KB_SOURCES_CAP)
          .catch(() => [] as Awaited<ReturnType<IndexStore['recentFiles']>>)
      : []
    if (entries.some((entry) => entry.path === path)) {
      // a file source: drop it and bring it straight back through the
      // first-sight path (indexNow re-extracts what the store no longer holds)
      const removed = await drop([path])
      await host.indexNow([path])
      host.refreshIndexer()
      return { removed }
    }
    const underPrefix = entries
      .filter((entry) => entry.path.startsWith(`${path}/`) || entry.path.startsWith(`${path}\\`))
      .map((entry) => entry.path)
    const removed = await drop(underPrefix)
    host.refreshIndexer()
    return { removed }
  })

  ipcMain.handle('kb:pick-source-files', async (event): Promise<unknown> => {
    // the add-files verb: the picker the folder-root add uses, multi-file.
    // Starring is the honest onboarding — a starred file is a corpus source
    // the index picks up at once (indexNow), not a copy anywhere
    const result = await showOpenDialogWithMemory(dialog, host.getShellWindow(), {
      title: host.translate('dlgAddKbFiles'),
      properties: ['openFile', 'multiSelections'],
    })
    const picked = result.canceled ? [] : result.filePaths
    if (picked.length > 0 && typeof event.sender?.id === 'number') {
      sharedPathGrants().grant(event.sender.id, picked)
    }
    for (const path of picked) toggleStarredFile(path)
    if (picked.length > 0) {
      await host.indexNow(picked)
      host.refreshIndexer()
    }
    return picked
  })

  ipcMain.handle('kb:read', (event, raw: unknown) => kbHandlers.read(raw, event.sender?.id))

  ipcMain.handle(HOME_CHANNELS.kbExportChat, async (event, raw: unknown) => {
    const win = host.getShellWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) {
      return { ok: false, error: 'unauthorized' }
    }
    const req = (raw && typeof raw === 'object' ? raw : {}) as {
      projectId?: unknown
      chatId?: unknown
      title?: unknown
    }
    const projectId = typeof req.projectId === 'string' ? req.projectId.trim() : ''
    const chatId = typeof req.chatId === 'string' ? req.chatId.trim() : ''
    if (
      !projectId ||
      !chatId ||
      projectId.length > 200 ||
      chatId.length > 200 ||
      /[\\/\0]/.test(projectId) ||
      /[\\/\0]/.test(chatId)
    ) {
      return { ok: false, error: 'invalid-args' }
    }
    const store = host.getProjectStore?.()
    if (!store) return { ok: false, error: 'store-unavailable' }
    const messages = store.loadChat(projectId, chatId, 10_000)
    const metas = store.listChats(projectId)
    const meta = metas.find((m) => m.chatId === chatId)
    const title =
      (typeof req.title === 'string' && req.title.trim()) || meta?.title || chatId
    const exportedAt = new Date().toISOString()
    const payload = buildConversationExport({
      projectId,
      chatId,
      title,
      updatedAt: meta?.updatedAt ?? exportedAt,
      messages,
      exportedAt,
    })
    const defaultName = `${safeExportBase(title, chatId)}-${timestampStamp(exportedAt)}.json`
    const saved = await showSaveDialogWithMemory(dialog, win, {
      defaultPath: join(defaultSaveDir(), defaultName),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (saved.canceled || !saved.filePath) return { ok: false, canceled: true }
    try {
      await atomicWriteFile(saved.filePath, Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8'))
      sharedPathGrants().grant(win.webContents.id, [saved.filePath])
      return { ok: true, path: saved.filePath }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle(HOME_CHANNELS.kbExportAllChats, async (event, raw: unknown) => {
    const win = host.getShellWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) {
      return { ok: false, error: 'unauthorized' }
    }
    const req = (raw && typeof raw === 'object' ? raw : {}) as { projectId?: unknown }
    const projectId = typeof req.projectId === 'string' ? req.projectId.trim() : ''
    if (!projectId || projectId.length > 200 || /[\\/\0]/.test(projectId)) {
      return { ok: false, error: 'invalid-args' }
    }
    const store = host.getProjectStore?.()
    if (!store) return { ok: false, error: 'store-unavailable' }
    const exportedAt = new Date().toISOString()
    const metas = store.listChats(projectId)
    const conversations = metas.map((meta) => ({
      chatId: meta.chatId,
      title: meta.title || meta.firstQuestion || meta.chatId,
      updatedAt: meta.updatedAt ?? exportedAt,
      messages: store.loadChat(projectId, meta.chatId, 10_000),
    }))
    const defaultName = `genoffice-kb-conversations-${timestampStamp(exportedAt)}.zip`
    const saved = await showSaveDialogWithMemory(dialog, win, {
      defaultPath: join(defaultSaveDir(), defaultName),
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    })
    if (saved.canceled || !saved.filePath) return { ok: false, canceled: true }
    try {
      const zipBuf = await buildConversationsZip({ projectId, conversations, exportedAt })
      await atomicWriteFile(saved.filePath, zipBuf)
      sharedPathGrants().grant(win.webContents.id, [saved.filePath])
      return { ok: true, path: saved.filePath, count: conversations.length }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('kb:create-document', (_event, raw: unknown) => kbHandlers.createDocument(raw))

  ipcMain.handle('kb:edit-file', (_event, raw: unknown) => kbHandlers.editFile(raw))

  ipcMain.handle('kb:delete-file', (_event, raw: unknown) => kbHandlers.deleteFile(raw))

  ipcMain.handle('kb:cli-context', (_event, sessionId: unknown) => kbHandlers.cliContext(sessionId))

  ipcMain.handle('kb:run-cli', (_event, raw: unknown) => kbHandlers.runCli(raw))

  ipcMain.handle(
    HOME_CHANNELS.rerankSearch,
    async (_event, raw: unknown): Promise<FileSearchRerank | null> => {
      const settings = host.readFileSearchSettings()
      if (!settings.rerank) return null
      const query = (raw && typeof raw === 'object' ? raw : {}) as { q?: unknown; paths?: unknown }
      const q = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : ''
      const paths = Array.isArray(query.paths)
        ? query.paths.filter((p): p is string => typeof p === 'string').slice(0, 20)
        : []
      if (!q || paths.length < 2 || !host.ensureFileIndexer() || !host.indexStore()) return null
      const reranker = host.ensureSearchReranker()
      if (!reranker) return null
      return reranker.rerank(q, paths, settings)
    },
  )

  ipcMain.handle(HOME_CHANNELS.getFileSearchSettings, (): FileSearchSettings =>
    host.readFileSearchSettings(),
  )

  ipcMain.handle(
    HOME_CHANNELS.setFileSearchSettings,
    (_event, patch: unknown): FileSearchSettings => {
      const current = host.readFileSearchSettings()
      const p = (patch && typeof patch === 'object' ? patch : {}) as Partial<FileSearchSettings>
      const next = normalizeFileSearchSettings({
        ...current,
        ...p,
        keys: { ...current.keys, ...(p.keys ?? {}) },
      })
      writeAppSetting(host.appSettingsPath(), 'fileSearch', next)
      return next
    },
  )

  ipcMain.handle(HOME_CHANNELS.testFileSearchRerank, (_event, input: unknown) =>
    probeDecision(normalizeFileSearchSettings(input)),
  )

  // Starred files sort by mtime, which requires stat-ing them all first; they are hand-picked and few, so this is fine
  ipcMain.handle(HOME_CHANNELS.starred, async (_event, query: unknown): Promise<RecentPage> => {
    const { offset, limit, ext } = normalizeRecentQuery(query)
    // the Starred view's group pills scope the whole query (totals included)
    const raw = (query && typeof query === 'object' ? query : {}) as { group?: unknown }
    const group = typeof raw.group === 'string' && raw.group ? raw.group : undefined
    const groupOf = readStarredGroupMap()
    const paths = readStarredFiles()
    const scoped = group ? paths.filter((p) => groupOf.get(p) === group) : paths
    const all = (await statEntries(scoped))
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map((entry) => {
        const g = groupOf.get(entry.path)
        return g ? { ...entry, group: g } : entry
      })
    const filtered = ext ? all.filter((entry) => matchesExtFamily(entry.ext, ext)) : all
    return {
      entries: limit === 0 ? [] : filtered.slice(offset, offset + limit),
      total: filtered.length,
      totalAll: all.length,
    }
  })

  ipcMain.handle(HOME_CHANNELS.starredGroups, (): string[] => readStarredGroups())

  ipcMain.handle(HOME_CHANNELS.setStarredGroup, (_event, paths: unknown, group: unknown) => {
    setStarredGroup(stringPaths(paths), typeof group === 'string' && group ? group : null)
  })

  ipcMain.handle(HOME_CHANNELS.statPaths, (_event, paths: unknown): Promise<RecentEntry[]> =>
    statEntries(capStatPaths(stringPaths(paths))),
  )

  ipcMain.handle(HOME_CHANNELS.toggleStar, (_event, path: unknown) => {
    if (typeof path !== 'string') return
    toggleStarredFile(path)
    // a just-starred file joins the corpus immediately — extraPaths only
    // catches it at the next scan, and a star is exactly the moment the user
    // expects Ask to see the file
    void host.indexNow([path])
  })

  ipcMain.handle(
    HOME_CHANNELS.openPath,
    (event, path: unknown, textOrOpts?: unknown, extraOpts?: unknown) => {
      if (typeof path !== 'string' || !path || path.length > 4096 || path.includes('\0')) return
      // Reject ungranted UNC/device paths so compromised renderers cannot probe SMB shares.
      const granted =
        typeof event.sender?.id === 'number' && sharedPathGrants().has(event.sender.id, path)
      if (!isSafeRevealPath(path) && !granted) return
      const payload =
        textOrOpts && typeof textOrOpts === 'object'
          ? (textOrOpts as { text?: unknown; page?: unknown })
          : undefined
      const text = typeof textOrOpts === 'string' ? textOrOpts : payload?.text
      const rawPage =
        payload && 'page' in payload
          ? payload.page
          : extraOpts && typeof extraOpts === 'object'
            ? (extraOpts as { page?: unknown }).page
            : undefined
      const requestedPage =
        typeof rawPage === 'number' && Number.isSafeInteger(rawPage) && rawPage >= 1
          ? rawPage
          : undefined
      host.openDocumentPath(path)
      if (requestedPage !== undefined && /\.pdf$/i.test(path)) {
        host.openDocumentAtPage?.(path, requestedPage)
      } else if (typeof text === 'string' && text.trim() && text.length <= 500) {
        // a search hit carries an address, not just a path (issue #56): after the
        // open lands, reveal the matched sentence — best-effort, fire-and-forget;
        // an app with no text reveal opens at the top exactly as before
        host.openDocumentAtText(path, text)
      }
      // the opened file enters the index now (a first sight outside the roots
      // would wait for the next scan); edits the app makes land through the
      // watcher like any other change
      void host.indexNow([path])
    },
  )

  ipcMain.handle(HOME_CHANNELS.browse, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? host.getShellWindow()
    if (!win) return
    const result = await showOpenDialogWithMemory(dialog, win, {
      title: host.translate('dlgOpenTitle'),
      filters: [
        { name: host.translate('filterSupported'), extensions: [...host.openDialogExtensions] },
        { name: host.translate('filterWord'), extensions: ['docx', 'doc', 'odt', 'ott'] },
        {
          name: host.translate('filterExcel'),
          extensions: ['xlsx', 'xlsm', 'xls', 'csv', 'tsv', 'ods', 'ots'],
        },
        { name: host.translate('filterPpt'), extensions: ['pptx', 'ppt', 'odp', 'otp'] },
        { name: host.translate('filterPdf'), extensions: ['pdf'] },
        {
          name: host.translate('filterMarkdown'),
          extensions: [
            'md',
            'markdown',
            'txt',
            'json',
            'log',
            'yaml',
            'yml',
            'xml',
            'ini',
            'toml',
            'py',
            'ts',
            'tsx',
            'js',
            'jsx',
            'css',
            'sql',
            'sh',
            'bat',
          ],
        },
        { name: host.translate('filterHtml'), extensions: ['html', 'htm'] },
        { name: host.translate('filterMedia'), extensions: [...MEDIA_EXTS] },
      ],
      properties: ['openFile', 'multiSelections'],
    })
    if (!result.canceled) {
      sharedPathGrants().grant(win.webContents.id, result.filePaths)
      for (const path of result.filePaths) host.openDocumentPath(path)
    }
  })

  ipcMain.handle(HOME_CHANNELS.newDoc, (_event, opts?: NewFileOpts) => {
    host.rememberPendingDir('doc', opts)
    host.newDocTab()
  })

  ipcMain.handle(HOME_CHANNELS.newSheet, (_event, opts?: NewFileOpts) => {
    host.rememberPendingDir('sheet', opts)
    void host.newSheetTab()
  })

  ipcMain.handle(HOME_CHANNELS.newSlide, (_event, opts?: NewFileOpts) => {
    host.rememberPendingDir('slide', opts)
    host.newSlideTab()
  })

  ipcMain.handle(HOME_CHANNELS.newMarkdown, (_event, opts?: NewFileOpts) => {
    host.rememberPendingDir('markdown', opts)
    host.newMarkdownTab()
  })

  ipcMain.handle(HOME_CHANNELS.newHtml, (_event, opts?: NewFileOpts) => {
    host.rememberPendingDir('html', opts)
    host.newHtmlTab()
  })

  ipcMain.handle(HOME_CHANNELS.newWhiteboard, (_event, opts?: NewFileOpts) => {
    host.rememberPendingDir('whiteboard', opts)
    host.newWhiteboardTab()
  })

  ipcMain.handle(HOME_CHANNELS.newBrowser, () => {
    host.newBrowserTab()
  })

  ipcMain.handle(HOME_CHANNELS.openMediaPlayer, () => {
    host.openMediaPlayerTab?.()
  })

  ipcMain.handle(HOME_CHANNELS.desktopMediaOpenInTab, (_event, rawPath: unknown) => {
    const filePath = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : undefined
    host.openMediaInTab?.(filePath)
  })

  ipcMain.handle(HOME_CHANNELS.newPdf, (_event, opts?: NewFileOpts) => {
    host.rememberPendingDir('pdf', opts)
    void host.newPdfTab()
  })

  ipcMain.handle(HOME_CHANNELS.removeRecent, (_event, paths: unknown) => {
    const list = stringPaths(paths)
    removeRecentFiles(list)
    // an unavailable entry's star must go with it, or the Starred view keeps
    // a dead dimmed row the recents list no longer shows
    removeStarredFiles(list.filter((p) => !existsSync(p)))
  })

  // Bulk unstar from the Starred view: every row there is a favorite, so the
  // selection action is "unstar", not "remove from recents" — removeRecent
  // keeps existing files' stars on purpose, which made the Starred view's
  // bulk removal a no-op for anything still on disk
  ipcMain.handle(HOME_CHANNELS.unstarPaths, (_event, paths: unknown) => {
    removeStarredFiles(stringPaths(paths))
  })

  ipcMain.handle(HOME_CHANNELS.revealPath, (event, path: unknown) => {
    const win = host.getShellWindow()
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return
    if (isSafeRevealPath(path) && existsSync(path)) shell.showItemInFolder(path)
  })

  ipcMain.handle(
    HOME_CHANNELS.renameFile,
    (_event, path: unknown, newName: unknown): RenameResult => {
      if (typeof path !== 'string' || typeof newName !== 'string')
        return { ok: false, error: host.translate('errBadArgs') }
      // Validate the raw name before trimming: trimming first would
      // silently turn "report " into "report" and make the
      // trailing-space gate in isValidRenameName unreachable. Reject
      // with the localized gate instead of renaming to a different
      // name than requested.
      if (!isValidRawRenameName(newName)) return { ok: false, error: host.translate('errBadName') }
      if (!renameStaysInApp(path, newName.trim()))
        return { ok: false, error: host.translate('errBadExtension') }
      if (!isUserVisibleFile(path, host.fileTargetSources()))
        return { ok: false, error: host.translate('errBadArgs') }
      const name = newName.trim()
      if (!existsSync(path)) return { ok: false, error: host.translate('errMissing') }
      const target = join(dirname(path), name)
      if (target === path) return { ok: true, path }
      // A case-only rename (Report.pdf -> report.pdf) hits the source itself on
      // case-insensitive filesystems; only a genuinely different file blocks.
      if (existsSync(target) && !isSameFile(path, target)) {
        return { ok: false, error: host.translate('errExists') }
      }
      try {
        renameSync(path, target)
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : host.translate('errRenameFailed'),
        }
      }
      host.afterFileMoved(path, target)
      return { ok: true, path: target }
    },
  )

  ipcMain.handle(HOME_CHANNELS.openTrash, async () => {
    await openTrash()
  })

  ipcMain.handle(HOME_CHANNELS.openHelp, (_event, topic: unknown) => {
    // a topic id from the help registry's grammar; the renderer validates it
    // against the real topic list and falls back to the default topic
    const safeTopic =
      typeof topic === 'string' && /^[a-z0-9-]{1,64}$/.test(topic) ? topic : undefined
    host.getTabManager()?.openHelpTab(safeTopic)
  })

  ipcMain.handle(
    HOME_CHANNELS.runCommand,
    (_event, kind: unknown, command: unknown, tabId: unknown) => {
      if (!isValidEditorCommand(kind, command, tabId)) return
      // the guard above proved the strings; the pair's per-kind validity is
      // the dispatch table's own contract (listed ⇒ runnable)
      host.runEditorCommand(
        kind as DocumentTabKind,
        command as EditorCommandId,
        typeof tabId === 'string' ? tabId : undefined,
      )
    },
  )

  // ── the folder tree over the default save folder ──

  const folderErrors = (): FolderErrors => ({
    badArgs: host.translate('errBadArgs'),
    badName: host.translate('errBadName'),
    missing: host.translate('errMissing'),
    exists: host.translate('errExists'),
    failed: host.translate('errRenameFailed'),
  })
  const insideRoot = (path: unknown): path is string =>
    typeof path === 'string' && host.insideAnyRoot(path)
  const isRoot = (path: string) => host.isAnyRoot(path)

  ipcMain.handle(HOME_CHANNELS.folderRoots, (): FolderRoot[] => {
    // describeRoot creates a missing save folder, so its watcher has something to attach to
    const roots = [
      describeRoot(defaultSaveDir()),
      ...host.extraFolderRoots().map(describeExtraRoot),
    ]
    host.ensureFolderWatchers()
    return roots
  })

  // an added folder joins the tree where it is: nothing on disk is created, copied or moved
  const addFolderRoot = (path: string): FolderRoot | null => {
    const extras = withExtraRoot(host.extraFolderRoots(), defaultSaveDir(), path)
    if (!extras) return null
    writeAppSetting(host.appSettingsPath(), FOLDER_ROOTS_KEY, extras)
    host.ensureFolderWatchers()
    host.refreshIndexer()
    return describeExtraRoot(path)
  }

  ipcMain.handle(HOME_CHANNELS.addFolderRoot, async (): Promise<FolderRoot | null> => {
    const result = await showOpenDialogWithMemory(dialog, host.getShellWindow(), {
      title: host.translate('dlgAddFolderRoot'),
      properties: ['openDirectory'],
    })
    const picked = result.filePaths[0]
    if (result.canceled || !picked) return null
    if (!describeExtraRoot(picked).readable) {
      showErrorDialog(host.getShellWindow(), host.translate('errFolderRootUnusable'), picked)
      return null
    }
    return addFolderRoot(picked)
  })

  ipcMain.handle(HOME_CHANNELS.dropFolderRoots, (_event, paths: unknown): FolderRoot[] => {
    const added: FolderRoot[] = []
    const files: string[] = []
    for (const path of stringPaths(paths)) {
      if (isDriveRootPath(path)) continue
      if (!describeExtraRoot(path).readable) {
        files.push(path)
        continue
      }
      const root = addFolderRoot(path)
      if (root) added.push(root)
    }
    if (files.length > 0) handleDroppedFiles(files, host.droppedFilesDeps())
    return added
  })

  ipcMain.handle(HOME_CHANNELS.removeFolderRoot, (_event, path: unknown) => {
    if (typeof path !== 'string') return
    const extras = withoutExtraRoot(host.extraFolderRoots(), path)
    writeAppSetting(host.appSettingsPath(), FOLDER_ROOTS_KEY, extras)
    host.ensureFolderWatchers()
    host.refreshIndexer()
  })

  // async: the listing runs off the main event loop, and a known-mtime probe
  // answers `unchanged` without re-reading the directory at all
  ipcMain.handle(
    HOME_CHANNELS.listFolder,
    async (_event, dir: unknown, knownMtimeMs: unknown): Promise<FolderListing> => {
      if (!insideRoot(dir)) return { dir: String(dir), mtimeMs: 0, folders: [], files: [] }
      const known = typeof knownMtimeMs === 'number' ? knownMtimeMs : undefined
      return listFolder(dir, new Set(readStarredFiles()), known)
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.systemDrives,
    (_event, forceRefresh: unknown): Promise<SystemDrivesSnapshot> =>
      listSystemDrives({ forceRefresh: forceRefresh === true }),
  )

  ipcMain.handle(
    HOME_CHANNELS.systemListDir,
    async (_event, dir: unknown, opts: unknown): Promise<SystemDirListing> => {
      if (typeof dir !== 'string' || dir.length === 0 || dir.length > 4096 || !isAbsolute(dir)) {
        return {
          dir: String(dir ?? ''),
          parentDir: null,
          isDriveRoot: false,
          folders: [],
          files: [],
          totalCount: 0,
          truncated: false,
          error: 'missing',
        }
      }
      const rawOpts = opts && typeof opts === 'object' ? (opts as Record<string, unknown>) : {}
      return listSystemDirectory(dir, {
        showAllFiles: rawOpts.showAllFiles === true,
        showHidden: rawOpts.showHidden === true,
      })
    },
  )

  const activeSystemSearches = new Map<number, { searchId: string; controller: AbortController }>()
  let systemSearchSeq = 0

  ipcMain.handle(
    HOME_CHANNELS.systemSearch,
    async (event, dir: unknown, opts: unknown): Promise<SystemSearchResult> => {
      const rawOpts = opts && typeof opts === 'object' ? (opts as Record<string, unknown>) : {}
      const rawQuery = typeof rawOpts.query === 'string' ? rawOpts.query : ''
      const makeEmptyResult = (
        overrides?: Partial<Pick<SystemSearchResult, 'cancelled' | 'error'>>,
        rootDir = String(dir ?? ''),
      ): SystemSearchResult => ({
        rootDir,
        query: rawQuery,
        folders: [],
        files: [],
        scannedDirs: 0,
        scannedEntries: 0,
        truncated: false,
        timedOut: false,
        cancelled: overrides?.cancelled ?? false,
        ...(overrides?.error ? { error: overrides.error } : {}),
      })

      if (typeof dir !== 'string' || dir.length === 0 || dir.length > 4096 || !isAbsolute(dir)) {
        return makeEmptyResult({ error: 'missing' })
      }

      if (typeof rawOpts.query !== 'string') {
        return makeEmptyResult(undefined, dir)
      }
      const trimmedQuery = rawOpts.query.trim()
      if (trimmedQuery.length === 0) {
        return makeEmptyResult(undefined, dir)
      }
      if (rawOpts.query.length > 4096 || trimmedQuery.length > MAX_SYSTEM_SEARCH_QUERY_LEN) {
        return makeEmptyResult({ error: 'invalid-regex' }, dir)
      }

      const sender = event?.sender
      if (typeof sender?.isDestroyed === 'function' && sender.isDestroyed()) {
        return makeEmptyResult({ cancelled: true }, dir)
      }

      const senderId = typeof sender?.id === 'number' ? sender.id : -1
      const searchId =
        typeof rawOpts.searchId === 'string' && rawOpts.searchId.length > 0
          ? rawOpts.searchId
          : `sys-search-${++systemSearchSeq}`

      const prev = activeSystemSearches.get(senderId)
      if (prev) {
        prev.controller.abort()
        activeSystemSearches.delete(senderId)
      }

      const controller = new AbortController()
      const entry = { searchId, controller }
      activeSystemSearches.set(senderId, entry)

      const onSenderDestroyed = () => {
        if (activeSystemSearches.get(senderId) === entry) {
          activeSystemSearches.delete(senderId)
        }
        controller.abort()
      }
      if (typeof sender?.once === 'function') {
        sender.once('destroyed', onSenderDestroyed)
      }

      const clampPositiveInt = (value: unknown, max: number): number | undefined => {
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
        return Math.min(Math.floor(value), max)
      }

      const maxResults = clampPositiveInt(rawOpts.maxResults, 5_000)
      const maxVisitedDirs = clampPositiveInt(rawOpts.maxVisitedDirs, 200_000)
      const timeoutMs = clampPositiveInt(rawOpts.timeoutMs, 60_000)

      const searchOpts: SystemSearchOpts = {
        query: rawQuery,
        regex: rawOpts.regex === true,
        showAllFiles: rawOpts.showAllFiles === true,
        showHidden: rawOpts.showHidden === true,
        ...(maxResults !== undefined ? { maxResults } : {}),
        ...(maxVisitedDirs !== undefined ? { maxVisitedDirs } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        searchId,
      }

      try {
        return await searchSystemDirectory(dir, searchOpts, controller.signal)
      } finally {
        if (typeof sender?.removeListener === 'function') {
          sender.removeListener('destroyed', onSenderDestroyed)
        }
        if (activeSystemSearches.get(senderId) === entry) {
          activeSystemSearches.delete(senderId)
        }
      }
    },
  )

  ipcMain.handle(HOME_CHANNELS.systemCancelSearch, (event, searchId?: unknown): void => {
    const senderId = typeof event?.sender?.id === 'number' ? event.sender.id : -1
    const active = activeSystemSearches.get(senderId)
    if (!active) return
    if (typeof searchId === 'string' && searchId.length > 0 && active.searchId !== searchId) {
      return
    }
    active.controller.abort()
    activeSystemSearches.delete(senderId)
  })

  ipcMain.handle(
    HOME_CHANNELS.systemPreviewFile,
    async (_event, filePath: unknown): Promise<SystemPreviewResult> => {
      if (
        typeof filePath !== 'string' ||
        filePath.length === 0 ||
        filePath.length > 4096 ||
        !isAbsolute(filePath)
      ) {
        return {
          path: typeof filePath === 'string' ? filePath : '',
          name: '',
          ext: '',
          size: 0,
          mtimeMs: 0,
          kind: 'unsupported',
          mime: 'application/octet-stream',
          canOpenInEditor: false,
          error: 'missing',
        }
      }
      return previewSystemFile(filePath)
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.createFolder,
    (_event, parent: unknown, name: unknown): RenameResult => {
      if (!insideRoot(parent) || typeof name !== 'string')
        return { ok: false, error: host.translate('errBadArgs') }
      return createFolder(parent, name, folderErrors())
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.renameFolder,
    (_event, dir: unknown, newName: unknown): RenameResult => {
      if (!insideRoot(dir) || isRoot(dir) || typeof newName !== 'string')
        return { ok: false, error: host.translate('errBadArgs') }
      const filesBefore = host.trackedFilesUnder(dir)
      const result = renameFolder(dir, newName, folderErrors())
      if (result.ok && result.path && result.path !== dir) {
        host.afterFolderMoved(dir, result.path, filesBefore)
      }
      return result
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.movePaths,
    async (_event, paths: unknown, targetDir: unknown, policy: unknown): Promise<MoveResult> => {
      const list = stringPaths(paths)
      if (!insideRoot(targetDir)) {
        const error = host.translate('errBadArgs')
        return { moved: [], conflicts: [], failed: list.map((path) => ({ path, error })) }
      }
      const conflictPolicy: MoveConflictPolicy =
        policy === 'replace' || policy === 'keepBoth' || policy === 'skip' ? policy : 'ask'
      const isDir = (p: string) => {
        try {
          return statSync(p).isDirectory()
        } catch {
          return false
        }
      }
      // files may come from anywhere the UI can show (the Recent list); folders only from inside the tree, never a root itself
      const moveSources = {
        ...host.fileTargetSources(),
        isDirectory: isDir,
        isAnyRoot: host.isAnyRoot,
      }
      const sources = list.filter((p) => isMoveSource(p, moveSources))
      const dirFiles = new Map(sources.filter(isDir).map((p) => [p, host.trackedFilesUnder(p)]))
      // 'replace' must not destroy data: the displaced target goes to the trash,
      // and everything keyed on its path (recents, stars, chat history) leaves
      // with it so the incoming file does not inherit another document's record
      const displaced: string[] = []
      const result = movePathsInto(sources, targetDir, conflictPolicy, folderErrors(), {
        replaceExisting: (path) => {
          const parked = join(dirname(path), `.genoffice-replaced-${Date.now()}-${basename(path)}`)
          const files = isDir(path) ? host.trackedFilesUnder(path) : [path]
          renameSync(path, parked)
          return {
            commit: () => {
              displaced.push(parked)
              removeRecentFiles(files)
              removeStarredFiles(files)
              for (const file of files) projectFileRenamed(file, rebasePath(file, path, parked))
            },
            rollback: () => renameSync(parked, path),
          }
        },
      })
      for (const parked of displaced) {
        try {
          await shell.trashItem(parked)
        } catch {
          rmSync(parked, { recursive: true, force: true })
        }
      }
      for (const { from, to } of result.moved) {
        const files = dirFiles.get(from)
        if (files) host.afterFolderMoved(from, to, files)
        else host.afterFileMoved(from, to)
      }
      return result
    },
  )

  ipcMain.handle(HOME_CHANNELS.deleteFolder, async (_event, dir: unknown) => {
    if (!insideRoot(dir) || isRoot(dir)) return
    const files = host.trackedFilesUnder(dir)
    try {
      await shell.trashItem(dir)
    } catch {
      return
    }
    removeRecentFiles(files)
    removeStarredFiles(files)
  })

  ipcMain.handle(HOME_CHANNELS.getDefaultSaveDir, (): string => defaultSaveDir())

  const defaultApp = createDefaultAppService({
    platform: process.platform,
    packaged: app.isPackaged,
    exePath: app.getPath('exe'),
    run: execFileRunner,
    openExternal: (url) => shell.openExternal(url),
  })
  ipcMain.handle(HOME_CHANNELS.getDefaultAppStatus, () => defaultApp.status())
  ipcMain.handle(HOME_CHANNELS.setDefaultApp, () => defaultApp.set())

  ipcMain.handle(HOME_CHANNELS.pickDefaultSaveDir, async (): Promise<string | null> => {
    const result = await showOpenDialogWithMemory(dialog, host.getShellWindow(), {
      title: host.translate('dlgPickSaveDir'),
      defaultPath: defaultSaveDir(),
      properties: ['openDirectory', 'createDirectory'],
    })
    const picked = result.filePaths[0]
    if (result.canceled || !picked) return null
    if (!isUsableSaveDir(picked)) {
      showErrorDialog(host.getShellWindow(), host.translate('errSaveDirUnusable'), picked)
      return null
    }
    writeAppSetting(host.appSettingsPath(), DEFAULT_SAVE_DIR_KEY, picked)
    host.ensureFolderWatchers()
    return picked
  })

  ipcMain.handle(HOME_CHANNELS.openGenTeam, () => {
    shell.openExternal(GENTEAM_URL).catch(() => {
      // no browser handler available; nothing actionable for the user here
    })
  })

  ipcMain.handle(HOME_CHANNELS.openCreditUsage, () => {
    shell.openExternal(CREDIT_USAGE_URL).catch(() => {
      // no browser handler available; nothing actionable for the user here
    })
  })

  ipcMain.handle(HOME_CHANNELS.openGitHubRepo, () => {
    shell.openExternal(GITHUB_REPO_URL).catch(() => {
      // no browser handler available; nothing actionable for the user here
    })
  })

  ipcMain.handle(HOME_CHANNELS.githubStars, () => host.fetchGithubStars())

  const cloudProjectsStorePath = () => join(app.getPath('userData'), 'cloud-projects.json')

  ipcMain.handle(HOME_CHANNELS.cloudProjectsCached, () =>
    readCloudProjectsStore(cloudProjectsStorePath()),
  )

  ipcMain.handle(HOME_CHANNELS.cloudProjects, () => syncCloudProjects(cloudProjectsStorePath()))

  ipcMain.handle(HOME_CHANNELS.openCloudProject, (_event, projectUrl: unknown) => {
    const url = cloudProjectExternalUrl(projectUrl)
    if (url) void shell.openExternal(url)
  })
}
