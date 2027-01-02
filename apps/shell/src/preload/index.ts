import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { IpcRendererEvent } from 'electron'
import {
  AI_MEDIA_PROVIDERS,
  AI_PROVIDERS,
  AI_SEARCH_PROVIDERS,
  getProviderAdapter,
} from '@genoffice/ai-provider/browser'
import type { AiSettings, CodexModelCatalog } from '@genoffice/ai-provider/browser'
import { installDropOpenBridge } from '@genoffice/electron-utils/drop-open'
import type { UpdateUiState } from '../shared/update-api'
import {
  AI_CHECKPOINT_CHANNELS,
  type AiCheckpointBridgeApi,
  type AiCheckpointChangeEvent,
} from '../shared/ai-checkpoint-api'
import { normalizeMcpAuditSnapshot, type McpApprovalResolveResult } from '../shared/mcp-audit-api'
import { normalizeAiPanelPrefs } from '@genoffice/ui/ai-panel-prefs'
import { normalizeAiPermissionMode } from '@genoffice/ui/ai-permission-mode'
import type {
  AccountLoginEvent,
  AiLineageEntry,
  AiPetMenuAction,
  AskRunEvent,
  KbRecallHit,
  KbSourcesReport,
  DockNavIntent,
  AccountStatus,
  CloudProjectsSnapshot,
  DefaultAppStatus,
  DockOpenState,
  SurfaceTabInfo,
  DockPrefs,
  FolderListing,
  FolderRoot,
  SystemDirListing,
  SystemDrivesSnapshot,
  SystemSearchResult,
  SystemPreviewResult,
  MoveResult,
  AuthorNameSetting,
  DesktopMediaOpenPayload,
  HomeApi,
  HomeTabEntry,
  HomeTabsState,
  MediaInfo,
  MediaPlayerStateSnapshot,
  MediaSavePrefsPatch,
  MediaSnapshotReply,
  MediaSnapshotRequest,
  MediaStateMutationResult,
  AgentTaskResult,
  AgentTaskStatus,
  DocumentAgentTarget,
  ProxiedAppExecuteResult,
  ProxiedAppManifest,
  RecentEntry,
  RecentPage,
  RenameResult,
  RunSummary,
  TemplateInfo,
  TodoItem,
  DesktopLayout,
  DesktopLayoutSave,
  DesktopPinInfo,
  DesktopPrefs,
  DeepLinkPayload,
  TopBarHotEdgeReport,
  WindowChromeState,
  SystemPresenceSettings,
  KbScope,
  UiLanguage,
  UiTheme,
  FileSearchPage,
  FileSearchRerank,
  FileSearchSettings,
  ButlerActionResult,
  ButlerActiveContextConfigPatch,
  ButlerActiveContextState,
  ButlerApproveMissionPlanRequest,
  ButlerArchiveResult,
  ButlerAutopilotConfigPatch,
  ButlerAutopilotRunResult,
  ButlerAutopilotState,
  ButlerWorkflowCancelResponse, ButlerWorkflowDryRunResult, ButlerWorkflowResumeRequest,
  ButlerWorkflowRunRequest, ButlerWorkflowRunResponse, ButlerWorkflowSchedulePatch,
  ButlerWorkflowScheduleSaveResponse, ButlerWorkflowStudioSnapshot,
  ButlerDelegateResult,
  ButlerDeskSnapshot,
  ButlerHudState,
  ButlerMemoryExportResult,
  ButlerMemoryImportRequest,
  ButlerMemoryImportResult,
  ButlerMemoryListQuery,
  ButlerMemoryListResult,
  ButlerMemoryMutationResult,
  ButlerMemoryUpdateRequest,
  ButlerMicArbitrationPatch,
  ButlerMicArbitrationState,
  ButlerOpenDeskPayload,
  ButlerOpenTarget,
  ButlerPrefs,
  ButlerPrefsPatch,
  ButlerResolveDecisionRequest,
  ButlerResolveDecisionResult,
  ButlerRetryTaskRequest,
  ButlerSpeakRequest,
  ButlerSteerTaskRequest,
  ButlerSttTranscribeRequest,
  ButlerSttTranscribeResult,
  ButlerSubmitResult,
  ButlerTaskUpdate,
  ButlerTtsStartRequest,
  ButlerTtsStartResult,
  ButlerTtsStreamEvent,
  ButlerVoiceCloneState,
  ButlerVoiceCloneUploadRequest,
  ButlerVoiceConfig,
  ButlerVoiceConfigPatch,
  ButlerVoiceProbeRequest,
  ButlerVoiceProbeResult,
  ButlerWakePromptPayload,
  ButlerWakeSummonRequest,
  ButlerWakeSummonResult,
} from '../shared/home-api'
import type { ProjectApi } from '@genoffice/project-store'
import { HOME_CHANNELS, HOME_TAB_KINDS } from '../shared/home-api'
import { normalizeForwardedAskQuery, type PendingAskQuery } from '../shared/ask-forward'
import { normalizeAiDock } from '../shared/desktop-geometry'
import { normalizeAiPetPrefs } from '../shared/ai-pet-prefs'
import { normalizeButlerPrefs } from '../shared/butler-prefs'
import {
  BUTLER_TTS_FORMATS,
  normalizeButlerVoiceConfig,
  type ButlerTtsFormat,
} from '../shared/butler-voice-api'
import { BUTLER_VOICE_HUD_CHANNELS, type ButlerHotkeyEvent } from '../shared/butler-voice-hud-api'
import { PI_AGENT_CHANNELS } from '../shared/pi-agent-api'
import type {
  PiAgentCommandInfo,
  PiAgentConfirmReply,
  PiAgentConfirmRequest,
  PiAgentNoticePayload,
  PiAgentPromptResult,
  PiAgentStatusPayload,
  PiDiagnosticReport,
  PiEcosystemOverview,
  PiMagicMemoryEntry,
  PiPackageActionResult,
} from '../shared/pi-agent-api'
import { normalizePiAgentPrefs, type PiAgentPrefs } from '../shared/pi-agent-prefs'
import { INTEGRATIONS_CHANNELS } from '../shared/integrations-api'
import { SPLIT_CHANNELS, type SplitPaneSide, type SplitState } from '../shared/split-api'
import {
  LIVE_LINK_CHANNELS,
  type LiveLinkChangedEvent,
  type LiveLinkCheckAllResult,
  type LiveLinkHostKind,
  type LiveLinkListResult,
  type LiveLinkRefreshAllResult,
  type LiveLinkRefreshOneResult,
  type LiveLinkRegisterRequest,
  type LiveLinkRegisterResult,
} from '../shared/live-link-api'
import {
  COMPARE_CHANNELS,
  type CompareAskAiPayload,
  type CompareOpenOptions,
  type CompareResult,
  type CompareRunRequest,
  type CompareTabSource,
} from '../shared/compare-api'
import {
  TERMINAL_CHANNELS,
  type TerminalAskAiPayload,
  type TerminalBlock,
  type TerminalCommandSnippet,
  type TerminalCreateOpts,
  type TerminalDrawerRequest,
  type TerminalEvent,
  type TerminalOpenTabOpts,
  type TerminalSaveProfileInput,
  type TerminalSaveSnippetInput,
  type TerminalSessionSnapshot,
  type TerminalSessionSummary,
  type TerminalShellOption,
  type TerminalWorkspaceAction,
  type TerminalWorkspaceProfile,
  type TerminalWorkspaceSnapshot,
} from '../shared/terminal-api'
import type {
  IntegrationsApi,
  IntegrationsStatus,
  LegacySweepResult,
  SkillInstallState,
} from '../shared/integrations-api'
import type {
  FoundSkill,
  RecommendedSkill,
  ForeignSkillCandidate,
  InstalledPlugin,
} from '../shared/found-skill'
import type { TabsApi, TabSummary } from '../shared/tabs-api'
import { TABS_CHANNELS } from '../shared/tabs-api'
import type { DocumentTabKind } from '../shared/tabs-api'
import type { EditorCommandId } from '../shared/editor-commands'

const UI_LANGUAGES: readonly UiLanguage[] = [
  'zh',
  'en',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'th',
  'id',
  'ru',
  'ar',
  'pt',
  'it',
  'pl',
  'cs',
  'nl',
  'ms',
  'he',
  'hi',
  'zh-TW',
  'vi',
]

function isUiLanguage(value: unknown): value is UiLanguage {
  return UI_LANGUAGES.includes(value as UiLanguage)
}

const BOOT_ARG_PREFIX = '--genoffice-boot='

function readBootSnapshotFromArgv(
  argv: readonly string[],
): { lang: UiLanguage; onboardingSeen: boolean; theme: UiTheme } | undefined {
  const arg = argv.find((entry) => entry.startsWith(BOOT_ARG_PREFIX))
  if (!arg) return undefined
  try {
    const encoded = arg.slice(BOOT_ARG_PREFIX.length)
    // Decode base64url safely in browser/sandbox preload without relying on Node Buffer globals.
    const base64 = encoded.replaceAll('-', '+').replaceAll('_', '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const raw = JSON.parse(atob(padded)) as {
      lang?: unknown
      onboardingSeen?: unknown
      theme?: unknown
    }
    if (!isUiLanguage(raw.lang) || typeof raw.onboardingSeen !== 'boolean') return undefined
    const theme = raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : 'system'
    return { lang: raw.lang, onboardingSeen: raw.onboardingSeen, theme }
  } catch {
    return undefined
  }
}

const bootSnapshot = readBootSnapshotFromArgv(process.argv)
let firstPaintSignaled = false

const EMPTY_PAGE: RecentPage = { entries: [], total: 0, totalAll: 0 }

function asRecentPage(result: unknown): RecentPage {
  if (result && typeof result === 'object' && Array.isArray((result as RecentPage).entries)) {
    return result as RecentPage
  }
  return EMPTY_PAGE
}

const EMPTY_SEARCH: FileSearchPage = {
  hits: [],
  total: 0,
  index: { indexed: 0, pending: 0, scanning: false },
}

function asSearchPage(result: unknown): FileSearchPage {
  if (result && typeof result === 'object' && Array.isArray((result as FileSearchPage).hits)) {
    return result as FileSearchPage
  }
  return EMPTY_SEARCH
}

function normalizeDefaultAppStatus(result: unknown): DefaultAppStatus {
  const r = (result ?? {}) as Partial<DefaultAppStatus>
  const state = r.state
  return {
    state: state === 'default' || state === 'other' || state === 'unknown' ? state : 'unsupported',
    others: Array.isArray(r.others) ? r.others.filter((x) => typeof x === 'string') : [],
    manualOnly: r.manualOnly === true,
  }
}

function normalizeAuthorNameSetting(result: unknown): AuthorNameSetting {
  const r = (result ?? {}) as Partial<AuthorNameSetting>
  return {
    value: typeof r.value === 'string' ? r.value : '',
    fallback: typeof r.fallback === 'string' ? r.fallback : '',
  }
}

// a Settings request (menu click, Cmd+,) can land before Home has subscribed
const pendingOpenSettings: Array<{ section: string }> = []
ipcRenderer.on(HOME_CHANNELS.openSettings, (_event, target: { section: string }) => {
  if (ipcRenderer.listenerCount(HOME_CHANNELS.openSettings) === 1) pendingOpenSettings.push(target)
})

/**
 * A deep-link payload, validated and data-stripped to the shape the renderer
 * branches on; null when the link addresses a view the renderer does not
 * handle (palette and open are main-side). The desktop view carries no
 * parameters, so a forged extra field never survives the gate.
 */
function asRendererDeepLink(payload: unknown): DeepLinkPayload | null {
  if (!payload || typeof payload !== 'object') return null
  const p = payload as Partial<DeepLinkPayload>
  if (p.view === 'desktop') return { view: 'desktop' }
  if (p.view !== 'ask') return null
  return { view: 'ask', ...(typeof p.query === 'string' ? { query: p.query } : {}) }
}

/**
 * The pushed tab state, validated and entry-filtered: the desktop strip
 * branches on every field of an entry, so a malformed one (wrong types, an
 * unknown kind, a forged extra shape) is dropped whole rather than half-kept,
 * and a payload without a sane activeId never reaches the handler.
 */
function asSplitState(value: unknown): SplitState | null {
  if (!value || typeof value !== 'object') return null
  const r = value as Partial<SplitState>
  if (
    typeof r.leftTabId !== 'string' ||
    !r.leftTabId ||
    typeof r.rightTabId !== 'string' ||
    !r.rightTabId ||
    (r.activePane !== 'left' && r.activePane !== 'right') ||
    typeof r.ratio !== 'number' ||
    !Number.isFinite(r.ratio) ||
    typeof r.syncScroll !== 'boolean' ||
    typeof r.suspended !== 'boolean'
  ) {
    return null
  }
  return {
    leftTabId: r.leftTabId,
    rightTabId: r.rightTabId,
    activePane: r.activePane,
    ratio: r.ratio,
    syncScroll: r.syncScroll,
    suspended: r.suspended,
  }
}

function asHomeTabsState(payload: unknown): HomeTabsState | null {
  if (!payload || typeof payload !== 'object') return null
  const p = payload as Partial<HomeTabsState>
  if (!Array.isArray(p.tabs) || typeof p.activeId !== 'string' || !p.activeId) return null
  const tabs = p.tabs.filter(
    (t): t is HomeTabEntry =>
      !!t &&
      typeof t === 'object' &&
      typeof t.id === 'string' &&
      !!t.id &&
      typeof t.title === 'string' &&
      typeof t.kind === 'string' &&
      typeof t.active === 'boolean' &&
      typeof t.dirty === 'boolean' &&
      typeof t.detached === 'boolean' &&
      (HOME_TAB_KINDS as readonly string[]).includes(t.kind),
  )
  const split = asSplitState(p.split)
  return split ? { tabs, activeId: p.activeId, split } : { tabs, activeId: p.activeId }
}

