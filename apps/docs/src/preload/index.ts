import { contextBridge, ipcRenderer, webFrame, webUtils } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { VIEW_IMAGE_CHANNEL, type MarkdownImage, type PdfInternalLink } from '../shared/ipc'
import { toCommandMenuState, type CommandMenuState } from '../shared/commands'
import type { KeyOverrides } from '../shared/keybindings'
import type { AiPanelPrefs } from '@genoffice/ui'
import type {
  AiChatRequest,
  AiSettings,
  AiStreamChunk,
  AiStreamRequest,
  DesktopApi,
  MenuCommand,
  AutoSaveDefault,
  PrintJobOptions,
  PrintPaper,
  ContextMenuRequest,
  DocTheme,
  UiTheme,
  ZoteroRendererRequest,
  MergeOutputRequest,
  TemplatePreviewRect,
} from '../shared/ipc'
import type { ProjectApi } from '@genoffice/project-store'
import { installDropOpenBridge } from '@genoffice/electron-utils/drop-open'

const api: DesktopApi = {
  getLanguage: () => ipcRenderer.invoke('app:get-language'),
  getSystemLocale: () => ipcRenderer.invoke('docs:system-locale'),
  onLanguageChanged: (handler) => {
    const listener = (
      _event: IpcRendererEvent,
      lang: 'zh' | 'en' | 'ja' | 'ko' | 'fr' | 'de' | 'es' | 'th' | 'id' | 'ru' | 'ar',
    ) => handler(lang)
    ipcRenderer.on('app:language-changed', listener)
    return () => ipcRenderer.removeListener('app:language-changed', listener)
  },
  getTheme: () => ipcRenderer.invoke('app:get-theme'),
  onThemeChanged: (handler) => {
    const listener = (_event: IpcRendererEvent, theme: UiTheme) => handler(theme)
    ipcRenderer.on('app:theme-changed', listener)
    return () => ipcRenderer.removeListener('app:theme-changed', listener)
  },
  getDocumentTheme: async () => {
    const result: unknown = await ipcRenderer.invoke('app:get-document-theme')
    return result === 'dark' || result === 'light' ? result : 'follow'
  },
  onDocumentThemeChanged: (handler) => {
    const listener = (_event: IpcRendererEvent, theme: DocTheme) => handler(theme)
    ipcRenderer.on('app:document-theme-changed', listener)
    return () => ipcRenderer.removeListener('app:document-theme-changed', listener)
  },
  getAutoSaveDefault: () => ipcRenderer.invoke('app:get-auto-save-default'),
  onAutoSaveDefaultChanged: (handler) => {
    const listener = (_event: IpcRendererEvent, value: AutoSaveDefault) => handler(value)
    ipcRenderer.on('app:auto-save-default-changed', listener)
    return () => ipcRenderer.removeListener('app:auto-save-default-changed', listener)
  },
  getAuthorName: () => ipcRenderer.invoke('app:get-author-name'),
  onAuthorNameChanged: (handler) => {
    const listener = (_event: IpcRendererEvent, name: unknown) => {
      if (typeof name === 'string') handler(name)
    }
    ipcRenderer.on('app:author-name-changed', listener)
    return () => ipcRenderer.removeListener('app:author-name-changed', listener)
  },
  getAiPanelPrefs: () => ipcRenderer.invoke('app:get-ai-panel-prefs'),
  setAiPanelPrefs: (patch) => ipcRenderer.invoke('app:set-ai-panel-prefs', patch),
  onAiPanelPrefsChanged: (handler) => {
    const listener = (_event: IpcRendererEvent, prefs: AiPanelPrefs) => handler(prefs)
    ipcRenderer.on('app:ai-panel-prefs-changed', listener)
    return () => ipcRenderer.removeListener('app:ai-panel-prefs-changed', listener)
  },
  onChromePressed: (handler) => {
    const listener = () => handler()
    ipcRenderer.on('app:chrome-pressed', listener)
    return () => ipcRenderer.removeListener('app:chrome-pressed', listener)
  },
  zoteroAvailable: () => ipcRenderer.invoke('zotero:available'),
  zoteroCommand: (command) => ipcRenderer.invoke('zotero:command', command),
  zoteroSearch: (query) => ipcRenderer.invoke('zotero:local-search', query),
  zoteroCollections: () => ipcRenderer.invoke('zotero:local-collections'),
  zoteroCollectionItems: (collectionKey, query, start) =>
    ipcRenderer.invoke('zotero:local-collection-items', collectionKey, query, start ?? 0),
  zoteroCiteData: (keys, style) => ipcRenderer.invoke('zotero:local-cite-data', keys, style),
  onZoteroRequest: (handler) => {
    const listener = (_event: IpcRendererEvent, request: ZoteroRendererRequest) => handler(request)
    ipcRenderer.on('zotero:request', listener)
    return () => ipcRenderer.removeListener('zotero:request', listener)
  },
  respondToZotero: (response) => ipcRenderer.send('zotero:response', response),
  openDocx: () => ipcRenderer.invoke('docs:open'),
  openDocxPath: (path: string) => ipcRenderer.invoke('docs:open-path', path),
  confirmDocumentReplace: () => ipcRenderer.invoke('docs:confirm-document-replace'),
  convertAltChunkHtml: (html: string) => ipcRenderer.invoke('docs:altchunk-html-to-docx', html),
  openDocxDecrypt: (path: string, password: string) =>
    ipcRenderer.invoke('docs:open-decrypt', path, password),
  setDocPassword: (filePath: string | null, password: string | null) =>
    ipcRenderer.invoke('docs:set-password', filePath, password),
  docPasswordIntentRevision: async () => {
    const revision: unknown = await ipcRenderer.invoke('docs:password-intent-revision')
    return typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0
      ? revision
      : 0
  },
  discardDocPasswordIntents: (throughRevision: number) =>
    ipcRenderer.invoke('docs:discard-password-intents', throughRevision),
  consumePendingOpenDocx: () => ipcRenderer.invoke('docs:consume-pending-open'),
  consumeNewBlankDoc: () => ipcRenderer.invoke('docs:consume-new-blank'),
  consumeAiDocContent: () => ipcRenderer.invoke('docs:consume-ai-doc-content'),
  consumeHeadlessExport: () => ipcRenderer.invoke('docs:consume-headless-export'),
  headlessExportDone: (result: { ok: boolean; error?: string }) =>
    ipcRenderer.send('docs:headless-export-done', result),
  createDocument: (request) => ipcRenderer.invoke('docs:create-document', request),
  onOpenDocx: (handler) => {
    const listener = (_event: IpcRendererEvent, result: Parameters<typeof handler>[0]) =>
      handler(result)
    ipcRenderer.on('docs:opened', listener)
    return () => ipcRenderer.removeListener('docs:opened', listener)
  },
  onRenamedDocx: (handler) => {
    const listener = (_event: IpcRendererEvent, paths: Parameters<typeof handler>[0]) =>
      handler(paths)
    ipcRenderer.on('docs:renamed', listener)
    return () => ipcRenderer.removeListener('docs:renamed', listener)
  },
  saveDocx: (path: string, data: ArrayBuffer, auto?: boolean) =>
    ipcRenderer.invoke('docs:save', path, data, auto === true),
  writeRecoveryCopy: (path: string, data: ArrayBuffer) =>
    ipcRenderer.invoke('docs:write-recovery', path, data),
  onTeardown: (handler) => {
    const listener = () => handler()
    ipcRenderer.on('docs:teardown', listener)
    return () => ipcRenderer.removeListener('docs:teardown', listener)
  },
  respellKick: () => ipcRenderer.invoke('docs:respell-kick'),
  spellDiag: (line: string) => ipcRenderer.send('docs:spell-diag', line),
  armContextMenu: () => ipcRenderer.send('docs:context-menu-arm'),
  claimContextMenu: (seq: number) => {
    ipcRenderer.sendSync('docs:context-menu-claim', seq)
  },
  onContextMenuRequest: (handler) => {
    const listener = (_event: IpcRendererEvent, request: ContextMenuRequest) => handler(request)
    ipcRenderer.on('docs:context-menu', listener)
    return () => ipcRenderer.removeListener('docs:context-menu', listener)
  },
  spellAddWord: (word: string) => ipcRenderer.invoke('docs:spell-add-word', word),
  spellIgnoreWord: (word: string) => ipcRenderer.invoke('docs:spell-ignore-word', word),
  spellResetIgnored: () => ipcRenderer.invoke('docs:spell-reset-ignored'),
  spellReplace: (word: string) => ipcRenderer.invoke('docs:spell-replace', word),
  spellIsMisspelled: (word: string) => webFrame.isWordMisspelled(word),
  spellSuggestions: (word: string) => webFrame.getWordSuggestions(word),
  spellLanguages: () => ipcRenderer.invoke('docs:spell-languages'),
  spellSetLanguages: (langs: string[]) => ipcRenderer.invoke('docs:spell-set-languages', langs),
  saveTemplate: (defaultName: string, data: ArrayBuffer, preview?: TemplatePreviewRect) =>
    ipcRenderer.invoke('docs:save-template', defaultName, data, preview),
  openTemplate: (fromGallery?: string) => ipcRenderer.invoke('docs:open-template', fromGallery),
  listTemplates: () => ipcRenderer.invoke('docs:list-templates'),
  saveDocxAs: (defaultName: string, data: ArrayBuffer, sourcePath?: string | null) =>
    ipcRenderer.invoke('docs:save-as', defaultName, data, sourcePath ?? null),
  saveDocxNew: (defaultName: string, data: ArrayBuffer) =>
    ipcRenderer.invoke('docs:save-new', defaultName, data),
  saveDocxTo: (path: string, data: ArrayBuffer, overwrite: boolean) =>
    ipcRenderer.invoke('docs:save-to', path, data, overwrite === true),
  onMcpCommand: (handler) => {
    const listener = (_event: IpcRendererEvent, message: Parameters<typeof handler>[0]) =>
      handler(message)
    ipcRenderer.on('docs:mcp-command', listener)
    return () => ipcRenderer.removeListener('docs:mcp-command', listener)
  },
  reportMcpResult: (result) => ipcRenderer.send('docs:mcp-result', result),
  signalMcpReady: () => ipcRenderer.send('docs:mcp-ready'),
  // ---- W2: shell hosting + the headless document agent ----
  // the shell's docs module registers the answer; standalone dev has no
  // handler for the channel, so the invoke rejects and reads as "not hosted"
  isHostedInShell: async () => {
    try {
      return (await ipcRenderer.invoke('app:is-hosted-in-shell')) === true
    } catch {
      return false
    }
  },
  // the shared permission posture (one store for every panel): read, persist,
  // and follow the broadcast — the same mode the Home drawer sees
  getAiPermissions: () => ipcRenderer.invoke('home:ai-permissions-get'),
  setAiPermissions: (mode: 'auto' | 'smart' | 'paranoid') =>
    ipcRenderer.invoke('home:ai-permissions-set', mode),
  onAiPermissionsChanged: (handler: (mode: 'auto' | 'smart' | 'paranoid') => void) => {
    const listener = (_e: Electron.IpcRendererEvent, mode: 'auto' | 'smart' | 'paranoid') =>
      handler(mode)
    ipcRenderer.on('home:ai-permissions-changed', listener)
    return () => ipcRenderer.removeListener('home:ai-permissions-changed', listener)
  },
  openGlobalAi: async (question?: string) => {
    try {
      const opened = (await ipcRenderer.invoke('docs:open-global-ai')) === true
      // a preset prompt rides the same handoff channel the palette uses —
      // but with the deep-link origin: this text was INTERPOLATED by the app
      // (a ribbon preset, a proofread instruction), not typed by the person
      // in a palette, so it only PARKS in the composer draft; the person
      // submits it with an explicit Enter
      if (opened && typeof question === 'string' && question.trim()) {
        await ipcRenderer.invoke('home:ask-forward', {
          text: question,
          seq: Date.now(),
          origin: 'deep-link',
        })
      }
      return opened
    } catch {
      return false
    }
  },
  onAgentTaskCommand: (handler) => {
    const listener = (_event: IpcRendererEvent, message: Parameters<typeof handler>[0]) =>
      handler(message)
    ipcRenderer.on('app:agent-task', listener)
    return () => ipcRenderer.removeListener('app:agent-task', listener)
  },
  // the autosave-recovery question (hosted open flow): main pushes the ask,
  // the card answers — the renderer-side replacement for the native dialog
  // that has no parent window in the unified shell
  onAutosaveRecoveryAsk: (handler) => {
    const listener = (_event: IpcRendererEvent, ask: Parameters<typeof handler>[0]) => handler(ask)
    ipcRenderer.on('docs:autosave-recovery-ask', listener)
    return () => ipcRenderer.removeListener('docs:autosave-recovery-ask', listener)
  },
  answerAutosaveRecovery: (requestId, restore) =>
    ipcRenderer.send('docs:autosave-recovery-answer', { requestId, restore }),
  onAgentTaskAbort: (handler) => {
    const listener = (_event: IpcRendererEvent, message: Parameters<typeof handler>[0]) =>
      handler(message)
    ipcRenderer.on('app:agent-task-abort', listener)
    return () => ipcRenderer.removeListener('app:agent-task-abort', listener)
  },
  reportAgentTaskProgress: (report) => ipcRenderer.send('app:agent-task-progress', report),
  reportAgentTaskResult: (result) => ipcRenderer.send('app:agent-task-result', result),
  signalAgentReady: () => ipcRenderer.send('app:agent-ready'),
  onAgentUndo: (handler) => {
    const listener = (_event: IpcRendererEvent, message: Parameters<typeof handler>[0]) =>
      handler(message)
    ipcRenderer.on('app:agent-undo', listener)
    return () => ipcRenderer.removeListener('app:agent-undo', listener)
  },
  reportAgentUndoResult: (result) => ipcRenderer.send('app:agent-undo-result', result),
  // the hosted AI slot: the drawer state rides the shell's own aiDock
  // channels (the get answers any hosted renderer; standalone dev has no
  // handler, so it reads as null and the slot never shows). The broadcast
  // comes from the shell's watchAiDock, which sends it to the docs tabs
  getAiDockState: async () => {
    try {
      const prefs = (await ipcRenderer.invoke('home:ai-dock-get')) as {
        width?: unknown
        collapsed?: unknown
      }
      if (!prefs || typeof prefs.width !== 'number' || typeof prefs.collapsed !== 'boolean') {
        return null
      }
      return { width: prefs.width, collapsed: prefs.collapsed }
    } catch {
      return null
    }
  },
  onAiDockChanged: (handler) => {
    const listener = (_event: IpcRendererEvent, prefs: unknown) => {
      const p = prefs as { width?: unknown; collapsed?: unknown }
      if (!p || typeof p.width !== 'number' || typeof p.collapsed !== 'boolean') return
      handler({ width: p.width, collapsed: p.collapsed })
    }
    ipcRenderer.on('home:ai-dock-changed', listener)
    return () => ipcRenderer.removeListener('home:ai-dock-changed', listener)
  },
  reportAiSlotRect: (rect) => ipcRenderer.send('docs:ai-slot-rect', rect),
  // the editor's current text selection → the AI panel's "current surface"
  // prompt section (main's selection-store.ts): report on every selection
  // change, empty string to clear
  reportSelection: (text: string) => ipcRenderer.send('app:selection-changed', text),
  onAiSlotRectRequest: (handler) => {
    const listener = () => handler()
    ipcRenderer.on('docs:ai-slot-rect-request', listener)
    return () => ipcRenderer.removeListener('docs:ai-slot-rect-request', listener)
  },
  getRecentFiles: () => ipcRenderer.invoke('docs:recent'),
  pickImage: () => ipcRenderer.invoke('docs:pick-image'),
  pickDocx: () => ipcRenderer.invoke('docs:pick-docx'),
  organizerOpen: () => ipcRenderer.invoke('docs:organizer-open'),
  organizerSave: (path: string, data: ArrayBuffer) =>
    ipcRenderer.invoke('docs:organizer-save', path, data),
  openResultTab: (data: Uint8Array) => ipcRenderer.invoke('docs:open-result-tab', data),
  renameDoc: (name: string) => ipcRenderer.invoke('docs:rename-doc', name),
  moveDoc: () => ipcRenderer.invoke('docs:move-doc'),
  fileInfo: () => ipcRenderer.invoke('docs:file-info'),
  pickMergeDataSource: () => ipcRenderer.invoke('docs:merge-data-source'),
  writeMergeOutput: (request: MergeOutputRequest) =>
    ipcRenderer.invoke('docs:merge-output', request),
  fontMetrics: (family: string) => ipcRenderer.invoke('docs:font-metrics', family),
  fontAliases: (names: readonly string[]) => ipcRenderer.invoke('docs:font-aliases', names),
  print: (scale?: number, job?: PrintJobOptions, paper?: PrintPaper) =>
    ipcRenderer.invoke('docs:print', scale, job, paper),
  listPrinters: () => ipcRenderer.invoke('docs:printers'),
  exportPdf: (
    defaultName: string,
    pageWidthTwips: number,
    pageHeightTwips: number,
    outPath?: string,
    scale?: number,
    links?: PdfInternalLink[],
  ) =>
    ipcRenderer.invoke(
      'docs:export-pdf',
      defaultName,
      pageWidthTwips,
      pageHeightTwips,
      outPath,
      scale,
      links,
    ),
  exportHtml: (defaultName: string, html: string, outPath?: string) =>
    ipcRenderer.invoke('docs:export-html', defaultName, html, outPath),
  exportMarkdown: (
    defaultName: string,
    markdown: string,
    images: MarkdownImage[],
    outPath?: string,
  ) => ipcRenderer.invoke('docs:export-markdown', defaultName, markdown, images, outPath),
  printPdfBuffer: (pageWidthTwips: number, pageHeightTwips: number, scale?: number) =>
    ipcRenderer.invoke('docs:print-pdf-buffer', pageWidthTwips, pageHeightTwips, scale),
  saveMergedPdf: (
    defaultName: string,
    base64Parts: string[],
    outPath?: string,
    links?: PdfInternalLink[],
  ) => ipcRenderer.invoke('docs:save-merged-pdf', defaultName, base64Parts, outPath, links),
  pickExportImagesTarget: () => ipcRenderer.invoke('docs:pick-export-images-target'),
  takeExportPdf: (pdfPath: string) => ipcRenderer.invoke('docs:take-export-pdf', pdfPath),
  writeExportImage: (dir: string, fileName: string, pngBase64: string) =>
    ipcRenderer.invoke('docs:write-export-image', dir, fileName, pngBase64),
  saveImageAs: (src: string) => ipcRenderer.invoke('docs:save-image-as', src),
  onViewImage: (handler) => {
    const listener = (_event: IpcRendererEvent, src: string) => handler(src)
    ipcRenderer.on(VIEW_IMAGE_CHANNEL, listener)
    return () => ipcRenderer.removeListener(VIEW_IMAGE_CHANNEL, listener)
  },
  getAiSettings: () => ipcRenderer.invoke('ai:get-settings'),
  setAiSettings: (settings: AiSettings) => ipcRenderer.invoke('ai:set-settings', settings),
  onAiSettingsChanged: (handler) => {
    const listener = () => handler()
    ipcRenderer.on('ai:settings-changed', listener)
    return () => ipcRenderer.removeListener('ai:settings-changed', listener)
  },
  openAiModelSettings: () => ipcRenderer.invoke('ai:open-model-settings'),
  openSkillsSettings: () => ipcRenderer.invoke('ai:open-skills-settings'),
  aiChat: (request: AiChatRequest) => ipcRenderer.invoke('ai:chat', request),
  aiStream: (request: AiStreamRequest) => ipcRenderer.invoke('ai:stream', request),
  skillsList: () => ipcRenderer.invoke('ai:skills-list'),
  skillText: (name: string) => ipcRenderer.invoke('ai:skill-text', name),
  runCli: (args: string[]) => ipcRenderer.invoke('ai:run-cli', args),
  aiStreamCancel: (requestId: string) => ipcRenderer.invoke('ai:stream-cancel', requestId),
  aiGskStatus: (withEmail?: boolean) => ipcRenderer.invoke('ai:gsk-status', withEmail),
  aiGskLogin: () => ipcRenderer.invoke('ai:gsk-login'),
  onGskLoginLanded: (handler) => {
    const listener = () => handler()
    ipcRenderer.on('ai:gsk-login-landed', listener)
    return () => ipcRenderer.removeListener('ai:gsk-login-landed', listener)
  },
  webSearch: (query: string, maxResults?: number) =>
    ipcRenderer.invoke('ai:web-search', query, maxResults),
  imageSearch: (query: string, maxResults?: number) =>
    ipcRenderer.invoke('ai:image-search', query, maxResults),
  analyzeMedia: (op: { mediaUrls: string[]; requirements: string }) =>
    ipcRenderer.invoke('docs:analyze-media', op),
  fetchImage: (url: string) => ipcRenderer.invoke('ai:fetch-image', url),
  readImageBytes: (src: string) => ipcRenderer.invoke('docs:read-image-bytes', src),
  aiGenerateImage: (op: { prompt: string; aspectRatio?: string }) =>
    ipcRenderer.invoke('docs:ai-generate-image', op),
  pickAttachments: () => ipcRenderer.invoke('files:pick'),
  addAttachmentPaths: (paths: string[]) => ipcRenderer.invoke('files:add', paths),
  addPastedImage: (data: ArrayBuffer, ext: string) =>
    ipcRenderer.invoke('files:add-pasted-image', data, ext),
  copyImageToClipboard: (dataUrl: string, metaJson?: string) =>
    ipcRenderer.invoke('docs:copy-image-to-clipboard', dataUrl, metaJson),
  readAttachment: (path: string, offset: number, maxChars: number) =>
    ipcRenderer.invoke('files:read', path, offset, maxChars),
  readAttachmentImage: (path: string) => ipcRenderer.invoke('files:read-image', path),
  kbList: () => ipcRenderer.invoke('kb:list'),
  kbSearch: (query: { q: string; limit?: number }) => ipcRenderer.invoke('kb:search', query),
  kbRead: (path: string, offset: number) => ipcRenderer.invoke('kb:read', { path, offset }),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  openNewTab: (openPath?: string | null) => ipcRenderer.invoke('win:new', openPath ?? null),
  // text = the search deep link's target; the main side reveals the match after the open
  openSourcePath: (path: string, text?: string, page?: number) =>
    ipcRenderer.invoke(
      'home:open-path',
      path,
      page !== undefined ? { ...(text ? { text } : {}), page } : text,
    ),
  listDocsTabs: () => ipcRenderer.invoke('win:list'),
  arrangeAllWindows: () => ipcRenderer.invoke('win:arrange-all'),
  gatherWindows: () => ipcRenderer.invoke('win:gather'),
  detachedWindowCount: () => ipcRenderer.invoke('win:detached-count'),
  onDetachedWindowsChanged: (handler: (count: number) => void) => {
    const listener = (_event: IpcRendererEvent, count: number) => handler(count)
    ipcRenderer.on('win:detached-changed', listener)
    return () => ipcRenderer.removeListener('win:detached-changed', listener)
  },
  focusDocsTab: (id: string) => ipcRenderer.invoke('win:focus', id),
  onAiStream: (handler: (chunk: AiStreamChunk) => void) => {
    const listener = (_event: IpcRendererEvent, chunk: AiStreamChunk) => handler(chunk)
    ipcRenderer.on('ai:stream-chunk', listener)
    return () => ipcRenderer.removeListener('ai:stream-chunk', listener)
  },
  onMenuCommand: (handler: (command: MenuCommand, payload?: string) => void) => {
    const listener = (_event: IpcRendererEvent, command: MenuCommand, payload?: string) =>
      handler(command, payload)
    ipcRenderer.on('menu:command', listener)
    return () => ipcRenderer.removeListener('menu:command', listener)
  },
  onCloseCheck: (handler: () => void) => {
    const listener = () => handler()
    ipcRenderer.on('docs:close-check', listener)
    return () => ipcRenderer.removeListener('docs:close-check', listener)
  },
  reportCommandState: (state: CommandMenuState) =>
    ipcRenderer.send('docs:command-state', toCommandMenuState(state)),
  keyCatalog: () => ipcRenderer.invoke('docs:key-catalog'),
  getKeyOverrides: () => ipcRenderer.invoke('docs:key-overrides'),
  setKeyOverrides: (overrides) => ipcRenderer.invoke('docs:set-key-overrides', overrides),
  onKeyOverridesChanged: (handler) => {
    const listener = (_event: IpcRendererEvent, overrides: KeyOverrides) => handler(overrides)
    ipcRenderer.on('docs:key-overrides-changed', listener)
    return () => ipcRenderer.removeListener('docs:key-overrides-changed', listener)
  },
  reportCloseCheck: (state: { dirty: boolean; autoSave: boolean; filePath?: string | null }) =>
    ipcRenderer.send('docs:close-check-result', {
      dirty: state?.dirty === true,
      autoSave: state?.autoSave === true,
      filePath: typeof state?.filePath === 'string' ? state.filePath : null,
    }),
  onCloseSaveRequest: (handler: () => void) => {
    const listener = () => handler()
    ipcRenderer.on('docs:close-save-request', listener)
    return () => ipcRenderer.removeListener('docs:close-save-request', listener)
  },
  reportCloseSaveResult: (ok: boolean) => ipcRenderer.send('docs:close-save-result', ok === true),
}

