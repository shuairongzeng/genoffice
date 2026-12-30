import type { AiPanelPrefs } from '@genoffice/ui'
import { contextBridge, ipcRenderer } from 'electron'
import type { Lang } from '@genoffice/i18n'
import type { AiStreamChunk } from '@genoffice/ai-provider'
import type { ProjectApi } from '@genoffice/project-store'
import { installDropOpenBridge } from '@genoffice/electron-utils/drop-open'
import { AI_CHANNELS, MARKDOWN_CHANNELS } from '../shared/ipc'
import { normalizeMarkdownTheme, type MarkdownTheme } from '../shared/markdown-theme'
import { normalizeMarkdownPageSize, type MarkdownPageSize } from '../shared/markdown-page'
import { normalizeSourceWrap } from '../shared/source-wrap'
import type {
  AgentTaskCommandMessage,
  AgentTaskResultReport,
  AgentTaskStatusReport,
  AgentUndoRequestMessage,
  AgentUndoResultReport,
  AutoSaveDefault,
  DocTheme,
  ExportFormat,
  MarkdownApi,
  SaveMode,
  UiTheme,
} from '../shared/ipc'

const api: MarkdownApi = {
  consumePending: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.consumePending),
  openSourcePath: (path: string, text?: string, page?: number) =>
    ipcRenderer.invoke(
      'home:open-path',
      path,
      page !== undefined ? { ...(text ? { text } : {}), page } : text,
    ),
  resolveWikiLinks: (request) => ipcRenderer.invoke(MARKDOWN_CHANNELS.resolveWikiLinks, request),
  rememberWikiFragment: (path, fragment) =>
    ipcRenderer.invoke(MARKDOWN_CHANNELS.rememberWikiFragment, path, fragment),
  takeWikiFragment: (path) => ipcRenderer.invoke(MARKDOWN_CHANNELS.takeWikiFragment, path),
  listWikiNotes: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.listWikiNotes),
  createWikiNote: (request) => ipcRenderer.invoke(MARKDOWN_CHANNELS.createWikiNote, request),
  wikiHeads: (request) => ipcRenderer.invoke(MARKDOWN_CHANNELS.wikiHeads, request),
  wikiBacklinks: (path: string) => ipcRenderer.invoke(MARKDOWN_CHANNELS.wikiBacklinks, path),
  wikiTags: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.wikiTags),
  wikiGraph: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.wikiGraph),
  consumeHeadlessExport: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.consumeHeadlessExport),
  headlessExportDone: (result: { ok: boolean; error?: string }) =>
    ipcRenderer.send(MARKDOWN_CHANNELS.headlessExportDone, result),
  readFile: (path) => ipcRenderer.invoke(MARKDOWN_CHANNELS.readFile, path),
  save: (request) => ipcRenderer.invoke(MARKDOWN_CHANNELS.save, request),
  setDirty: (dirty) => ipcRenderer.send(MARKDOWN_CHANNELS.dirtyChanged, dirty),
  onSaveRequest: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, mode: SaveMode) => handler(mode)
    ipcRenderer.on(MARKDOWN_CHANNELS.saveRequest, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.saveRequest, listener)
  },
  onCloseSaveRequest: (handler) => {
    const listener = () => handler()
    ipcRenderer.on(MARKDOWN_CHANNELS.closeSaveRequest, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.closeSaveRequest, listener)
  },
  sendCloseSaveResult: (ok) => ipcRenderer.send(MARKDOWN_CHANNELS.closeSaveResult, ok),
  sendSaveRequestAck: (ok) => ipcRenderer.send(MARKDOWN_CHANNELS.saveRequestAck, ok),
  onReadTextRequest: (handler) => {
    const listener = () => handler()
    ipcRenderer.on(MARKDOWN_CHANNELS.readTextRequest, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.readTextRequest, listener)
  },
  sendReadTextResult: (result) => ipcRenderer.send(MARKDOWN_CHANNELS.readTextResult, result),
  onFileRenamed: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, newPath: string) => handler(newPath)
    ipcRenderer.on(MARKDOWN_CHANNELS.fileRenamed, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.fileRenamed, listener)
  },
  onFileChangedOnDisk: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, path: string) => handler(path)
    ipcRenderer.on(MARKDOWN_CHANNELS.fileChangedOnDisk, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.fileChangedOnDisk, listener)
  },
  ackFileChangedOnDisk: () => ipcRenderer.send(MARKDOWN_CHANNELS.ackFileChangedOnDisk),
  pickImage: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.pickImage),
  saveImage: (data) => ipcRenderer.invoke(MARKDOWN_CHANNELS.saveImage, data),
  readImage: (src) => ipcRenderer.invoke(MARKDOWN_CHANNELS.readImage, src),
  saveImageAs: (src) => ipcRenderer.invoke(MARKDOWN_CHANNELS.saveImageAs, src),
  getMarkdownTheme: async () => {
    const result: unknown = await ipcRenderer.invoke(MARKDOWN_CHANNELS.getMarkdownTheme)
    return normalizeMarkdownTheme(result)
  },
  setMarkdownTheme: async (theme: MarkdownTheme) => {
    const result: unknown = await ipcRenderer.invoke(MARKDOWN_CHANNELS.setMarkdownTheme, theme)
    return normalizeMarkdownTheme(result)
  },
  listUserThemes: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.listUserThemes),
  readUserTheme: (id) => ipcRenderer.invoke(MARKDOWN_CHANNELS.readUserTheme, id),
  openUserThemesFolder: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.openUserThemesFolder),
  onUserThemesChanged: (handler) => {
    const listener = () => handler()
    ipcRenderer.on(MARKDOWN_CHANNELS.userThemesChanged, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.userThemesChanged, listener)
  },
  getMarkdownPageSize: async () => {
    const result: unknown = await ipcRenderer.invoke(MARKDOWN_CHANNELS.getMarkdownPageSize)
    return normalizeMarkdownPageSize(result)
  },
  setMarkdownPageSize: async (size: MarkdownPageSize) => {
    const result: unknown = await ipcRenderer.invoke(MARKDOWN_CHANNELS.setMarkdownPageSize, size)
    return normalizeMarkdownPageSize(result)
  },
  getImageHost: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.getImageHost),
  setImageHost: (config) => ipcRenderer.invoke(MARKDOWN_CHANNELS.setImageHost, config),
  getSourceWrap: async () => {
    const result: unknown = await ipcRenderer.invoke(MARKDOWN_CHANNELS.getSourceWrap)
    return normalizeSourceWrap(result)
  },
  setSourceWrap: async (wrap: boolean) => {
    const result: unknown = await ipcRenderer.invoke(MARKDOWN_CHANNELS.setSourceWrap, wrap)
    return normalizeSourceWrap(result)
  },
  uploadImage: (data) => ipcRenderer.invoke(MARKDOWN_CHANNELS.uploadImage, data),
  onViewImage: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, src: string) => handler(src)
    ipcRenderer.on(MARKDOWN_CHANNELS.viewImage, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.viewImage, listener)
  },
  onExportRequest: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, format: ExportFormat) => handler(format)
    ipcRenderer.on(MARKDOWN_CHANNELS.exportRequest, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.exportRequest, listener)
  },
  onPrintRequest: (handler) => {
    const listener = () => handler()
    ipcRenderer.on(MARKDOWN_CHANNELS.printRequest, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.printRequest, listener)
  },
  exportDocx: (request) => ipcRenderer.invoke(MARKDOWN_CHANNELS.exportDocx, request),
  exportPdf: (request) => ipcRenderer.invoke(MARKDOWN_CHANNELS.exportPdf, request),
  prepareImageExport: (request) =>
    ipcRenderer.invoke(MARKDOWN_CHANNELS.prepareImageExport, request),
  writeExportImage: (id, page, base64) =>
    ipcRenderer.invoke(MARKDOWN_CHANNELS.writeExportImage, id, page, base64),
  finishImageExport: (id, success) =>
    ipcRenderer.invoke(MARKDOWN_CHANNELS.finishImageExport, id, success),
  getLanguage: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.getLanguage),
  onLanguageChanged: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, lang: Lang) => handler(lang)
    ipcRenderer.on(MARKDOWN_CHANNELS.languageChanged, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.languageChanged, listener)
  },
  getTheme: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.getTheme),
  onThemeChanged: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, theme: UiTheme) => handler(theme)
    ipcRenderer.on(MARKDOWN_CHANNELS.themeChanged, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.themeChanged, listener)
  },
  getDocumentTheme: async () => {
    const result: unknown = await ipcRenderer.invoke(MARKDOWN_CHANNELS.getDocumentTheme)
    return result === 'dark' || result === 'light' ? result : 'follow'
  },
  onDocumentThemeChanged: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, theme: DocTheme) => handler(theme)
    ipcRenderer.on(MARKDOWN_CHANNELS.documentThemeChanged, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.documentThemeChanged, listener)
  },
  getAutoSaveDefault: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.getAutoSaveDefault),
  onAutoSaveDefaultChanged: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, value: AutoSaveDefault) => handler(value)
    ipcRenderer.on(MARKDOWN_CHANNELS.autoSaveDefaultChanged, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.autoSaveDefaultChanged, listener)
  },
  getAiPanelPrefs: () => ipcRenderer.invoke(MARKDOWN_CHANNELS.getAiPanelPrefs),
  setAiPanelPrefs: (patch) => ipcRenderer.invoke('app:set-ai-panel-prefs', patch),
  onAiPanelPrefsChanged: (handler) => {
    const listener = (_event: Electron.IpcRendererEvent, prefs: AiPanelPrefs) => handler(prefs)
    ipcRenderer.on(MARKDOWN_CHANNELS.aiPanelPrefsChanged, listener)
    return () => ipcRenderer.removeListener(MARKDOWN_CHANNELS.aiPanelPrefsChanged, listener)
  },
  onChromePressed: (handler) => {
    const listener = () => handler()
    ipcRenderer.on('app:chrome-pressed', listener)
    return () => ipcRenderer.removeListener('app:chrome-pressed', listener)
  },
  getAiSettings: () => ipcRenderer.invoke(AI_CHANNELS.getSettings),
  setAiSettings: (settings) => ipcRenderer.invoke(AI_CHANNELS.setSettings, settings),
  onAiSettingsChanged: (handler) => {
    const listener = () => handler()
    ipcRenderer.on(AI_CHANNELS.settingsChanged, listener)
    return () => ipcRenderer.removeListener(AI_CHANNELS.settingsChanged, listener)
  },
  openAiModelSettings: () => ipcRenderer.invoke(AI_CHANNELS.openModelSettings),
  openSkillsSettings: () => ipcRenderer.invoke('ai:open-skills-settings'),
  skillsList: () => ipcRenderer.invoke('ai:skills-list'),
  skillText: (name: string) => ipcRenderer.invoke('ai:skill-text', name),
  aiGskStatus: () => ipcRenderer.invoke(AI_CHANNELS.gskStatus),
  /** knowledge base: the kb:* handlers are registered once by the shell main (home-ipc) and serve every app's panel */
  kbList: () => ipcRenderer.invoke('kb:list'),
  kbSearch: (query: { q: string; limit?: number }) => ipcRenderer.invoke('kb:search', query),
  kbRead: (path: string, offset: number) => ipcRenderer.invoke('kb:read', { path, offset }),
  aiStream: (request) => ipcRenderer.invoke(AI_CHANNELS.stream, request),
  aiStreamCancel: (requestId) => ipcRenderer.invoke(AI_CHANNELS.streamCancel, requestId),
  onAiStream: (handler) => {
    const listener = (_e: Electron.IpcRendererEvent, chunk: AiStreamChunk) => handler(chunk)
    ipcRenderer.on(AI_CHANNELS.streamChunk, listener)
    return () => ipcRenderer.removeListener(AI_CHANNELS.streamChunk, listener)
  },
  webSearch: (query, maxResults) => ipcRenderer.invoke(AI_CHANNELS.webSearch, query, maxResults),
  imageSearch: (query, maxResults) =>
    ipcRenderer.invoke(AI_CHANNELS.imageSearch, query, maxResults),
  fetchImage: (url) => ipcRenderer.invoke(AI_CHANNELS.fetchImage, url),
  aiGenerateImage: (op) => ipcRenderer.invoke(MARKDOWN_CHANNELS.aiGenerateImage, op),
  onAgentTaskCommand: (handler: (message: AgentTaskCommandMessage) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, message: AgentTaskCommandMessage) =>
      handler(message)
    ipcRenderer.on('app:agent-task', listener)
    return () => ipcRenderer.removeListener('app:agent-task', listener)
  },
  onAgentTaskAbort: (handler: (message: { taskId: string }) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, message: { taskId: string }) => handler(message)
    ipcRenderer.on('app:agent-task-abort', listener)
    return () => ipcRenderer.removeListener('app:agent-task-abort', listener)
  },
  reportAgentTaskProgress: (report: AgentTaskStatusReport) =>
    ipcRenderer.send('app:agent-task-progress', report),
  reportAgentTaskResult: (result: AgentTaskResultReport) =>
    ipcRenderer.send('app:agent-task-result', result),
  signalAgentReady: () => ipcRenderer.send('app:agent-ready'),
  onAgentUndo: (handler: (message: AgentUndoRequestMessage) => void) => {
    const listener = (_e: Electron.IpcRendererEvent, message: AgentUndoRequestMessage) =>
      handler(message)
    ipcRenderer.on('app:agent-undo', listener)
    return () => ipcRenderer.removeListener('app:agent-undo', listener)
  },
  reportAgentUndoResult: (result: AgentUndoResultReport) =>
    ipcRenderer.send('app:agent-undo-result', result),
}