// The renderer defers its first render until the locale and a few bootstrap
// IPC answers land, so a deep link or palette summon delivered right after
// did-finish-load can beat the renderer handler's own ipcRenderer.on — the
// main-process send is then lost. These module-scope subscriptions are
// attached the moment the preload evaluates and buffer such early events (a
// queue for deep links, one pending flag for palette opens) for replay when
// the renderer handler attaches; while a handler is attached (listenerCount
// above the module-scope one) events reach it directly and nothing buffers.
const pendingDeepLinks: DeepLinkPayload[] = []
ipcRenderer.on(HOME_CHANNELS.deepLink, (_event, payload: unknown) => {
  if (ipcRenderer.listenerCount(HOME_CHANNELS.deepLink) > 1) return
  const link = asRendererDeepLink(payload)
  if (link) pendingDeepLinks.push(link)
})

let paletteOpenPending = false
ipcRenderer.on(HOME_CHANNELS.paletteOpen, () => {
  if (ipcRenderer.listenerCount(HOME_CHANNELS.paletteOpen) > 1) return
  paletteOpenPending = true
})

// The tab state is the same early-event problem with a snapshot shape: only
// the latest pre-attach push needs replaying, not the queue — an older
// snapshot is always superseded by a newer one.
let pendingTabsState: HomeTabsState | null = null
ipcRenderer.on(HOME_CHANNELS.tabsChanged, (_event, payload: unknown) => {
  if (ipcRenderer.listenerCount(HOME_CHANNELS.tabsChanged) > 1) return
  const state = asHomeTabsState(payload)
  if (state) pendingTabsState = state
})

// A forwarded ask handoff (P0-2) can beat the consuming renderer's own
// handler the same way a deep link beats Home's — the overlay view is created
// by the very prefs write that accompanies the forward, so main's delivery
// can land while the view's bundle is still booting. Buffer early arrivals
// for replay on attach (a queue: two questions asked in a row are two
// handoffs, not one snapshot).
const pendingForwardedAsks: PendingAskQuery[] = []
ipcRenderer.on(HOME_CHANNELS.askForwarded, (_event, payload: unknown) => {
  if (ipcRenderer.listenerCount(HOME_CHANNELS.askForwarded) > 1) return
  const query = normalizeForwardedAskQuery(payload)
  if (query) pendingForwardedAsks.push(query)
})

// same shape, one slot instead of a queue: a help topic picked in the palette
// while the manual tab exists but its renderer is still bootstrapping (first
// open, lazy HelpScreen chunk) would otherwise fire-and-forget into no
// listener. Last write wins — the newest pick is the one the reader wants.
let helpTopicPending: string | undefined
ipcRenderer.on(HOME_CHANNELS.helpTopic, (_event, topic: unknown) => {
  if (ipcRenderer.listenerCount(HOME_CHANNELS.helpTopic) > 1) return
  if (typeof topic === 'string') helpTopicPending = topic
})

const AI_PET_MENU_ACTIONS: readonly AiPetMenuAction[] = [
  'toggle',
  'feed',
  'play',
  'sleep',
  'next-pet',
  'settings',
  'reset',
]