const projectApi: ProjectApi = {
  resolveChat: (args) => ipcRenderer.invoke('project:resolveChat', args),
  appendChat: (args) => ipcRenderer.invoke('project:appendChat', args),
  loadChat: (args) => ipcRenderer.invoke('project:loadChat', args),
  rebindChat: (args) => ipcRenderer.invoke('project:rebindChat', args),
  listChats: (args) => ipcRenderer.invoke('project:listChats', args),
  setChatMeta: (args) => ipcRenderer.invoke('project:setChatMeta', args),
  deleteChat: (args) => ipcRenderer.invoke('project:deleteChat', args),
}

/**
 * Model file naming: the transport half of `suggestFileName`.
 *
 * Inlined rather than imported — a preload entry must stay a single-file bundle,
 * or the sandbox drops every global it exposed. The `ai:` channel is registered
 * app-wide by the shell rather than by this app, the same arrangement the
 * `project:*` bridge below already depends on.
 *
 * `content` crosses this bridge verbatim and the main process cannot see what
 * this editor withheld, so what the caller hands over is exactly what the model
 * sees. A caller that passed raw document text would undo its own redactions.
 *
 * The global is `aiNamingApi`, not `aiOffice`: `aiOffice` is the shell's home
 * API, and a partial one in an editor window would shadow it there.
 */
const aiNamingApi = {
  suggestFileName: (input: { content: string }) =>
    ipcRenderer.invoke('ai:suggest-file-name', input),
}

contextBridge.exposeInMainWorld('desktop', api)
contextBridge.exposeInMainWorld('aiNamingApi', aiNamingApi)
contextBridge.exposeInMainWorld('projectApi', projectApi)

// open documents dragged from the OS onto this tab as a new shell tab
installDropOpenBridge()