/** Chat persistence: the shared project:* handlers are registered once by the shell (docs-main registerProjectIpc) */
const projectApi: Pick<ProjectApi, 'resolveChat' | 'appendChat' | 'loadChat' | 'rebindChat'> = {
  resolveChat: (args) => ipcRenderer.invoke('project:resolveChat', args),
  appendChat: (args) => ipcRenderer.invoke('project:appendChat', args),
  loadChat: (args) => ipcRenderer.invoke('project:loadChat', args),
  rebindChat: (args) => ipcRenderer.invoke('project:rebindChat', args),
}

/**
 * Model file naming: the transport half of `suggestFileName`.
 *
 * Inlined rather than imported — a preload entry must stay a single-file bundle,
 * or the sandbox drops every global it exposed. The one `ai:` channel is
 * registered app-wide by the shell rather than by this app, the same arrangement
 * the `project:*` bridge below already depends on.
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

contextBridge.exposeInMainWorld('markdownApi', api)
contextBridge.exposeInMainWorld('aiNamingApi', aiNamingApi)
// the editor's text selection → the AI panel's "current surface" prompt
// section (main's selection-store.ts): report on selection change, empty to clear
contextBridge.exposeInMainWorld('markdownSelection', {
  report: (text: string) => ipcRenderer.send('app:selection-changed', text),
})

// shell hosting (sheets parity): summon the global drawer when hosted, and the
// shared permission posture (one store for every panel)
contextBridge.exposeInMainWorld('markdownHost', {
  isHostedInShell: async () => {
    try {
      return (await ipcRenderer.invoke('app:is-hosted-in-shell')) === true
    } catch {
      return false
    }
  },
  openGlobalAi: async (question?: string) => {
    try {
      const opened = (await ipcRenderer.invoke('docs:open-global-ai')) === true
      if (opened && typeof question === 'string' && question.trim()) {
        await ipcRenderer.invoke('home:ask-forward', {
          text: question,
          seq: Date.now(),
          origin: 'deep-link',
        })
      }
    } catch {
      // standalone dev: no handler, the app's own panel opens instead
    }
  },
  getAiPermissions: () => ipcRenderer.invoke('home:ai-permissions-get'),
  setAiPermissions: (mode: 'auto' | 'smart' | 'paranoid') =>
    ipcRenderer.invoke('home:ai-permissions-set', mode),
  onAiPermissionsChanged: (handler: (mode: 'auto' | 'smart' | 'paranoid') => void) => {
    const listener = (_e: Electron.IpcRendererEvent, mode: 'auto' | 'smart' | 'paranoid') =>
      handler(mode)
    ipcRenderer.on('home:ai-permissions-changed', listener)
    return () => ipcRenderer.removeListener('home:ai-permissions-changed', listener)
  },
  getAiDockState: () => ipcRenderer.invoke('home:ai-dock-get'),
  onAiDockChanged: (
    handler: (state: {
      width: number
      collapsed: boolean
      petPos: { x: number; y: number } | null
    }) => void,
  ) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      state: { width: number; collapsed: boolean; petPos: { x: number; y: number } | null },
    ) => handler(state)
    ipcRenderer.on('home:ai-dock-changed', listener)
    return () => ipcRenderer.removeListener('home:ai-dock-changed', listener)
  },
  reportAiSlotRect: (rect: { x: number; y: number; width: number; height: number }) => {
    ipcRenderer.send('docs:ai-slot-rect', rect)
  },
  onAiSlotRectRequest: (handler: () => void) => {
    const listener = () => handler()
    ipcRenderer.on('docs:ai-slot-rect-request', listener)
    return () => ipcRenderer.removeListener('docs:ai-slot-rect-request', listener)
  },
})
contextBridge.exposeInMainWorld('projectApi', projectApi)

// open documents dragged from the OS onto this tab as a new shell tab
installDropOpenBridge()