const homeApi: HomeApi = {
  async recents(query) {
    return asRecentPage(await ipcRenderer.invoke(HOME_CHANNELS.recents, query))
  },
  async searchFiles(query) {
    return asSearchPage(await ipcRenderer.invoke(HOME_CHANNELS.searchFiles, query))
  },
  async rerankSearch(query) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.rerankSearch, query)
    return result && typeof result === 'object' && Array.isArray((result as FileSearchRerank).order)
      ? (result as FileSearchRerank)
      : null
  },
  async getFileSearchSettings() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.getFileSearchSettings)) as FileSearchSettings
  },
  async setFileSearchSettings(patch) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.setFileSearchSettings,
      patch,
    )) as FileSearchSettings
  },
  async testFileSearchRerank(input) {
    const raw = ((await ipcRenderer.invoke(HOME_CHANNELS.testFileSearchRerank, input)) ?? {}) as {
      ok?: unknown
      error?: unknown
    }
    return raw.ok === true
      ? { ok: true }
      : { ok: false, error: typeof raw.error === 'string' ? raw.error : 'Connection failed' }
  },
  async starred(query) {
    return asRecentPage(await ipcRenderer.invoke(HOME_CHANNELS.starred, query))
  },
  async starredGroups() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.starredGroups)
    return Array.isArray(result) ? result.filter((g): g is string => typeof g === 'string') : []
  },
  async setStarredGroup(paths, group) {
    await ipcRenderer.invoke(HOME_CHANNELS.setStarredGroup, paths, group)
  },
  async statPaths(paths) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.statPaths, paths)
    return Array.isArray(result) ? (result as RecentEntry[]) : []
  },
  async toggleStar(path) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    await ipcRenderer.invoke(HOME_CHANNELS.toggleStar, path)
  },
  async openHelp(topic?: string) {
    await ipcRenderer.invoke(HOME_CHANNELS.openHelp, topic)
  },
  async runEditorCommand(kind: DocumentTabKind, command: EditorCommandId, tabId?: string) {
    await ipcRenderer.invoke(HOME_CHANNELS.runCommand, kind, command, tabId)
  },
  onHelpTopic(handler: (topic: string) => void) {
    const listener = (_event: IpcRendererEvent, topic: string) => handler(topic)
    // replay a topic that arrived before this handler attached, one microtask
    // out so it never runs inside the attach call stack
    if (helpTopicPending !== undefined) {
      const buffered = helpTopicPending
      helpTopicPending = undefined
      queueMicrotask(() => handler(buffered))
    }
    ipcRenderer.on(HOME_CHANNELS.helpTopic, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.helpTopic, listener)
  },
  // knowledge-base ask panel (handlers live in the shell main, same process
  // that owns the index and the shared ai:stream registration)
  async kbList() {
    return ipcRenderer.invoke('kb:list')
  },
  async skillsList() {
    return ipcRenderer.invoke('ai:skills-list')
  },
  async skillText(name) {
    return ipcRenderer.invoke('ai:skill-text', name)
  },
  async skillsRawText(name) {
    return ipcRenderer.invoke('ai:skill-raw-text', name)
  },
  async skillsSave(name, description, body, allowOverwrite) {
    return (await ipcRenderer.invoke('ai:skill-save', {
      name,
      description,
      body,
      allowOverwrite,
    })) as FoundSkill
  },
  async skillsForeignList() {
    return (await ipcRenderer.invoke('ai:foreign-skills')) as ForeignSkillCandidate[]
  },
  async skillsImportForeign(sourcePath) {
    return (await ipcRenderer.invoke('ai:foreign-import', sourcePath)) as FoundSkill
  },
  async pluginsList() {
    return (await ipcRenderer.invoke('ai:plugins-list')) as InstalledPlugin[]
  },
  async pluginsImportFolder() {
    return (await ipcRenderer.invoke('ai:plugin-import-folder')) as InstalledPlugin | null
  },
  async pluginsImportZip() {
    return (await ipcRenderer.invoke('ai:plugin-import-zip')) as InstalledPlugin | null
  },
  async pluginsSetEnabled(name, enabled) {
    await ipcRenderer.invoke('ai:plugin-set-enabled', name, enabled)
  },
  async pluginsRemove(name) {
    await ipcRenderer.invoke('ai:plugin-remove', name)
  },
  async openSkillsSettings() {
    await ipcRenderer.invoke('ai:open-skills-settings')
  },
  async kbSearch(query) {
    return ipcRenderer.invoke('kb:search', query)
  },
  // onlyPaths (the round scope) rides the read request: the main-side gate
  // admits a selected file the index missed
  async kbRead(path, offset, onlyPaths) {
    return ipcRenderer.invoke('kb:read', { path, offset, onlyPaths })
  },
  async kbCreateDocument(request) {
    return ipcRenderer.invoke('kb:create-document', request)
  },
  async kbEditFile(request) {
    return ipcRenderer.invoke('kb:edit-file', request)
  },
  // the confirmed flag rides only from the file-ops skill's gated executor;
  // the main side refuses a delete that arrives without it
  async kbDeleteFile(request) {
    return ipcRenderer.invoke('kb:delete-file', request)
  },
  async kbCliContext(sessionId) {
    return ipcRenderer.invoke('kb:cli-context', sessionId)
  },
  async kbRunCli(sessionId, request) {
    return ipcRenderer.invoke('kb:run-cli', { sessionId, ...request })
  },
  // the desktop loop's app-skill proxy: read tools over the other apps' open
  // windows (handlers in the shell main, mcp/app-skill-proxy.ts)
  async appSkillManifest() {
    return (await ipcRenderer.invoke('appskill:manifest')) as ProxiedAppManifest
  },
  async appSkillExecute(tool, input) {
    return (await ipcRenderer.invoke('appskill:execute', {
      tool,
      ...(input !== undefined ? { input } : {}),
    })) as ProxiedAppExecuteResult
  },
  // the dock's document-agent delegation: the main side routes the task to
  // the active document tab's headless agent and streams its live progress
  // back over `document-agent:progress`
  async documentAgentDescribe(tabId) {
    return (await ipcRenderer.invoke(
      'document-agent:describe',
      ...(tabId !== undefined ? [{ tabId }] : []),
    )) as DocumentAgentTarget | { error: string }
  },
  async documentAgentRun(task, expectedTabId, tabId) {
    return (await ipcRenderer.invoke('document-agent:run', {
      task,
      ...(expectedTabId !== undefined ? { expectedTabId } : {}),
      ...(tabId !== undefined ? { tabId } : {}),
    })) as AgentTaskResult
  },
  async documentAgentCancel() {
    return (await ipcRenderer.invoke('document-agent:cancel')) === true
  },
  async documentAgentUndo(tabId, checkpointId) {
    return (await ipcRenderer.invoke('document-agent:undo', {
      tabId,
      checkpointId,
    })) as { ok: boolean; error?: string }
  },
  onDocumentAgentProgress(listener) {
    const inner = (_event: IpcRendererEvent, payload: unknown) => {
      const event = payload as { taskId?: unknown; kind?: unknown; status?: unknown }
      if (!event || typeof event.taskId !== 'string') return
      listener({
        taskId: event.taskId,
        ...(typeof event.kind === 'string' ? { kind: event.kind } : {}),
        status: event.status as AgentTaskStatus,
      })
    }
    ipcRenderer.on('document-agent:progress', inner)
    return () => ipcRenderer.removeListener('document-agent:progress', inner)
  },
  // the dock's browser skill (charter W2b): browser:* tool calls over the
  // shell main's browserskill:execute handler (main/browser-agent.ts)
  async browserSkillExecute(tool, input) {
    return ipcRenderer.invoke('browserskill:execute', { tool, input })
  },
  // the browser's "ask AI about this" entry (W2a): an annotation push over
  // browser:ask-about. Forwarded raw — the consuming panel normalizes the
  // payload (a page-supplied shape) before it reaches any state
  onBrowserAskAbout(handler) {
    const listener = (_event: Electron.IpcRendererEvent, raw: unknown) => handler(raw as never)
    ipcRenderer.on('browser:ask-about', listener)
    return () => ipcRenderer.removeListener('browser:ask-about', listener)
  },
  // agent run records: the project-store runs API's three handlers, registered
  // by registerProjectIpc (the same registration the chat channels use)
  async appendRunEvent(args) {
    await ipcRenderer.invoke('project:appendRunEvent', args)
  },
  async listRuns(args) {
    return (await ipcRenderer.invoke('project:listRuns', args)) as RunSummary[]
  },
  async deleteRun(args) {
    await ipcRenderer.invoke('project:deleteRun', args)
  },
  async pickAttachments() {
    return ipcRenderer.invoke('files:pick')
  },
  async addAttachmentPaths(paths) {
    return ipcRenderer.invoke('files:add', paths)
  },
  async addPastedImage(data, ext) {
    return ipcRenderer.invoke('files:add-pasted-image', data, ext)
  },
  async readAttachment(path, offset, maxChars) {
    return ipcRenderer.invoke('files:read', path, offset, maxChars)
  },
  async readAttachmentImage(path) {
    return ipcRenderer.invoke('files:read-image', path)
  },
  async aiGetSettings() {
    return ipcRenderer.invoke('ai:get-settings')
  },
  async aiStream(request) {
    await ipcRenderer.invoke('ai:stream', request)
  },
  async aiStreamCancel(requestId) {
    await ipcRenderer.invoke('ai:stream-cancel', requestId)
  },
  onAiStream(handler) {
    const listener = (_event: Electron.IpcRendererEvent, chunk: unknown) => handler(chunk as never)
    ipcRenderer.on('ai:stream-chunk', listener)
    return () => ipcRenderer.removeListener('ai:stream-chunk', listener)
  },
  async aiGskStatus() {
    return ipcRenderer.invoke('ai:gsk-status')
  },
  async openAiModelSettings() {
    await ipcRenderer.invoke('ai:open-model-settings')
  },
  async openPath(path, opts) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    // Forward text (issue #56) and/or 1-based PDF page (#3228) deep-link targets.
    if (opts?.page !== undefined) {
      await ipcRenderer.invoke(HOME_CHANNELS.openPath, path, {
        ...(opts.text ? { text: opts.text } : {}),
        page: opts.page,
      })
    } else {
      await ipcRenderer.invoke(HOME_CHANNELS.openPath, path, opts?.text)
    }
  },
  async browse() {
    await ipcRenderer.invoke(HOME_CHANNELS.browse)
  },
  async newDoc(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newDoc, opts)
  },
  async newSheet(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newSheet, opts)
  },
  async newSlide(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newSlide, opts)
  },
  async newMarkdown(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newMarkdown, opts)
  },
  async newHtml(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newHtml, opts)
  },
  async newWhiteboard(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newWhiteboard, opts)
  },
  async newBrowser() {
    await ipcRenderer.invoke(HOME_CHANNELS.newBrowser)
  },
  async openMediaPlayer() {
    await ipcRenderer.invoke(HOME_CHANNELS.openMediaPlayer)
  },
  async openMediaInTab(filePath) {
    await ipcRenderer.invoke(
      HOME_CHANNELS.desktopMediaOpenInTab,
      typeof filePath === 'string' && filePath ? filePath : undefined,
    )
  },
  onDesktopMediaOpen(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      if (payload && typeof payload === 'object') handler(payload as DesktopMediaOpenPayload)
    }
    ipcRenderer.on(HOME_CHANNELS.desktopMediaOpen, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.desktopMediaOpen, listener)
  },
  async newPdf(opts) {
    await ipcRenderer.invoke(HOME_CHANNELS.newPdf, opts)
  },
  async removeRecent(paths) {
    await ipcRenderer.invoke(HOME_CHANNELS.removeRecent, paths)
  },
  async unstarPaths(paths) {
    await ipcRenderer.invoke(HOME_CHANNELS.unstarPaths, paths)
  },
  async revealPath(path) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    await ipcRenderer.invoke(HOME_CHANNELS.revealPath, path)
  },
  async renameFile(path, newName) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.renameFile, path, newName)
    return (result ?? { ok: false, error: 'Rename failed' }) as RenameResult
  },
  async duplicateFile(path) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    await ipcRenderer.invoke(HOME_CHANNELS.duplicateFile, path)
  },
  async deleteFiles(paths) {
    await ipcRenderer.invoke(HOME_CHANNELS.deleteFiles, paths)
  },
  async folderRoots() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.folderRoots)) as FolderRoot[]
  },
  async addFolderRoot() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.addFolderRoot)) as FolderRoot | null
  },
  async dropFolderRoots(paths) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dropFolderRoots, paths)) as FolderRoot[]
  },
  async removeFolderRoot(path) {
    await ipcRenderer.invoke(HOME_CHANNELS.removeFolderRoot, path)
  },
  pathForFile(file) {
    return webUtils.getPathForFile(file)
  },
  async listFolder(dir, knownMtimeMs) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.listFolder, dir, knownMtimeMs)) as FolderListing
  },
  async systemDrives(forceRefresh) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.systemDrives,
      forceRefresh === true,
    )) as SystemDrivesSnapshot
  },
  async systemListDir(dir, opts) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.systemListDir, dir, opts)) as SystemDirListing
  },
  async systemSearch(dir, opts) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.systemSearch, dir, opts)) as SystemSearchResult
  },
  async systemCancelSearch(searchId) {
    await ipcRenderer.invoke(HOME_CHANNELS.systemCancelSearch, searchId)
  },
  async systemPreviewFile(filePath) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.systemPreviewFile,
      filePath,
    )) as SystemPreviewResult
  },
  async createFolder(parent, name) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.createFolder, parent, name)) as RenameResult
  },
  async renameFolder(dir, newName) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.renameFolder, dir, newName)) as RenameResult
  },
  async movePaths(paths, targetDir, onConflict) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.movePaths,
      paths,
      targetDir,
      onConflict,
    )) as MoveResult
  },
  async deleteFolder(dir) {
    await ipcRenderer.invoke(HOME_CHANNELS.deleteFolder, dir)
  },
  onFolderChanged(handler) {
    const listener = (_event: IpcRendererEvent, dirs: unknown) => {
      if (Array.isArray(dirs)) handler(dirs.filter((d): d is string => typeof d === 'string'))
    }
    ipcRenderer.on(HOME_CHANNELS.folderChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.folderChanged, listener)
  },
  onRecentsChanged(handler) {
    const listener = () => handler()
    ipcRenderer.on(HOME_CHANNELS.recentsChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.recentsChanged, listener)
  },
  onIndexUpdated(handler) {
    const listener = () => handler()
    ipcRenderer.on(HOME_CHANNELS.indexUpdated, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.indexUpdated, listener)
  },
  async openTrash() {
    await ipcRenderer.invoke(HOME_CHANNELS.openTrash)
  },
  async getLanguage() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getLanguage)
    return isUiLanguage(result) ? result : 'zh'
  },
  async setLanguage(lang) {
    if (!isUiLanguage(lang)) throw new Error('Invalid language.')
    await ipcRenderer.invoke(HOME_CHANNELS.setLanguage, lang)
  },
  async getUpdateChannel() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getUpdateChannel)
    return result === 'beta' ? 'beta' : 'stable'
  },
  async setUpdateChannel(channel) {
    // validated inline: a runtime import from ../shared/update-api would be
    // shared with the update.ts preload entry and get split into a chunk,
    // which sandboxed preload scripts cannot load (window.aiOffice would
    // silently disappear). Preload entries must stay single-file bundles.
    if (channel !== 'stable' && channel !== 'beta') throw new Error('Invalid update channel.')
    await ipcRenderer.invoke(HOME_CHANNELS.setUpdateChannel, channel)
  },
  async accountStatus() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.accountStatus)
    return (result ?? { loggedIn: false }) as AccountStatus
  },
  async accountLogin() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.accountLogin)
    return result === true
  },
  onOpenSettings(handler) {
    const listener = (_event: IpcRendererEvent, target: { section: string }) => handler(target)
    ipcRenderer.on(HOME_CHANNELS.openSettings, listener)
    for (const target of pendingOpenSettings.splice(0)) handler(target)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.openSettings, listener)
  },
  onPaletteOpen(handler) {
    const listener = () => handler()
    ipcRenderer.on(HOME_CHANNELS.paletteOpen, listener)
    // replay a summon that arrived before this handler attached, one microtask
    // out so it never runs inside the attach call stack
    if (paletteOpenPending) {
      paletteOpenPending = false
      queueMicrotask(() => handler())
    }
    return () => ipcRenderer.removeListener(HOME_CHANNELS.paletteOpen, listener)
  },
  onDeepLink(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      const link = asRendererDeepLink(payload)
      if (link) handler(link)
    }
    ipcRenderer.on(HOME_CHANNELS.deepLink, listener)
    // replay the links that arrived before this handler attached, one microtask
    // out each (in order) so they never run inside the attach call stack
    for (const link of pendingDeepLinks.splice(0)) queueMicrotask(() => handler(link))
    return () => ipcRenderer.removeListener(HOME_CHANNELS.deepLink, listener)
  },
  onDesktopPrefsChanged(handler) {
    const listener = (_event: IpcRendererEvent, prefs: DesktopPrefs) => handler(prefs)
    ipcRenderer.on(HOME_CHANNELS.desktopPrefsChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.desktopPrefsChanged, listener)
  },
  onTodosChanged(handler) {
    const listener = (_event: IpcRendererEvent, items: TodoItem[]) => handler(items)
    ipcRenderer.on(HOME_CHANNELS.todosChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.todosChanged, listener)
  },
  async getSystemPresence() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.systemPresenceGet)) as SystemPresenceSettings
  },
  async getKbScope() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbGetScope)) as KbScope
  },
  async setKbScope(scope) {
    if (scope !== 'indexed' && scope !== 'starred' && scope !== 'folders') {
      throw new Error(`invalid kb scope: ${scope}`)
    }
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbSetScope, scope)) as KbScope
  },
  async getKbScopeFolders() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbGetScopeFolders)) as string[]
  },
  async addKbScopeFolder() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbAddScopeFolder)) as string | null
  },
  async removeKbScopeFolder(path) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbRemoveScopeFolder, path)) as string[]
  },
  onKbScopeChanged(handler: () => void) {
    const listener = () => handler()
    ipcRenderer.on(HOME_CHANNELS.kbScopeChanged, listener)
    return () => {
      ipcRenderer.removeListener(HOME_CHANNELS.kbScopeChanged, listener)
    }
  },
  async setLoginItemEnabled(enabled) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.systemPresenceSetLoginItem,
      enabled,
    )) as SystemPresenceSettings
  },
  async setCloseToTray(enabled) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.systemPresenceSetCloseToTray,
      enabled,
    )) as SystemPresenceSettings
  },
  async setGlobalHotkey(patch) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.systemPresenceSetHotkey,
      patch,
    )) as SystemPresenceSettings
  },
  async templatesList() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.templatesList)) as TemplateInfo[]
  },
  async newFromTemplate(id) {
    await ipcRenderer.invoke(HOME_CHANNELS.newFromTemplate, id)
  },
  async todosList() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.todosList)) as TodoItem[]
  },
  async todosSave(items) {
    await ipcRenderer.invoke(HOME_CHANNELS.todosSave, items)
  },
  async dropShelfList() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.dropShelfList)
    return Array.isArray(result) ? result : []
  },
  async dropShelfAdd(input) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dropShelfAdd, input)) as Awaited<
      ReturnType<NonNullable<HomeApi['dropShelfAdd']>>
    >
  },
  async dropShelfRemove(id) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dropShelfRemove, id)) as Awaited<
      ReturnType<NonNullable<HomeApi['dropShelfRemove']>>
    >
  },
  async dropShelfClear(opts) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dropShelfClear, opts)) as Awaited<
      ReturnType<NonNullable<HomeApi['dropShelfClear']>>
    >
  },
  async dropShelfOpen(id) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dropShelfOpen, id)) as Awaited<
      ReturnType<NonNullable<HomeApi['dropShelfOpen']>>
    >
  },
  async workflowsList() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.workflowsList)
    return Array.isArray(result) ? result : []
  },
  async workflowsRun(recipeId) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.workflowsRun, recipeId)) as Awaited<
      ReturnType<NonNullable<HomeApi['workflowsRun']>>
    >
  },
  async workflowsCancel(recipeId) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.workflowsCancel, recipeId)) as Awaited<
      ReturnType<NonNullable<HomeApi['workflowsCancel']>>
    >
  },
  async desktopLayout() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.desktopLayout)) as DesktopLayout
  },
  async desktopLayoutSave(layout: DesktopLayoutSave) {
    await ipcRenderer.invoke(HOME_CHANNELS.desktopLayoutSave, layout)
  },
  async desktopAddAlias(path) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.desktopAddAlias, path)
    return Array.isArray(result) ? (result as readonly string[]) : []
  },
  async desktopRemoveAlias(path) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.desktopRemoveAlias, path)
    return Array.isArray(result) ? (result as readonly string[]) : []
  },
  async desktopOpenExternal(path) {
    if (typeof path !== 'string' || !path) throw new Error('Invalid path.')
    return (await ipcRenderer.invoke(HOME_CHANNELS.desktopOpenExternal, path)) === true
  },
  async desktopPins() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.desktopPins)
    return Array.isArray(result) ? (result as DesktopPinInfo[]) : []
  },
  async desktopPinsActivate(id) {
    if (typeof id !== 'string' || !id) throw new Error('Invalid id.')
    await ipcRenderer.invoke(HOME_CHANNELS.desktopPinsActivate, id)
  },
  async setDesktopPinsVisible(visible) {
    if (typeof visible !== 'boolean') throw new Error('Invalid visibility.')
    await ipcRenderer.invoke(HOME_CHANNELS.desktopPinsSetVisible, visible)
  },
  onShowDesktop(handler) {
    const listener = () => handler()
    ipcRenderer.on(HOME_CHANNELS.showDesktop, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.showDesktop, listener)
  },
  onDesktopPinsChanged(handler) {
    const listener = (_event: IpcRendererEvent, pins: unknown) => {
      if (Array.isArray(pins)) handler(pins as DesktopPinInfo[])
    }
    ipcRenderer.on(HOME_CHANNELS.desktopPinsChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.desktopPinsChanged, listener)
  },
  onTabsChanged(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      const state = asHomeTabsState(payload)
      if (state) handler(state)
    }
    ipcRenderer.on(HOME_CHANNELS.tabsChanged, listener)
    // replay the latest state that arrived before this handler attached, one
    // microtask out so it never runs inside the attach call stack — it is a
    // full snapshot, so the newest one is all the strip ever needed
    if (pendingTabsState) {
      const state = pendingTabsState
      pendingTabsState = null
      queueMicrotask(() => handler(state))
    }
    return () => ipcRenderer.removeListener(HOME_CHANNELS.tabsChanged, listener)
  },
  async tabsActivate(id) {
    if (typeof id !== 'string' || !id) throw new Error('Invalid id.')
    await ipcRenderer.invoke(HOME_CHANNELS.tabsActivate, id)
  },
  async tabsClose(id) {
    if (typeof id !== 'string' || !id) throw new Error('Invalid id.')
    await ipcRenderer.invoke(HOME_CHANNELS.tabsClose, id)
  },
  async getAiDock() {
    return normalizeAiDock(await ipcRenderer.invoke(HOME_CHANNELS.aiDockGet))
  },
  async setAiDock(patch) {
    return normalizeAiDock(await ipcRenderer.invoke(HOME_CHANNELS.aiDockSet, patch))
  },
  onAiDockChanged(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown): void => {
      // the broadcast is main-authored, but the channel is only as trustworthy
      // as any other: a malformed payload falls back to the normalized default
      handler(normalizeAiDock(payload))
    }
    ipcRenderer.on(HOME_CHANNELS.aiDockChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.aiDockChanged, listener)
  },
  // the drawer's docked/floating shape, pushed by the overlay host when it
  // flips: docked into the docs app's reserved slot, the panel's chrome reads
  // as the app's own panel; floating at the window edge, it reads as the
  // drawer it always was
  onAskPanelEmbedded(handler) {
    const listener = (_event: IpcRendererEvent, embedded: unknown) => {
      handler(embedded === true)
    }
    ipcRenderer.on('home:ask-panel-embedded', listener)
    return () => ipcRenderer.removeListener('home:ask-panel-embedded', listener)
  },
  // the ask-intent forward between the drawer's two surfaces (P0-2): while a
  // document tab is active, the native overlay's panel copy is the only drawer
  // the person can see — a handoff starting in this renderer is routed through
  // main, which owns the live tab state the routing decision needs
  async forwardAskQuery(query) {
    await ipcRenderer.invoke(HOME_CHANNELS.askForward, query)
  },
  async forwardBrowserAskAbout(note) {
    await ipcRenderer.invoke(HOME_CHANNELS.browserAskAboutForward, note)
  },
  onForwardedAskQuery(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      const query = normalizeForwardedAskQuery(payload)
      if (query) handler(query)
    }
    ipcRenderer.on(HOME_CHANNELS.askForwarded, listener)
    // replay the handoffs that arrived before this handler attached (the
    // overlay's renderer boots while main may already have delivered), one
    // microtask out each so they never run inside the attach call stack
    for (const query of pendingForwardedAsks.splice(0)) {
      queueMicrotask(() => handler(query))
    }
    return () => ipcRenderer.removeListener(HOME_CHANNELS.askForwarded, listener)
  },
  // the ready handshake's renderer half: fire-and-forget like homeContentRect,
  // because main only uses it to arm the overlay's buffered-message flush
  askPanelReady() {
    ipcRenderer.send(HOME_CHANNELS.askPanelReady)
  },
  // the pet drag's live reports: fire-and-forget too — the view follows the
  // pointer on main, and the commit's persistence is main's store write
  aiPetDrag(report) {
    ipcRenderer.send(HOME_CHANNELS.aiPetDrag, report)
  },
  // the floating overlay panel's header-drag surface: fire-and-forget like
  // the pet drag's, same window-wide contract for the gesture's duration
  aiPanelDrag(report) {
    ipcRenderer.send(HOME_CHANNELS.askPanelDrag, report)
  },
  aiPanelResize(report) {
    return ipcRenderer.invoke(HOME_CHANNELS.askPanelResize, report)
  },
  async aiPetMenu(request) {
    const action: unknown = await ipcRenderer.invoke(HOME_CHANNELS.aiPetMenu, request)
    return typeof action === 'string' && AI_PET_MENU_ACTIONS.includes(action as AiPetMenuAction)
      ? (action as AiPetMenuAction)
      : null
  },
  async getAiPetPrefs() {
    return normalizeAiPetPrefs(await ipcRenderer.invoke(HOME_CHANNELS.aiPetGet))
  },
  async setAiPetPrefs(patch) {
    return normalizeAiPetPrefs(await ipcRenderer.invoke(HOME_CHANNELS.aiPetSet, patch))
  },
  onAiPetPrefsChanged(handler) {
    const listener = (_event: IpcRendererEvent, prefs: unknown): void => {
      handler(normalizeAiPetPrefs(prefs))
    }
    ipcRenderer.on(HOME_CHANNELS.aiPetChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.aiPetChanged, listener)
  },
  async openAiPetSettings() {
    await ipcRenderer.invoke(HOME_CHANNELS.openAiPetSettings)
  },
  async getButlerPrefs(): Promise<ButlerPrefs> {
    return normalizeButlerPrefs(await ipcRenderer.invoke(HOME_CHANNELS.butlerGet))
  },
  async setButlerPrefs(patch: ButlerPrefsPatch): Promise<ButlerPrefs> {
    return normalizeButlerPrefs(await ipcRenderer.invoke(HOME_CHANNELS.butlerSet, patch))
  },
  onButlerPrefsChanged(handler) {
    const listener = (_event: IpcRendererEvent, prefs: unknown): void => {
      handler(normalizeButlerPrefs(prefs))
    }
    ipcRenderer.on(HOME_CHANNELS.butlerChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerChanged, listener)
  },
  async butlerHudState(opts?: {
    forceBriefing?: boolean
    peek?: boolean
  }): Promise<ButlerHudState> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerHudState, opts)
  },
  async butlerSubmit(text: string): Promise<ButlerSubmitResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerSubmit, text)
  },
  async butlerOpen(target: ButlerOpenTarget): Promise<void> {
    await ipcRenderer.invoke(HOME_CHANNELS.butlerOpen, target)
  },
  butlerHide() {
    ipcRenderer.send(HOME_CHANNELS.butlerHide)
  },
  butlerResize(height: number) {
    ipcRenderer.send(HOME_CHANNELS.butlerResize, height)
  },
  onButlerTaskUpdate(handler) {
    const listener = (_event: IpcRendererEvent, update: ButlerTaskUpdate) => handler(update)
    ipcRenderer.on(HOME_CHANNELS.butlerTaskUpdate, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerTaskUpdate, listener)
  },
  onButlerShown(handler) {
    const listener = () => handler()
    ipcRenderer.on(HOME_CHANNELS.butlerShown, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerShown, listener)
  },
  onButlerSpeak(handler) {
    const listener = (_event: IpcRendererEvent, req: ButlerSpeakRequest) => handler(req)
    ipcRenderer.on(HOME_CHANNELS.butlerSpeak, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerSpeak, listener)
  },
  async butlerDeskState(): Promise<ButlerDeskSnapshot> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerDeskState)
  },
  onButlerDeskUpdated(handler) {
    const listener = (_event: IpcRendererEvent, snapshot: ButlerDeskSnapshot) => handler(snapshot)
    ipcRenderer.on(HOME_CHANNELS.butlerDeskUpdated, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerDeskUpdated, listener)
  },
  async butlerDelegate(goal: string): Promise<ButlerDelegateResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerDelegate, goal)
  },
  async butlerResolveDecision(
    req: ButlerResolveDecisionRequest,
  ): Promise<ButlerResolveDecisionResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerResolveDecision, req)
  },
  async butlerCancelMission(missionId: string): Promise<ButlerActionResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerCancelMission, missionId)
  },
  async butlerDeleteMission(missionId: string): Promise<ButlerActionResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerDeleteMission, missionId)
  },
  async butlerCancelTask(taskId: string): Promise<ButlerActionResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerCancelTask, taskId)
  },
  async butlerRetryTask(req: ButlerRetryTaskRequest): Promise<ButlerActionResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerRetryTask, req)
  },
  async butlerSteerTask(req: ButlerSteerTaskRequest): Promise<ButlerActionResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerSteerTask, req)
  },
  async butlerApproveMissionPlan(
    req: ButlerApproveMissionPlanRequest,
  ): Promise<ButlerActionResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerApprovePlan, req)
  },
  async butlerArchiveConversation(): Promise<ButlerArchiveResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerArchiveConversation)
  },
  async butlerOpenDesk(payload?: ButlerOpenDeskPayload): Promise<void> {
    await ipcRenderer.invoke(HOME_CHANNELS.butlerOpenDesk, payload)
  },
  onButlerOpenDesk(handler) {
    const listener = (_event: IpcRendererEvent, payload: ButlerOpenDeskPayload) => handler(payload)
    ipcRenderer.on(HOME_CHANNELS.butlerOpenDesk, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerOpenDesk, listener)
  },
  async butlerMemoryList(query?: ButlerMemoryListQuery): Promise<ButlerMemoryListResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerMemoryList, query)
  },
  async butlerMemoryUpdate(req: ButlerMemoryUpdateRequest): Promise<ButlerMemoryMutationResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerMemoryUpdate, req)
  },
  async butlerMemoryDelete(id: string): Promise<ButlerMemoryMutationResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerMemoryDelete, id)
  },
  async butlerMemoryExport(): Promise<ButlerMemoryExportResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerMemoryExport)
  },
  async butlerMemoryImport(req: ButlerMemoryImportRequest): Promise<ButlerMemoryImportResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerMemoryImport, req)
  },
  async butlerAutopilotState(): Promise<ButlerAutopilotState> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerAutopilotState)
  },
  async butlerAutopilotSave(patch: ButlerAutopilotConfigPatch): Promise<ButlerAutopilotState> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerAutopilotSave, patch)
  },
  async butlerAutopilotRunNow(): Promise<ButlerAutopilotRunResult> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerAutopilotRunNow)
  },
  async butlerAutopilotCancel(): Promise<{
    ok: boolean
    cancelled: boolean
    state: ButlerAutopilotState
  }> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerAutopilotCancel)
  },
  onButlerAutopilotUpdated(handler) {
    const listener = (_event: IpcRendererEvent, state: ButlerAutopilotState) => handler(state)
    ipcRenderer.on(HOME_CHANNELS.butlerAutopilotUpdated, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerAutopilotUpdated, listener)
  },
  async butlerActiveContextGet(): Promise<ButlerActiveContextState> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerActiveContextGet)
  },
  async butlerActiveContextSet(
    patch: ButlerActiveContextConfigPatch,
  ): Promise<ButlerActiveContextState> {
    return ipcRenderer.invoke(HOME_CHANNELS.butlerActiveContextSet, patch)
  },
  butlerPlaybookList: () => ipcRenderer.invoke(HOME_CHANNELS.butlerPlaybookList),
  butlerPlaybookSave: (input) => ipcRenderer.invoke(HOME_CHANNELS.butlerPlaybookSave, input),
  butlerPlaybookDelete: (id) => ipcRenderer.invoke(HOME_CHANNELS.butlerPlaybookDelete, id),
  butlerPlaybookExport: () => ipcRenderer.invoke(HOME_CHANNELS.butlerPlaybookExport),
  butlerPlaybookImport: (req) => ipcRenderer.invoke(HOME_CHANNELS.butlerPlaybookImport, req),
  butlerPlaybookMatch: (query) => ipcRenderer.invoke(HOME_CHANNELS.butlerPlaybookMatch, query),
  butlerVoiceHud: {
    getHotkeyStatus: () => ipcRenderer.invoke(BUTLER_VOICE_HUD_CHANNELS.hotkeyStatus),
    setHotkeyConfig: (p) => ipcRenderer.invoke(BUTLER_VOICE_HUD_CHANNELS.hotkeySet, p),
    releaseHotkey: (r) => ipcRenderer.invoke(BUTLER_VOICE_HUD_CHANNELS.hotkeyRelease, r),
    onHotkeyEvent: (h) => { const fn = (_e: IpcRendererEvent, ev: ButlerHotkeyEvent): void => h(ev); ipcRenderer.on(BUTLER_VOICE_HUD_CHANNELS.hotkeyEvent, fn); return () => ipcRenderer.removeListener(BUTLER_VOICE_HUD_CHANNELS.hotkeyEvent, fn) },
    previewClip: (o) => ipcRenderer.invoke(BUTLER_VOICE_HUD_CHANNELS.clipPreview, o),
    attachClip: (promptText, clipId) => ipcRenderer.invoke(BUTLER_VOICE_HUD_CHANNELS.clipAttach, { promptText, clipId }),
    clearClip: () => ipcRenderer.invoke(BUTLER_VOICE_HUD_CHANNELS.clipClear),
    speakOfflineSapi: (r) => ipcRenderer.invoke(BUTLER_VOICE_HUD_CHANNELS.sapiSpeak, r),
    stopOfflineSapi: (id) => ipcRenderer.invoke(BUTLER_VOICE_HUD_CHANNELS.sapiStop, id),
  },
  async butlerWorkflowState(): Promise<ButlerWorkflowStudioSnapshot> { return ipcRenderer.invoke(HOME_CHANNELS.butlerWorkflowState) },
  async butlerWorkflowDryRun(req: ButlerWorkflowRunRequest): Promise<ButlerWorkflowDryRunResult> { return ipcRenderer.invoke(HOME_CHANNELS.butlerWorkflowDryRun, req) },
  async butlerWorkflowRun(req: ButlerWorkflowRunRequest): Promise<ButlerWorkflowRunResponse> { return ipcRenderer.invoke(HOME_CHANNELS.butlerWorkflowRun, req) },
  async butlerWorkflowResume(req: ButlerWorkflowResumeRequest): Promise<ButlerWorkflowRunResponse> { return ipcRenderer.invoke(HOME_CHANNELS.butlerWorkflowResume, req) },
  async butlerWorkflowCancel(): Promise<ButlerWorkflowCancelResponse> { return ipcRenderer.invoke(HOME_CHANNELS.butlerWorkflowCancel) },
  async butlerWorkflowScheduleSave(patch: ButlerWorkflowSchedulePatch): Promise<ButlerWorkflowScheduleSaveResponse> { return ipcRenderer.invoke(HOME_CHANNELS.butlerWorkflowScheduleSave, patch) },
  onButlerWorkflowUpdated(handler) {
    const listener = (_event: IpcRendererEvent, snapshot: ButlerWorkflowStudioSnapshot) => handler(snapshot)
    ipcRenderer.on(HOME_CHANNELS.butlerWorkflowUpdated, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerWorkflowUpdated, listener)
  },
  async getButlerVoiceConfig(): Promise<ButlerVoiceConfig> {
    return normalizeButlerVoiceConfig(await ipcRenderer.invoke(HOME_CHANNELS.butlerVoiceGet))
  },
  async setButlerVoiceConfig(patch: ButlerVoiceConfigPatch): Promise<ButlerVoiceConfig> {
    return normalizeButlerVoiceConfig(await ipcRenderer.invoke(HOME_CHANNELS.butlerVoiceSet, patch))
  },
  onButlerVoiceConfigChanged(handler) {
    const listener = (_event: IpcRendererEvent, config: unknown): void => {
      handler(normalizeButlerVoiceConfig(config))
    }
    ipcRenderer.on(HOME_CHANNELS.butlerVoiceChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerVoiceChanged, listener)
  },
  async butlerVoiceProbe(req?: ButlerVoiceProbeRequest): Promise<ButlerVoiceProbeResult> {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.butlerVoiceProbe,
      req ?? {},
    )) as ButlerVoiceProbeResult
  },
  async butlerVoiceTranscribe(
    req: ButlerSttTranscribeRequest,
  ): Promise<ButlerSttTranscribeResult> {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.butlerVoiceTranscribe,
      req,
    )) as ButlerSttTranscribeResult
  },
  async butlerVoiceTtsStart(req: ButlerTtsStartRequest): Promise<ButlerTtsStartResult> {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.butlerVoiceTtsStart,
      req,
    )) as ButlerTtsStartResult
  },
  async butlerVoiceTtsStop(requestId?: string): Promise<void> {
    await ipcRenderer.invoke(HOME_CHANNELS.butlerVoiceTtsStop, requestId)
  },
  onButlerVoiceTtsEvent(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown): void => {
      if (!payload || typeof payload !== 'object') return
      const raw = payload as Partial<ButlerTtsStreamEvent>
      if (typeof raw.requestId !== 'string' || !raw.requestId) return
      if (raw.type !== 'chunk' && raw.type !== 'done' && raw.type !== 'error') return
      const rawChunk: unknown = raw.chunk
      let chunk: Uint8Array | undefined
      if (rawChunk instanceof Uint8Array) {
        chunk = rawChunk
      } else if (rawChunk instanceof ArrayBuffer) {
        chunk = new Uint8Array(rawChunk)
      } else if (ArrayBuffer.isView(rawChunk)) {
        chunk = new Uint8Array(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength)
      }
      handler({
        requestId: raw.requestId,
        type: raw.type,
        ...(chunk ? { chunk } : {}),
        ...(typeof raw.contentType === 'string' && raw.contentType
          ? { contentType: raw.contentType }
          : {}),
        ...(typeof raw.format === 'string' &&
        (BUTLER_TTS_FORMATS as readonly string[]).includes(raw.format)
          ? { format: raw.format as ButlerTtsFormat }
          : {}),
        ...(typeof raw.fallbackSystem === 'boolean'
          ? { fallbackSystem: raw.fallbackSystem }
          : {}),
        ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
      })
    }
    ipcRenderer.on(HOME_CHANNELS.butlerVoiceTtsEvent, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerVoiceTtsEvent, listener)
  },
  async butlerVoiceCloneGet(): Promise<ButlerVoiceCloneState> {
    return (await ipcRenderer.invoke(HOME_CHANNELS.butlerVoiceCloneGet)) as ButlerVoiceCloneState
  },
  async butlerVoiceCloneSet(req: ButlerVoiceCloneUploadRequest): Promise<ButlerVoiceConfig> {
    return normalizeButlerVoiceConfig(
      await ipcRenderer.invoke(HOME_CHANNELS.butlerVoiceCloneSet, req),
    )
  },
  async butlerVoiceCloneClear(): Promise<ButlerVoiceConfig> {
    return normalizeButlerVoiceConfig(await ipcRenderer.invoke(HOME_CHANNELS.butlerVoiceCloneClear))
  },
  async butlerVoiceWakeSummon(req: ButlerWakeSummonRequest): Promise<ButlerWakeSummonResult> {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.butlerVoiceWakeSummon,
      req,
    )) as ButlerWakeSummonResult
  },
  onButlerVoiceWakePrompt(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown): void => {
      if (!payload || typeof payload !== 'object') return
      const raw = payload as Partial<ButlerWakePromptPayload>
      handler({
        autoListen: raw.autoListen === true,
        wakeAck: raw.wakeAck === true,
      })
    }
    ipcRenderer.on(HOME_CHANNELS.butlerVoiceWakePrompt, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerVoiceWakePrompt, listener)
  },
  reportButlerVoiceArbitration(patch: ButlerMicArbitrationPatch) {
    if (!patch || typeof patch !== 'object') return
    ipcRenderer.send(HOME_CHANNELS.butlerVoiceArbitration, patch)
  },
  onButlerVoiceArbitration(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown): void => {
      if (!payload || typeof payload !== 'object') return
      const raw = payload as Partial<ButlerMicArbitrationState>
      handler({
        deskMicActive: raw.deskMicActive === true,
        ttsSpeaking: raw.ttsSpeaking === true,
        updatedAt:
          typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
            ? raw.updatedAt
            : Date.now(),
        ...(typeof raw.liveCallEndedAt === 'number' && Number.isFinite(raw.liveCallEndedAt)
          ? { liveCallEndedAt: raw.liveCallEndedAt }
          : {}),
      })
    }
    ipcRenderer.on(HOME_CHANNELS.butlerVoiceArbitration, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.butlerVoiceArbitration, listener)
  },
  // the loop's pub/sub backbone: Home's loop publishes run events, the
  // mirror mounts subscribe — a closed mount never receives one
  askRunEvent(event) {
    ipcRenderer.send(HOME_CHANNELS.askRunEvent, event)
  },
  onAskRunEvent(handler) {
    const listener = (_event: IpcRendererEvent, payload: AskRunEvent) => handler(payload)
    ipcRenderer.on(HOME_CHANNELS.askRunEvent, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.askRunEvent, listener)
  },
  async askRunSnapshot(sessionKey) {
    return ipcRenderer.invoke(HOME_CHANNELS.askRunSnapshot, sessionKey)
  },
  async getActiveAskSession() {
    return ipcRenderer.invoke(HOME_CHANNELS.askActiveSessionGet)
  },
  async setActiveAskSession(target) {
    return ipcRenderer.invoke(HOME_CHANNELS.askActiveSessionSet, target)
  },
  async askRunQuestion(query) {
    await ipcRenderer.invoke(HOME_CHANNELS.askRunQuestion, query)
  },
  onAskRunQuestion(handler) {
    const listener = (_event: IpcRendererEvent, query: PendingAskQuery) => handler(query)
    ipcRenderer.on(HOME_CHANNELS.askRunQuestion, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.askRunQuestion, listener)
  },
  onSelectionChanged(handler) {
    const listener = (_event: IpcRendererEvent, text: string) => handler(text)
    ipcRenderer.on(HOME_CHANNELS.selectionChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.selectionChanged, listener)
  },
  // the doc-mode dock overlay's hot-edge reports: fire-and-forget like the
  // pet drag's, because the overlay's state machine only consumes the flags
  dockHotEdge(report) {
    ipcRenderer.send(HOME_CHANNELS.dockHotEdge, report)
  },
  async getWindowChromeState() {
    const raw: unknown = await ipcRenderer.invoke(HOME_CHANNELS.windowChromeState)
    return (
      asWindowChromeState(raw) ?? {
        maximized: false,
        fullScreen: false,
        autoHideEnabled: true,
        autoHideActive: false,
        revealed: false,
      }
    )
  },
  onWindowChromeStateChanged(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      const state = asWindowChromeState(payload)
      if (state) handler(state)
    }
    ipcRenderer.on(HOME_CHANNELS.windowChromeStateChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.windowChromeStateChanged, listener)
  },
  topBarHotEdge(report: TopBarHotEdgeReport) {
    ipcRenderer.send(HOME_CHANNELS.topBarHotEdge, report)
  },
  // a routed dock action: invoke (main validates, activates Home and
  // delivers the intent there) — the round trip is the click's ack
  async dockAction(intent) {
    await ipcRenderer.invoke(HOME_CHANNELS.dockAction, intent)
  },
  onDockNav(handler) {
    const listener = (_event: IpcRendererEvent, intent: unknown) => {
      // main-authored and validated before the send; the branch is defense
      // in depth for a malformed payload, same guard as every push
      if (
        intent &&
        typeof intent === 'object' &&
        typeof (intent as DockNavIntent).kind === 'string'
      ) {
        handler(intent as DockNavIntent)
      }
    }
    ipcRenderer.on(HOME_CHANNELS.dockNav, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.dockNav, listener)
  },
  // the mount-time pull of a dock-nav intent that beat this renderer's
  // subscription: main answers the buffered intent once, null when none
  async takeDockNavPending() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dockNavPending)) as DockNavIntent | null
  },
  // the dock's own prefs (Settings > Dock): read/persist like the aiDock pair,
  // the settled write broadcast to every dock renderer
  async getDockPrefs() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dockPrefsGet)) as DockPrefs
  },
  async setDockPrefs(patch) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dockPrefsSet, patch)) as DockPrefs
  },
  onDockPrefsChanged(handler) {
    const listener = (_event: IpcRendererEvent, prefs: unknown) => {
      // main-authored and normalized before the send; the guard is defense
      // in depth, same as every push
      if (prefs && typeof prefs === 'object') handler(prefs as DockPrefs)
    }
    ipcRenderer.on(HOME_CHANNELS.dockPrefsChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.dockPrefsChanged, listener)
  },
  // the AI panel's global permission mode (auto / smart / paranoid): one
  // posture for the app, persisted and broadcast like the dock prefs; both
  // panel mounts follow the same value
  async getAiPermissions() {
    return normalizeAiPermissionMode(await ipcRenderer.invoke(HOME_CHANNELS.aiPermissionsGet))
  },
  async setAiPermissions(mode) {
    return normalizeAiPermissionMode(await ipcRenderer.invoke(HOME_CHANNELS.aiPermissionsSet, mode))
  },
  onAiPermissionsChanged(handler) {
    const listener = (_event: IpcRendererEvent, mode: unknown): void => {
      // the broadcast is main-authored, but the channel is only as
      // trustworthy as any other: a malformed mode clamps to the default
      handler(normalizeAiPermissionMode(mode))
    }
    ipcRenderer.on(HOME_CHANNELS.aiPermissionsChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.aiPermissionsChanged, listener)
  },
  // the app-session tool-allow set (the confirm card's Always allow (this session)):
  // per-call consult and fire-and-forget record, both main-side memory
  async aiSessionAllowHas(tool) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.aiSessionAllowHas, tool)) === true
  },
  async aiSessionAllowAdd(tool) {
    await ipcRenderer.invoke(HOME_CHANNELS.aiSessionAllowAdd, tool)
  },
  async piAgentPrefsGet() {
    return normalizePiAgentPrefs(await ipcRenderer.invoke(PI_AGENT_CHANNELS.prefsGet))
  },
  async piAgentPrefsSet(patch) {
    return normalizePiAgentPrefs(await ipcRenderer.invoke(PI_AGENT_CHANNELS.prefsSet, patch))
  },
  onPiAgentPrefsChanged(handler) {
    const listener = (_event: IpcRendererEvent, prefs: unknown): void => {
      handler(normalizePiAgentPrefs(prefs) as PiAgentPrefs)
    }
    ipcRenderer.on(PI_AGENT_CHANNELS.prefsChanged, listener)
    return () => ipcRenderer.removeListener(PI_AGENT_CHANNELS.prefsChanged, listener)
  },
  async piAgentPrompt(req) {
    return (await ipcRenderer.invoke(PI_AGENT_CHANNELS.prompt, req)) as PiAgentPromptResult
  },
  async piAgentAbort(sessionKey) {
    return (await ipcRenderer.invoke(PI_AGENT_CHANNELS.abort, sessionKey)) === true
  },
  async piAgentListCommands() {
    return (await ipcRenderer.invoke(PI_AGENT_CHANNELS.commandsList)) as PiAgentCommandInfo[]
  },
  onPiAgentConfirmRequest(handler) {
    const listener = (_event: IpcRendererEvent, req: PiAgentConfirmRequest): void => {
      handler(req)
    }
    ipcRenderer.on(PI_AGENT_CHANNELS.confirmRequest, listener)
    return () => ipcRenderer.removeListener(PI_AGENT_CHANNELS.confirmRequest, listener)
  },
  async piAgentConfirmReply(reply: PiAgentConfirmReply) {
    return (await ipcRenderer.invoke(PI_AGENT_CHANNELS.confirmReply, reply)) === true
  },
  onPiAgentStatus(handler) {
    const listener = (_event: IpcRendererEvent, status: PiAgentStatusPayload): void => {
      handler(status)
    }
    ipcRenderer.on(PI_AGENT_CHANNELS.statusEvent, listener)
    return () => ipcRenderer.removeListener(PI_AGENT_CHANNELS.statusEvent, listener)
  },
  onPiAgentNotice(handler) {
    const listener = (_event: IpcRendererEvent, notice: PiAgentNoticePayload): void => {
      handler(notice)
    }
    ipcRenderer.on(PI_AGENT_CHANNELS.noticeEvent, listener)
    return () => ipcRenderer.removeListener(PI_AGENT_CHANNELS.noticeEvent, listener)
  },
  async piAgentEcosystemOverview() {
    return (await ipcRenderer.invoke(PI_AGENT_CHANNELS.ecosystemOverview)) as PiEcosystemOverview
  },
  async piAgentPackageInstall(source) {
    return (await ipcRenderer.invoke(
      PI_AGENT_CHANNELS.packageInstall,
      source,
    )) as PiPackageActionResult
  },
  async piAgentPackageRemove(source) {
    return (await ipcRenderer.invoke(
      PI_AGENT_CHANNELS.packageRemove,
      source,
    )) as PiPackageActionResult
  },
  async piAgentPackageUpdate(source) {
    return (await ipcRenderer.invoke(
      PI_AGENT_CHANNELS.packageUpdate,
      source,
    )) as PiPackageActionResult
  },
  async piAgentReload() {
    await ipcRenderer.invoke(PI_AGENT_CHANNELS.reload)
  },
  async piAgentMemoriesList(opts) {
    return (await ipcRenderer.invoke(PI_AGENT_CHANNELS.memoriesList, opts)) as PiMagicMemoryEntry[]
  },
  async piAgentMemoryDelete(id) {
    return (await ipcRenderer.invoke(PI_AGENT_CHANNELS.memoryDelete, id)) as { ok: boolean }
  },
  async piAgentRunDiagnostics() {
    return (await ipcRenderer.invoke(PI_AGENT_CHANNELS.runDiagnostics)) as PiDiagnosticReport
  },
  // the AI lineage pair: the panel records "this document came from an AI
  // task" when a create_document run succeeds, and the doc-bound panel asks
  // for a path's entry on activation (the continuity seed's source)
  async aiLineageRecord(entry) {
    await ipcRenderer.invoke(HOME_CHANNELS.aiLineageRecord, entry)
  },
  async aiLineageGet(path) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.aiLineageGet, path)) as AiLineageEntry | null
  },
  // the Knowledge Base center: the corpus management surface
  async kbSources() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbSources)) as KbSourcesReport
  },
  async kbRecallTest(query) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbRecallTest, query)) as KbRecallHit[]
  },
  async kbReindex(request) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbReindex, request)) as { removed: number }
  },
  async kbPickSourceFiles() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbPickSourceFiles)) as string[]
  },
  async kbExportChat(request) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbExportChat, request)) as {
      ok: boolean
      canceled?: boolean
      path?: string
      error?: string
    }
  },
  async kbExportAllChats(request) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.kbExportAllChats, request)) as {
      ok: boolean
      canceled?: boolean
      path?: string
      count?: number
      error?: string
    }
  },
  // Home's open-target report, fire-and-forget on change only: main caches
  // it and pushes the cached state to the doc-mode overlay's dock renderer
  reportDockOpen(state) {
    ipcRenderer.send(HOME_CHANNELS.dockOpenReport, state)
  },
  onDockOpen(handler) {
    const listener = (_event: IpcRendererEvent, state: unknown) => {
      if (state && typeof state === 'object') handler(state as DockOpenState)
    }
    ipcRenderer.on(HOME_CHANNELS.dockOpen, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.dockOpen, listener)
  },
  async takeDockOpen() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.dockOpenGet)) as DockOpenState
  },
  // main asks the Home surface to open a folder view (the shell:open_folder
  // tool's other half): the payload is the directory path, guarded to a
  // string like every push
  onOpenFolder(handler) {
    const listener = (_event: IpcRendererEvent, dir: unknown) => {
      if (typeof dir === 'string' && dir) handler(dir)
    }
    ipcRenderer.on(HOME_CHANNELS.openFolder, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.openFolder, listener)
  },
  // the live surface context: both panel mounts pull this per send to feed
  // the agent loop's "current surface" prompt section
  async getSurfaceTabs() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.surfaceTabs)
    return Array.isArray(result) ? (result as SurfaceTabInfo[]) : []
  },
  homeContentRect(rect) {
    ipcRenderer.send(HOME_CHANNELS.contentRect, rect)
  },
  async desktopPrefs() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.desktopPrefs)) as DesktopPrefs
  },
  async desktopPrefsSave(prefs) {
    await ipcRenderer.invoke(HOME_CHANNELS.desktopPrefsSave, prefs)
  },
  async wallpaperImage(id) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.wallpaperImage, id)) as string
  },
  async wallpaperPickCustom() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.wallpaperPickCustom)) as string
  },
  onAccountLogin(handler) {
    const listener = (_event: IpcRendererEvent, ev: AccountLoginEvent) => handler(ev)
    ipcRenderer.on(HOME_CHANNELS.accountLoginEvent, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.accountLoginEvent, listener)
  },
  async openLoginUrl() {
    await ipcRenderer.invoke(HOME_CHANNELS.accountLoginOpenUrl)
  },
  async accountLogout() {
    await ipcRenderer.invoke(HOME_CHANNELS.accountLogout)
  },
  async getAppVersion() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getAppVersion)
    return typeof result === 'string' ? result : ''
  },
  async getUpdateState() {
    const result: unknown = await ipcRenderer.invoke('update:get-state')
    return (result as UpdateUiState | null) ?? null
  },
  async openUpdateDialog() {
    const result: unknown = await ipcRenderer.invoke('update:open-for-update')
    return result === true
  },
  onUpdateStateChanged(handler: (state: UpdateUiState) => void) {
    const listener = (_e: IpcRendererEvent, state: UpdateUiState) => handler(state)
    ipcRenderer.on('update:state-changed', listener)
    return () => ipcRenderer.removeListener('update:state-changed', listener)
  },
  async onboardingSeen() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.onboardingSeen)
    return result === true
  },
  async setOnboardingSeen() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.setOnboardingSeen)
    return result === true
  },
  async getTheme() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getTheme)
    return result === 'dark' || result === 'light' ? result : 'system'
  },
  async setTheme(theme) {
    if (theme !== 'light' && theme !== 'dark' && theme !== 'system')
      throw new Error('Invalid theme.')
    await ipcRenderer.invoke(HOME_CHANNELS.setTheme, theme)
  },
  setTitleBarDark(dark) {
    ipcRenderer.send(HOME_CHANNELS.titleBarDark, dark === true)
  },
  async getDocumentTheme() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getDocumentTheme)
    return result === 'dark' || result === 'light' ? result : 'follow'
  },
  async setDocumentTheme(theme) {
    if (theme !== 'light' && theme !== 'dark' && theme !== 'follow')
      throw new Error('Invalid document theme.')
    await ipcRenderer.invoke(HOME_CHANNELS.setDocumentTheme, theme)
  },
  async getAutoSaveDefault() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getAutoSaveDefault)
    const r = result as { on?: unknown; updatedAt?: unknown } | null
    return {
      on: r?.on === true,
      updatedAt: typeof r?.updatedAt === 'number' ? r.updatedAt : 0,
    }
  },
  async getTabSleepEnabled() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getTabSleepEnabled)
    return result !== false
  },
  async setTabSleepEnabled(on) {
    if (typeof on !== 'boolean') throw new Error('Invalid tab sleep setting.')
    await ipcRenderer.invoke(HOME_CHANNELS.setTabSleepEnabled, on)
  },
  async getExcludedFolders() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getExcludedFolders)
    return Array.isArray(result) ? (result as string[]) : []
  },
  async setExcludedFolders(paths) {
    if (!Array.isArray(paths)) throw new Error('Invalid excluded folders list.')
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.setExcludedFolders, paths)
    return Array.isArray(result) ? (result as string[]) : []
  },
  async pickExcludedFolder() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.pickExcludedFolder)
    return typeof result === 'string' ? result : null
  },
  async setAutoSaveDefault(on) {
    if (typeof on !== 'boolean') throw new Error('Invalid AutoSave default.')
    await ipcRenderer.invoke(HOME_CHANNELS.setAutoSaveDefault, on)
  },
  async getCsvImportLimit() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getCsvImportLimit)
    return typeof result === 'number' ? result : 0
  },
  async setCsvImportLimit(mb) {
    if (typeof mb !== 'number' || !Number.isInteger(mb))
      throw new Error('Invalid CSV import limit.')
    await ipcRenderer.invoke(HOME_CHANNELS.setCsvImportLimit, mb)
  },
  async getMcpStatus() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getMcpStatus)
    const r = result as {
      running?: unknown
      enabled?: unknown
      port?: unknown
      background?: unknown
      logging?: unknown
      url?: unknown
      capabilities?: unknown
      error?: unknown
    } | null
    return {
      running: r?.running === true,
      enabled: r?.enabled === true,
      port: typeof r?.port === 'number' ? r.port : 3093,
      background: r?.background === true,
      logging: r?.logging === true,
      url: typeof r?.url === 'string' ? r.url : null,
      capabilities: Array.isArray(r?.capabilities)
        ? r.capabilities.filter((c): c is string => typeof c === 'string')
        : ['docs'],
      ...(typeof r?.error === 'string' ? { error: r.error } : {}),
    }
  },
  async setMcpSettings(patch: {
    enabled?: boolean
    port?: number
    background?: boolean
    logging?: boolean
  }) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.setMcpSettings, patch)
    const r = result as {
      running?: unknown
      enabled?: unknown
      port?: unknown
      background?: unknown
      logging?: unknown
      url?: unknown
      capabilities?: unknown
      error?: unknown
    } | null
    return {
      running: r?.running === true,
      enabled: r?.enabled === true,
      port: typeof r?.port === 'number' ? r.port : 3093,
      background: r?.background === true,
      logging: r?.logging === true,
      url: typeof r?.url === 'string' ? r.url : null,
      capabilities: Array.isArray(r?.capabilities)
        ? r.capabilities.filter((c): c is string => typeof c === 'string')
        : ['docs'],
      ...(typeof r?.error === 'string' ? { error: r.error } : {}),
    }
  },
  async getMcpLogs() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getMcpLogs)
    return Array.isArray(result) ? result.filter((l): l is string => typeof l === 'string') : []
  },
  async clearMcpLogs() {
    await ipcRenderer.invoke(HOME_CHANNELS.clearMcpLogs)
  },
  async openMcpLogFile() {
    await ipcRenderer.invoke(HOME_CHANNELS.openMcpLogFile)
  },
  async getMcpAuditSnapshot() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getMcpAuditSnapshot)
    return normalizeMcpAuditSnapshot(result)
  },
  async clearMcpAudit() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.clearMcpAudit)
    return normalizeMcpAuditSnapshot(result)
  },
  async setMcpApprovalMode(mode) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.setMcpApprovalMode, mode)
    return normalizeMcpAuditSnapshot(result)
  },
  async resolveMcpApproval(approvalId, decision) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.resolveMcpApproval, {
      approvalId,
      decision,
    })) as McpApprovalResolveResult
  },
  async denyAllMcpApprovals(reason) {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.denyAllMcpApprovals, reason)
    return typeof result === 'number' ? result : 0
  },
  onMcpAuditChanged(handler) {
    const listener = (_event: IpcRendererEvent, snapshot: unknown) => {
      handler(normalizeMcpAuditSnapshot(snapshot))
    }
    ipcRenderer.on(HOME_CHANNELS.mcpAuditChanged, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.mcpAuditChanged, listener)
  },
  async getAnalyticsEnabled() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getAnalyticsEnabled)
    return result !== false
  },
  async setAnalyticsEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw new Error('Invalid analytics consent.')
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.setAnalyticsEnabled, enabled)
    return result === true
  },
  async getAuthorName() {
    return normalizeAuthorNameSetting(await ipcRenderer.invoke(HOME_CHANNELS.getAuthorName))
  },
  async setAuthorName(value) {
    return normalizeAuthorNameSetting(await ipcRenderer.invoke(HOME_CHANNELS.setAuthorName, value))
  },
  async getAiPanelPrefs() {
    return normalizeAiPanelPrefs(await ipcRenderer.invoke(HOME_CHANNELS.getAiPanelPrefs))
  },
  async setAiPanelPrefs(patch) {
    return normalizeAiPanelPrefs(await ipcRenderer.invoke(HOME_CHANNELS.setAiPanelPrefs, patch))
  },
  onAiPanelPrefsChanged(handler) {
    const listener = (_event: IpcRendererEvent, prefs: unknown) =>
      handler(normalizeAiPanelPrefs(prefs))
    ipcRenderer.on('app:ai-panel-prefs-changed', listener)
    return () => ipcRenderer.removeListener('app:ai-panel-prefs-changed', listener)
  },
  async getDefaultSaveDir() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.getDefaultSaveDir)
    return typeof result === 'string' ? result : ''
  },
  async getDefaultAppStatus() {
    return normalizeDefaultAppStatus(await ipcRenderer.invoke(HOME_CHANNELS.getDefaultAppStatus))
  },
  async setDefaultApp() {
    return normalizeDefaultAppStatus(await ipcRenderer.invoke(HOME_CHANNELS.setDefaultApp))
  },
  async pickDefaultSaveDir() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.pickDefaultSaveDir)
    return typeof result === 'string' && result ? result : null
  },
  onThemeChanged(handler) {
    const listener = (_event: Electron.IpcRendererEvent, theme: unknown) => {
      if (theme === 'light' || theme === 'dark' || theme === 'system') handler(theme)
    }
    ipcRenderer.on('app:theme-changed', listener)
    return () => ipcRenderer.removeListener('app:theme-changed', listener)
  },
  onDocumentThemeChanged(handler) {
    const listener = (_event: Electron.IpcRendererEvent, theme: unknown) => {
      if (theme === 'light' || theme === 'dark' || theme === 'follow') handler(theme)
    }
    ipcRenderer.on('app:document-theme-changed', listener)
    return () => ipcRenderer.removeListener('app:document-theme-changed', listener)
  },
  async openGenTeam() {
    await ipcRenderer.invoke(HOME_CHANNELS.openGenTeam)
  },
  async openCreditUsage() {
    await ipcRenderer.invoke(HOME_CHANNELS.openCreditUsage)
  },
  async openGitHubRepo() {
    await ipcRenderer.invoke(HOME_CHANNELS.openGitHubRepo)
  },
  async githubStars() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.githubStars)
    return typeof result === 'number' && Number.isFinite(result) ? result : null
  },
  async starPromptShouldShow() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.starPromptShouldShow)
    const raw = (result ?? {}) as { show?: unknown; docOpens?: unknown }
    return {
      show: raw.show === true,
      docOpens:
        typeof raw.docOpens === 'number' && Number.isFinite(raw.docOpens) ? raw.docOpens : 0,
    }
  },
  async starPromptAction(action) {
    if (action !== 'starred' && action !== 'later') throw new Error('Invalid star prompt action.')
    await ipcRenderer.invoke(HOME_CHANNELS.starPromptAction, action)
  },
  async cloudProjectsCached() {
    const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.cloudProjectsCached)
    return asCloudProjectsSnapshot(result)
  },
  async cloudProjectsSync() {
    // failures (network / CLI) resolve to null so the renderer keeps whatever it has
    try {
      const result: unknown = await ipcRenderer.invoke(HOME_CHANNELS.cloudProjects)
      return asCloudProjectsSnapshot(result)
    } catch {
      return null
    }
  },
  async openCloudProject(projectUrl) {
    if (typeof projectUrl !== 'string' || !projectUrl) throw new Error('Invalid project URL.')
    await ipcRenderer.invoke(HOME_CHANNELS.openCloudProject, projectUrl)
  },
  // AI settings channels are registered once by the shell's aggregated docs handlers
  onAiSettingsChanged(handler) {
    const listener = () => handler()
    ipcRenderer.on('ai:settings-changed', listener)
    return () => ipcRenderer.removeListener('ai:settings-changed', listener)
  },
  async getAiSettings() {
    return (await ipcRenderer.invoke('ai:get-settings')) as AiSettings
  },
  async setAiSettings(settings) {
    await ipcRenderer.invoke('ai:set-settings', settings)
  },
  getAiProviders() {
    return AI_PROVIDERS.map((meta) => {
      let defaultBaseUrl = ''
      // genspark routes by model and custom has no default — both stay ''
      if (meta.id !== 'genspark' && !meta.needsBaseUrl && !meta.needsCliPath) {
        defaultBaseUrl = getProviderAdapter(meta.id).resolveEndpoint({
          apiKey: '',
          model: meta.defaultModel,
        }).baseUrl
      }
      return { ...meta, defaultBaseUrl }
    })
  },
  async getCodexModels(cliPath) {
    return (await ipcRenderer.invoke('ai:codex-models', cliPath)) as CodexModelCatalog
  },
  async getCustomModels(baseUrl, apiKey, api) {
    return (await ipcRenderer.invoke('ai:custom-models', {
      baseUrl,
      apiKey,
      ...(api ? { api } : {}),
    })) as CodexModelCatalog
  },
  async probeCustomModels(baseUrl, apiKey, api) {
    return (await ipcRenderer.invoke('ai:custom-models-probe', {
      baseUrl,
      apiKey,
      ...(api ? { api } : {}),
    })) as CodexModelCatalog & { error?: string; detail?: string }
  },
  async testAiSettings(settings) {
    const result: unknown = await ipcRenderer.invoke('ai:chat', {
      settings,
      system: 'You are a connectivity test. Reply with the single word OK.',
      user: 'ping',
    })
    const raw = (result ?? {}) as { ok?: unknown; error?: unknown }
    return raw.ok === true
      ? { ok: true }
      : { ok: false, error: typeof raw.error === 'string' ? raw.error : 'Connection failed' }
  },
  getAiMediaProviders() {
    return AI_MEDIA_PROVIDERS
  },
  getAiSearchProviders() {
    return AI_SEARCH_PROVIDERS
  },
  async testAiSearchSettings(input) {
    const raw = ((await ipcRenderer.invoke('ai:search-test', input)) ?? {}) as {
      ok?: unknown
      error?: unknown
    }
    return raw.ok === true
      ? { ok: true }
      : { ok: false, error: typeof raw.error === 'string' ? raw.error : 'Connection failed' }
  },
  async testAiMediaSettings(input) {
    const raw = ((await ipcRenderer.invoke('ai:media-test', input)) ?? {}) as {
      ok?: unknown
      error?: unknown
    }
    return raw.ok === true
      ? { ok: true }
      : { ok: false, error: typeof raw.error === 'string' ? raw.error : 'Connection failed' }
  },
  async mediaGetInfo(token) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.mediaGetInfo, token)) as MediaInfo | null
  },
  async mediaGetPlayerState(token) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.mediaPlayerState,
      token,
    )) as MediaPlayerStateSnapshot
  },
  async mediaSwitchTrack(filePath) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.mediaSwitchTrack,
      filePath,
    )) as MediaStateMutationResult
  },
  async mediaAddFolder() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.mediaAddFolder)) as MediaStateMutationResult
  },
  async mediaAddFiles() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.mediaAddFiles)) as MediaStateMutationResult
  },
  async mediaPinFolder(dirPath) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.mediaPinFolder,
      dirPath,
    )) as MediaStateMutationResult
  },
  async mediaRemoveFolder(dirPath) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.mediaRemoveFolder,
      dirPath,
    )) as MediaStateMutationResult
  },
  async mediaRemovePinnedFile(filePath) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.mediaRemovePinnedFile,
      filePath,
    )) as MediaStateMutationResult
  },
  async mediaImportDropped(paths) {
    return (await ipcRenderer.invoke(
      HOME_CHANNELS.mediaImportDropped,
      paths,
    )) as MediaStateMutationResult
  },
  async mediaSavePrefs(patch: MediaSavePrefsPatch) {
    return (await ipcRenderer.invoke(HOME_CHANNELS.mediaSavePrefs, patch)) as { ok: boolean }
  },
  async mediaOpenSystem() {
    return (await ipcRenderer.invoke(HOME_CHANNELS.mediaOpenSystem)) as {
      ok: boolean
      error?: string
    }
  },
  onMediaReadSnapshotRequest(handler) {
    const listener = (_event: IpcRendererEvent, req: MediaSnapshotRequest) => handler(req)
    ipcRenderer.on(HOME_CHANNELS.mediaReadSnapshotRequest, listener)
    return () => ipcRenderer.removeListener(HOME_CHANNELS.mediaReadSnapshotRequest, listener)
  },
  sendMediaReadSnapshotReply(reply: MediaSnapshotReply) {
    ipcRenderer.send(HOME_CHANNELS.mediaReadSnapshotReply, reply)
  },
  async splitOpen(targetTabId?: string, side?: SplitPaneSide) {
    return asSplitState(await ipcRenderer.invoke(SPLIT_CHANNELS.open, targetTabId, side))
  },
  async splitClose() {
    await ipcRenderer.invoke(SPLIT_CHANNELS.close)
  },
  async splitSwap() {
    return asSplitState(await ipcRenderer.invoke(SPLIT_CHANNELS.swap))
  },
  splitSetRatio(ratio: number, commit?: boolean) {
    ipcRenderer.send(SPLIT_CHANNELS.setRatio, ratio, commit === true)
  },
  async splitSetSyncScroll(enabled: boolean) {
    return asSplitState(await ipcRenderer.invoke(SPLIT_CHANNELS.setSyncScroll, enabled))
  },
  async splitFocusPane(side: SplitPaneSide) {
    await ipcRenderer.invoke(SPLIT_CHANNELS.focusPane, side)
  },
  async splitGetState() {
    return asSplitState(await ipcRenderer.invoke(SPLIT_CHANNELS.getState))
  },
  async compareOpen(opts?: CompareOpenOptions) {
    const result: unknown = await ipcRenderer.invoke(COMPARE_CHANNELS.openTab, opts)
    return typeof result === 'string' ? result : null
  },
  async compareGetInit() {
    const result: unknown = await ipcRenderer.invoke(COMPARE_CHANNELS.getInit)
    return result && typeof result === 'object' ? (result as CompareOpenOptions) : null
  },
  compareOnInitUpdated(handler) {
    const listener = (_event: IpcRendererEvent, opts: unknown) => {
      if (opts && typeof opts === 'object') handler(opts as CompareOpenOptions)
    }
    ipcRenderer.on(COMPARE_CHANNELS.initUpdated, listener)
    return () => ipcRenderer.removeListener(COMPARE_CHANNELS.initUpdated, listener)
  },
  async compareListSources() {
    const result: unknown = await ipcRenderer.invoke(COMPARE_CHANNELS.listSources)
    return Array.isArray(result) ? (result as CompareTabSource[]) : []
  },
  async comparePickFile() {
    const result: unknown = await ipcRenderer.invoke(COMPARE_CHANNELS.pickFile)
    return typeof result === 'string' ? result : null
  },
  async compareRunDiff(req: CompareRunRequest) {
    return (await ipcRenderer.invoke(COMPARE_CHANNELS.runDiff, req)) as CompareResult
  },
  async compareAskAiSummary(payload: CompareAskAiPayload) {
    await ipcRenderer.invoke(COMPARE_CHANNELS.askAiSummary, payload)
  },
  async terminalListShells() {
    const result: unknown = await ipcRenderer.invoke(TERMINAL_CHANNELS.listShells)
    return Array.isArray(result) ? (result as TerminalShellOption[]) : []
  },
  async terminalListSessions() {
    const result: unknown = await ipcRenderer.invoke(TERMINAL_CHANNELS.listSessions)
    return Array.isArray(result) ? (result as TerminalSessionSummary[]) : []
  },
  async terminalGetSession(sessionId: string) {
    if (typeof sessionId !== 'string' || !sessionId) return null
    const result: unknown = await ipcRenderer.invoke(TERMINAL_CHANNELS.getSession, sessionId)
    return result && typeof result === 'object' ? (result as TerminalSessionSnapshot) : null
  },
  async terminalCreateSession(opts?: TerminalCreateOpts) {
    return (await ipcRenderer.invoke(
      TERMINAL_CHANNELS.createSession,
      opts ?? {},
    )) as TerminalSessionSnapshot
  },
  async terminalCloseSession(sessionId: string) {
    if (typeof sessionId !== 'string' || !sessionId) return
    await ipcRenderer.invoke(TERMINAL_CHANNELS.closeSession, sessionId)
  },
  async terminalRunCommand(sessionId: string, command: string) {
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('Invalid terminal session id.')
    if (typeof command !== 'string') throw new Error('Invalid terminal command.')
    return (await ipcRenderer.invoke(
      TERMINAL_CHANNELS.runCommand,
      sessionId,
      command,
    )) as TerminalBlock
  },
  async terminalPtyWrite(sessionId: string, data: string) {
    if (typeof sessionId !== 'string' || !sessionId) return
    if (typeof data !== 'string' || !data) return
    await ipcRenderer.invoke(TERMINAL_CHANNELS.ptyWrite, sessionId, data)
  },
  async terminalPtyResize(sessionId: string, cols: number, rows: number) {
    if (typeof sessionId !== 'string' || !sessionId) return
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) return
    await ipcRenderer.invoke(TERMINAL_CHANNELS.ptyResize, sessionId, cols, rows)
  },
  async terminalPtyRestart(sessionId: string) {
    if (typeof sessionId !== 'string' || !sessionId) return
    await ipcRenderer.invoke(TERMINAL_CHANNELS.ptyRestart, sessionId)
  },
  async terminalInterrupt(sessionId: string) {
    if (typeof sessionId !== 'string' || !sessionId) return
    await ipcRenderer.invoke(TERMINAL_CHANNELS.interrupt, sessionId)
  },
  async terminalClearSession(sessionId: string) {
    if (typeof sessionId !== 'string' || !sessionId) return
    await ipcRenderer.invoke(TERMINAL_CHANNELS.clearSession, sessionId)
  },
  async terminalPickCwd(sessionId: string) {
    if (typeof sessionId !== 'string' || !sessionId) return null
    const result: unknown = await ipcRenderer.invoke(TERMINAL_CHANNELS.pickCwd, sessionId)
    return typeof result === 'string' ? result : null
  },
  async terminalPickGroupCwd(groupId: string) {
    if (typeof groupId !== 'string' || !groupId) return null
    const result: unknown = await ipcRenderer.invoke(TERMINAL_CHANNELS.pickGroupCwd, groupId)
    return result && typeof result === 'object' ? (result as TerminalWorkspaceSnapshot) : null
  },
  async terminalWorkspaceGet() {
    return (await ipcRenderer.invoke(TERMINAL_CHANNELS.workspaceGet)) as TerminalWorkspaceSnapshot
  },
  async terminalWorkspaceAction(action: TerminalWorkspaceAction) {
    return (await ipcRenderer.invoke(
      TERMINAL_CHANNELS.workspaceAction,
      action,
    )) as TerminalWorkspaceSnapshot
  },
  async terminalListProfiles() {
    const result: unknown = await ipcRenderer.invoke(TERMINAL_CHANNELS.listProfiles)
    return Array.isArray(result) ? (result as TerminalWorkspaceProfile[]) : []
  },
  async terminalSaveProfile(input: TerminalSaveProfileInput) {
    return (await ipcRenderer.invoke(
      TERMINAL_CHANNELS.saveProfile,
      input,
    )) as TerminalWorkspaceProfile
  },
  async terminalDeleteProfile(profileId: string) {
    if (typeof profileId !== 'string' || !profileId) return
    await ipcRenderer.invoke(TERMINAL_CHANNELS.deleteProfile, profileId)
  },
  async terminalLaunchProfile(profileId: string) {
    return (await ipcRenderer.invoke(
      TERMINAL_CHANNELS.launchProfile,
      profileId,
    )) as TerminalWorkspaceSnapshot
  },
  async terminalListSnippets() {
    const result: unknown = await ipcRenderer.invoke(TERMINAL_CHANNELS.listSnippets)
    return Array.isArray(result) ? (result as TerminalCommandSnippet[]) : []
  },
  async terminalSaveSnippet(input: TerminalSaveSnippetInput) {
    return (await ipcRenderer.invoke(
      TERMINAL_CHANNELS.saveSnippet,
      input,
    )) as TerminalCommandSnippet
  },
  async terminalDeleteSnippet(snippetId: string) {
    if (typeof snippetId !== 'string' || !snippetId) return
    await ipcRenderer.invoke(TERMINAL_CHANNELS.deleteSnippet, snippetId)
  },
  async terminalOpenTab(opts?: TerminalOpenTabOpts) {
    const result: unknown = await ipcRenderer.invoke(TERMINAL_CHANNELS.openTab, opts ?? {})
    return typeof result === 'string' ? result : ''
  },
  async terminalDockToDrawer(sessionId: string) {
    await ipcRenderer.invoke(TERMINAL_CHANNELS.dockToDrawer, sessionId)
  },
  async terminalRequestDrawer(req: TerminalDrawerRequest) {
    await ipcRenderer.invoke(TERMINAL_CHANNELS.requestDrawer, req)
  },
  async terminalAskAi(payload: TerminalAskAiPayload) {
    await ipcRenderer.invoke(TERMINAL_CHANNELS.askAi, payload)
  },
  onTerminalEvent(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      if (payload && typeof payload === 'object') handler(payload as TerminalEvent)
    }
    ipcRenderer.on(TERMINAL_CHANNELS.event, listener)
    return () => ipcRenderer.removeListener(TERMINAL_CHANNELS.event, listener)
  },
  onTerminalDrawerCommand(handler) {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      if (
        payload &&
        typeof payload === 'object' &&
        'action' in payload &&
        ((payload as TerminalDrawerRequest).action === 'open' ||
          (payload as TerminalDrawerRequest).action === 'close' ||
          (payload as TerminalDrawerRequest).action === 'toggle')
      ) {
        handler(payload as TerminalDrawerRequest)
      }
    }
    ipcRenderer.on(TERMINAL_CHANNELS.drawerCommand, listener)
    return () => ipcRenderer.removeListener(TERMINAL_CHANNELS.drawerCommand, listener)
  },
  onTerminalTabSessionUpdated(handler) {
    const listener = (_event: IpcRendererEvent, sessionId: unknown) => {
      if (typeof sessionId === 'string' && sessionId) handler(sessionId)
    }
    ipcRenderer.on(TERMINAL_CHANNELS.tabSessionUpdated, listener)
    return () => ipcRenderer.removeListener(TERMINAL_CHANNELS.tabSessionUpdated, listener)
  },
  ...(bootSnapshot ? { bootSnapshot } : {}),
  aiCheckpoints: {
    list: (filter) => ipcRenderer.invoke(AI_CHECKPOINT_CHANNELS.list, filter),
    snapshot: (req) => ipcRenderer.invoke(AI_CHECKPOINT_CHANNELS.snapshot, req),
    diff: (checkpointId, opts) => ipcRenderer.invoke(AI_CHECKPOINT_CHANNELS.diff, checkpointId, opts),
    rollback: (req) => ipcRenderer.invoke(AI_CHECKPOINT_CHANNELS.rollback, req),
    remove: (checkpointId) => ipcRenderer.invoke(AI_CHECKPOINT_CHANNELS.remove, checkpointId),
    cancel: (opId) => ipcRenderer.invoke(AI_CHECKPOINT_CHANNELS.cancel, opId).then((r) => r === true),
    onChanged: (listener) => {
      const inner = (_event: IpcRendererEvent, payload: unknown) => {
        if (payload && typeof payload === 'object') listener(payload as AiCheckpointChangeEvent)
      }
      ipcRenderer.on(AI_CHECKPOINT_CHANNELS.changed, inner)
      return () => ipcRenderer.removeListener(AI_CHECKPOINT_CHANNELS.changed, inner)
    },
  } satisfies AiCheckpointBridgeApi,
  signalFirstPaint() {
    if (firstPaintSignaled) return
    firstPaintSignaled = true
    ipcRenderer.send(HOME_CHANNELS.firstPaintReady)
  },
}

function asWindowChromeState(value: unknown): WindowChromeState | null {
  if (!value || typeof value !== 'object') return null
  const r = value as Partial<WindowChromeState>
  if (
    typeof r.maximized !== 'boolean' ||
    typeof r.fullScreen !== 'boolean' ||
    typeof r.autoHideEnabled !== 'boolean' ||
    typeof r.autoHideActive !== 'boolean' ||
    typeof r.revealed !== 'boolean'
  ) {
    return null
  }
  return {
    maximized: r.maximized,
    fullScreen: r.fullScreen,
    autoHideEnabled: r.autoHideEnabled,
    autoHideActive: r.autoHideActive,
    revealed: r.revealed,
  }
}

function asCloudProjectsSnapshot(result: unknown): CloudProjectsSnapshot | null {
  if (
    result &&
    typeof result === 'object' &&
    Array.isArray((result as CloudProjectsSnapshot).projects)
  ) {
    return result as CloudProjectsSnapshot
  }
  return null
}

contextBridge.exposeInMainWorld('aiOffice', homeApi)

// The same project:* channels the editor preloads use; the home screen's
// knowledge-base ask panel keeps its thread through them. The handlers are
// registered once by the docs main process in shell mode (registerProjectIpc).
const projectApi: ProjectApi = {
  resolveChat: (args) => ipcRenderer.invoke('project:resolveChat', args),
  appendChat: (args) => ipcRenderer.invoke('project:appendChat', args),
  loadChat: (args) => ipcRenderer.invoke('project:loadChat', args),
  rebindChat: (args) => ipcRenderer.invoke('project:rebindChat', args),
  listChats: (args) => ipcRenderer.invoke('project:listChats', args),
  listAllChats: (args) => ipcRenderer.invoke('project:listAllChats', args ?? {}),
  setChatMeta: (args) => ipcRenderer.invoke('project:setChatMeta', args),
  deleteChat: (args) => ipcRenderer.invoke('project:deleteChat', args),
  deleteChats: (args) => ipcRenderer.invoke('project:deleteChats', args),
}

contextBridge.exposeInMainWorld('projectApi', projectApi)

const integrationsApi: IntegrationsApi = {
  async status() {
    return (await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.status)) as IntegrationsStatus
  },
  async installSkill(target) {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.installSkill,
      target,
    )) as SkillInstallState
  },
  async uninstallSkill(agentId) {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.uninstallSkill,
      agentId,
    )) as SkillInstallState
  },
  async sweepLegacySkillCopies() {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.sweepLegacySkillCopies,
    )) as LegacySweepResult
  },
  async pickSkillDir(title) {
    const r: unknown = await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.pickSkillDir, title)
    return typeof r === 'string' ? r : null
  },
  async saveSkillZip(title) {
    const r: unknown = await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.saveSkillZip, title)
    return typeof r === 'string' ? r : null
  },
  async copyText(text) {
    await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.copyText, text)
  },
  async listSkills() {
    return (await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.listSkills)) as FoundSkill[]
  },
  async skillBody(path) {
    return (await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.skillBody, path)) as string
  },
  async importSkillFolder(title) {
    const r: unknown = await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.importSkillFolder, title)
    return (r as FoundSkill | null) ?? null
  },
  async importSkillZip(title) {
    const r: unknown = await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.importSkillZip, title)
    return (r as FoundSkill | null) ?? null
  },
  async listRecommendedSkills() {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.listRecommendedSkills,
    )) as RecommendedSkill[]
  },
  async removeSkill(name) {
    await ipcRenderer.invoke(INTEGRATIONS_CHANNELS.removeSkill, name)
  },
  async installRecommendedSkill(name) {
    return (await ipcRenderer.invoke(
      INTEGRATIONS_CHANNELS.installRecommendedSkill,
      name,
    )) as FoundSkill
  },
}
contextBridge.exposeInMainWorld('aiOfficeIntegrations', integrationsApi)

const tabsApi: TabsApi = {
  async list() {
    const result: unknown = await ipcRenderer.invoke(TABS_CHANNELS.list)
    return Array.isArray(result) ? (result as TabSummary[]) : []
  },
  async activate(id) {
    await ipcRenderer.invoke(TABS_CHANNELS.activate, id)
  },
  async close(id) {
    await ipcRenderer.invoke(TABS_CHANNELS.close, id)
  },
  async showMenu(x, y) {
    await ipcRenderer.invoke(TABS_CHANNELS.showMenu, x, y)
  },
  async showNewMenu(x, y) {
    await ipcRenderer.invoke(TABS_CHANNELS.showNewMenu, x, y)
  },
  async showTabMenu(id, x, y) {
    await ipcRenderer.invoke(TABS_CHANNELS.showTabMenu, id, x, y)
  },
  async detach(id) {
    await ipcRenderer.invoke(TABS_CHANNELS.detach, id)
  },
  async tearOff(id, screenX, screenY) {
    const result: unknown = await ipcRenderer.invoke(TABS_CHANNELS.tearOff, id, screenX, screenY)
    return result === true
  },
  dragTornWindow(screenX, screenY) {
    ipcRenderer.send(TABS_CHANNELS.dragTornWindow, screenX, screenY)
  },
  async dockTornWindow(index) {
    await ipcRenderer.invoke(TABS_CHANNELS.dockTornWindow, index)
  },
  async endTornDrag() {
    await ipcRenderer.invoke(TABS_CHANNELS.endTornDrag)
  },
  onDockPreview(handler) {
    const listener = (_event: IpcRendererEvent, preview: { x: number } | null) =>
      handler(preview && typeof preview.x === 'number' ? { x: preview.x } : null)
    ipcRenderer.on(TABS_CHANNELS.dockPreview, listener)
    return () => ipcRenderer.removeListener(TABS_CHANNELS.dockPreview, listener)
  },
  reportDockIndex(index) {
    ipcRenderer.send(TABS_CHANNELS.dockIndex, index)
  },
  async showAppMenu(x, y) {
    await ipcRenderer.invoke(TABS_CHANNELS.showAppMenu, x, y)
  },
  async reorder(id, toIndex) {
    await ipcRenderer.invoke(TABS_CHANNELS.reorder, id, toIndex)
  },
  onChanged(handler) {
    const listener = (_event: IpcRendererEvent, tabs: TabSummary[]) => handler(tabs)
    ipcRenderer.on(TABS_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(TABS_CHANNELS.changed, listener)
  },
  notifyChromePressed() {
    ipcRenderer.send(TABS_CHANNELS.chromePressed)
  },
  onChromePressed(handler) {
    const listener = () => handler()
    ipcRenderer.on('app:chrome-pressed', listener)
    return () => ipcRenderer.removeListener('app:chrome-pressed', listener)
  },
  onStartRename(handler) {
    const listener = (_event: IpcRendererEvent, id: unknown) => {
      if (typeof id === 'string') handler(id)
    }
    ipcRenderer.on(TABS_CHANNELS.startRename, listener)
    return () => ipcRenderer.removeListener(TABS_CHANNELS.startRename, listener)
  },
}

contextBridge.exposeInMainWorld('aiOfficeTabs', tabsApi)

const liveLinksApi = {
  async list(documentKey: string, hostKind?: LiveLinkHostKind): Promise<LiveLinkListResult> {
    return (await ipcRenderer.invoke(
      LIVE_LINK_CHANNELS.list,
      documentKey,
      hostKind,
    )) as LiveLinkListResult
  },
  async register(req: LiveLinkRegisterRequest): Promise<LiveLinkRegisterResult> {
    return (await ipcRenderer.invoke(
      LIVE_LINK_CHANNELS.register,
      req,
    )) as LiveLinkRegisterResult
  },
  async remove(documentKey: string, linkId: string): Promise<LiveLinkListResult> {
    return (await ipcRenderer.invoke(
      LIVE_LINK_CHANNELS.remove,
      documentKey,
      linkId,
    )) as LiveLinkListResult
  },
  async pickSource(): Promise<string | null> {
    const result: unknown = await ipcRenderer.invoke(LIVE_LINK_CHANNELS.pickSource)
    return typeof result === 'string' ? result : null
  },
  async checkAll(documentKey: string): Promise<LiveLinkCheckAllResult> {
    return (await ipcRenderer.invoke(
      LIVE_LINK_CHANNELS.checkAll,
      documentKey,
    )) as LiveLinkCheckAllResult
  },
  async refreshOne(documentKey: string, linkId: string): Promise<LiveLinkRefreshOneResult> {
    return (await ipcRenderer.invoke(
      LIVE_LINK_CHANNELS.refreshOne,
      documentKey,
      linkId,
    )) as LiveLinkRefreshOneResult
  },
  async refreshAll(documentKey: string): Promise<LiveLinkRefreshAllResult> {
    return (await ipcRenderer.invoke(
      LIVE_LINK_CHANNELS.refreshAll,
      documentKey,
    )) as LiveLinkRefreshAllResult
  },
  async cancel(documentKey: string): Promise<{ cancelled: boolean }> {
    return (await ipcRenderer.invoke(LIVE_LINK_CHANNELS.cancel, documentKey)) as {
      cancelled: boolean
    }
  },
  onChanged(handler: (event: LiveLinkChangedEvent) => void): () => void {
    const listener = (_event: IpcRendererEvent, payload: unknown) => {
      if (payload && typeof payload === 'object') {
        handler(payload as LiveLinkChangedEvent)
      }
    }
    ipcRenderer.on(LIVE_LINK_CHANNELS.changed, listener)
    return () => ipcRenderer.removeListener(LIVE_LINK_CHANNELS.changed, listener)
  },
}

contextBridge.exposeInMainWorld('aiOfficeLiveLinks', liveLinksApi)

// open documents dragged from the OS anywhere over Home or the tab strip
installDropOpenBridge()
