import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import {
  BrowserWindow,
  Menu,
  Notification,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  screen,
  session,
  shell,
  webContents,
} from 'electron'
import type { MenuItemConstructorOptions, Rectangle, WebContents } from 'electron'
import { atomicCopyFile, atomicWriteFile } from './atomic-write'
import { registerAiNamingIpc } from './ai-naming-service'
import { tabStripOverlay } from './title-bar-overlay'
import { applyUiScaleTo, applyUiScaleToAll, onUiScaleChanged, readUiScale } from './ui-scale'
import trayIcon1x from './assets/tray-icon.png?asset'
import trayIcon2x from './assets/tray-icon@2x.png?asset'
import { createI18n, isLang, normalizeLang, setUiLang, type Lang } from '@genoffice/i18n'
import { parseFileToText } from '@genoffice/file-parse'
import {
  DROP_OPEN_CHANNEL,
  USER_FILE_PATHS_SEEN_CHANNEL,
  appMenuLabels,
  appMenuTemplate,
  contextMenuLabels,
  editMenuTemplate,
  installContextMenu,
  installNavigationGuard,
  seenFilePaths,
  sharedPathGrants,
  HEADLESS_EXIT,
  formatHeadlessEnvelope,
  headlessExitCode,
  parseHeadlessExportArgv,
  setHeadlessMode,
  type HeadlessArgvParse,
  EXCLUDED_FOLDERS_KEY,
  isUnderExcludedFolder,
  normalizeExcludedFolders,
  readExcludedFolders,
  showOpenDialogWithMemory,
  showSaveDialogWithMemory,
  windowMenuTemplate,
  aboutMenuItem,
  checkUpdatesMenuItem,
  setSettingsInvoker,
  setUpdateCheckInvoker,
  settingsMenuItem,
  settingsMenuTemplate,
  installRendererProtocol,
  AUTHOR_NAME_KEY,
  readAuthorNameSetting,
  rendererUrl,
  sanitizeAuthorName,
  systemAuthorName,
} from '@genoffice/electron-utils'
import { createMainProcessProxyDispatcher } from '@genoffice/electron-utils/main-proxy'
import {
  readAppSettings,
  writeAppSetting,
  writeAppSettings,
  writeAppSettingThen,
} from './app-settings'
import { OPEN_DOCUMENTS_FILE, clearOpenDocuments, publishOpenDocuments } from './open-documents'
import { startControlServer, type ControlServer } from './control-server'
import { controlHandler, gotoTabTarget, openDocumentAtText } from './control-handlers'
import { installCliLinkBestEffort } from './cli-link'
import { registerIntegrationsIpc } from './integrations-ipc'
import { registerPluginsIpc } from './plugins-ipc'
import { registerTemplatesIpc } from './templates-ipc'
import {
  registerDesktopIpc,
  defaultWallpapersDir,
  readDesktopLayout,
  readDesktopPins,
  writeDesktopPins,
} from './desktop-ipc'
import {
  desktopControlHandler,
  detachedToWindowInfo,
  tabToWindowInfo,
  type DesktopControlDeps,
  type DesktopWindowInfo,
} from './desktop-control'
import { makeDeepLinkRouter } from './deep-link-router'
import {
  deepLinksFromArgv,
  installDeepLinkListener,
  installSystemPresence,
  parseDeepLink,
  registerDeepLinkClient,
  registerSystemPresenceIpc,
  type SystemPresence,
} from './system-presence'
import { makeUserCliRunner, registerUserSkillsIpc } from './user-cli'
import {
  ANALYTICS_ENABLED_KEY,
  analyticsEnabledFrom,
  createAnalytics,
  ensureAnalyticsClientState,
  extractPackagedAnalyticsKeys,
  markAnalyticsFirstLaunchSent,
} from './analytics'
import type { Analytics, AnalyticsKeys } from './analytics'
import {
  LAST_RUN_VERSION_KEY,
  STAR_PROMPT_KEY,
  asStarPromptState,
  isUpgradeLaunch,
  shouldShowStarPrompt,
  shouldShowUpgradeStarPrompt,
  withDocOpen,
  withFirstRun,
  withResolved,
  withShown,
} from './star-prompt'
import { clearCloudProjectsStore } from './cloud-projects'
import { handleDroppedFiles } from './dropped-files'
import { collectLaunchPaths } from './launch-paths'
import { shouldReclaimDevLock } from './dev-lock-policy'
import {
  configureUserDataPath,
  createBootTelemetry,
  devPidFilePath,
  installStdioEpipeGuard,
  reclaimDevSingleInstanceLock,
  type BootTelemetry,
} from './boot-env'
import type { SplashHandle } from './splash-window'
import {
  createShellWindow as createShellWindowIn,
  detachTabToWindow as detachTabToWindowIn,
  ensureTabManager as ensureTabManagerIn,
  pinTabToDesktop as pinTabToDesktopIn,
  restoreDesktopPins as restoreDesktopPinsIn,
  revealShellWindow as revealShellWindowIn,
  tearOffTabToWindow as tearOffTabToWindowIn,
  type ShellWindowDeps,
} from './window-lifecycle'
import {
  activeEditorTarget as activeEditorTargetIn,
  closeFocusedEditor as closeFocusedEditorIn,
  installBackToHomeItems as installBackToHomeItemsIn,
  installDockMenu as installDockMenuIn,
  loadMenuIcon,
  menuIcons,
  openFileViaDialog as openFileViaDialogIn,
  TAB_MENU_ICON,
  viewMenuTemplate as viewMenuTemplateIn,
  withUserGuide as withUserGuideIn,
  withViewMenu as withViewMenuIn,
  type MenuHost,
} from './menus'
import { registerHomeFileIpc, stringPaths } from './home-ipc'
import { openEditorOf as openEditorGuard, openDocumentRefusal } from './open-editor-guard'
import { isValidRawRenameName } from './rename-validation'
import {
  addTodo,
  broadcastTodosChanged,
  manageDesktopTodos,
  registerTodosIpc,
  readTodos,
} from './todos-ipc'
import { registerDesktopWidgetsIpc } from './desktop-widgets-ipc'
import { statPathEntries } from './recent-files'
import { runEditorCommand as dispatchEditorCommand } from './editor-command-dispatch'
import {
  genofficeLogout,
  gskApiKey,
  gskLoginInfo,
  loadGenofficeAuth,
  setGskProxyUrl,
  startGenofficeLogin,
  watchGskApiKey,
} from '@genoffice/ai-search'

import { blankXlsxBuffer } from '@genoffice/xlsx-gateway/gateway/csv-import-xlsx'
import {
  // the AppDescriptor registry: the shell's single import site for the
  // bundled apps' main modules plus the table routing, menus and MCP agent
  // surfaces are driven from
  appForKind,
  appForPath,
  documentApps,
  installAppMenu,
  registryAgentIo,
  setShellMenuBuilders,
  // the apps' own surface (re-exported by the registry)
  authorizeMcpDocWrite,
  authorizeMcpSheetWrite,
  blankPdfBuffer,
  configureBrowserRuntime,
  configureDocsRuntime,
  backUpWhiteboards,
  configureHtmlRuntime,
  configureMarkdownRuntime,
  configurePdfRuntime,
  configureSheetsRuntime,
  configureSlidesRuntime,
  configureWhiteboard,
  createAiDocument,
  defaultSaveDir,
  docsFileRenamed,
  exportDocsHeadless,
  exportHtmlHeadless,
  exportMarkdownPdfHeadless,
  exportSheetsPdfHeadless,
  exportSlidesPdfHeadless,
  flushPdfSave,
  getSharedProjectStoreFromMain,
  hasActiveQueuedWorkbook,
  htmlFileRenamed,
  isPlayableMediaExt,
  markdownFileRenamed,
  markPdfUntitledPath,
  markSheetsShuttingDown,
  markSheetsUntitledPath,
  markSheetsUnsavedNew,
  mediaFilePathForWebContents,
  mediaLibraryStorePath,
  mediaReadSnapshot,
  onAiSettingsUpdated,
  prepareMediaSessionForWebContents,
  PDF_CHANNELS,
  BROWSER_CHANNELS,
  pdfFileRenamed,
  pdfIsDirty,
  pdfReadText,
  pendingUnsavedNewRecoveries,
  projectFileRenamed,
  projectFilePaths,
  readLiveAiSettingsFromMain,
  readRecentFiles,
  readSlidesRecentFiles,
  readStarredFiles,
  toggleStarredFile,
  recordRecentFile,
  registerAiIpc,
  registerDocsIpc,
  registerMediaIpc,
  registerMediaProtocol,
  registerPrivilegedSchemes,
  registerProjectIpc,
  registerWhiteboardIpc,
  removeRecentFiles,
  removeStarredFiles,
  replaceRecentFile,
  replaceSlidesRecentFile,
  requestHtmlSave,
  requestMarkdownSave,
  requestPdfSaveAs,
  requestWhiteboardSave,
  resolveSheetsSessionPath,
  sendHtmlExportRequest,
  sendHtmlPrintRequest,
  sendMarkdownExportRequest,
  sendMarkdownPrintRequest,
  sendPdfFindRequest,
  sendPdfPrintRequest,
  sendSheetsMenuAction,
  setDelimitedImportLimit,
  setPdfSaveAsInFlight,
  setProjectChatLifecycleHooks,
  setSessionPathResolver,
  sheetsFileRenamed,
  sheetsSuggestedPathTaken,
  slidesFileRenamed,
  startSheetsCaptureServer,
  stopSheetsSidecar,
  uniquePathIn,
  whiteboardFileRenamed,
  unmarkSheetsUnsavedNew,
} from './app-registry'
// the browser app's main module, imported directly (the same resolved file
// browser-agent and the registry both link): the shell operator tools need
// its navigation entry and the tab's page-URL getter, and the registry's
// re-export table stays untouched
import * as browserModule from '../../../browser/src/main/browser-main'
import {
  applyMcpSettings,
  clearMcpAudit,
  clearMcpLogs,
  configureMcpRuntime,
  denyAllMcpApprovals,
  getMcpAuditSnapshot,
  getMcpRecentLogs,
  mcpLogFilePath,
  mcpStatus,
  resolveMcpApproval,
  setMcpApprovalMode,
  revealMcpLogFile,
  startMcpFromSettings,
  stopMcpSync,
  type McpSettings,
} from './mcp/app-mcp'
import { createCliRunner } from './mcp/cli-runner'
import { DEFAULT_MCP_PORT } from './mcp/mcp-server'
import { createDocsControl, installDocsBridge } from './mcp/docs-bridge'
import { analyzeMediaTool } from '@genoffice/ai-search'
import { createSlidesControl } from './mcp/slides-bridge'
import type { SlidesReadOptions } from './mcp/tools/slides-tools'
import { createSheetsControl, installSheetsBridge } from './mcp/sheets-bridge'
import { createOpenDocumentsControl, createOpenTargetResolver } from './mcp/open-documents-bridge'
import { registerAppSkillIpc } from './mcp/app-skill-proxy'
import { browserPageWebContentsFor, registerBrowserSkillIpc } from './browser-agent'
import { SPLIT_CHANNELS } from '../shared/split-api'
import type { PendingAskQuery } from '../shared/ask-forward'
import { SplitScrollSyncController } from './split-scroll-sync'
import { createDocumentTextExtractor } from './compare/document-text-extractor'
import { registerCompareIpc } from './compare/compare-ipc'
import { TERMINAL_CHANNELS } from '../shared/terminal-api'
import { TerminalPersistence } from './terminal/terminal-persistence'
import { TerminalSessionManager } from './terminal/terminal-session-manager'
import { TerminalWorkspaceManager } from './terminal/terminal-workspace-manager'
import { registerTerminalIpc } from './terminal/terminal-ipc'
import { installDocumentAgentBridge } from './document-agent'
import { installAiCheckpoints } from './ai-checkpoint-ipc'
import { collectSurfaceTabs, urlOfWith, type SurfaceContextDeps } from './surface-context'
import { registerSelectionStore, selectionForWebContents } from './selection-store'
import {
  kbAgentPathAllows,
  kbOpenPathAllows,
  normalizeKbScope,
  normalizeKbScopeFolders,
} from './knowledge-base'
import type { BrowserPageActionConfirm } from './browser-agent'
import { convertPdfFileToDocxLocalWithPrompt, PdfLoadError } from './pdf2docx-local'
import { convertPdfFileToPptxLocalWithPrompt } from './pdf2pptx-local'
import { convertPdfFileToXlsxLocalWithPrompt } from './pdf2xlsx-local'
import { closePdfPasswordDialog, promptPdfPassword } from './pdf-password-dialog'
import type {
  AccountLoginEvent,
  AutoSaveDefault,
  AuthorNameSetting,
  DeepLinkPayload,
  DesktopMediaOpenPayload,
  DockNavIntent,
  DockOpenState,
  NewFileOpts,
  DocTheme,
  StarPromptShow,
  UiTheme,
  FileSearchSettings,
} from '../shared/home-api'
import { CSV_IMPORT_LIMIT_CHOICES_MB, HOME_CHANNELS } from '../shared/home-api'
import { csvImportLimitMb } from './csv-import-limit'
import {
  normalizeAiPanelPrefs,
  sameAiPanelPrefs,
  type AiPanelPrefs,
} from '@genoffice/ui/ai-panel-prefs'
import type { TabKind } from '../shared/tabs-api'
import { TABS_CHANNELS } from '../shared/tabs-api'
import { showErrorDialog } from './error-dialog'
import { startRendererWatchdog } from './renderer-watchdog'
import { handleRendererGone } from './renderer-gone'
import { tabKeyAction } from './tab-keys'
import { watchAiDock, readAiDock, AI_DOCK_KEY } from './ai-dock'
import { watchAiPetPrefs } from './ai-pet-prefs'
import { readDockPrefs, watchDockPrefs } from './dock-prefs'
import { createAiLineage, type AiLineageStore } from './ai-lineage'
import { watchAiPermissions, readAiPermissions, shouldAskBrowserPageAction } from './ai-permissions'
import { createAiSessionAllows } from './ai-session-allows'
import { PI_AGENT_CHANNELS } from '../shared/pi-agent-api'
import { readPiAgentPrefs, watchPiAgentPrefs } from './pi-agent/pi-agent-prefs'
import { PiAgentRuntimeManager, resolveWorkerExcludedBuiltinTools } from './pi-agent/pi-runtime'
import { createPiEcosystemService } from './pi-agent/pi-ecosystem-service'
import { isEnvLegacyEngineForced, registerPiAgentIpc } from './pi-agent-ipc'
import { createWorkbenchToolsService } from './workbench-tools-service'
import { skillsRoot } from './imported-skills'
import { DOCK_OPEN_NONE } from '../shared/dock-prefs'
import { DOCK_ITEM_COUNT, normalizeAiDock } from '../shared/desktop-geometry'
import {
  clearAskSessionInMain,
  getLiveAskRunHub,
  notifyHomeTabsChanged,
  registerHomeTabsIpc,
  registerHomeWorkbenchIpc,
} from './home-tabs-ipc'
import { addAskRunObserver } from './ask-run-observer'
import { buildButlerPersonaSection } from './butler/butler-persona'
import {
  butlerActiveContextPath,
  createButlerActiveContextBridge,
} from './butler/butler-active-context'
import {
  butlerAutopilotPath,
  createButlerAutopilotService,
  type ButlerAutopilotService,
} from './butler/butler-autopilot'
import { butlerMemoriesPath } from './butler/butler-memory-store'
import { butlerMissionsPath } from './butler/butler-mission-store'
import { createButlerMissionEngine, type ButlerMissionEngine } from './butler/butler-mission-engine'
import {
  createButlerChiefExtension,
  createButlerWorkerExtension,
} from './butler/butler-orchestrator-extension'
import { createButlerHudWindow, type ButlerHudWindow } from './butler/butler-hud-window'
import { registerButlerIpc } from './butler/butler-ipc'
import {
  readButlerPrefs,
  readButlerState,
  watchButlerPrefs,
  writeButlerState,
} from './butler/butler-prefs-store'
import { createButlerService, stepKindForTool } from './butler/butler-service'
import {
  butlerVoiceClonePath,
  createButlerVoiceService,
  readButlerVoiceConfig,
  watchButlerVoiceConfig,
  type ButlerVoiceService,
} from './butler/butler-voice-service'
import { tButler } from './butler/butler-strings'
import {
  collectPlayableMediaFiles,
  listSampleMediaTracks,
  searchLocalMediaTracks,
  type ButlerMediaTrackCandidate,
} from './butler/butler-media-search'
import { readMediaLibrary } from './media-library'
import {
  createStreamingSpeechChunker,
  type ButlerOpenTarget,
  type ButlerSpeakRequest,
  type StreamingSpeechChunker,
} from '../shared/butler-api'
import {
  BUTLER_CHIEF_SESSION_KEY,
  isButlerChiefSession,
  isButlerWorkerSession,
  type ButlerActionResult,
  type ButlerDesktopActionRequest,
  type ButlerDesktopActionResult,
  type ButlerDesktopActionTarget,
  type ButlerOpenDeskPayload,
} from '../shared/butler-orchestrator-api'
import type { ButlerWakePromptPayload } from '../shared/butler-voice-api'
import { isUserVisibleFile, type FileTargetSources } from './file-targets'
import { pdfSaveAsTarget } from './rename-validation'
import { FolderWatcher, isInsideRoot, pathsUnder, rebasePath, uniqueNameIn } from './folder-tree'
import { readExtraRoots } from './folder-roots'
import extractWorkerPath from './file-index/extract-worker?modulePath'
import storeWorkerPath from './file-index/store-worker?modulePath'
import type { IndexStore } from './file-index/index-store'
import { FileIndexer } from './file-index/indexer'
import { createKbIndexWatcher, type KbFolderWatcher } from './kb-folder-watcher'
import { StoreClient } from './file-index/store-client'
import { normalizeFileSearchSettings, SearchReranker } from './file-index/rerank'
import { runHeadlessExport, type HeadlessExporters } from './headless-export'
import { TabManager } from './tab-manager'
import { tabMenuTemplate, type TabMenuActions, isProgramFile } from './tab-menu'
import {
  runTabDocumentAction,
  type TabDocumentAction,
  type TabDocumentActionDeps,
} from './tab-document-actions'
import { duplicateDocumentFile } from './tab-duplicate'
import { closeTabsInOrder, createRecentlyClosedTracker } from './tab-lifecycle'
import {
  activateDetached,
  closeDetachedWithoutPrompt,
  detachedFileForWebContents,
  detachedFilePaths,
  detachedOpenDocuments,
  detachedRenameFile,
  detachedWebContentsFor,
  detachedWindowForWebContents,
  dragTornWindow,
  endTornDrag,
  findDetachedTabByPath,
  focusDetachedByPath,
  isDetachedEditorWindow,
  isDetachedTabId,
  registerDetachedPinsIpc,
  requestDetachedClose,
  setDesktopPinStore,
  setDetachedChangedListener,
  setDockHost,
  setPinsChangedListener,
  takeTornTab,
} from './detached-windows'
import { applyUpdateChannel, checkForUpdatesNow, initAutoUpdater } from './updater'
import { isUpdateChannel, type UpdateChannel } from '../shared/update-api'

/**
 * GenOffice unified shell: ONE Electron app, ONE BrowserWindow, hosting the
 * docs and sheets modules as WebContentsView tabs behind a WPS-style tab
 * strip. The shell owns the lifecycle — single-instance lock, file-
 * association routing by extension, and per-active-tab menu switching.
 * Renderers load from each module's build output (apps/docs/out,
 * apps/sheets/out), so build those before running the shell.
 */

// Guard inherited stdio pipes against EPIPE when the spawning launcher closes early.
installStdioEpipeGuard()

// Isolate dev userData/lock from packaged installs and migrate legacy profiles once.
configureUserDataPath()

/**
 * `--headless-export <file> --to <format> --out <path> [--json]`: one document, no
 * window, one stdout line, then exit. Parsed at module scope so the dock icon
 * is gone before the app can bounce it and so every editor module sees the
 * headless flag before it registers anything.
 */
const headlessArgv = parseHeadlessExportArgv(process.argv)
if (headlessArgv.kind !== 'none') {
  setHeadlessMode(true)
  app.dock?.hide()
}

// module build outputs: packaged builds carry them as extraResources
// (resources/modules/*, resources/native/*); dev/unpacked resolves them
// relative to apps/shell in the monorepo layout.
const SIDECAR_EXE = process.platform === 'win32' ? 'xlsx-sidecar.exe' : 'xlsx-sidecar'
const APPS_ROOT = join(app.getAppPath(), '..')
const DOCS_OUT = app.isPackaged
  ? join(process.resourcesPath, 'modules', 'docs')
  : join(APPS_ROOT, 'docs', 'out')
const SHEETS_OUT = app.isPackaged
  ? join(process.resourcesPath, 'modules', 'sheets')
  : join(APPS_ROOT, 'sheets', 'out')
const SLIDES_OUT = app.isPackaged
  ? join(process.resourcesPath, 'modules', 'slides')
  : join(APPS_ROOT, 'slides', 'out')
const PDF_OUT = app.isPackaged
  ? join(process.resourcesPath, 'modules', 'pdf')
  : join(APPS_ROOT, 'pdf', 'out')
let cliRunner: ReturnType<typeof createCliRunner> | null = null
/** the bundled genoffice CLI on the app's own Node runtime (MCP headless tools, Ask AI create_document) */
function bundledCliRunner(): ReturnType<typeof createCliRunner> {
  cliRunner ??= createCliRunner({
    executable: process.execPath,
    entry: app.isPackaged
      ? join(process.resourcesPath, 'cli', 'genoffice.cjs')
      : join(APPS_ROOT, '..', 'packages', 'cli', 'dist', 'genoffice.cjs'),
    // the sheets engine the app itself runs; the CLI's own lookup only knows the packaged layout and a checkout
    env: existsSync(SIDECAR_BIN) ? { XLSX_SIDECAR_PATH: SIDECAR_BIN } : {},
  })
  return cliRunner
}

const MARKDOWN_OUT = app.isPackaged
  ? join(process.resourcesPath, 'modules', 'markdown')
  : join(APPS_ROOT, 'markdown', 'out')
const HTML_OUT = app.isPackaged
  ? join(process.resourcesPath, 'modules', 'html')
  : join(APPS_ROOT, 'html', 'out')
const WHITEBOARD_OUT = app.isPackaged
  ? join(process.resourcesPath, 'modules', 'whiteboard')
  : join(APPS_ROOT, 'whiteboard', 'out')
const BROWSER_OUT = app.isPackaged
  ? join(process.resourcesPath, 'modules', 'browser')
  : join(APPS_ROOT, 'browser', 'out')
const SIDECAR_BIN = app.isPackaged
  ? join(process.resourcesPath, 'native', SIDECAR_EXE)
  : join(APPS_ROOT, 'sheets', 'native', 'xlsx-engine', 'target', 'release', SIDECAR_EXE)

configureDocsRuntime({
  preloadPath: join(DOCS_OUT, 'preload', 'index.js'),
  rendererUrl: process.env.DOCS_RENDERER_URL,
  rendererFile: join(DOCS_OUT, 'renderer', 'index.html'),
})
configureSheetsRuntime({
  preloadPath: join(SHEETS_OUT, 'preload', 'index.js'),
  rendererUrl: process.env.SHEETS_RENDERER_URL,
  rendererFile: join(SHEETS_OUT, 'renderer', 'index.html'),
  sidecarPath: SIDECAR_BIN,
  openGeneratedPath: (path) => openGeneratedDocument(path),
  // The sheets AI's create_document (docx/pdf/md) funnels into the docs-owned
  // creation flow, like the pdf app below.
  createDocument: createAiDocument,
})
configureSlidesRuntime({
  preloadPath: join(SLIDES_OUT, 'preload', 'index.js'),
  rendererDevUrl: process.env.SLIDES_RENDERER_URL,
  rendererFilePath: join(SLIDES_OUT, 'renderer', 'index.html'),
  openGeneratedPath: (path) => openGeneratedDocument(path),
})
configurePdfRuntime({
  preloadPath: join(PDF_OUT, 'preload', 'index.js'),
  rendererUrl: process.env.PDF_RENDERER_URL,
  rendererFile: join(PDF_OUT, 'renderer', 'index.html'),
  openGeneratedPath: (path) => openGeneratedDocument(path),
  createDocument: createAiDocument,
})
configureMarkdownRuntime({
  preloadPath: join(MARKDOWN_OUT, 'preload', 'index.js'),
  rendererUrl: process.env.MARKDOWN_RENDERER_URL,
  rendererFile: join(MARKDOWN_OUT, 'renderer', 'index.html'),
  openGeneratedPath: (path) => openGeneratedDocument(path),
})
configureHtmlRuntime({
  preloadPath: join(HTML_OUT, 'preload', 'index.js'),
  rendererUrl: process.env.HTML_RENDERER_URL,
  rendererFile: join(HTML_OUT, 'renderer', 'index.html'),
  openGeneratedPath: (path) => openGeneratedDocument(path),
})
configureWhiteboard({
  preloadPath: join(WHITEBOARD_OUT, 'preload', 'index.js'),
  rendererUrl: process.env.WHITEBOARD_RENDERER_URL,
  language: currentLang,
  theme: currentTheme,
  aiModelSettings: true,
  defaultDir: defaultSaveDir,
  recoveryDir: () => join(app.getPath('userData'), 'whiteboard-recovery'),
  saved: (wc, filePath) => {
    tabManager?.setTabFileFor(wc.id, filePath)
    recordRecentFile(filePath)
  },
})
configureBrowserRuntime({
  preloadPath: join(BROWSER_OUT, 'preload', 'index.js'),
  rendererUrl: process.env.BROWSER_RENDERER_URL,
  rendererFile: join(BROWSER_OUT, 'renderer', 'index.html'),
})
// privileged-scheme registration is only legal before app ready
if (!app.isReady()) registerPrivilegedSchemes()

// ---- UI language ----
// Persisted in userData/app-settings.json so the editor modules can read the
// same file when they pick up i18n later. GENOFFICE_LANG overrides for tests.

const APP_SETTINGS_PATH = () => join(app.getPath('userData'), 'app-settings.json')
const AI_SETTINGS_PATH = () =>
  process.env.GENOFFICE_AI_SETTINGS || join(app.getPath('userData'), 'ai-settings.json')
const OPEN_DOCUMENTS_PATH = () => join(app.getPath('userData'), OPEN_DOCUMENTS_FILE)
/** only the instance holding the single-instance lock may write or remove the registry */
let ownsOpenDocumentsRegistry = false
let stopAuthWatch: (() => void) | null = null
let piRuntime: PiAgentRuntimeManager | null = null
let terminalManager: TerminalSessionManager | null = null
let terminalWorkspace: TerminalWorkspaceManager | null = null
let stopAiSettingsSync: (() => void) | null = null
const publishOpenDocumentsIfOwner = (paths: readonly string[]) => {
  if (ownsOpenDocumentsRegistry) publishOpenDocuments(OPEN_DOCUMENTS_PATH(), paths)
}

/** every open file: the shell's tabs plus the detached editor windows */
function publishAllOpenDocuments(): void {
  publishOpenDocumentsIfOwner([...(tabManager?.openFilePaths() ?? []), ...detachedFilePaths()])
}
// detached windows change outside the TabManager, but their entries ride the
// desktop tab strip's push too — the strip must see its own window's tabs leave
setDetachedChangedListener(() => {
  publishAllOpenDocuments()
  notifyHomeTabsChanged()
})

let uiLang: Lang | null = null

function currentLang(): Lang {
  if (uiLang) return uiLang
  if (process.env.GENOFFICE_LANG) {
    uiLang = normalizeLang(process.env.GENOFFICE_LANG)
    setUiLang(uiLang)
    return uiLang
  }
  const saved = readAppSettings(APP_SETTINGS_PATH()).language
  if (isLang(saved)) uiLang = saved
  uiLang ??= normalizeLang(app.getLocale())
  setUiLang(uiLang)
  return uiLang
}

function persistLang(lang: Lang): void {
  // write first: app-settings.json can be unwritable, and a language committed to
  // memory before the write survives only until the next launch
  writeAppSettingThen(APP_SETTINGS_PATH(), 'language', lang, (persisted) => {
    uiLang = persisted
    setUiLang(persisted)
  })
}

let cachedUpdateChannel: UpdateChannel | null = null

function currentUpdateChannel(): UpdateChannel {
  if (cachedUpdateChannel) return cachedUpdateChannel
  const saved = readAppSettings(APP_SETTINGS_PATH()).updateChannel
  cachedUpdateChannel = isUpdateChannel(saved) ? saved : 'stable'
  return cachedUpdateChannel
}

let cachedTheme: UiTheme | null = null

function currentTheme(): UiTheme {
  if (cachedTheme) return cachedTheme
  const saved = readAppSettings(APP_SETTINGS_PATH()).theme
  cachedTheme = saved === 'light' || saved === 'dark' ? saved : 'system'
  return cachedTheme
}

let cachedDocTheme: DocTheme | null = null

function currentDocTheme(): DocTheme {
  if (cachedDocTheme) return cachedDocTheme
  const saved = readAppSettings(APP_SETTINGS_PATH()).documentTheme
  cachedDocTheme = saved === 'light' || saved === 'dark' ? saved : 'follow'
  return cachedDocTheme
}

/**
 * The ceiling a delimited import (a .csv/.tsv opened as a workbook) may reach,
 * in MB. The editors take it through setDelimitedImportLimit, so the value the
 * user picks applies to the next file they open.
 */
function currentCsvImportLimitMb(): number {
  return csvImportLimitMb(readAppSettings(APP_SETTINGS_PATH()))
}

let cachedAutoSaveDefault: AutoSaveDefault | null = null

function currentAutoSaveDefault(): AutoSaveDefault {
  if (cachedAutoSaveDefault) return cachedAutoSaveDefault
  const saved = readAppSettings(APP_SETTINGS_PATH())
  const updatedAt = saved.autoSaveDefaultUpdatedAt
  cachedAutoSaveDefault = {
    on: saved.autoSaveDefault === true,
    updatedAt: typeof updatedAt === 'number' && updatedAt > 0 ? updatedAt : 0,
  }
  return cachedAutoSaveDefault
}

/** MCP server settings (persisted in userData/app-settings.json; default off). */
function currentMcpSettings(): McpSettings {
  const saved = readAppSettings(APP_SETTINGS_PATH())
  const port = saved.mcpPort
  return {
    enabled: saved.mcpEnabled === true,
    port:
      typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536
        ? port
        : DEFAULT_MCP_PORT,
    background: saved.mcpBackground === true,
    logging: saved.mcpLogging === true,
  }
}

let cachedTabSleepEnabled: boolean | null = null

function tabSleepEnabled(): boolean {
  cachedTabSleepEnabled ??= readAppSettings(APP_SETTINGS_PATH()).tabSleepEnabled !== false
  return cachedTabSleepEnabled
}

/**
 * The app-session tool-allow set (the AI confirm card's Always allow (this session)),
 * main-side memory only: created here, handed to the workbench IPC, and
 * never persisted — the set's lifetime IS the app's (see
 * ai-session-allows.ts).
 */
const aiSessionAllows = createAiSessionAllows()

/**
 * The AI lineage store (`userData/ai-lineage.jsonl`): the durable "this
 * document came from an AI task" facts the doc-bound panel's continuity seed
 * reads. One instance for the process — the store serializes its own writes —
 * created lazily so the file's parent (userData) exists by the first record.
 */
let aiLineageStore: AiLineageStore | null = null
const aiLineage = (): AiLineageStore =>
  (aiLineageStore ??= createAiLineage({
    filePath: join(app.getPath('userData'), 'ai-lineage.jsonl'),
  }))

let cachedAiPanelPrefs: AiPanelPrefs | null = null
function currentAiPanelPrefs(): AiPanelPrefs {
  if (cachedAiPanelPrefs) return cachedAiPanelPrefs
  const saved = readAppSettings(APP_SETTINGS_PATH())
  cachedAiPanelPrefs = normalizeAiPanelPrefs({
    side: saved.aiPanelSide,
    fontSize: saved.aiPanelFontSize,
    customFontSize: saved.aiPanelCustomFontSize,
    spellcheck: saved.aiPanelSpellcheck,
    openInNewDocs: saved.aiPanelOpenInNewDocs,
    showAiSidebar: saved.aiPanelShowSidebar,
    showStreaming: saved.aiPanelShowStreaming,
    showThinking: saved.aiPanelShowThinking,
    showToolCalls: saved.aiPanelShowToolCalls,
    replyStyle: saved.aiPanelReplyStyle,
  })
  return cachedAiPanelPrefs
}

// ---- anonymous usage analytics (see src/main/analytics.ts) ----
// Stays a no-op until initAnalytics() runs at startup; keyless builds
// (source/forks) keep the no-op forever, so every track() call is safe.

let analytics: Analytics = { active: false, track: () => {} }

let cachedAnalyticsEnabled: boolean | null = null

function analyticsEnabled(): boolean {
  cachedAnalyticsEnabled ??= analyticsEnabledFrom(readAppSettings(APP_SETTINGS_PATH()))
  return cachedAnalyticsEnabled
}

function resolveAnalyticsKeys(): AnalyticsKeys | null {
  // Only packaged extraMetadata is authoritative. Source/dev runs never read
  // runtime credentials and therefore remain a strict no-op.
  if (!app.isPackaged) return null
  try {
    return extractPackagedAnalyticsKeys(
      JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')),
      app.isPackaged,
    )
  } catch {
    return null
  }
}

function persistAnalyticsPreference(enabled: boolean): boolean {
  const previous = cachedAnalyticsEnabled
  // Change the in-memory gate before touching disk. The synchronous atomic
  // write prevents another event from being handled in between.
  cachedAnalyticsEnabled = enabled
  try {
    writeAppSettings(APP_SETTINGS_PATH(), { [ANALYTICS_ENABLED_KEY]: enabled })
    return true
  } catch (error) {
    cachedAnalyticsEnabled = previous
    throw error
  }
}

function initAnalytics(): void {
  try {
    let clientState: ReturnType<typeof ensureAnalyticsClientState> | null = null
    const getClientState = () => (clientState ??= ensureAnalyticsClientState(APP_SETTINGS_PATH()))
    analytics = createAnalytics({
      keys: resolveAnalyticsKeys(),
      getClientId: () => getClientState().clientId,
      isEnabled: analyticsEnabled,
      shouldTrackFirstLaunch: () => getClientState().firstLaunchPending,
      onFirstLaunchSent: () => markAnalyticsFirstLaunchSent(APP_SETTINGS_PATH()),
      // Country-only approximation from OS regional settings. This avoids an
      // IP lookup while populating GA4's built-in Country dimension.
      getCountryCode: () => app.getLocaleCountryCode(),
      // evaluated per event: ui_lang follows live language switches
      baseParams: () => ({
        app_version: app.getVersion(),
        platform: process.platform,
        os_version: process.getSystemVersion(),
        ui_lang: currentLang(),
      }),
    })
  } catch {
    // analytics must never block startup
  }
}

// ---- "star us on GitHub" prompt (see star-prompt.ts for the rules) ----

const readStarPrompt = () =>
  asStarPromptState(readAppSettings(APP_SETTINGS_PATH())[STAR_PROMPT_KEY])
const writeStarPrompt = (state: ReturnType<typeof readStarPrompt>) =>
  writeAppSetting(APP_SETTINGS_PATH(), STAR_PROMPT_KEY, state)

/** set at startup when this is the first launch after an upgrade; consumed by
 * the first starPromptShouldShow query of the session */
let upgradeStarPromptPending = false

/** a granted show, cached for the session: repeated queries (React StrictMode
 * double-effects, AppFrame remounts) must return the same answer instead of
 * burning another lifetime show or flipping to a snoozed "false" */
let starPromptSessionGrant: StarPromptShow | null = null

/** every successful document open counts toward the prompt's value threshold */
function recordStarPromptDocOpen(): void {
  try {
    const state = readStarPrompt()
    const next = withDocOpen(state)
    if (next !== state) writeStarPrompt(next)
  } catch {
    // settings write failures must never break opening a document
  }
}

// Stargazer count for the settings About pane; fetched main-side (the
// renderer CSP has no api.github.com) and cached per session — the exact
// number is decoration, staleness is fine.
let cachedGithubStars: number | null = null

async function fetchGithubStars(): Promise<number | null> {
  if (cachedGithubStars !== null) return cachedGithubStars
  try {
    const response = await fetch('https://api.github.com/repos/genspark-ai/genoffice', {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return null
    const body: unknown = await response.json()
    const count = (body as { stargazers_count?: unknown }).stargazers_count
    if (typeof count !== 'number' || !Number.isFinite(count)) return null
    cachedGithubStars = count
    return count
  } catch {
    return null
  }
}

const tMain = createI18n({
  zh: {
    menuTabSave: '保存',
    menuTabSaveAs: '另存为…',
    menuTabPrint: '打印…',
    menuTabRename: '重命名',
    menuTabDuplicate: '创建副本（复制已保存的文件）',
    menuTabSplitBeside: '左右分屏',
    menuTabCloseSplit: '退出分屏',
    menuTabCompare: '比较文字差异',
    menuTabCopyPath: '复制路径',
    menuTabCopyName: '复制文件名',
    menuTabReveal: '在文件夹中显示',
    menuTabOpenInTerminal: '在终端中打开',
    menuTabOpenDefault: '使用默认应用打开',
    menuTabMoveLeft: '向左移动',
    menuTabMoveRight: '向右移动',
    menuTabCloseOthers: '关闭其他标签页',
    menuTabCloseRight: '关闭右侧标签页',
    menuTabCloseAll: '关闭所有标签页',
    menuTabReopen: '重新打开关闭的标签页',
    menuTabPin: '固定标签页（不休眠）',
    menuTabUnpin: '取消固定标签页',
    dlgAddFolderRoot: '添加文件夹到首页',
    dlgAddKbFiles: '将文件添加到知识库',
    watchdogTitle: '文档占用资源过高',
    watchdogBody:
      '“{title}” 已持续数分钟占用大量内存或 CPU（内存 {memory} MB，CPU {cpu}%）。可以继续等待，或关闭这个文档（有未保存的改动会先询问是否保存）。诊断信息已记录。', // public-hygiene: allow
    watchdogWait: '继续等待',
    watchdogClose: '关闭文档',
    watchdogIgnore: '本次不再提醒',
    watchdogSharedTitle: '多个文档占用了过多资源',
    watchdogSharedBody:
      '共有 {count} 个文档共享同一个进程，当前总计占用 {memory} MB 内存、{cpu}% CPU。可以继续等待，或选择关闭其中一个文档。诊断信息已记录。',
    watchdogCloseNamed: '关闭“{title}”',
    rendererGoneTitle: '文档意外关闭',
    rendererGoneBody:
      '“{title}”所在的渲染进程已退出（{reason}）。可以重新打开该文件，或直接关闭标签页。诊断信息已记录。',
    rendererGoneReopen: '重新打开',
    errFolderRootUnusable: '无法读取所选文件夹',
    menuFile: '文件',
    menuSectionNew: '新建',
    menuOpenInNewWindow: '在新窗口中打开',
    menuTabPinToDesktop: '钉到桌面',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: '未命名表格',
    untitledDoc: '未命名文档',
    untitledDeck: '未命名演示文稿',
    untitledMarkdown: '未命名 Markdown',
    untitledHtml: '未命名 HTML',
    untitledWhiteboard: "未命名白板",
    untitledMedia: '媒体文件',
    untitledPdf: '未命名 PDF',
    untitledBrowser: '浏览器',
    untitledCompare: '文档对比',
    untitledTerminal: '终端控制台',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: '导出为 PDF…',
    menuExportImages: '导出为图片…',
    menuExportHtml: '导出为单文件 HTML…',
    menuOpenInDocs: '转换为 Docs 文档并打开',
    menuPrint: '打印…',
    menuFind: '查找',
    menuOpen: '打开…',
    menuSave: '保存',
    menuSaveAs: '另存为…',
    menuClose: '关闭',
    menuEdit: '编辑',
    menuView: '视图',
    menuUiZoomIn: '界面放大',
    menuUiZoomOut: '界面缩小',
    menuUiZoomReset: '界面缩放重置为 100%',
    menuWindow: '窗口',
    menuHome: '首页',
    backToHome: '返回首页',
    dlgOpenTitle: '打开文件',
    filterSupported: '支持的文件',
    filterWord: 'Word 文档',
    filterExcel: 'Excel 工作簿',
    filterPpt: 'PowerPoint 演示文稿',
    filterMarkdown: '文本文件 (Markdown, TXT, JSON)',
    filterHtml: 'HTML 文档',
    filterMedia: '媒体文件',
    filterPdf: 'PDF 文档',
    errBadArgs: '参数无效',
    errBadName: '文件名不合法',
    errBadExtension: '这个扩展名不受支持，改了文件就打不开了',
    errMissing: '文件不存在',
    errExists: '同名文件已存在',
    errRenameFailed: '重命名失败',
    errPdfSaveAsFailed: '另存为 PDF 失败',
    errNewTabFailed: '新建文档失败',
    errDuplicateFailed: '复制文件失败',
    errUnsupportedExt: '暂不支持 .{ext} 类型',
    copySuffix: '副本',
    menuHelp: '帮助',
    menuUserGuide: '使用手册',
    thirdPartyNotices: '第三方软件声明',
    menuExportDocx: '导出为 Word…',
    btnCancel: '取消',
    pdfDocxFailedMsg: '导出为 Word 失败',
    pdfConvertFailedMsg: '导出为 Markdown / HTML 失败',
    pdfDocxBusyMsg: '正在转换中，请等待当前导出完成。',
    menuExportPptx: '导出为 PPT…',
    pdfPptxFailedMsg: '导出为 PPT 失败',
    pdfPptxBusyMsg: '正在转换中，请等待当前导出完成。',
    pdfPptxLocalScannedDetail: '本地转换已按图片保真导出各页，幻灯片中的文字不可编辑。',
    menuExportXlsx: '导出为 Excel…',
    pdfXlsxFailedMsg: '导出为 Excel 失败',
    pdfXlsxBusyMsg: '正在转换中，请等待当前导出完成。',
    pdfXlsxLocalScannedDetail: '扫描页无法转换为单元格，对应工作表中已写入提示行。',
    pdfXlsxLocalSkippedMsg: '部分页面未转换为单元格',
    pdfXlsxLocalSkippedDetail: '第 {pages} 页无法转换为单元格，对应工作表中已写入提示行。',
    pdfDocxLocalScannedMsg: '检测到扫描件',
    pdfMdLocalMissingMsg: 'Markdown 中缺少部分内容',
    pdfMdLocalScannedDetail: '未能识别出可编辑的文本，Markdown 文件没有可用内容。',
    pdfMdLocalDroppedDetail: '第 {pages} 页无法可靠重建，Markdown 不含图片，该页内容已缺失。',
    pdfDocxLocalScannedDetail: '本地转换已按图片保真导出各页，未能识别出可编辑的文本。',
    pdfDocxLocalDegradedMsg: '部分页面已按图片导出',
    pdfDocxLocalDegradedDetail: '第 {pages} 页版面无法可靠重建，已按整页图片保真导出。',
    pdfDocxLocalOcrMsg: '扫描页已转换为可编辑文本',
    pdfDocxLocalOcrDetail:
      '第 {pages} 页为扫描件，已通过本地 OCR 识别为可编辑文字，建议校对识别结果。',
    pdfDocxLocalEncryptedDetail: '此 PDF 已加密，未提供正确的密码，无法转换。',
    pdfDocxLocalUnsupportedEncDetail: '该文件使用证书加密或不支持的加密方式，无法转换。',
    pdfPwdTitle: '输入密码',
    pdfPwdPrompt: '此 PDF 已加密，请输入打开密码：',
    pdfPwdRetryPrompt: '密码不正确，请重试。',
    pdfPwdOk: '确定',
    pdfPwdVerifying: '正在验证密码…',
    pdfPwdLabel: '密码',
    pdfPwdPlaceholder: '输入打开密码',
    pdfPwdShow: '显示密码',
    pdfPwdHide: '隐藏密码',
    pdfDocxLocalCorruptDetail: '文件已损坏或不是有效的 PDF，无法转换。',
    dlgPickSaveDir: '选择默认保存位置',
    errSaveDirUnusable: '所选文件夹不可写，无法用作默认保存位置',
    browserConfirmClickMsg: 'AI 助手要点击网页“{page}”中的元素',
    browserConfirmFillMsg: 'AI 助手要在网页“{page}”中填写内容',
    browserConfirmPage: '页面：{url}',
    browserConfirmSelector: '目标元素：{selector}',
    browserConfirmValue: '填入内容：{value}',
    browserConfirmAllow: '允许',
    browserConfirmDeny: '拒绝',
  },
  en: {
    menuTabSave: 'Save',
    menuTabSaveAs: 'Save As…',
    menuTabPrint: 'Print…',
    menuTabRename: 'Rename',
    menuTabDuplicate: 'Duplicate (copy the saved file)',
    menuTabSplitBeside: 'Split side by side',
    menuTabCloseSplit: 'Exit split view',
    menuTabCompare: 'Compare text diff',
    menuTabCopyPath: 'Copy path',
    menuTabCopyName: 'Copy file name',
    menuTabReveal: 'Show in folder',
    menuTabOpenInTerminal: 'Open in Terminal',
    menuTabOpenDefault: 'Open with the default app',
    menuTabMoveLeft: 'Move left',
    menuTabMoveRight: 'Move right',
    menuTabCloseOthers: 'Close other tabs',
    menuTabCloseRight: 'Close tabs to the right',
    menuTabCloseAll: 'Close all tabs',
    menuTabReopen: 'Reopen closed tab',
    menuTabPin: 'Pin tab (keep loaded)',
    menuTabUnpin: 'Unpin tab',
    dlgAddFolderRoot: 'Add Folder to Home',
    dlgAddKbFiles: 'Add Files to the Knowledge Base',
    watchdogTitle: 'Document is using too many resources',
    watchdogBody:
      '"{title}" has been using a lot of memory or CPU for several minutes ({memory} MB, {cpu}% CPU). You can keep waiting, or close the document (you will be asked to save unsaved changes first). Diagnostics have been recorded.',
    watchdogWait: 'Keep Waiting',
    watchdogClose: 'Close Document',
    watchdogIgnore: "Don't Remind Again",
    watchdogSharedTitle: 'Shared document process is using too many resources',
    watchdogSharedBody:
      '{count} documents share this renderer process ({memory} MB, {cpu}% CPU total). You can keep waiting or close one of the documents. Diagnostics have been recorded.',
    watchdogCloseNamed: 'Close "{title}"',
    rendererGoneTitle: 'Document closed unexpectedly',
    rendererGoneBody:
      'The renderer for "{title}" exited ({reason}). You can reopen the file or close the tab. Diagnostics have been recorded.',
    rendererGoneReopen: 'Reopen',
    errFolderRootUnusable: 'The selected folder cannot be read',
    menuFile: 'File',
    menuSectionNew: 'New',
    menuView: 'View',
    menuUiZoomIn: 'Interface Zoom In',
    menuUiZoomOut: 'Interface Zoom Out',
    menuUiZoomReset: 'Reset Interface Zoom',
    menuOpenInNewWindow: 'Open in New Window',
    menuTabPinToDesktop: 'Pin to Desktop',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Untitled Spreadsheet',
    untitledDoc: 'Untitled Document',
    untitledDeck: 'Untitled Presentation',
    untitledMarkdown: 'Untitled Markdown',
    untitledHtml: 'Untitled HTML',
    untitledWhiteboard: "Untitled Whiteboard",
    untitledMedia: 'Media',
    untitledPdf: 'Untitled PDF',
    untitledBrowser: 'Browser',
    untitledCompare: 'Document Compare',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Export as PDF…',
    menuExportImages: 'Export as Images…',
    menuExportHtml: 'Export as Single-File HTML…',
    menuOpenInDocs: 'Convert and Open in Docs',
    menuPrint: 'Print…',
    menuFind: 'Find',
    menuOpen: 'Open…',
    menuSave: 'Save',
    menuSaveAs: 'Save As…',
    menuClose: 'Close',
    menuEdit: 'Edit',
    menuWindow: 'Window',
    menuHome: 'Home',
    backToHome: 'Back to Home',
    dlgOpenTitle: 'Open File',
    filterSupported: 'Supported Files',
    filterWord: 'Word Documents',
    filterExcel: 'Excel Workbooks',
    filterPpt: 'PowerPoint Presentations',
    filterMarkdown: 'Text Files (Markdown, TXT, JSON)',
    filterHtml: 'HTML Documents',
    filterMedia: 'Media Files',
    filterPdf: 'PDF Documents',
    errBadArgs: 'Invalid arguments',
    errBadName: 'Invalid file name',
    errBadExtension: 'That extension is not supported, and the file would no longer open',
    errMissing: 'File not found',
    errExists: 'A file with that name already exists',
    errRenameFailed: 'Rename failed',
    errPdfSaveAsFailed: 'Could not save the PDF copy',
    errNewTabFailed: 'Could not create the new document',
    errDuplicateFailed: 'Could not duplicate the file',
    errUnsupportedExt: '.{ext} files are not supported',
    copySuffix: 'copy',
    menuHelp: 'Help',
    menuUserGuide: 'User Guide',
    thirdPartyNotices: 'Third-Party Notices',
    menuExportDocx: 'Export as Word…',
    btnCancel: 'Cancel',
    pdfDocxFailedMsg: 'Export as Word failed',
    pdfConvertFailedMsg: 'Export as Markdown / HTML failed',
    pdfDocxBusyMsg: 'A Word export is already in progress. Please wait for it to finish.',
    menuExportPptx: 'Export as PowerPoint…',
    pdfPptxFailedMsg: 'Export as PowerPoint failed',
    pdfPptxBusyMsg: 'An export is already in progress. Please wait for it to finish.',
    pdfPptxLocalScannedDetail:
      'Each page was exported as a full-page image; the text on the slides is not editable.',
    menuExportXlsx: 'Export as Excel…',
    pdfXlsxFailedMsg: 'Export as Excel failed',
    pdfXlsxBusyMsg: 'An export is already in progress. Please wait for it to finish.',
    pdfXlsxLocalScannedDetail:
      "Scanned pages cannot be converted to cells; each page's worksheet carries a notice row instead.",
    pdfXlsxLocalSkippedMsg: 'Some pages were not converted to cells',
    pdfXlsxLocalSkippedDetail:
      'Pages {pages} could not be converted to cells; their worksheets carry a notice row instead.',
    pdfDocxLocalScannedMsg: 'Scanned document detected',
    pdfMdLocalMissingMsg: 'Some content is missing from the Markdown',
    pdfMdLocalScannedDetail:
      'No editable text could be recognized, so the Markdown file has no usable content.',
    pdfMdLocalDroppedDetail:
      'Page(s) {pages} could not be reliably reconstructed; Markdown cannot carry images, so their content is missing.',
    pdfDocxLocalScannedDetail:
      'The pages were exported as images to preserve their appearance; no editable text could be recognized.',
    pdfDocxLocalDegradedMsg: 'Some pages were exported as images',
    pdfDocxLocalDegradedDetail:
      'Page(s) {pages} could not be reliably reconstructed and were exported as full-page images.',
    pdfDocxLocalOcrMsg: 'Scanned pages converted to editable text',
    pdfDocxLocalOcrDetail:
      'Page(s) {pages} were scans; their text was recovered with on-device OCR. Please proofread the result.',
    pdfDocxLocalEncryptedDetail:
      'This PDF is encrypted and could not be opened without the correct password.',
    pdfDocxLocalUnsupportedEncDetail:
      'This PDF uses certificate-based or otherwise unsupported encryption and cannot be converted.',
    pdfPwdTitle: 'Enter Password',
    pdfPwdPrompt: 'This PDF is encrypted. Enter the password to open it:',
    pdfPwdRetryPrompt: 'Incorrect password. Please try again.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Verifying password…',
    pdfPwdLabel: 'Password',
    pdfPwdPlaceholder: 'Enter the open password',
    pdfPwdShow: 'Show password',
    pdfPwdHide: 'Hide password',
    pdfDocxLocalCorruptDetail: 'The file is damaged or not a valid PDF and cannot be converted.',
    dlgPickSaveDir: 'Choose Default Save Location',
    errSaveDirUnusable:
      'The selected folder is not writable and cannot be used as the default save location',
    browserConfirmClickMsg: 'The AI assistant wants to click an element on “{page}”',
    browserConfirmFillMsg: 'The AI assistant wants to fill in a field on “{page}”',
    browserConfirmPage: 'Page: {url}',
    browserConfirmSelector: 'Element: {selector}',
    browserConfirmValue: 'Text to type: {value}',
    browserConfirmAllow: 'Allow',
    browserConfirmDeny: 'Deny',
  },
  vi: {
    menuTabSave: 'Lưu',
    menuTabSaveAs: 'Lưu thành…',
    menuTabPrint: 'In…',
    menuTabRename: 'Đổi tên',
    menuTabDuplicate: 'Nhân bản (sao chép file đã lưu)',
    menuTabSplitBeside: 'Chia đôi màn hình',
    menuTabCloseSplit: 'Thoát chia đôi màn hình',
    menuTabCompare: 'So sánh khác biệt văn bản',
    menuTabCopyPath: 'Sao chép đường dẫn',
    menuTabCopyName: 'Sao chép tên file',
    menuTabReveal: 'Mở thư mục chứa file',
    menuTabOpenInTerminal: 'Mở trong Terminal',
    menuTabOpenDefault: 'Mở bằng ứng dụng mặc định',
    menuTabMoveLeft: 'Dời sang trái',
    menuTabMoveRight: 'Dời sang phải',
    menuTabCloseOthers: 'Đóng các thẻ khác',
    menuTabCloseRight: 'Đóng các thẻ bên phải',
    menuTabCloseAll: 'Đóng tất cả các thẻ',
    menuTabReopen: 'Mở lại thẻ vừa đóng',
    menuTabPin: 'Ghim thẻ (luôn tải)',
    menuTabUnpin: 'Bỏ ghim thẻ',
    dlgAddFolderRoot: 'Thêm thư mục vào Trang chủ',
    dlgAddKbFiles: 'Thêm tệp vào Cơ sở kiến thức',
    watchdogTitle: 'Tài liệu đang dùng quá nhiều tài nguyên',
    watchdogBody:
      '"{title}" đã dùng nhiều bộ nhớ hoặc CPU trong vài phút ({memory} MB, {cpu}% CPU). Bạn có thể tiếp tục chờ hoặc đóng tài liệu này (sẽ hỏi lưu các thay đổi chưa lưu trước). Thông tin chẩn đoán đã được ghi lại.',
    watchdogWait: 'Tiếp tục chờ',
    watchdogClose: 'Đóng tài liệu',
    watchdogIgnore: 'Không nhắc lại nữa',
    watchdogSharedTitle: 'Tiến trình tài liệu dùng chung đang chiếm quá nhiều tài nguyên',
    watchdogSharedBody:
      '{count} tài liệu dùng chung tiến trình này ({memory} MB, {cpu}% CPU). Bạn có thể tiếp tục chờ hoặc đóng một tài liệu. Thông tin chẩn đoán đã được ghi lại.',
    watchdogCloseNamed: 'Đóng "{title}"',
    rendererGoneTitle: 'Tài liệu đã đóng đột ngột',
    rendererGoneBody:
      'Tiến trình kết xuất của "{title}" đã thoát ({reason}). Bạn có thể mở lại tệp hoặc đóng thẻ. Thông tin chẩn đoán đã được ghi lại.',
    rendererGoneReopen: 'Mở lại',
    errFolderRootUnusable: 'Không thể đọc thư mục đã chọn',
    menuFile: 'Tệp',
    menuSectionNew: 'Mới',
    menuOpenInNewWindow: 'Mở trong cửa sổ mới',
    menuTabPinToDesktop: 'Ghim vào màn hình chính',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Bảng tính chưa có tiêu đề',
    untitledDoc: 'Tài liệu chưa có tiêu đề',
    untitledDeck: 'Bản trình bày chưa có tiêu đề',
    untitledMarkdown: 'Markdown chưa có tiêu đề',
    untitledHtml: 'HTML chưa có tiêu đề',
    untitledWhiteboard: "Bảng trắng chưa có tiêu đề",
    untitledMedia: 'Tệp phương tiện',
    untitledPdf: 'PDF chưa có tiêu đề',
    untitledBrowser: 'Trình duyệt',
    untitledCompare: 'So sánh tài liệu',
    untitledTerminal: 'Thiết bị đầu cuối',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Xuất dưới dạng PDF…',
    menuExportImages: 'Xuất dưới dạng hình ảnh…',
    menuExportHtml: 'Xuất dưới dạng HTML một tệp…',
    menuOpenInDocs: 'Chuyển đổi và mở trong Docs',
    menuPrint: 'In…',
    menuFind: 'Tìm kiếm',
    menuOpen: 'Mở…',
    menuSave: 'Lưu',
    menuSaveAs: 'Lưu dưới dạng…',
    menuClose: 'Đóng',
    menuEdit: 'Chỉnh sửa',
    menuView: 'Xem',
    menuUiZoomIn: 'Phóng to giao diện',
    menuUiZoomOut: 'Thu nhỏ giao diện',
    menuUiZoomReset: 'Đặt lại mức phóng giao diện về 100%',
    menuWindow: 'Cửa sổ',
    menuHome: 'Trang chủ',
    backToHome: 'Quay lại Trang chủ',
    dlgOpenTitle: 'Mở tệp',
    filterSupported: 'Các tệp được hỗ trợ',
    filterWord: 'Tài liệu Word',
    filterExcel: 'Sổ làm việc Excel',
    filterPpt: 'Bản trình bày PowerPoint',
    filterMarkdown: 'Tệp văn bản (Markdown, TXT, JSON)',
    filterHtml: 'Tài liệu HTML',
    filterMedia: 'Tệp phương tiện',
    filterPdf: 'Tài liệu PDF',
    errBadArgs: 'Đối số không hợp lệ',
    errBadName: 'Tên tệp không hợp lệ',
    errBadExtension: 'Phần mở rộng đó không được hỗ trợ và tệp sẽ không còn mở được',
    errMissing: 'Không tìm thấy tệp',
    errExists: 'Một tệp có tên đó đã tồn tại',
    errRenameFailed: 'Đổi tên thất bại',
    errPdfSaveAsFailed: 'Không thể lưu bản sao PDF',
    errNewTabFailed: 'Không thể tạo tài liệu mới',
    errDuplicateFailed: 'Không thể nhân bản tệp',
    errUnsupportedExt: 'Tệp .{ext} không được hỗ trợ',
    copySuffix: 'bản sao',
    menuHelp: 'Trợ giúp',
    menuUserGuide: 'Hướng dẫn sử dụng',
    thirdPartyNotices: 'Thông báo của bên thứ ba',
    menuExportDocx: 'Xuất dưới dạng Word…',
    btnCancel: 'Hủy',
    pdfDocxFailedMsg: 'Xuất dưới dạng Word thất bại',
    pdfConvertFailedMsg: 'Xuất dưới dạng Markdown / HTML thất bại',
    pdfDocxBusyMsg: 'Một tác vụ xuất Word đang được tiến hành. Vui lòng đợi tác vụ hoàn tất.',
    menuExportPptx: 'Xuất dưới dạng PowerPoint…',
    pdfPptxFailedMsg: 'Xuất dưới dạng PowerPoint thất bại',
    pdfPptxBusyMsg: 'Một tác vụ xuất đang được tiến hành. Vui lòng đợi tác vụ hoàn tất.',
    pdfPptxLocalScannedDetail:
      'Mỗi trang đã được xuất dưới dạng hình ảnh toàn trang; văn bản trên các trang trình bày không thể chỉnh sửa.',
    menuExportXlsx: 'Xuất dưới dạng Excel…',
    pdfXlsxFailedMsg: 'Xuất dưới dạng Excel thất bại',
    pdfXlsxBusyMsg: 'Một tác vụ xuất đang được tiến hành. Vui lòng đợi tác vụ hoàn tất.',
    pdfXlsxLocalScannedDetail:
      'Các trang quét không thể chuyển đổi thành các ô; thay vào đó, trang tính của mỗi trang có một hàng thông báo.',
    pdfXlsxLocalSkippedMsg: 'Một số trang không được chuyển đổi thành ô',
    pdfXlsxLocalSkippedDetail:
      'Các trang {pages} không thể chuyển đổi thành ô; thay vào đó bảng tính của chúng có một hàng thông báo.',
    pdfDocxLocalScannedMsg: 'Phát hiện tài liệu quét',
    pdfMdLocalMissingMsg: 'Markdown thiếu một phần nội dung',
    pdfMdLocalScannedDetail:
      'Không nhận dạng được văn bản có thể chỉnh sửa, tệp Markdown không có nội dung sử dụng được.',
    pdfMdLocalDroppedDetail:
      'Trang {pages} không thể tái dựng đáng tin cậy; Markdown không chứa được hình ảnh nên nội dung các trang này bị thiếu.',
    pdfDocxLocalScannedDetail:
      'Các trang được xuất dưới dạng hình ảnh để bảo toàn giao diện; không nhận dạng được văn bản có thể chỉnh sửa.',
    pdfDocxLocalDegradedMsg: 'Một số trang được xuất dưới dạng hình ảnh',
    pdfDocxLocalDegradedDetail:
      '(Các) trang {pages} không thể tái cấu trúc đáng tin cậy và đã được xuất dưới dạng hình ảnh toàn trang.',
    pdfDocxLocalOcrMsg: 'Các trang quét đã được chuyển đổi thành văn bản có thể chỉnh sửa',
    pdfDocxLocalOcrDetail:
      '(Các) trang {pages} là bản quét; văn bản của chúng đã được phục hồi bằng OCR trên thiết bị. Vui lòng kiểm tra lại kết quả.',
    pdfDocxLocalEncryptedDetail:
      'Tệp PDF này đã được mã hóa và không thể mở nếu không có mật khẩu chính xác.',
    pdfDocxLocalUnsupportedEncDetail:
      'Tệp PDF này sử dụng mã hóa dựa trên chứng thư số hoặc mã hóa không được hỗ trợ khác và không thể chuyển đổi.',
    pdfPwdTitle: 'Nhập mật khẩu',
    pdfPwdPrompt: 'Tệp PDF này đã được mã hóa. Nhập mật khẩu để mở:',
    pdfPwdRetryPrompt: 'Mật khẩu không chính xác. Vui lòng thử lại.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Đang xác minh mật khẩu…',
    pdfPwdLabel: 'Mật khẩu',
    pdfPwdPlaceholder: 'Nhập mật khẩu để mở',
    pdfPwdShow: 'Hiện mật khẩu',
    pdfPwdHide: 'Ẩn mật khẩu',
    pdfDocxLocalCorruptDetail:
      'Tệp bị hỏng hoặc không phải là tệp PDF hợp lệ và không thể chuyển đổi.',
    dlgPickSaveDir: 'Chọn vị trí lưu mặc định',
    errSaveDirUnusable: 'Thư mục đã chọn không thể ghi và không thể dùng làm vị trí lưu mặc định',
    browserConfirmClickMsg: 'Trợ lý AI muốn nhấp vào một phần tử trên trang “{page}”',
    browserConfirmFillMsg: 'Trợ lý AI muốn điền nội dung vào trang “{page}”',
    browserConfirmPage: 'Trang: {url}',
    browserConfirmSelector: 'Phần tử: {selector}',
    browserConfirmValue: 'Nội dung sẽ điền: {value}',
    browserConfirmAllow: 'Cho phép',
    browserConfirmDeny: 'Từ chối',
  },
  ja: {
    menuTabSave: '保存',
    menuTabSaveAs: '名前を付けて保存…',
    menuTabPrint: '印刷…',
    menuTabRename: '名前を変更',
    menuTabDuplicate: '複製（保存済みファイルのコピー）',
    menuTabSplitBeside: '左右に分割',
    menuTabCloseSplit: '分割表示を終了',
    menuTabCompare: 'テキストの差分を比較',
    menuTabCopyPath: 'パスをコピー',
    menuTabCopyName: 'ファイル名をコピー',
    menuTabReveal: 'フォルダーで表示',
    menuTabOpenInTerminal: 'ターミナルで開く',
    menuTabOpenDefault: '既定のアプリで開く',
    menuTabMoveLeft: '左へ移動',
    menuTabMoveRight: '右へ移動',
    menuTabCloseOthers: '他のタブを閉じる',
    menuTabCloseRight: '右側のタブを閉じる',
    menuTabCloseAll: 'すべてのタブを閉じる',
    menuTabReopen: '閉じたタブを再度開く',
    menuTabPin: 'タブをピン留め（スリープしない）',
    menuTabUnpin: 'タブのピン留めを解除',
    dlgAddFolderRoot: 'フォルダーをホームに追加',
    dlgAddKbFiles: 'ファイルをナレッジベースに追加',
    watchdogTitle: 'ドキュメントのリソース使用量が過大です',
    watchdogBody:
      '「{title}」が数分間にわたり大量のメモリまたは CPU を使用しています（メモリ {memory} MB、CPU {cpu}%）。そのまま待つか、このドキュメントを閉じることができます（未保存の変更がある場合は保存を確認します）。診断情報を記録しました。',
    watchdogWait: '待つ',
    watchdogClose: 'ドキュメントを閉じる',
    watchdogIgnore: '今回は再通知しない',
    watchdogSharedTitle: '共有プロセスがリソースを過大に使用しています',
    watchdogSharedBody:
      '{count} 件のドキュメントがこのプロセスを共有しています（合計 {memory} MB、CPU {cpu}%）。待つか、いずれかのドキュメントを閉じることができます。診断情報を記録しました。',
    watchdogCloseNamed: '「{title}」を閉じる',
    rendererGoneTitle: 'ドキュメントが予期せず閉じられました',
    rendererGoneBody:
      '「{title}」のレンダラーが終了しました（{reason}）。再度開くか、タブを閉じることができます。診断情報を記録しました。',
    rendererGoneReopen: '再度開く',
    errFolderRootUnusable: '選択したフォルダーを読み取れません',
    menuFile: 'ファイル',
    menuSectionNew: '新規作成',
    menuOpenInNewWindow: '新しいウィンドウで開く',
    menuTabPinToDesktop: 'デスクトップにピン留め',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: '無題のスプレッドシート',
    untitledDoc: '無題のドキュメント',
    untitledDeck: '無題のプレゼンテーション',
    untitledMarkdown: '無題の Markdown',
    untitledHtml: '無題の HTML',
    untitledWhiteboard: "無題のホワイトボード",
    untitledMedia: 'メディア',
    untitledPdf: '無題の PDF',
    untitledBrowser: 'ブラウザ',
    untitledCompare: 'ドキュメント比較',
    untitledTerminal: 'ターミナル',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'PDF として書き出す…',
    menuExportImages: '画像としてエクスポート…',
    menuExportHtml: '単一ファイル HTML として書き出す…',
    menuOpenInDocs: 'Docs 文書に変換して開く',
    menuPrint: '印刷…',
    menuFind: '検索',
    menuOpen: '開く…',
    menuSave: '保存',
    menuSaveAs: '名前を付けて保存…',
    menuClose: '閉じる',
    menuEdit: '編集',
    menuView: '表示',
    menuUiZoomIn: 'UI を拡大',
    menuUiZoomOut: 'UI を縮小',
    menuUiZoomReset: 'UI の拡大率を 100% にリセット',
    menuWindow: 'ウィンドウ',
    menuHome: 'ホーム',
    backToHome: 'ホームに戻る',
    dlgOpenTitle: 'ファイルを開く',
    filterSupported: '対応ファイル',
    filterWord: 'Word 文書',
    filterExcel: 'Excel ブック',
    filterPpt: 'PowerPoint プレゼンテーション',
    filterMarkdown: 'テキストファイル (Markdown, TXT, JSON)',
    filterHtml: 'HTML ドキュメント',
    filterMedia: 'メディアファイル',
    filterPdf: 'PDF ドキュメント',
    errBadArgs: '引数が無効です',
    errBadName: 'ファイル名が無効です',
    errBadExtension: 'その拡張子はサポートされていないため、ファイルを開けなくなります',
    errMissing: 'ファイルが見つかりません',
    errExists: '同名のファイルが既に存在します',
    errRenameFailed: '名前の変更に失敗しました',
    errPdfSaveAsFailed: 'PDF のコピーを保存できませんでした',
    errNewTabFailed: '新規ドキュメントを作成できませんでした',
    errDuplicateFailed: 'ファイルを複製できませんでした',
    errUnsupportedExt: '.{ext} 形式には対応していません',
    copySuffix: 'コピー',
    menuHelp: 'ヘルプ',
    menuUserGuide: 'ユーザーガイド',
    thirdPartyNotices: 'サードパーティソフトウェアに関する通知',
    menuExportDocx: 'Word として書き出す…',
    btnCancel: 'キャンセル',
    pdfDocxFailedMsg: 'Word への書き出しに失敗しました',
    pdfConvertFailedMsg: 'Markdown / HTML への書き出しに失敗しました',
    pdfDocxBusyMsg: 'Word への書き出しが進行中です。完了までお待ちください。',
    menuExportPptx: 'PowerPoint として書き出す…',
    pdfPptxFailedMsg: 'PowerPoint への書き出しに失敗しました',
    pdfPptxBusyMsg: '変換が進行中です。現在の書き出しが完了するまでお待ちください。',
    pdfPptxLocalScannedDetail:
      '各ページは画像として書き出されたため、スライド内のテキストは編集できません。',
    menuExportXlsx: 'Excel として書き出す…',
    pdfXlsxFailedMsg: 'Excel への書き出しに失敗しました',
    pdfXlsxBusyMsg: '変換が進行中です。現在の書き出しが完了するまでお待ちください。',
    pdfXlsxLocalScannedDetail:
      'スキャンされたページはセルに変換できないため、各ページのワークシートに通知行を書き込みました。',
    pdfXlsxLocalSkippedMsg: '一部のページはセルに変換されませんでした',
    pdfXlsxLocalSkippedDetail:
      'ページ {pages} はセルに変換できなかったため、対応するワークシートに通知行を書き込みました。',
    pdfDocxLocalScannedMsg: 'スキャン文書を検出しました',
    pdfMdLocalMissingMsg: 'Markdown に一部の内容が含まれていません',
    pdfMdLocalScannedDetail:
      '編集可能なテキストを認識できなかったため、Markdown ファイルに利用できる内容がありません。',
    pdfMdLocalDroppedDetail:
      'ページ {pages} はレイアウトを確実に再構築できませんでした。Markdown は画像を保持できないため、これらのページの内容は含まれていません。',
    pdfDocxLocalScannedDetail:
      '見た目を保つため各ページを画像として書き出しました。編集可能なテキストは認識できませんでした。',
    pdfDocxLocalDegradedMsg: '一部のページを画像として書き出しました',
    pdfDocxLocalDegradedDetail:
      'ページ {pages} はレイアウトを正確に再構築できなかったため、ページ全体を画像として書き出しました。',
    pdfDocxLocalOcrMsg: 'スキャンページを編集可能なテキストに変換しました',
    pdfDocxLocalOcrDetail:
      'ページ {pages} はスキャン画像のため、ローカル OCR でテキストを復元しました。内容の確認をおすすめします。',
    pdfDocxLocalEncryptedDetail:
      'このPDFは暗号化されており、正しいパスワードがないため変換できませんでした。',
    pdfDocxLocalUnsupportedEncDetail:
      'このPDFは証明書ベースまたは未対応の暗号化方式を使用しているため、変換できません。',
    pdfPwdTitle: 'パスワードを入力',
    pdfPwdPrompt: 'このPDFは暗号化されています。開くためのパスワードを入力してください：',
    pdfPwdRetryPrompt: 'パスワードが正しくありません。もう一度お試しください。',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'パスワードを確認しています…',
    pdfPwdLabel: 'パスワード',
    pdfPwdPlaceholder: '開くパスワードを入力',
    pdfPwdShow: 'パスワードを表示',
    pdfPwdHide: 'パスワードを非表示',
    pdfDocxLocalCorruptDetail: 'ファイルが破損しているか有効なPDFではないため、変換できません。',
    dlgPickSaveDir: '既定の保存先を選択',
    errSaveDirUnusable:
      '選択したフォルダーは書き込みできないため、既定の保存先として使用できません',
    browserConfirmClickMsg: 'AI アシスタントが「{page}」の要素をクリックしようとしています',
    browserConfirmFillMsg: 'AI アシスタントが「{page}」のフィールドに入力しようとしています',
    browserConfirmPage: 'ページ：{url}',
    browserConfirmSelector: '要素：{selector}',
    browserConfirmValue: '入力内容：{value}',
    browserConfirmAllow: '許可',
    browserConfirmDeny: '拒否',
  },
  ko: {
    menuTabSave: '저장',
    menuTabSaveAs: '다른 이름으로 저장…',
    menuTabPrint: '인쇄…',
    menuTabRename: '이름 바꾸기',
    menuTabDuplicate: '복제(저장된 파일 복사)',
    menuTabSplitBeside: '나란히 분할',
    menuTabCloseSplit: '분할 보기 종료',
    menuTabCompare: '텍스트 차이 비교',
    menuTabCopyPath: '경로 복사',
    menuTabCopyName: '파일 이름 복사',
    menuTabReveal: '폴더에서 표시',
    menuTabOpenInTerminal: '터미널에서 열기',
    menuTabOpenDefault: '기본 앱으로 열기',
    menuTabMoveLeft: '왼쪽으로 이동',
    menuTabMoveRight: '오른쪽으로 이동',
    menuTabCloseOthers: '다른 탭 닫기',
    menuTabCloseRight: '오른쪽 탭 닫기',
    menuTabCloseAll: '모든 탭 닫기',
    menuTabReopen: '닫힌 탭 다시 열기',
    menuTabPin: '탭 고정(절전 안 함)',
    menuTabUnpin: '탭 고정 해제',
    dlgAddFolderRoot: '홈에 폴더 추가',
    dlgAddKbFiles: '파일을 지식 베이스에 추가',
    watchdogTitle: '문서가 리소스를 과도하게 사용하고 있습니다',
    watchdogBody:
      '"{title}"이(가) 몇 분 동안 많은 메모리 또는 CPU를 사용하고 있습니다(메모리 {memory} MB, CPU {cpu}%). 계속 기다리거나 이 문서를 닫을 수 있습니다(저장되지 않은 변경 사항이 있으면 먼저 저장 여부를 묻습니다). 진단 정보가 기록되었습니다.',
    watchdogWait: '계속 기다리기',
    watchdogClose: '문서 닫기',
    watchdogIgnore: '다시 알리지 않음',
    watchdogSharedTitle: '공유 문서 프로세스가 리소스를 과도하게 사용 중입니다',
    watchdogSharedBody:
      '{count}개 문서가 이 프로세스를 공유하고 있습니다(총 {memory} MB, CPU {cpu}%). 계속 기다리거나 문서 하나를 닫을 수 있습니다. 진단 정보가 기록되었습니다.',
    watchdogCloseNamed: '"{title}" 닫기',
    rendererGoneTitle: '문서가 예기치 않게 닫혔습니다',
    rendererGoneBody:
      '"{title}" 렌더러가 종료되었습니다({reason}). 파일을 다시 열거나 탭을 닫을 수 있습니다. 진단 정보가 기록되었습니다.',
    rendererGoneReopen: '다시 열기',
    errFolderRootUnusable: '선택한 폴더를 읽을 수 없습니다',
    menuFile: '파일',
    menuSectionNew: '새로 만들기',
    menuOpenInNewWindow: '새 창에서 열기',
    menuTabPinToDesktop: '데스크톱에 고정',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: '제목 없는 스프레드시트',
    untitledDoc: '제목 없는 문서',
    untitledDeck: '제목 없는 프레젠테이션',
    untitledMarkdown: '제목 없는 Markdown',
    untitledHtml: '제목 없는 HTML',
    untitledWhiteboard: "제목 없는 화이트보드",
    untitledMedia: '미디어',
    untitledPdf: '제목 없는 PDF',
    untitledBrowser: '브라우저',
    untitledCompare: '문서 비교',
    untitledTerminal: '터미널',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'PDF로 내보내기…',
    menuExportImages: '이미지로 내보내기…',
    menuExportHtml: '단일 파일 HTML로 내보내기…',
    menuOpenInDocs: 'Docs 문서로 변환하여 열기',
    menuPrint: '인쇄…',
    menuFind: '찾기',
    menuOpen: '열기…',
    menuSave: '저장',
    menuSaveAs: '다른 이름으로 저장…',
    menuClose: '닫기',
    menuEdit: '편집',
    menuView: '보기',
    menuUiZoomIn: 'UI 확대',
    menuUiZoomOut: 'UI 축소',
    menuUiZoomReset: 'UI 배율을 100%로 다시 설정',
    menuWindow: '창',
    menuHome: '홈',
    backToHome: '홈으로 돌아가기',
    dlgOpenTitle: '파일 열기',
    filterSupported: '지원되는 파일',
    filterWord: 'Word 문서',
    filterExcel: 'Excel 통합 문서',
    filterPpt: 'PowerPoint 프레젠테이션',
    filterMarkdown: '텍스트 파일 (Markdown, TXT, JSON)',
    filterHtml: 'HTML 문서',
    filterMedia: '미디어 파일',
    filterPdf: 'PDF 문서',
    errBadArgs: '잘못된 인수입니다',
    errBadName: '파일 이름이 잘못되었습니다',
    errBadExtension: '지원하지 않는 확장자이며 파일을 열 수 없게 됩니다',
    errMissing: '파일을 찾을 수 없습니다',
    errExists: '같은 이름의 파일이 이미 있습니다',
    errRenameFailed: '이름 바꾸기에 실패했습니다',
    errPdfSaveAsFailed: 'PDF 복사본을 저장할 수 없습니다',
    errNewTabFailed: '새 문서를 만들지 못했습니다',
    errDuplicateFailed: '파일을 복제할 수 없습니다',
    errUnsupportedExt: '.{ext} 형식은 지원되지 않습니다',
    copySuffix: '복사본',
    menuHelp: '도움말',
    menuUserGuide: '사용자 가이드',
    thirdPartyNotices: '타사 소프트웨어 고지',
    menuExportDocx: 'Word로 내보내기…',
    btnCancel: '취소',
    pdfDocxFailedMsg: 'Word로 내보내기 실패',
    pdfConvertFailedMsg: 'Markdown / HTML로 내보내기 실패',
    pdfDocxBusyMsg: 'Word 내보내기가 이미 진행 중입니다. 완료될 때까지 기다려 주세요.',
    menuExportPptx: 'PowerPoint로 내보내기…',
    pdfPptxFailedMsg: 'PowerPoint 내보내기 실패',
    pdfPptxBusyMsg: '변환이 진행 중입니다. 현재 내보내기가 완료될 때까지 기다려 주세요.',
    pdfPptxLocalScannedDetail:
      '각 페이지가 이미지로 내보내져 슬라이드의 텍스트를 편집할 수 없습니다.',
    menuExportXlsx: 'Excel로 내보내기…',
    pdfXlsxFailedMsg: 'Excel 내보내기 실패',
    pdfXlsxBusyMsg: '변환이 진행 중입니다. 현재 내보내기가 완료될 때까지 기다려 주세요.',
    pdfXlsxLocalScannedDetail:
      '스캔된 페이지는 셀로 변환할 수 없어 각 페이지의 워크시트에 알림 행을 기록했습니다.',
    pdfXlsxLocalSkippedMsg: '일부 페이지가 셀로 변환되지 않았습니다',
    pdfXlsxLocalSkippedDetail:
      '{pages} 페이지는 셀로 변환할 수 없어 해당 워크시트에 알림 행을 기록했습니다.',
    pdfDocxLocalScannedMsg: '스캔 문서가 감지되었습니다',
    pdfMdLocalMissingMsg: 'Markdown에 일부 내용이 빠져 있습니다',
    pdfMdLocalScannedDetail:
      '편집 가능한 텍스트를 인식하지 못해 Markdown 파일에 사용할 수 있는 내용이 없습니다.',
    pdfMdLocalDroppedDetail:
      '{pages} 페이지는 레이아웃을 안정적으로 재구성할 수 없었습니다. Markdown은 이미지를 담을 수 없어 해당 페이지의 내용이 빠져 있습니다.',
    pdfDocxLocalScannedDetail:
      '모양을 유지하기 위해 각 페이지를 이미지로 내보냈습니다. 편집 가능한 텍스트를 인식할 수 없었습니다.',
    pdfDocxLocalDegradedMsg: '일부 페이지가 이미지로 내보내졌습니다',
    pdfDocxLocalDegradedDetail:
      '{pages}쪽은 레이아웃을 안정적으로 재구성할 수 없어 전체 페이지 이미지로 내보냈습니다.',
    pdfDocxLocalOcrMsg: '스캔 페이지를 편집 가능한 텍스트로 변환했습니다',
    pdfDocxLocalOcrDetail:
      '{pages}페이지는 스캔 이미지로, 로컬 OCR로 텍스트를 복원했습니다. 결과를 검토해 주세요.',
    pdfDocxLocalEncryptedDetail:
      '이 PDF는 암호화되어 있으며 올바른 비밀번호가 없어 변환할 수 없습니다.',
    pdfDocxLocalUnsupportedEncDetail:
      '이 PDF는 인증서 기반이거나 지원되지 않는 암호화 방식을 사용하므로 변환할 수 없습니다.',
    pdfPwdTitle: '비밀번호 입력',
    pdfPwdPrompt: '이 PDF는 암호화되어 있습니다. 열기 위한 비밀번호를 입력하세요:',
    pdfPwdRetryPrompt: '비밀번호가 올바르지 않습니다. 다시 시도하세요.',
    pdfPwdOk: '확인',
    pdfPwdVerifying: '비밀번호 확인 중…',
    pdfPwdLabel: '암호',
    pdfPwdPlaceholder: '열기 암호 입력',
    pdfPwdShow: '암호 표시',
    pdfPwdHide: '암호 숨기기',
    pdfDocxLocalCorruptDetail: '파일이 손상되었거나 유효한 PDF가 아니어서 변환할 수 없습니다.',
    dlgPickSaveDir: '기본 저장 위치 선택',
    errSaveDirUnusable: '선택한 폴더에 쓸 수 없어 기본 저장 위치로 사용할 수 없습니다',
    browserConfirmClickMsg: 'AI 어시스턴트가 “{page}” 페이지의 요소를 클릭하려고 합니다',
    browserConfirmFillMsg: 'AI 어시스턴트가 “{page}” 페이지의 필드를 채우려고 합니다',
    browserConfirmPage: '페이지: {url}',
    browserConfirmSelector: '요소: {selector}',
    browserConfirmValue: '입력할 내용: {value}',
    browserConfirmAllow: '허용',
    browserConfirmDeny: '거부',
  },
  fr: {
    menuTabSave: 'Enregistrer',
    menuTabSaveAs: 'Enregistrer sous…',
    menuTabPrint: 'Imprimer…',
    menuTabRename: 'Renommer',
    menuTabDuplicate: 'Dupliquer (copier le fichier enregistré)',
    menuTabSplitBeside: 'Afficher côte à côte',
    menuTabCloseSplit: 'Quitter la vue scindée',
    menuTabCompare: 'Comparer les différences de texte',
    menuTabCopyPath: 'Copier le chemin',
    menuTabCopyName: 'Copier le nom du fichier',
    menuTabReveal: 'Afficher dans le dossier',
    menuTabOpenInTerminal: 'Ouvrir dans le terminal',
    menuTabOpenDefault: "Ouvrir avec l'application par défaut",
    menuTabMoveLeft: 'Déplacer vers la gauche',
    menuTabMoveRight: 'Déplacer vers la droite',
    menuTabCloseOthers: 'Fermer les autres onglets',
    menuTabCloseRight: 'Fermer les onglets à droite',
    menuTabCloseAll: 'Fermer tous les onglets',
    menuTabReopen: "Rouvrir l'onglet fermé",
    menuTabPin: 'Épingler l’onglet (garder chargé)',
    menuTabUnpin: 'Désépingler l’onglet',
    dlgAddFolderRoot: "Ajouter un dossier à l'accueil",
    dlgAddKbFiles: 'Ajouter des fichiers à la base de connaissances',
    watchdogTitle: 'Le document consomme trop de ressources',
    watchdogBody:
      '« {title} » utilise beaucoup de mémoire ou de processeur depuis plusieurs minutes ({memory} Mo, {cpu} % CPU). Vous pouvez continuer à attendre ou fermer ce document (il vous sera d’abord demandé d’enregistrer les modifications non sauvegardées). Les diagnostics ont été enregistrés.',
    watchdogWait: 'Continuer d’attendre',
    watchdogClose: 'Fermer le document',
    watchdogIgnore: 'Ne plus rappeler',
    watchdogSharedTitle: 'Le processus partagé consomme trop de ressources',
    watchdogSharedBody:
      '{count} documents partagent ce processus ({memory} Mo, {cpu}% CPU au total). Vous pouvez patienter ou fermer l’un des documents. Les diagnostics ont été enregistrés.',
    watchdogCloseNamed: 'Fermer « {title} »',
    rendererGoneTitle: 'Le document s’est fermé de manière inattendue',
    rendererGoneBody:
      'Le moteur de rendu de « {title} » s’est arrêté ({reason}). Vous pouvez rouvrir le fichier ou fermer l’onglet. Les diagnostics ont été enregistrés.',
    rendererGoneReopen: 'Rouvrir',
    errFolderRootUnusable: 'Le dossier sélectionné ne peut pas être lu',
    menuFile: 'Fichier',
    menuSectionNew: 'Nouveau',
    menuOpenInNewWindow: 'Ouvrir dans une nouvelle fenêtre',
    menuTabPinToDesktop: 'Épingler sur le bureau',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Feuille de calcul sans titre',
    untitledDoc: 'Document sans titre',
    untitledDeck: 'Présentation sans titre',
    untitledMarkdown: 'Markdown sans titre',
    untitledHtml: 'HTML sans titre',
    untitledWhiteboard: "Tableau blanc sans titre",
    untitledMedia: 'Média',
    untitledPdf: 'PDF sans titre',
    untitledBrowser: 'Navigateur',
    untitledCompare: 'Comparaison de documents',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Exporter en PDF…',
    menuExportImages: 'Exporter en images…',
    menuExportHtml: 'Exporter en HTML (fichier unique)…',
    menuOpenInDocs: 'Convertir et ouvrir dans Docs',
    menuPrint: 'Imprimer…',
    menuFind: 'Rechercher',
    menuOpen: 'Ouvrir…',
    menuSave: 'Enregistrer',
    menuSaveAs: 'Enregistrer sous…',
    menuClose: 'Fermer',
    menuEdit: 'Édition',
    menuView: 'Affichage',
    menuUiZoomIn: "Agrandir l'interface",
    menuUiZoomOut: "Réduire l'interface",
    menuUiZoomReset: "Réinitialiser le zoom de l'interface à 100%",
    menuWindow: 'Fenêtre',
    menuHome: 'Accueil',
    backToHome: "Retour à l'accueil",
    dlgOpenTitle: 'Ouvrir un fichier',
    filterSupported: 'Fichiers pris en charge',
    filterWord: 'Documents Word',
    filterExcel: 'Classeurs Excel',
    filterPpt: 'Présentations PowerPoint',
    filterMarkdown: 'Fichiers texte (Markdown, TXT, JSON)',
    filterHtml: 'Documents HTML',
    filterMedia: 'Fichiers multimédias',
    filterPdf: 'Documents PDF',
    errBadArgs: 'Arguments non valides',
    errBadName: 'Nom de fichier non valide',
    errBadExtension: 'Cette extension n’est pas prise en charge et le fichier ne s’ouvrirait plus',
    errMissing: 'Fichier introuvable',
    errExists: 'Un fichier du même nom existe déjà',
    errRenameFailed: 'Échec du renommage',
    errPdfSaveAsFailed: 'Impossible d’enregistrer la copie du PDF',
    errNewTabFailed: 'Impossible de créer le nouveau document',
    errDuplicateFailed: 'Impossible de dupliquer le fichier',
    errUnsupportedExt: 'les fichiers .{ext} ne sont pas pris en charge',
    copySuffix: 'copie',
    menuHelp: 'Aide',
    menuUserGuide: "Guide de l'utilisateur",
    thirdPartyNotices: 'Mentions relatives aux logiciels tiers',
    menuExportDocx: 'Exporter en Word…',
    btnCancel: 'Annuler',
    pdfDocxFailedMsg: "Échec de l'export en Word",
    pdfConvertFailedMsg: "Échec de l'export en Markdown / HTML",
    pdfDocxBusyMsg: "Un export en Word est déjà en cours. Veuillez attendre qu'il se termine.",
    menuExportPptx: 'Exporter en PowerPoint…',
    pdfPptxFailedMsg: "Échec de l'exportation en PowerPoint",
    pdfPptxBusyMsg: "Une exportation est déjà en cours. Veuillez attendre qu'elle se termine.",
    pdfPptxLocalScannedDetail:
      "Chaque page a été exportée sous forme d'image ; le texte des diapositives n'est pas modifiable.",
    menuExportXlsx: 'Exporter en Excel…',
    pdfXlsxFailedMsg: "Échec de l'exportation en Excel",
    pdfXlsxBusyMsg: "Une exportation est déjà en cours. Veuillez attendre qu'elle se termine.",
    pdfXlsxLocalScannedDetail:
      "Les pages numérisées ne peuvent pas être converties en cellules ; la feuille de chaque page contient une ligne d'avertissement.",
    pdfXlsxLocalSkippedMsg: "Certaines pages n'ont pas été converties en cellules",
    pdfXlsxLocalSkippedDetail:
      "Les pages {pages} n'ont pas pu être converties en cellules ; leurs feuilles contiennent une ligne d'avertissement.",
    pdfDocxLocalScannedMsg: 'Document numérisé détecté',
    pdfMdLocalMissingMsg: 'Une partie du contenu manque dans le Markdown',
    pdfMdLocalScannedDetail:
      "Aucun texte modifiable n'a pu être reconnu ; le fichier Markdown ne contient aucun contenu exploitable.",
    pdfMdLocalDroppedDetail:
      "La ou les pages {pages} n'ont pas pu être reconstruites de façon fiable ; le Markdown ne peut pas contenir d'images, leur contenu est donc absent.",
    pdfDocxLocalScannedDetail:
      "Les pages ont été exportées sous forme d'images pour préserver leur apparence ; aucun texte modifiable n'a pu être reconnu.",
    pdfDocxLocalDegradedMsg: 'Certaines pages ont été exportées en images',
    pdfDocxLocalDegradedDetail:
      "Les pages {pages} n'ont pas pu être reconstruites de manière fiable et ont été exportées en images pleine page.",
    pdfDocxLocalOcrMsg: 'Pages numérisées converties en texte modifiable',
    pdfDocxLocalOcrDetail:
      'Les pages {pages} étaient des numérisations ; leur texte a été restitué par OCR local. Veuillez relire le résultat.',
    pdfDocxLocalEncryptedDetail:
      "Ce PDF est chiffré et n'a pas pu être ouvert sans le mot de passe correct.",
    pdfDocxLocalUnsupportedEncDetail:
      'Ce PDF utilise un chiffrement par certificat ou un chiffrement non pris en charge et ne peut pas être converti.',
    pdfPwdTitle: 'Saisir le mot de passe',
    pdfPwdPrompt: "Ce PDF est chiffré. Saisissez le mot de passe pour l'ouvrir :",
    pdfPwdRetryPrompt: 'Mot de passe incorrect. Veuillez réessayer.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Vérification du mot de passe…',
    pdfPwdLabel: 'Mot de passe',
    pdfPwdPlaceholder: 'Saisissez le mot de passe d’ouverture',
    pdfPwdShow: 'Afficher le mot de passe',
    pdfPwdHide: 'Masquer le mot de passe',
    pdfDocxLocalCorruptDetail:
      "Le fichier est endommagé ou n'est pas un PDF valide et ne peut pas être converti.",
    dlgPickSaveDir: "Choisir l'emplacement d'enregistrement par défaut",
    errSaveDirUnusable:
      "Le dossier sélectionné n'est pas accessible en écriture et ne peut pas servir d'emplacement d'enregistrement par défaut",
    browserConfirmClickMsg: 'L’assistant IA veut cliquer sur un élément de la page « {page} »',
    browserConfirmFillMsg: 'L’assistant IA veut remplir un champ de la page « {page} »',
    browserConfirmPage: 'Page : {url}',
    browserConfirmSelector: 'Élément : {selector}',
    browserConfirmValue: 'Texte à saisir : {value}',
    browserConfirmAllow: 'Autoriser',
    browserConfirmDeny: 'Refuser',
  },
  de: {
    menuTabSave: 'Speichern',
    menuTabSaveAs: 'Speichern unter…',
    menuTabPrint: 'Drucken…',
    menuTabRename: 'Umbenennen',
    menuTabDuplicate: 'Duplizieren (gespeicherte Datei kopieren)',
    menuTabSplitBeside: 'Nebeneinander teilen',
    menuTabCloseSplit: 'Geteilte Ansicht beenden',
    menuTabCompare: 'Textunterschiede vergleichen',
    menuTabCopyPath: 'Pfad kopieren',
    menuTabCopyName: 'Dateinamen kopieren',
    menuTabReveal: 'Im Ordner anzeigen',
    menuTabOpenInTerminal: 'Im Terminal öffnen',
    menuTabOpenDefault: 'Mit Standard-App öffnen',
    menuTabMoveLeft: 'Nach links verschieben',
    menuTabMoveRight: 'Nach rechts verschieben',
    menuTabCloseOthers: 'Andere Tabs schließen',
    menuTabCloseRight: 'Rechts liegende Tabs schließen',
    menuTabCloseAll: 'Alle Tabs schließen',
    menuTabReopen: 'Geschlossenen Tab wieder öffnen',
    menuTabPin: 'Tab anheften (geladen lassen)',
    menuTabUnpin: 'Tab lösen',
    dlgAddFolderRoot: 'Ordner zur Startseite hinzufügen',
    dlgAddKbFiles: 'Dateien zur Wissensbasis hinzufügen',
    watchdogTitle: 'Dokument beansprucht zu viele Ressourcen',
    watchdogBody:
      '„{title}“ belegt seit mehreren Minuten viel Arbeitsspeicher oder CPU ({memory} MB, {cpu} % CPU). Sie können weiter warten oder das Dokument schließen (bei ungespeicherten Änderungen werden Sie zuerst zum Speichern gefragt). Diagnosedaten wurden aufgezeichnet.',
    watchdogWait: 'Weiter warten',
    watchdogClose: 'Dokument schließen',
    watchdogIgnore: 'Nicht mehr erinnern',
    watchdogSharedTitle: 'Gemeinsamer Dokumentprozess beansprucht zu viele Ressourcen',
    watchdogSharedBody:
      '{count} Dokumente teilen sich diesen Prozess (insgesamt {memory} MB, {cpu}% CPU). Sie können warten oder eines der Dokumente schließen. Diagnosedaten wurden gespeichert.',
    watchdogCloseNamed: '„{title}“ schließen',
    rendererGoneTitle: 'Dokument unerwartet geschlossen',
    rendererGoneBody:
      'Der Renderer für „{title}“ wurde beendet ({reason}). Sie können die Datei erneut öffnen oder den Tab schließen. Diagnosedaten wurden gespeichert.',
    rendererGoneReopen: 'Erneut öffnen',
    errFolderRootUnusable: 'Der ausgewählte Ordner kann nicht gelesen werden',
    menuFile: 'Datei',
    menuSectionNew: 'Neu',
    menuOpenInNewWindow: 'In neuem Fenster öffnen',
    menuTabPinToDesktop: 'An den Desktop anheften',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Unbenannte Tabelle',
    untitledDoc: 'Unbenanntes Dokument',
    untitledDeck: 'Unbenannte Präsentation',
    untitledMarkdown: 'Unbenanntes Markdown',
    untitledHtml: 'Unbenanntes HTML',
    untitledWhiteboard: "Unbenanntes Whiteboard",
    untitledMedia: 'Medien',
    untitledPdf: 'Unbenanntes PDF',
    untitledBrowser: 'Browser',
    untitledCompare: 'Dokumentvergleich',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Als PDF exportieren…',
    menuExportImages: 'Als Bilder exportieren…',
    menuExportHtml: 'Als Einzeldatei-HTML exportieren…',
    menuOpenInDocs: 'In Docs umwandeln und öffnen',
    menuPrint: 'Drucken…',
    menuFind: 'Suchen',
    menuOpen: 'Öffnen…',
    menuSave: 'Speichern',
    menuSaveAs: 'Speichern unter…',
    menuClose: 'Schließen',
    menuEdit: 'Bearbeiten',
    menuView: 'Ansicht',
    menuUiZoomIn: 'Oberfläche vergrößern',
    menuUiZoomOut: 'Oberfläche verkleinern',
    menuUiZoomReset: 'Zoom der Oberfläche auf 100% zurücksetzen',
    menuWindow: 'Fenster',
    menuHome: 'Startseite',
    backToHome: 'Zurück zur Startseite',
    dlgOpenTitle: 'Datei öffnen',
    filterSupported: 'Unterstützte Dateien',
    filterWord: 'Word-Dokumente',
    filterExcel: 'Excel-Arbeitsmappen',
    filterPpt: 'PowerPoint-Präsentationen',
    filterMarkdown: 'Textdateien (Markdown, TXT, JSON)',
    filterHtml: 'HTML-Dokumente',
    filterMedia: 'Mediendateien',
    filterPdf: 'PDF-Dokumente',
    errBadArgs: 'Ungültige Argumente',
    errBadName: 'Ungültiger Dateiname',
    errBadExtension:
      'Diese Erweiterung wird nicht unterstützt, die Datei ließe sich nicht mehr öffnen',
    errMissing: 'Datei nicht gefunden',
    errExists: 'Eine Datei mit diesem Namen existiert bereits',
    errRenameFailed: 'Umbenennen fehlgeschlagen',
    errPdfSaveAsFailed: 'Die PDF-Kopie konnte nicht gespeichert werden',
    errNewTabFailed: 'Neues Dokument konnte nicht erstellt werden',
    errDuplicateFailed: 'Datei konnte nicht dupliziert werden',
    errUnsupportedExt: '.{ext}-Dateien werden nicht unterstützt',
    copySuffix: 'Kopie',
    menuHelp: 'Hilfe',
    menuUserGuide: 'Benutzerhandbuch',
    thirdPartyNotices: 'Hinweise zu Drittanbietersoftware',
    menuExportDocx: 'Als Word exportieren…',
    btnCancel: 'Abbrechen',
    pdfDocxFailedMsg: 'Word-Export fehlgeschlagen',
    pdfConvertFailedMsg: 'Markdown / HTML-Export fehlgeschlagen',
    pdfDocxBusyMsg: 'Ein Word-Export läuft bereits. Bitte warten Sie, bis er abgeschlossen ist.',
    menuExportPptx: 'Als PowerPoint exportieren…',
    pdfPptxFailedMsg: 'Export als PowerPoint fehlgeschlagen',
    pdfPptxBusyMsg: 'Ein Export läuft bereits. Bitte warten Sie, bis er abgeschlossen ist.',
    pdfPptxLocalScannedDetail:
      'Jede Seite wurde als Bild exportiert; der Text auf den Folien ist nicht bearbeitbar.',
    menuExportXlsx: 'Als Excel exportieren…',
    pdfXlsxFailedMsg: 'Export als Excel fehlgeschlagen',
    pdfXlsxBusyMsg: 'Ein Export läuft bereits. Bitte warten Sie, bis er abgeschlossen ist.',
    pdfXlsxLocalScannedDetail:
      'Gescannte Seiten können nicht in Zellen umgewandelt werden; das Arbeitsblatt jeder Seite enthält stattdessen eine Hinweiszeile.',
    pdfXlsxLocalSkippedMsg: 'Einige Seiten wurden nicht in Zellen umgewandelt',
    pdfXlsxLocalSkippedDetail:
      'Die Seiten {pages} konnten nicht in Zellen umgewandelt werden; ihre Arbeitsblätter enthalten stattdessen eine Hinweiszeile.',
    pdfDocxLocalScannedMsg: 'Gescanntes Dokument erkannt',
    pdfMdLocalMissingMsg: 'Im Markdown fehlt ein Teil des Inhalts',
    pdfMdLocalScannedDetail:
      'Es konnte kein bearbeitbarer Text erkannt werden, die Markdown-Datei enthält keinen verwertbaren Inhalt.',
    pdfMdLocalDroppedDetail:
      'Seite(n) {pages} konnten nicht zuverlässig rekonstruiert werden; Markdown kann keine Bilder enthalten, daher fehlt ihr Inhalt.',
    pdfDocxLocalScannedDetail:
      'Die Seiten wurden als Bilder exportiert, um ihr Aussehen zu erhalten. Es konnte kein bearbeitbarer Text erkannt werden.',
    pdfDocxLocalDegradedMsg: 'Einige Seiten wurden als Bilder exportiert',
    pdfDocxLocalDegradedDetail:
      'Seite(n) {pages} konnten nicht zuverlässig rekonstruiert werden und wurden als ganzseitige Bilder exportiert.',
    pdfDocxLocalOcrMsg: 'Gescannte Seiten in bearbeitbaren Text umgewandelt',
    pdfDocxLocalOcrDetail:
      'Seite(n) {pages} waren Scans; der Text wurde per lokaler OCR wiederhergestellt. Bitte prüfen Sie das Ergebnis.',
    pdfDocxLocalEncryptedDetail:
      'Diese PDF ist verschlüsselt und konnte ohne das richtige Passwort nicht geöffnet werden.',
    pdfDocxLocalUnsupportedEncDetail:
      'Diese PDF verwendet eine zertifikatsbasierte oder nicht unterstützte Verschlüsselung und kann nicht konvertiert werden.',
    pdfPwdTitle: 'Passwort eingeben',
    pdfPwdPrompt: 'Diese PDF ist verschlüsselt. Geben Sie das Passwort zum Öffnen ein:',
    pdfPwdRetryPrompt: 'Falsches Passwort. Bitte versuchen Sie es erneut.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Passwort wird überprüft…',
    pdfPwdLabel: 'Passwort',
    pdfPwdPlaceholder: 'Passwort zum Öffnen eingeben',
    pdfPwdShow: 'Passwort anzeigen',
    pdfPwdHide: 'Passwort ausblenden',
    pdfDocxLocalCorruptDetail:
      'Die Datei ist beschädigt oder keine gültige PDF und kann nicht konvertiert werden.',
    dlgPickSaveDir: 'Standard-Speicherort auswählen',
    errSaveDirUnusable:
      'Der ausgewählte Ordner ist nicht beschreibbar und kann nicht als Standard-Speicherort verwendet werden',
    browserConfirmClickMsg: 'Der KI-Assistent möchte ein Element auf der Seite „{page}“ anklicken',
    browserConfirmFillMsg: 'Der KI-Assistent möchte ein Feld auf der Seite „{page}“ ausfüllen',
    browserConfirmPage: 'Seite: {url}',
    browserConfirmSelector: 'Element: {selector}',
    browserConfirmValue: 'Einzugebender Text: {value}',
    browserConfirmAllow: 'Zulassen',
    browserConfirmDeny: 'Ablehnen',
  },
  es: {
    menuTabSave: 'Guardar',
    menuTabSaveAs: 'Guardar como…',
    menuTabPrint: 'Imprimir…',
    menuTabRename: 'Cambiar nombre',
    menuTabDuplicate: 'Duplicar (copiar archivo guardado)',
    menuTabSplitBeside: 'Dividir en paralelo',
    menuTabCloseSplit: 'Salir de la vista dividida',
    menuTabCompare: 'Comparar diferencias de texto',
    menuTabCopyPath: 'Copiar ruta',
    menuTabCopyName: 'Copiar nombre de archivo',
    menuTabReveal: 'Mostrar en la carpeta',
    menuTabOpenInTerminal: 'Abrir en la terminal',
    menuTabOpenDefault: 'Abrir con la aplicación predeterminada',
    menuTabMoveLeft: 'Mover a la izquierda',
    menuTabMoveRight: 'Mover a la derecha',
    menuTabCloseOthers: 'Cerrar las demás pestañas',
    menuTabCloseRight: 'Cerrar pestañas a la derecha',
    menuTabCloseAll: 'Cerrar todas las pestañas',
    menuTabReopen: 'Reabrir pestaña cerrada',
    menuTabPin: 'Fijar pestaña (mantener cargada)',
    menuTabUnpin: 'Desfijar pestaña',
    dlgAddFolderRoot: 'Añadir carpeta al inicio',
    dlgAddKbFiles: 'Añadir archivos a la base de conocimiento',
    watchdogTitle: 'El documento consume demasiados recursos',
    watchdogBody:
      '«{title}» lleva varios minutos usando mucha memoria o CPU ({memory} MB, {cpu} % de CPU). Puedes seguir esperando o cerrar el documento (antes se te pedirá guardar los cambios sin guardar). Se ha registrado el diagnóstico.',
    watchdogWait: 'Seguir esperando',
    watchdogClose: 'Cerrar documento',
    watchdogIgnore: 'No recordar de nuevo',
    watchdogSharedTitle: 'El proceso compartido consume demasiados recursos',
    watchdogSharedBody:
      '{count} documentos comparten este proceso ({memory} MB, {cpu}% CPU en total). Puede seguir esperando o cerrar uno de los documentos. Se han registrado los diagnósticos.',
    watchdogCloseNamed: 'Cerrar "{title}"',
    rendererGoneTitle: 'El documento se cerró inesperadamente',
    rendererGoneBody:
      'El renderizador de "{title}" se cerró ({reason}). Puede volver a abrir el archivo o cerrar la pestaña. Se han registrado los diagnósticos.',
    rendererGoneReopen: 'Volver a abrir',
    errFolderRootUnusable: 'No se puede leer la carpeta seleccionada',
    menuFile: 'Archivo',
    menuSectionNew: 'Nuevo',
    menuOpenInNewWindow: 'Abrir en una ventana nueva',
    menuTabPinToDesktop: 'Anclar al escritorio',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Hoja de cálculo sin título',
    untitledDoc: 'Documento sin título',
    untitledDeck: 'Presentación sin título',
    untitledMarkdown: 'Markdown sin título',
    untitledHtml: 'HTML sin título',
    untitledWhiteboard: "Pizarra sin título",
    untitledMedia: 'Multimedia',
    untitledPdf: 'PDF sin título',
    untitledBrowser: 'Navegador',
    untitledCompare: 'Comparación de documentos',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Exportar como PDF…',
    menuExportImages: 'Exportar como imágenes…',
    menuExportHtml: 'Exportar como HTML de archivo único…',
    menuOpenInDocs: 'Convertir y abrir en Docs',
    menuPrint: 'Imprimir…',
    menuFind: 'Buscar',
    menuOpen: 'Abrir…',
    menuSave: 'Guardar',
    menuSaveAs: 'Guardar como…',
    menuClose: 'Cerrar',
    menuEdit: 'Edición',
    menuView: 'Ver',
    menuUiZoomIn: 'Agrandar la interfaz',
    menuUiZoomOut: 'Reducir la interfaz',
    menuUiZoomReset: 'Restablecer el zoom de la interfaz al 100%',
    menuWindow: 'Ventana',
    menuHome: 'Inicio',
    backToHome: 'Volver al inicio',
    dlgOpenTitle: 'Abrir archivo',
    filterSupported: 'Archivos compatibles',
    filterWord: 'Documentos de Word',
    filterExcel: 'Libros de Excel',
    filterPpt: 'Presentaciones de PowerPoint',
    filterMarkdown: 'Archivos de texto (Markdown, TXT, JSON)',
    filterHtml: 'Documentos HTML',
    filterMedia: 'Archivos multimedia',
    filterPdf: 'Documentos PDF',
    errBadArgs: 'Argumentos no válidos',
    errBadName: 'Nombre de archivo no válido',
    errBadExtension: 'Esa extensión no es compatible y el archivo dejaría de abrirse',
    errMissing: 'Archivo no encontrado',
    errExists: 'Ya existe un archivo con ese nombre',
    errRenameFailed: 'No se pudo cambiar el nombre',
    errPdfSaveAsFailed: 'No se pudo guardar la copia del PDF',
    errNewTabFailed: 'No se pudo crear el nuevo documento',
    errDuplicateFailed: 'No se pudo duplicar el archivo',
    errUnsupportedExt: 'los archivos .{ext} no son compatibles',
    copySuffix: 'copia',
    menuHelp: 'Ayuda',
    menuUserGuide: 'Guía del usuario',
    thirdPartyNotices: 'Avisos de software de terceros',
    menuExportDocx: 'Exportar como Word…',
    btnCancel: 'Cancelar',
    pdfDocxFailedMsg: 'Error al exportar como Word',
    pdfConvertFailedMsg: 'Error al exportar como Markdown / HTML',
    pdfDocxBusyMsg: 'Ya hay una exportación a Word en curso. Espera a que termine.',
    menuExportPptx: 'Exportar como PowerPoint…',
    pdfPptxFailedMsg: 'Error al exportar como PowerPoint',
    pdfPptxBusyMsg: 'Ya hay una exportación en curso. Espere a que termine.',
    pdfPptxLocalScannedDetail:
      'Cada página se exportó como imagen; el texto de las diapositivas no es editable.',
    menuExportXlsx: 'Exportar como Excel…',
    pdfXlsxFailedMsg: 'Error al exportar como Excel',
    pdfXlsxBusyMsg: 'Ya hay una exportación en curso. Espere a que termine.',
    pdfXlsxLocalScannedDetail:
      'Las páginas escaneadas no se pueden convertir en celdas; la hoja de cada página incluye una fila de aviso.',
    pdfXlsxLocalSkippedMsg: 'Algunas páginas no se convirtieron en celdas',
    pdfXlsxLocalSkippedDetail:
      'Las páginas {pages} no se pudieron convertir en celdas; sus hojas incluyen una fila de aviso.',
    pdfDocxLocalScannedMsg: 'Documento escaneado detectado',
    pdfMdLocalMissingMsg: 'Falta parte del contenido en el Markdown',
    pdfMdLocalScannedDetail:
      'No se pudo reconocer texto editable, por lo que el archivo Markdown no tiene contenido utilizable.',
    pdfMdLocalDroppedDetail:
      'La(s) página(s) {pages} no se pudieron reconstruir de forma fiable; Markdown no admite imágenes, así que su contenido falta.',
    pdfDocxLocalScannedDetail:
      'Las páginas se exportaron como imágenes para conservar su aspecto. No se pudo reconocer texto editable.',
    pdfDocxLocalDegradedMsg: 'Algunas páginas se exportaron como imágenes',
    pdfDocxLocalDegradedDetail:
      'Las páginas {pages} no se pudieron reconstruir de forma fiable y se exportaron como imágenes de página completa.',
    pdfDocxLocalOcrMsg: 'Páginas escaneadas convertidas en texto editable',
    pdfDocxLocalOcrDetail:
      'Las páginas {pages} eran escaneos; su texto se recuperó con OCR local. Revise el resultado.',
    pdfDocxLocalEncryptedDetail:
      'Este PDF está cifrado y no se pudo abrir sin la contraseña correcta.',
    pdfDocxLocalUnsupportedEncDetail:
      'Este PDF usa cifrado basado en certificados u otro cifrado no compatible y no se puede convertir.',
    pdfPwdTitle: 'Introducir contraseña',
    pdfPwdPrompt: 'Este PDF está cifrado. Introduzca la contraseña para abrirlo:',
    pdfPwdRetryPrompt: 'Contraseña incorrecta. Inténtelo de nuevo.',
    pdfPwdOk: 'Aceptar',
    pdfPwdVerifying: 'Verificando la contraseña…',
    pdfPwdLabel: 'Contraseña',
    pdfPwdPlaceholder: 'Escriba la contraseña de apertura',
    pdfPwdShow: 'Mostrar contraseña',
    pdfPwdHide: 'Ocultar contraseña',
    pdfDocxLocalCorruptDetail:
      'El archivo está dañado o no es un PDF válido y no se puede convertir.',
    dlgPickSaveDir: 'Elegir ubicación de guardado predeterminada',
    errSaveDirUnusable:
      'La carpeta seleccionada no admite escritura y no puede usarse como ubicación de guardado predeterminada',
    browserConfirmClickMsg:
      'El asistente de IA quiere hacer clic en un elemento de la página «{page}»',
    browserConfirmFillMsg: 'El asistente de IA quiere rellenar un campo de la página «{page}»',
    browserConfirmPage: 'Página: {url}',
    browserConfirmSelector: 'Elemento: {selector}',
    browserConfirmValue: 'Texto que se escribirá: {value}',
    browserConfirmAllow: 'Permitir',
    browserConfirmDeny: 'Denegar',
  },
  th: {
    menuTabSave: 'บันทึก',
    menuTabSaveAs: 'บันทึกเป็น…',
    menuTabPrint: 'พิมพ์…',
    menuTabRename: 'เปลี่ยนชื่อ',
    menuTabDuplicate: 'ทำสำเนา (คัดลอกไฟล์ที่บันทึกไว้)',
    menuTabSplitBeside: 'แบ่งหน้าต่างเคียงข้างกัน',
    menuTabCloseSplit: 'ออกจากมุมมองแบ่งหน้าจอ',
    menuTabCompare: 'เปรียบเทียบความแตกต่างข้อความ',
    menuTabCopyPath: 'คัดลอกเส้นทาง',
    menuTabCopyName: 'คัดลอกชื่อไฟล์',
    menuTabReveal: 'แสดงในโฟลเดอร์',
    menuTabOpenInTerminal: 'เปิดในเทอร์มินัล',
    menuTabOpenDefault: 'เปิดด้วยแอปเริ่มต้น',
    menuTabMoveLeft: 'ย้ายไปทางซ้าย',
    menuTabMoveRight: 'ย้ายไปทางขวา',
    menuTabCloseOthers: 'ปิดแท็บอื่น',
    menuTabCloseRight: 'ปิดแท็บทางขวา',
    menuTabCloseAll: 'ปิดแท็บทั้งหมด',
    menuTabReopen: 'เปิดแท็บที่ปิดไปอีกครั้ง',
    menuTabPin: 'ปักหมุดแท็บ (ไม่พักการทำงาน)',
    menuTabUnpin: 'เลิกปักหมุดแท็บ',
    dlgAddFolderRoot: 'เพิ่มโฟลเดอร์ไปยังหน้าแรก',
    dlgAddKbFiles: 'เพิ่มไฟล์ไปยังฐานความรู้',
    watchdogTitle: 'เอกสารใช้ทรัพยากรมากเกินไป',
    watchdogBody:
      '"{title}" ใช้หน่วยความจำหรือ CPU จำนวนมากติดต่อกันหลายนาที (หน่วยความจำ {memory} MB, CPU {cpu}%) คุณสามารถรอต่อไปหรือปิดเอกสารนี้ได้ (หากมีการเปลี่ยนแปลงที่ยังไม่บันทึกจะถามให้บันทึกก่อน) บันทึกข้อมูลวินิจฉัยแล้ว',
    watchdogWait: 'รอต่อไป',
    watchdogClose: 'ปิดเอกสาร',
    watchdogIgnore: 'ไม่ต้องเตือนอีก',
    watchdogSharedTitle: 'โปรเซสที่ใช้ร่วมกันใช้ทรัพยากรมากเกินไป',
    watchdogSharedBody:
      'เอกสาร {count} ไฟล์ใช้โปรเซสนี้ร่วมกัน (รวม {memory} MB, CPU {cpu}%) คุณสามารถรอต่อไปหรือปิดเอกสารใดเอกสารหนึ่งได้ บันทึกข้อมูลวินิจฉัยแล้ว',
    watchdogCloseNamed: 'ปิด "{title}"',
    rendererGoneTitle: 'เอกสารปิดลงโดยไม่คาดคิด',
    rendererGoneBody:
      'ตัวเรนเดอร์ของ "{title}" หยุดทำงาน ({reason}) คุณสามารถเปิดไฟล์อีกครั้งหรือปิดแท็บได้ บันทึกข้อมูลวินิจฉัยแล้ว',
    rendererGoneReopen: 'เปิดอีกครั้ง',
    errFolderRootUnusable: 'ไม่สามารถอ่านโฟลเดอร์ที่เลือกได้',
    menuFile: 'ไฟล์',
    menuSectionNew: 'สร้างใหม่',
    menuOpenInNewWindow: 'เปิดในหน้าต่างใหม่',
    menuTabPinToDesktop: 'ปักหมุดบนเดสก์ท็อป',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'สเปรดชีตไม่มีชื่อ',
    untitledDoc: 'เอกสารไม่มีชื่อ',
    untitledDeck: 'งานนำเสนอไม่มีชื่อ',
    untitledMarkdown: 'Markdown ไม่มีชื่อ',
    untitledHtml: 'HTML ไม่มีชื่อ',
    untitledWhiteboard: "ไวท์บอร์ดไม่มีชื่อ",
    untitledMedia: 'สื่อ',
    untitledPdf: 'PDF ไม่มีชื่อ',
    untitledBrowser: 'เบราว์เซอร์',
    untitledCompare: 'เปรียบเทียบเอกสาร',
    untitledTerminal: 'เทอร์มินัล',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'ส่งออกเป็น PDF…',
    menuExportImages: 'ส่งออกเป็นรูปภาพ…',
    menuExportHtml: 'ส่งออกเป็น HTML ไฟล์เดียว…',
    menuOpenInDocs: 'แปลงและเปิดใน Docs',
    menuPrint: 'พิมพ์…',
    menuFind: 'ค้นหา',
    menuOpen: 'เปิด…',
    menuSave: 'บันทึก',
    menuSaveAs: 'บันทึกเป็น…',
    menuClose: 'ปิด',
    menuEdit: 'แก้ไข',
    menuView: 'มุมมอง',
    menuUiZoomIn: 'ขยายส่วนติดต่อผู้ใช้',
    menuUiZoomOut: 'ย่อส่วนติดต่อผู้ใช้',
    menuUiZoomReset: 'รีเซ็ตสเกลส่วนติดต่อผู้ใช้เป็น 100%',
    menuWindow: 'หน้าต่าง',
    menuHome: 'หน้าแรก',
    backToHome: 'กลับไปหน้าแรก',
    dlgOpenTitle: 'เปิดไฟล์',
    filterSupported: 'ไฟล์ที่รองรับ',
    filterWord: 'เอกสาร Word',
    filterExcel: 'เวิร์กบุ๊ก Excel',
    filterPpt: 'งานนำเสนอ PowerPoint',
    filterMarkdown: 'ไฟล์ข้อความ (Markdown, TXT, JSON)',
    filterHtml: 'เอกสาร HTML',
    filterMedia: 'ไฟล์สื่อ',
    filterPdf: 'เอกสาร PDF',
    errBadArgs: 'อาร์กิวเมนต์ไม่ถูกต้อง',
    errBadName: 'ชื่อไฟล์ไม่ถูกต้อง',
    errBadExtension: 'ไม่รองรับส่วนขยายนี้ ไฟล์จะเปิดไม่ได้',
    errMissing: 'ไม่พบไฟล์',
    errExists: 'มีไฟล์ชื่อเดียวกันอยู่แล้ว',
    errRenameFailed: 'เปลี่ยนชื่อไม่สำเร็จ',
    errPdfSaveAsFailed: 'บันทึกสำเนา PDF ไม่สำเร็จ',
    errNewTabFailed: 'สร้างเอกสารใหม่ไม่สำเร็จ',
    errDuplicateFailed: 'ไม่สามารถทำสำเนาไฟล์ได้',
    errUnsupportedExt: 'ไม่รองรับไฟล์ .{ext}',
    copySuffix: 'สำเนา',
    menuHelp: 'วิธีใช้',
    menuUserGuide: 'คู่มือผู้ใช้',
    thirdPartyNotices: 'ประกาศเกี่ยวกับซอฟต์แวร์ของบุคคลที่สาม',
    menuExportDocx: 'ส่งออกเป็น Word…',
    btnCancel: 'ยกเลิก',
    pdfDocxFailedMsg: 'ส่งออกเป็น Word ไม่สำเร็จ',
    pdfConvertFailedMsg: 'ส่งออกเป็น Markdown / HTML ไม่สำเร็จ',
    pdfDocxBusyMsg: 'กำลังส่งออกเป็น Word อยู่ โปรดรอให้เสร็จสิ้นก่อน',
    menuExportPptx: 'ส่งออกเป็น PowerPoint…',
    pdfPptxFailedMsg: 'การส่งออกเป็น PowerPoint ล้มเหลว',
    pdfPptxBusyMsg: 'กำลังแปลงอยู่ โปรดรอให้การส่งออกปัจจุบันเสร็จสิ้น',
    pdfPptxLocalScannedDetail: 'แต่ละหน้าถูกส่งออกเป็นรูปภาพ ข้อความในสไลด์จึงแก้ไขไม่ได้',
    menuExportXlsx: 'ส่งออกเป็น Excel…',
    pdfXlsxFailedMsg: 'การส่งออกเป็น Excel ล้มเหลว',
    pdfXlsxBusyMsg: 'กำลังแปลงอยู่ โปรดรอให้การส่งออกปัจจุบันเสร็จสิ้น',
    pdfXlsxLocalScannedDetail:
      'หน้าที่สแกนไม่สามารถแปลงเป็นเซลล์ได้ เวิร์กชีตของแต่ละหน้าจึงมีแถวแจ้งเตือนแทน',
    pdfXlsxLocalSkippedMsg: 'บางหน้าไม่ได้ถูกแปลงเป็นเซลล์',
    pdfXlsxLocalSkippedDetail:
      'หน้า {pages} ไม่สามารถแปลงเป็นเซลล์ได้ เวิร์กชีตของหน้าดังกล่าวมีแถวแจ้งเตือนแทน',
    pdfDocxLocalScannedMsg: 'ตรวจพบเอกสารสแกน',
    pdfMdLocalMissingMsg: 'เนื้อหาบางส่วนหายไปจาก Markdown',
    pdfMdLocalScannedDetail:
      'ไม่สามารถรู้จำข้อความที่แก้ไขได้ ไฟล์ Markdown จึงไม่มีเนื้อหาที่ใช้งานได้',
    pdfMdLocalDroppedDetail:
      'หน้า {pages} ไม่สามารถสร้างเค้าโครงใหม่ได้อย่างน่าเชื่อถือ Markdown ไม่รองรับรูปภาพ เนื้อหาของหน้าเหล่านี้จึงหายไป',
    pdfDocxLocalScannedDetail:
      'ส่งออกแต่ละหน้าเป็นรูปภาพเพื่อคงรูปลักษณ์เดิม ไม่สามารถจดจำข้อความที่แก้ไขได้',
    pdfDocxLocalDegradedMsg: 'บางหน้าถูกส่งออกเป็นรูปภาพ',
    pdfDocxLocalDegradedDetail:
      'หน้า {pages} ไม่สามารถสร้างเลย์เอาต์ใหม่ได้อย่างน่าเชื่อถือ จึงส่งออกเป็นรูปภาพทั้งหน้า',
    pdfDocxLocalOcrMsg: 'แปลงหน้าสแกนเป็นข้อความที่แก้ไขได้แล้ว',
    pdfDocxLocalOcrDetail:
      'หน้า {pages} เป็นภาพสแกน ระบบกู้คืนข้อความด้วย OCR ในเครื่องแล้ว โปรดตรวจทานผลลัพธ์',
    pdfDocxLocalEncryptedDetail: 'PDF นี้ถูกเข้ารหัสและไม่สามารถเปิดได้โดยไม่มีรหัสผ่านที่ถูกต้อง',
    pdfDocxLocalUnsupportedEncDetail:
      'PDF นี้ใช้การเข้ารหัสแบบใบรับรองหรือการเข้ารหัสที่ไม่รองรับ จึงไม่สามารถแปลงได้',
    pdfPwdTitle: 'ป้อนรหัสผ่าน',
    pdfPwdPrompt: 'PDF นี้ถูกเข้ารหัส โปรดป้อนรหัสผ่านเพื่อเปิด:',
    pdfPwdRetryPrompt: 'รหัสผ่านไม่ถูกต้อง โปรดลองอีกครั้ง',
    pdfPwdOk: 'ตกลง',
    pdfPwdVerifying: 'กำลังตรวจสอบรหัสผ่าน…',
    pdfPwdLabel: 'รหัสผ่าน',
    pdfPwdPlaceholder: 'ป้อนรหัสผ่านเพื่อเปิด',
    pdfPwdShow: 'แสดงรหัสผ่าน',
    pdfPwdHide: 'ซ่อนรหัสผ่าน',
    pdfDocxLocalCorruptDetail: 'ไฟล์เสียหายหรือไม่ใช่ PDF ที่ถูกต้อง จึงไม่สามารถแปลงได้',
    dlgPickSaveDir: 'เลือกตำแหน่งบันทึกเริ่มต้น',
    errSaveDirUnusable: 'โฟลเดอร์ที่เลือกไม่สามารถเขียนได้ จึงใช้เป็นตำแหน่งบันทึกเริ่มต้นไม่ได้',
    browserConfirmClickMsg: 'ผู้ช่วย AI ต้องการคลิกองค์ประกอบในหน้า “{page}”',
    browserConfirmFillMsg: 'ผู้ช่วย AI ต้องการกรอกข้อมูลในหน้า “{page}”',
    browserConfirmPage: 'หน้า: {url}',
    browserConfirmSelector: 'องค์ประกอบ: {selector}',
    browserConfirmValue: 'ข้อความที่จะพิมพ์: {value}',
    browserConfirmAllow: 'อนุญาต',
    browserConfirmDeny: 'ปฏิเสธ',
  },
  id: {
    menuTabSave: 'Simpan',
    menuTabSaveAs: 'Simpan sebagai…',
    menuTabPrint: 'Cetak…',
    menuTabRename: 'Ganti nama',
    menuTabDuplicate: 'Duplikat (salin berkas tersimpan)',
    menuTabSplitBeside: 'Bagi berdampingan',
    menuTabCloseSplit: 'Keluar dari tampilan terpisah',
    menuTabCompare: 'Bandingkan perbedaan teks',
    menuTabCopyPath: 'Salin lokasi',
    menuTabCopyName: 'Salin nama berkas',
    menuTabReveal: 'Tampilkan di folder',
    menuTabOpenInTerminal: 'Buka di Terminal',
    menuTabOpenDefault: 'Buka dengan aplikasi default',
    menuTabMoveLeft: 'Pindah ke kiri',
    menuTabMoveRight: 'Pindah ke kanan',
    menuTabCloseOthers: 'Tutup tab lain',
    menuTabCloseRight: 'Tutup tab di kanan',
    menuTabCloseAll: 'Tutup semua tab',
    menuTabReopen: 'Buka kembali tab tertutup',
    menuTabPin: 'Sematkan tab (tetap dimuat)',
    menuTabUnpin: 'Lepas sematan tab',
    dlgAddFolderRoot: 'Tambahkan Folder ke Beranda',
    dlgAddKbFiles: 'Tambahkan berkas ke Basis Pengetahuan',
    watchdogTitle: 'Dokumen menggunakan terlalu banyak sumber daya',
    watchdogBody:
      '"{title}" telah menggunakan banyak memori atau CPU selama beberapa menit ({memory} MB, CPU {cpu}%). Anda dapat terus menunggu atau menutup dokumen ini (perubahan yang belum disimpan akan ditanyakan lebih dulu). Diagnostik telah dicatat.',
    watchdogWait: 'Terus Menunggu',
    watchdogClose: 'Tutup Dokumen',
    watchdogIgnore: 'Jangan ingatkan lagi',
    watchdogSharedTitle: 'Proses dokumen bersama menggunakan terlalu banyak sumber daya',
    watchdogSharedBody:
      '{count} dokumen berbagi proses ini (total {memory} MB, CPU {cpu}%). Anda dapat terus menunggu atau menutup salah satu dokumen. Diagnostik telah dicatat.',
    watchdogCloseNamed: 'Tutup "{title}"',
    rendererGoneTitle: 'Dokumen tertutup secara tidak terduga',
    rendererGoneBody:
      'Renderer untuk "{title}" berhenti ({reason}). Anda dapat membuka kembali berkas atau menutup tab. Diagnostik telah dicatat.',
    rendererGoneReopen: 'Buka lagi',
    errFolderRootUnusable: 'Folder yang dipilih tidak dapat dibaca',
    menuFile: 'File',
    menuSectionNew: 'Baru',
    menuOpenInNewWindow: 'Buka di Jendela Baru',
    menuTabPinToDesktop: 'Sematkan ke desktop',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Spreadsheet tanpa judul',
    untitledDoc: 'Dokumen tanpa judul',
    untitledDeck: 'Presentasi tanpa judul',
    untitledMarkdown: 'Markdown tanpa judul',
    untitledHtml: 'HTML tanpa judul',
    untitledWhiteboard: "Papan tulis tanpa judul",
    untitledMedia: 'Media',
    untitledPdf: 'PDF tanpa judul',
    untitledBrowser: 'Peramban',
    untitledCompare: 'Perbandingan Dokumen',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Ekspor sebagai PDF…',
    menuExportImages: 'Ekspor sebagai gambar…',
    menuExportHtml: 'Ekspor sebagai HTML satu file…',
    menuOpenInDocs: 'Konversi dan buka di Docs',
    menuPrint: 'Cetak…',
    menuFind: 'Cari',
    menuOpen: 'Buka…',
    menuSave: 'Simpan',
    menuSaveAs: 'Simpan Sebagai…',
    menuClose: 'Tutup',
    menuEdit: 'Edit',
    menuView: 'Tampilan',
    menuUiZoomIn: 'Perbesar Antarmuka',
    menuUiZoomOut: 'Perkecil Antarmuka',
    menuUiZoomReset: 'Atur Ulang Skala Antarmuka ke 100%',
    menuWindow: 'Jendela',
    menuHome: 'Beranda',
    backToHome: 'Kembali ke Beranda',
    dlgOpenTitle: 'Buka File',
    filterSupported: 'File yang Didukung',
    filterWord: 'Dokumen Word',
    filterExcel: 'Buku Kerja Excel',
    filterPpt: 'Presentasi PowerPoint',
    filterMarkdown: 'File teks (Markdown, TXT, JSON)',
    filterHtml: 'Dokumen HTML',
    filterMedia: 'File Media',
    filterPdf: 'Dokumen PDF',
    errBadArgs: 'Argumen tidak valid',
    errBadName: 'Nama file tidak valid',
    errBadExtension: 'Ekstensi itu tidak didukung dan berkas tidak akan bisa dibuka',
    errMissing: 'File tidak ditemukan',
    errExists: 'File dengan nama tersebut sudah ada',
    errRenameFailed: 'Gagal mengganti nama',
    errPdfSaveAsFailed: 'Gagal menyimpan salinan PDF',
    errNewTabFailed: 'Gagal membuat dokumen baru',
    errDuplicateFailed: 'Tidak dapat menduplikasi berkas',
    errUnsupportedExt: 'file .{ext} tidak didukung',
    copySuffix: 'salinan',
    menuHelp: 'Bantuan',
    menuUserGuide: 'Panduan Pengguna',
    thirdPartyNotices: 'Pemberitahuan Perangkat Lunak Pihak Ketiga',
    menuExportDocx: 'Ekspor sebagai Word…',
    btnCancel: 'Batal',
    pdfDocxFailedMsg: 'Gagal mengekspor sebagai Word',
    pdfConvertFailedMsg: 'Gagal mengekspor sebagai Markdown / HTML',
    pdfDocxBusyMsg: 'Ekspor ke Word sedang berlangsung. Harap tunggu hingga selesai.',
    menuExportPptx: 'Ekspor sebagai PowerPoint…',
    pdfPptxFailedMsg: 'Gagal mengekspor sebagai PowerPoint',
    pdfPptxBusyMsg: 'Ekspor sedang berlangsung. Harap tunggu hingga selesai.',
    pdfPptxLocalScannedDetail:
      'Setiap halaman diekspor sebagai gambar; teks pada slide tidak dapat diedit.',
    menuExportXlsx: 'Ekspor sebagai Excel…',
    pdfXlsxFailedMsg: 'Gagal mengekspor sebagai Excel',
    pdfXlsxBusyMsg: 'Ekspor sedang berlangsung. Harap tunggu hingga selesai.',
    pdfXlsxLocalScannedDetail:
      'Halaman hasil pindaian tidak dapat diubah menjadi sel; lembar kerja setiap halaman berisi baris pemberitahuan.',
    pdfXlsxLocalSkippedMsg: 'Beberapa halaman tidak diubah menjadi sel',
    pdfXlsxLocalSkippedDetail:
      'Halaman {pages} tidak dapat diubah menjadi sel; lembar kerjanya berisi baris pemberitahuan.',
    pdfDocxLocalScannedMsg: 'Dokumen hasil pindaian terdeteksi',
    pdfMdLocalMissingMsg: 'Sebagian konten hilang dari Markdown',
    pdfMdLocalScannedDetail:
      'Tidak ada teks yang dapat diedit yang dikenali, sehingga file Markdown tidak memiliki konten yang dapat digunakan.',
    pdfMdLocalDroppedDetail:
      'Halaman {pages} tidak dapat direkonstruksi dengan andal; Markdown tidak dapat memuat gambar, sehingga kontennya hilang.',
    pdfDocxLocalScannedDetail:
      'Halaman diekspor sebagai gambar untuk mempertahankan tampilannya. Tidak ada teks yang dapat diedit yang berhasil dikenali.',
    pdfDocxLocalDegradedMsg: 'Beberapa halaman diekspor sebagai gambar',
    pdfDocxLocalDegradedDetail:
      'Halaman {pages} tidak dapat direkonstruksi dengan andal dan diekspor sebagai gambar satu halaman penuh.',
    pdfDocxLocalOcrMsg: 'Halaman pindaian diubah menjadi teks yang dapat diedit',
    pdfDocxLocalOcrDetail:
      'Halaman {pages} adalah hasil pindaian; teksnya dipulihkan dengan OCR lokal. Harap periksa hasilnya.',
    pdfDocxLocalEncryptedDetail:
      'PDF ini terenkripsi dan tidak dapat dibuka tanpa kata sandi yang benar.',
    pdfDocxLocalUnsupportedEncDetail:
      'PDF ini menggunakan enkripsi berbasis sertifikat atau enkripsi yang tidak didukung dan tidak dapat dikonversi.',
    pdfPwdTitle: 'Masukkan Kata Sandi',
    pdfPwdPrompt: 'PDF ini terenkripsi. Masukkan kata sandi untuk membukanya:',
    pdfPwdRetryPrompt: 'Kata sandi salah. Silakan coba lagi.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Memverifikasi kata sandi…',
    pdfPwdLabel: 'Kata sandi',
    pdfPwdPlaceholder: 'Masukkan kata sandi buka',
    pdfPwdShow: 'Tampilkan kata sandi',
    pdfPwdHide: 'Sembunyikan kata sandi',
    pdfDocxLocalCorruptDetail:
      'File rusak atau bukan PDF yang valid sehingga tidak dapat dikonversi.',
    dlgPickSaveDir: 'Pilih Lokasi Penyimpanan Default',
    errSaveDirUnusable:
      'Folder yang dipilih tidak dapat ditulis dan tidak bisa digunakan sebagai lokasi penyimpanan default',
    browserConfirmClickMsg: 'Asisten AI ingin mengklik elemen di halaman “{page}”',
    browserConfirmFillMsg: 'Asisten AI ingin mengisi kolom di halaman “{page}”',
    browserConfirmPage: 'Halaman: {url}',
    browserConfirmSelector: 'Elemen: {selector}',
    browserConfirmValue: 'Teks yang akan diketik: {value}',
    browserConfirmAllow: 'Izinkan',
    browserConfirmDeny: 'Tolak',
  },
  ru: {
    menuTabSave: 'Сохранить',
    menuTabSaveAs: 'Сохранить как…',
    menuTabPrint: 'Печать…',
    menuTabRename: 'Переименовать',
    menuTabDuplicate: 'Создать копию (сохранённый файл)',
    menuTabSplitBeside: 'Разделить экран',
    menuTabCloseSplit: 'Выйти из разделённого экрана',
    menuTabCompare: 'Сравнить различия в тексте',
    menuTabCopyPath: 'Копировать путь',
    menuTabCopyName: 'Копировать имя файла',
    menuTabReveal: 'Показать в папке',
    menuTabOpenInTerminal: 'Открыть в терминале',
    menuTabOpenDefault: 'Открыть в приложении по умолчанию',
    menuTabMoveLeft: 'Переместить влево',
    menuTabMoveRight: 'Переместить вправо',
    menuTabCloseOthers: 'Закрыть другие вкладки',
    menuTabCloseRight: 'Закрыть вкладки справа',
    menuTabCloseAll: 'Закрыть все вкладки',
    menuTabReopen: 'Открыть закрытую вкладку',
    menuTabPin: 'Закрепить вкладку (не усыплять)',
    menuTabUnpin: 'Открепить вкладку',
    dlgAddFolderRoot: 'Добавить папку на главную',
    dlgAddKbFiles: 'Добавить файлы в базу знаний',
    watchdogTitle: 'Документ потребляет слишком много ресурсов',
    watchdogBody:
      '«{title}» уже несколько минут использует много памяти или процессора ({memory} МБ, {cpu}% CPU). Можно подождать ещё или закрыть документ (при несохранённых изменениях сначала будет предложено сохранить). Диагностика записана.',
    watchdogWait: 'Подождать',
    watchdogClose: 'Закрыть документ',
    watchdogIgnore: 'Больше не напоминать',
    watchdogSharedTitle: 'Общий процесс документов потребляет слишком много ресурсов',
    watchdogSharedBody:
      'Этот процесс используют {count} документа(ов) (всего {memory} МБ, CPU {cpu}%). Можно подождать или закрыть один из документов. Диагностика сохранена.',
    watchdogCloseNamed: 'Закрыть «{title}»',
    rendererGoneTitle: 'Документ неожиданно закрылся',
    rendererGoneBody:
      'Процесс отрисовки «{title}» завершился ({reason}). Можно открыть файл снова или закрыть вкладку. Диагностика сохранена.',
    rendererGoneReopen: 'Открыть снова',
    errFolderRootUnusable: 'Не удалось прочитать выбранную папку',
    menuFile: 'Файл',
    menuSectionNew: 'Создать',
    menuOpenInNewWindow: 'Открыть в новом окне',
    menuTabPinToDesktop: 'Закрепить на рабочем столе',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Таблица без названия',
    untitledDoc: 'Документ без названия',
    untitledDeck: 'Презентация без названия',
    untitledMarkdown: 'Markdown без названия',
    untitledHtml: 'HTML без названия',
    untitledWhiteboard: "Доска без названия",
    untitledMedia: 'Медиафайл',
    untitledPdf: 'PDF без названия',
    untitledBrowser: 'Браузер',
    untitledCompare: 'Сравнение документов',
    untitledTerminal: 'Терминал',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Экспортировать в PDF…',
    menuExportImages: 'Экспорт в изображения…',
    menuExportHtml: 'Экспортировать в один файл HTML…',
    menuOpenInDocs: 'Преобразовать и открыть в Docs',
    menuPrint: 'Печать…',
    menuFind: 'Найти',
    menuOpen: 'Открыть…',
    menuSave: 'Сохранить',
    menuSaveAs: 'Сохранить как…',
    menuClose: 'Закрыть',
    menuEdit: 'Правка',
    menuView: 'Вид',
    menuUiZoomIn: 'Увеличить интерфейс',
    menuUiZoomOut: 'Уменьшить интерфейс',
    menuUiZoomReset: 'Сбросить масштаб интерфейса к 100%',
    menuWindow: 'Окно',
    menuHome: 'Главная',
    backToHome: 'Вернуться на главную',
    dlgOpenTitle: 'Открытие файла',
    filterSupported: 'Поддерживаемые файлы',
    filterWord: 'Документы Word',
    filterExcel: 'Книги Excel',
    filterPpt: 'Презентации PowerPoint',
    filterMarkdown: 'Текстовые файлы (Markdown, TXT, JSON)',
    filterHtml: 'Документы HTML',
    filterMedia: 'Медиафайлы',
    filterPdf: 'Документы PDF',
    errBadArgs: 'Недопустимые аргументы',
    errBadName: 'Недопустимое имя файла',
    errBadExtension: 'Это расширение не поддерживается, и файл больше не откроется',
    errMissing: 'Файл не найден',
    errExists: 'Файл с таким именем уже существует',
    errRenameFailed: 'Не удалось переименовать',
    errPdfSaveAsFailed: 'Не удалось сохранить копию PDF',
    errNewTabFailed: 'Не удалось создать новый документ',
    errDuplicateFailed: 'Не удалось создать копию файла',
    errUnsupportedExt: 'файлы .{ext} не поддерживаются',
    copySuffix: 'копия',
    menuHelp: 'Справка',
    menuUserGuide: 'Руководство пользователя',
    thirdPartyNotices: 'Уведомления о стороннем ПО',
    menuExportDocx: 'Экспортировать в Word…',
    btnCancel: 'Отмена',
    pdfDocxFailedMsg: 'Не удалось экспортировать в Word',
    pdfConvertFailedMsg: 'Не удалось экспортировать в Markdown / HTML',
    pdfDocxBusyMsg: 'Экспорт в Word уже выполняется. Дождитесь его завершения.',
    menuExportPptx: 'Экспортировать в PowerPoint…',
    pdfPptxFailedMsg: 'Не удалось экспортировать в PowerPoint',
    pdfPptxBusyMsg: 'Экспорт уже выполняется. Дождитесь его завершения.',
    pdfPptxLocalScannedDetail:
      'Каждая страница экспортирована как изображение; текст на слайдах нельзя редактировать.',
    menuExportXlsx: 'Экспортировать в Excel…',
    pdfXlsxFailedMsg: 'Не удалось экспортировать в Excel',
    pdfXlsxBusyMsg: 'Экспорт уже выполняется. Дождитесь его завершения.',
    pdfXlsxLocalScannedDetail:
      'Отсканированные страницы нельзя преобразовать в ячейки; на листе каждой страницы добавлена строка с уведомлением.',
    pdfXlsxLocalSkippedMsg: 'Некоторые страницы не были преобразованы в ячейки',
    pdfXlsxLocalSkippedDetail:
      'Страницы {pages} не удалось преобразовать в ячейки; на их листах добавлена строка с уведомлением.',
    pdfDocxLocalScannedMsg: 'Обнаружен отсканированный документ',
    pdfMdLocalMissingMsg: 'В Markdown отсутствует часть содержимого',
    pdfMdLocalScannedDetail:
      'Редактируемый текст распознать не удалось, поэтому файл Markdown не содержит полезного содержимого.',
    pdfMdLocalDroppedDetail:
      'Страницы {pages} не удалось надёжно восстановить; Markdown не может содержать изображения, поэтому их содержимое отсутствует.',
    pdfDocxLocalScannedDetail:
      'Страницы экспортированы как изображения, чтобы сохранить их вид. Редактируемый текст распознать не удалось.',
    pdfDocxLocalDegradedMsg: 'Некоторые страницы экспортированы как изображения',
    pdfDocxLocalDegradedDetail:
      'Страницы {pages} не удалось надёжно реконструировать; они экспортированы как полностраничные изображения.',
    pdfDocxLocalOcrMsg: 'Отсканированные страницы преобразованы в редактируемый текст',
    pdfDocxLocalOcrDetail:
      'Страницы {pages} были сканами; текст восстановлен локальным OCR. Проверьте результат.',
    pdfDocxLocalEncryptedDetail:
      'Этот PDF зашифрован, и его не удалось открыть без правильного пароля.',
    pdfDocxLocalUnsupportedEncDetail:
      'Этот PDF использует шифрование на основе сертификата или другое неподдерживаемое шифрование и не может быть преобразован.',
    pdfPwdTitle: 'Введите пароль',
    pdfPwdPrompt: 'Этот PDF зашифрован. Введите пароль, чтобы открыть его:',
    pdfPwdRetryPrompt: 'Неверный пароль. Попробуйте ещё раз.',
    pdfPwdOk: 'ОК',
    pdfPwdVerifying: 'Проверка пароля…',
    pdfPwdLabel: 'Пароль',
    pdfPwdPlaceholder: 'Введите пароль для открытия',
    pdfPwdShow: 'Показать пароль',
    pdfPwdHide: 'Скрыть пароль',
    pdfDocxLocalCorruptDetail:
      'Файл повреждён или не является корректным PDF, преобразование невозможно.',
    dlgPickSaveDir: 'Выбрать папку сохранения по умолчанию',
    errSaveDirUnusable:
      'Выбранная папка недоступна для записи и не может использоваться как папка сохранения по умолчанию',
    browserConfirmClickMsg: 'ИИ-помощник хочет нажать на элемент на странице «{page}»',
    browserConfirmFillMsg: 'ИИ-помощник хочет заполнить поле на странице «{page}»',
    browserConfirmPage: 'Страница: {url}',
    browserConfirmSelector: 'Элемент: {selector}',
    browserConfirmValue: 'Вводимый текст: {value}',
    browserConfirmAllow: 'Разрешить',
    browserConfirmDeny: 'Отклонить',
  },
  ar: {
    menuTabSave: 'حفظ',
    menuTabSaveAs: 'حفظ باسم…',
    menuTabPrint: 'طباعة…',
    menuTabRename: 'تغيير الاسم',
    menuTabDuplicate: 'تكرار (نسخ الملف المحفوظ)',
    menuTabSplitBeside: 'تقسيم جنبًا إلى جنب',
    menuTabCloseSplit: 'إغلاق العرض المقسم',
    menuTabCompare: 'مقارنة اختلافات النص',
    menuTabCopyPath: 'نسخ المسار',
    menuTabCopyName: 'نسخ اسم الملف',
    menuTabReveal: 'إظهار في المجلد',
    menuTabOpenInTerminal: 'فتح في الطرفية',
    menuTabOpenDefault: 'فتح بالتطبيق الافتراضي',
    menuTabMoveLeft: 'نقل إلى اليسار',
    menuTabMoveRight: 'نقل إلى اليمين',
    menuTabCloseOthers: 'إغلاق علامات التبويب الأخرى',
    menuTabCloseRight: 'إغلاق علامات التبويب على اليمين',
    menuTabCloseAll: 'إغلاق جميع علامات التبويب',
    menuTabReopen: 'إعادة فتح علامة التبويب المغلقة',
    menuTabPin: 'تثبيت علامة التبويب (إبقاؤها محمّلة)',
    menuTabUnpin: 'إلغاء تثبيت علامة التبويب',
    dlgAddFolderRoot: 'إضافة مجلد إلى الصفحة الرئيسية',
    dlgAddKbFiles: 'إضافة ملفات إلى قاعدة المعرفة',
    watchdogTitle: 'المستند يستهلك موارد كثيرة جدًا',
    watchdogBody:
      'يستهلك "{title}" قدرًا كبيرًا من الذاكرة أو المعالج منذ عدة دقائق (الذاكرة {memory} م.ب، المعالج {cpu}%). يمكنك مواصلة الانتظار أو إغلاق هذا المستند (سيُطلب حفظ التغييرات غير المحفوظة أولًا). تم تسجيل بيانات التشخيص.',
    watchdogWait: 'مواصلة الانتظار',
    watchdogClose: 'إغلاق المستند',
    watchdogIgnore: 'عدم التذكير مجددًا',
    watchdogSharedTitle: 'العملية المشتركة تستهلك موارد كثيرة جدًا',
    watchdogSharedBody:
      'تتشارك {count} مستندات هذه العملية (الإجمالي {memory} ميجابايت، {cpu}% وحدة معالجة). يمكنك الانتظار أو إغلاق أحد المستندات. تم تسجيل التشخيصات.',
    watchdogCloseNamed: 'إغلاق "{title}"',
    rendererGoneTitle: 'أُغلق المستند بشكل غير متوقع',
    rendererGoneBody:
      'توقف عارض "{title}" ({reason}). يمكنك إعادة فتح الملف أو إغلاق التبويب. تم تسجيل التشخيصات.',
    rendererGoneReopen: 'إعادة الفتح',
    errFolderRootUnusable: 'لا يمكن قراءة المجلد المحدد',
    menuFile: 'ملف',
    menuSectionNew: 'جديد',
    menuOpenInNewWindow: 'فتح في نافذة جديدة',
    menuTabPinToDesktop: 'تثبيت على سطح المكتب',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'جدول بيانات بلا عنوان',
    untitledDoc: 'مستند بدون عنوان',
    untitledDeck: 'عرض تقديمي بدون عنوان',
    untitledMarkdown: 'Markdown بدون عنوان',
    untitledHtml: 'HTML بدون عنوان',
    untitledWhiteboard: "لوحة بيضاء بدون عنوان",
    untitledMedia: 'ملف وسائط',
    untitledPdf: 'PDF بدون عنوان',
    untitledBrowser: 'المتصفح',
    untitledCompare: 'مقارنة المستندات',
    untitledTerminal: 'الطرفية',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'تصدير بتنسيق PDF…',
    menuExportImages: 'تصدير كصور…',
    menuExportHtml: 'تصدير كملف HTML واحد…',
    menuOpenInDocs: 'التحويل والفتح في Docs',
    menuPrint: 'طباعة…',
    menuFind: 'بحث',
    menuOpen: 'فتح…',
    menuSave: 'حفظ',
    menuSaveAs: 'حفظ باسم…',
    menuClose: 'إغلاق',
    menuEdit: 'تحرير',
    menuView: 'عرض',
    menuUiZoomIn: 'تكبير واجهة المستخدم',
    menuUiZoomOut: 'تصغير واجهة المستخدم',
    menuUiZoomReset: 'إعادة تعيين مقياس الواجهة إلى 100%',
    menuWindow: 'نافذة',
    menuHome: 'الصفحة الرئيسية',
    backToHome: 'العودة إلى الصفحة الرئيسية',
    dlgOpenTitle: 'فتح ملف',
    filterSupported: 'الملفات المدعومة',
    filterWord: 'مستندات Word',
    filterExcel: 'مصنفات Excel',
    filterPpt: 'عروض PowerPoint التقديمية',
    filterMarkdown: 'ملفات نصية (Markdown, TXT, JSON)',
    filterHtml: 'مستندات HTML',
    filterMedia: 'ملفات الوسائط',
    filterPdf: 'مستندات PDF',
    errBadArgs: 'وسيطات غير صالحة',
    errBadName: 'اسم ملف غير صالح',
    errBadExtension: 'هذه الامتداد غير مدعوم وسيصبح الملف غير قابل للفتح',
    errMissing: 'الملف غير موجود',
    errExists: 'يوجد ملف بالاسم نفسه بالفعل',
    errRenameFailed: 'فشلت إعادة التسمية',
    errPdfSaveAsFailed: 'تعذّر حفظ نسخة PDF',
    errNewTabFailed: 'تعذّر إنشاء المستند الجديد',
    errDuplicateFailed: 'تعذر تكرار الملف',
    errUnsupportedExt: 'ملفات .{ext} غير مدعومة',
    copySuffix: 'نسخة',
    menuHelp: 'تعليمات',
    menuUserGuide: 'دليل المستخدم',
    thirdPartyNotices: 'إشعارات برامج الجهات الخارجية',
    menuExportDocx: 'تصدير كملف Word…',
    btnCancel: 'إلغاء',
    pdfDocxFailedMsg: 'فشل التصدير كملف Word',
    pdfConvertFailedMsg: 'فشل التصدير كملف Markdown / HTML',
    pdfDocxBusyMsg: 'يجري حاليًا تصدير إلى Word. يُرجى الانتظار حتى يكتمل.',
    menuExportPptx: 'تصدير كملف PowerPoint…',
    pdfPptxFailedMsg: 'فشل التصدير كملف PowerPoint',
    pdfPptxBusyMsg: 'هناك عملية تصدير قيد التنفيذ. يرجى الانتظار حتى تكتمل.',
    pdfPptxLocalScannedDetail: 'تم تصدير كل صفحة كصورة؛ النص في الشرائح غير قابل للتحرير.',
    menuExportXlsx: 'تصدير كملف Excel…',
    pdfXlsxFailedMsg: 'فشل التصدير كملف Excel',
    pdfXlsxBusyMsg: 'هناك عملية تصدير قيد التنفيذ. يرجى الانتظار حتى تكتمل.',
    pdfXlsxLocalScannedDetail:
      'لا يمكن تحويل الصفحات الممسوحة ضوئيًا إلى خلايا؛ تحتوي ورقة كل صفحة على صف تنبيه بدلاً من ذلك.',
    pdfXlsxLocalSkippedMsg: 'لم يتم تحويل بعض الصفحات إلى خلايا',
    pdfXlsxLocalSkippedDetail:
      'تعذر تحويل الصفحات {pages} إلى خلايا؛ تحتوي أوراقها على صف تنبيه بدلاً من ذلك.',
    pdfDocxLocalScannedMsg: 'تم اكتشاف مستند ممسوح ضوئيًا',
    pdfMdLocalMissingMsg: 'بعض المحتوى مفقود من ملف Markdown',
    pdfMdLocalScannedDetail:
      'تعذر التعرف على نص قابل للتحرير، لذا لا يحتوي ملف Markdown على محتوى قابل للاستخدام.',
    pdfMdLocalDroppedDetail:
      'تعذر إعادة بناء الصفحة (الصفحات) {pages} بشكل موثوق؛ لا يمكن لـ Markdown حمل الصور، لذا محتواها مفقود.',
    pdfDocxLocalScannedDetail:
      'تم تصدير الصفحات كصور للحفاظ على مظهرها. لم يتم التعرف على أي نص قابل للتحرير.',
    pdfDocxLocalDegradedMsg: 'تم تصدير بعض الصفحات كصور',
    pdfDocxLocalDegradedDetail:
      'تعذّرت إعادة بناء الصفحات {pages} بشكل موثوق، وتم تصديرها كصور لكامل الصفحة.',
    pdfDocxLocalOcrMsg: 'تم تحويل الصفحات الممسوحة ضوئيًا إلى نص قابل للتحرير',
    pdfDocxLocalOcrDetail:
      'الصفحات {pages} كانت صورًا ممسوحة؛ تم استرداد النص عبر OCR المحلي. يُرجى مراجعة النتيجة.',
    pdfDocxLocalEncryptedDetail: 'هذا الملف PDF مشفّر وتعذّر فتحه دون كلمة المرور الصحيحة.',
    pdfDocxLocalUnsupportedEncDetail:
      'يستخدم ملف PDF هذا تشفيرًا قائمًا على الشهادات أو تشفيرًا غير مدعوم ولا يمكن تحويله.',
    pdfPwdTitle: 'إدخال كلمة المرور',
    pdfPwdPrompt: 'هذا الملف PDF مشفّر. أدخل كلمة المرور لفتحه:',
    pdfPwdRetryPrompt: 'كلمة المرور غير صحيحة. حاول مرة أخرى.',
    pdfPwdOk: 'موافق',
    pdfPwdVerifying: 'جارٍ التحقق من كلمة المرور…',
    pdfPwdLabel: 'كلمة المرور',
    pdfPwdPlaceholder: 'أدخل كلمة مرور الفتح',
    pdfPwdShow: 'إظهار كلمة المرور',
    pdfPwdHide: 'إخفاء كلمة المرور',
    pdfDocxLocalCorruptDetail: 'الملف تالف أو ليس ملف PDF صالحًا ولا يمكن تحويله.',
    dlgPickSaveDir: 'اختيار موقع الحفظ الافتراضي',
    errSaveDirUnusable: 'المجلد المحدد غير قابل للكتابة ولا يمكن استخدامه كموقع حفظ افتراضي',
    browserConfirmClickMsg: 'يريد مساعد الذكاء الاصطناعي النقر على عنصر في صفحة «{page}»',
    browserConfirmFillMsg: 'يريد مساعد الذكاء الاصطناعي تعبئة حقل في صفحة «{page}»',
    browserConfirmPage: 'الصفحة: {url}',
    browserConfirmSelector: 'العنصر: {selector}',
    browserConfirmValue: 'النص الذي سيُكتب: {value}',
    browserConfirmAllow: 'السماح',
    browserConfirmDeny: 'الرفض',
  },
  pt: {
    menuTabSave: 'Salvar',
    menuTabSaveAs: 'Salvar como…',
    menuTabPrint: 'Imprimir…',
    menuTabRename: 'Renomear',
    menuTabDuplicate: 'Duplicar (copiar arquivo salvo)',
    menuTabSplitBeside: 'Dividir lado a lado',
    menuTabCloseSplit: 'Sair da visualização dividida',
    menuTabCompare: 'Comparar diferenças de texto',
    menuTabCopyPath: 'Copiar caminho',
    menuTabCopyName: 'Copiar nome do arquivo',
    menuTabReveal: 'Mostrar na pasta',
    menuTabOpenInTerminal: 'Abrir no terminal',
    menuTabOpenDefault: 'Abrir com aplicativo padrão',
    menuTabMoveLeft: 'Mover para a esquerda',
    menuTabMoveRight: 'Mover para a direita',
    menuTabCloseOthers: 'Fechar outras abas',
    menuTabCloseRight: 'Fechar abas à direita',
    menuTabCloseAll: 'Fechar todas as abas',
    menuTabReopen: 'Reabrir aba fechada',
    menuTabPin: 'Fixar separador (manter carregado)',
    menuTabUnpin: 'Desafixar separador',
    dlgAddFolderRoot: 'Adicionar pasta à página inicial',
    dlgAddKbFiles: 'Adicionar arquivos à base de conhecimento',
    watchdogTitle: 'O documento está a consumir demasiados recursos',
    watchdogBody:
      '"{title}" está a usar muita memória ou CPU há vários minutos ({memory} MB, {cpu}% de CPU). Pode continuar a aguardar ou fechar o documento (será pedido para guardar alterações não guardadas primeiro). O diagnóstico foi registado.',
    watchdogWait: 'Continuar a aguardar',
    watchdogClose: 'Fechar documento',
    watchdogIgnore: 'Não lembrar novamente',
    watchdogSharedTitle: 'O processo partilhado está a consumir demasiados recursos',
    watchdogSharedBody:
      '{count} documentos partilham este processo ({memory} MB, {cpu}% CPU no total). Pode continuar a aguardar ou fechar um dos documentos. Os diagnósticos foram registados.',
    watchdogCloseNamed: 'Fechar "{title}"',
    rendererGoneTitle: 'O documento foi fechado inesperadamente',
    rendererGoneBody:
      'O renderizador de "{title}" terminou ({reason}). Pode reabrir o ficheiro ou fechar o separador. Os diagnósticos foram registados.',
    rendererGoneReopen: 'Reabrir',
    errFolderRootUnusable: 'Não é possível ler a pasta selecionada',
    menuFile: 'Arquivo',
    menuSectionNew: 'Novo',
    menuOpenInNewWindow: 'Abrir em nova janela',
    menuTabPinToDesktop: 'Fixar na área de trabalho',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Planilha sem título',
    untitledDoc: 'Documento sem título',
    untitledDeck: 'Apresentação sem título',
    untitledMarkdown: 'Markdown sem título',
    untitledHtml: 'HTML sem título',
    untitledWhiteboard: "Quadro branco sem título",
    untitledMedia: 'Mídia',
    untitledPdf: 'PDF sem título',
    untitledBrowser: 'Navegador',
    untitledCompare: 'Comparação de documentos',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Exportar como PDF…',
    menuExportImages: 'Exportar como imagens…',
    menuExportHtml: 'Exportar como HTML de arquivo único…',
    menuOpenInDocs: 'Converter e abrir no Docs',
    menuPrint: 'Imprimir…',
    menuFind: 'Localizar',
    menuOpen: 'Abrir…',
    menuSave: 'Salvar',
    menuSaveAs: 'Salvar Como…',
    menuClose: 'Fechar',
    menuEdit: 'Editar',
    menuView: 'Exibir',
    menuUiZoomIn: 'Aumentar a interface',
    menuUiZoomOut: 'Diminuir a interface',
    menuUiZoomReset: 'Redefinir a escala da interface para 100%',
    menuWindow: 'Janela',
    menuHome: 'Início',
    backToHome: 'Voltar ao início',
    dlgOpenTitle: 'Abrir arquivo',
    filterSupported: 'Arquivos compatíveis',
    filterWord: 'Documentos do Word',
    filterExcel: 'Pastas de trabalho do Excel',
    filterPpt: 'Apresentações do PowerPoint',
    filterMarkdown: 'Arquivos de texto (Markdown, TXT, JSON)',
    filterHtml: 'Documentos HTML',
    filterMedia: 'Arquivos de mídia',
    filterPdf: 'Documentos PDF',
    errBadArgs: 'Argumentos inválidos',
    errBadName: 'Nome de arquivo inválido',
    errBadExtension: 'Essa extensão não é suportada e o arquivo deixaria de abrir',
    errMissing: 'Arquivo não encontrado',
    errExists: 'Já existe um arquivo com esse nome',
    errRenameFailed: 'Falha ao renomear',
    errPdfSaveAsFailed: 'Falha ao salvar a cópia do PDF',
    errNewTabFailed: 'Falha ao criar o novo documento',
    errDuplicateFailed: 'Não foi possível duplicar o arquivo',
    errUnsupportedExt: 'arquivos .{ext} não são suportados',
    copySuffix: 'cópia',
    menuHelp: 'Ajuda',
    menuUserGuide: 'Guia do Usuário',
    thirdPartyNotices: 'Avisos de software de terceiros',
    menuExportDocx: 'Exportar como Word…',
    btnCancel: 'Cancelar',
    pdfDocxFailedMsg: 'Falha ao exportar como Word',
    pdfConvertFailedMsg: 'Falha ao exportar como Markdown / HTML',
    pdfDocxBusyMsg: 'Já há uma exportação para Word em andamento. Aguarde a conclusão.',
    menuExportPptx: 'Exportar como PowerPoint…',
    pdfPptxFailedMsg: 'Falha ao exportar como PowerPoint',
    pdfPptxBusyMsg: 'Já há uma exportação em andamento. Aguarde a conclusão.',
    pdfPptxLocalScannedDetail:
      'Cada página foi exportada como imagem; o texto dos slides não é editável.',
    menuExportXlsx: 'Exportar como Excel…',
    pdfXlsxFailedMsg: 'Falha ao exportar como Excel',
    pdfXlsxBusyMsg: 'Já há uma exportação em andamento. Aguarde a conclusão.',
    pdfXlsxLocalScannedDetail:
      'Páginas digitalizadas não podem ser convertidas em células; a planilha de cada página contém uma linha de aviso.',
    pdfXlsxLocalSkippedMsg: 'Algumas páginas não foram convertidas em células',
    pdfXlsxLocalSkippedDetail:
      'As páginas {pages} não puderam ser convertidas em células; suas planilhas contêm uma linha de aviso.',
    pdfDocxLocalScannedMsg: 'Documento digitalizado detectado',
    pdfMdLocalMissingMsg: 'Falta parte do conteúdo no Markdown',
    pdfMdLocalScannedDetail:
      'Nenhum texto editável pôde ser reconhecido, por isso o arquivo Markdown não tem conteúdo utilizável.',
    pdfMdLocalDroppedDetail:
      'A(s) página(s) {pages} não puderam ser reconstruídas com confiança; o Markdown não comporta imagens, então o conteúdo delas está ausente.',
    pdfDocxLocalScannedDetail:
      'As páginas foram exportadas como imagens para preservar a aparência. Não foi possível reconhecer texto editável.',
    pdfDocxLocalDegradedMsg: 'Algumas páginas foram exportadas como imagens',
    pdfDocxLocalDegradedDetail:
      'As páginas {pages} não puderam ser reconstruídas de forma confiável e foram exportadas como imagens de página inteira.',
    pdfDocxLocalOcrMsg: 'Páginas digitalizadas convertidas em texto editável',
    pdfDocxLocalOcrDetail:
      'As páginas {pages} eram digitalizações; o texto foi recuperado com OCR local. Revise o resultado.',
    pdfDocxLocalEncryptedDetail:
      'Este PDF está criptografado e não pôde ser aberto sem a senha correta.',
    pdfDocxLocalUnsupportedEncDetail:
      'Este PDF usa criptografia baseada em certificado ou outra criptografia sem suporte e não pode ser convertido.',
    pdfPwdTitle: 'Digitar senha',
    pdfPwdPrompt: 'Este PDF está criptografado. Digite a senha para abri-lo:',
    pdfPwdRetryPrompt: 'Senha incorreta. Tente novamente.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Verificando a senha…',
    pdfPwdLabel: 'Senha',
    pdfPwdPlaceholder: 'Digite a senha de abertura',
    pdfPwdShow: 'Mostrar senha',
    pdfPwdHide: 'Ocultar senha',
    pdfDocxLocalCorruptDetail:
      'O arquivo está danificado ou não é um PDF válido e não pode ser convertido.',
    dlgPickSaveDir: 'Escolher local de salvamento padrão',
    errSaveDirUnusable:
      'A pasta selecionada não permite gravação e não pode ser usada como local de salvamento padrão',
    browserConfirmClickMsg: 'O assistente de IA quer clicar num elemento da página «{page}»',
    browserConfirmFillMsg: 'O assistente de IA quer preencher um campo da página «{page}»',
    browserConfirmPage: 'Página: {url}',
    browserConfirmSelector: 'Elemento: {selector}',
    browserConfirmValue: 'Texto a digitar: {value}',
    browserConfirmAllow: 'Permitir',
    browserConfirmDeny: 'Recusar',
  },
  it: {
    menuTabSave: 'Salva',
    menuTabSaveAs: 'Salva con nome…',
    menuTabPrint: 'Stampa…',
    menuTabRename: 'Rinomina',
    menuTabDuplicate: 'Duplica (copia il file salvato)',
    menuTabSplitBeside: 'Affianca',
    menuTabCloseSplit: 'Esci dalla vista divisa',
    menuTabCompare: 'Confronta differenze di testo',
    menuTabCopyPath: 'Copia percorso',
    menuTabCopyName: 'Copia nome file',
    menuTabReveal: 'Mostra nella cartella',
    menuTabOpenInTerminal: 'Apri nel terminale',
    menuTabOpenDefault: "Apri con l'applicazione predefinita",
    menuTabMoveLeft: 'Sposta a sinistra',
    menuTabMoveRight: 'Sposta a destra',
    menuTabCloseOthers: 'Chiudi altre schede',
    menuTabCloseRight: 'Chiudi schede a destra',
    menuTabCloseAll: 'Chiudi tutte le schede',
    menuTabReopen: 'Riapri scheda chiusa',
    menuTabPin: 'Fissa scheda (mantieni caricata)',
    menuTabUnpin: 'Sblocca scheda',
    dlgAddFolderRoot: 'Aggiungi cartella alla Home',
    dlgAddKbFiles: 'Aggiungi file alla base di conoscenza',
    watchdogTitle: 'Il documento sta usando troppe risorse',
    watchdogBody:
      '"{title}" sta usando molta memoria o CPU da diversi minuti ({memory} MB, {cpu}% CPU). Puoi continuare ad attendere o chiudere il documento (ti verrà chiesto prima di salvare le modifiche non salvate). La diagnostica è stata registrata.',
    watchdogWait: 'Continua ad attendere',
    watchdogClose: 'Chiudi documento',
    watchdogIgnore: 'Non ricordare più',
    watchdogSharedTitle: 'Il processo condiviso sta usando troppe risorse',
    watchdogSharedBody:
      '{count} documenti condividono questo processo ({memory} MB, {cpu}% CPU totali). Puoi attendere o chiudere uno dei documenti. La diagnostica è stata registrata.',
    watchdogCloseNamed: 'Chiudi "{title}"',
    rendererGoneTitle: 'Documento chiuso in modo imprevisto',
    rendererGoneBody:
      'Il renderer per "{title}" si è chiuso ({reason}). Puoi riaprire il file o chiudere la scheda. La diagnostica è stata registrata.',
    rendererGoneReopen: 'Riapri',
    errFolderRootUnusable: 'Impossibile leggere la cartella selezionata',
    menuFile: 'File',
    menuSectionNew: 'Nuovo',
    menuOpenInNewWindow: 'Apri in una nuova finestra',
    menuTabPinToDesktop: 'Aggiungi al desktop',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Foglio di calcolo senza titolo',
    untitledDoc: 'Documento senza titolo',
    untitledDeck: 'Presentazione senza titolo',
    untitledMarkdown: 'Markdown senza titolo',
    untitledHtml: 'HTML senza titolo',
    untitledWhiteboard: "Lavagna senza titolo",
    untitledMedia: 'File multimediale',
    untitledPdf: 'PDF senza titolo',
    untitledBrowser: 'Browser',
    untitledCompare: 'Confronto documenti',
    untitledTerminal: 'Terminale',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Esporta come PDF…',
    menuExportImages: 'Esporta come immagini…',
    menuExportHtml: 'Esporta come HTML a file singolo…',
    menuOpenInDocs: 'Converti e apri in Docs',
    menuPrint: 'Stampa…',
    menuFind: 'Trova',
    menuOpen: 'Apri…',
    menuSave: 'Salva',
    menuSaveAs: 'Salva con nome…',
    menuClose: 'Chiudi',
    menuEdit: 'Modifica',
    menuView: 'Visualizza',
    menuUiZoomIn: 'Ingrandisci interfaccia',
    menuUiZoomOut: 'Riduci interfaccia',
    menuUiZoomReset: "Reimposta la scala dell'interfaccia al 100%",
    menuWindow: 'Finestra',
    menuHome: 'Home',
    backToHome: 'Torna alla Home',
    dlgOpenTitle: 'Apri file',
    filterSupported: 'File supportati',
    filterWord: 'Documenti Word',
    filterExcel: 'Cartelle di lavoro Excel',
    filterPpt: 'Presentazioni PowerPoint',
    filterMarkdown: 'File di testo (Markdown, TXT, JSON)',
    filterHtml: 'Documenti HTML',
    filterMedia: 'File multimediali',
    filterPdf: 'Documenti PDF',
    errBadArgs: 'Argomenti non validi',
    errBadName: 'Nome file non valido',
    errBadExtension: 'Questa estensione non è supportata e il file non si aprirebbe più',
    errMissing: 'File non trovato',
    errExists: 'Esiste già un file con questo nome',
    errRenameFailed: 'Impossibile rinominare',
    errPdfSaveAsFailed: 'Impossibile salvare la copia del PDF',
    errNewTabFailed: 'Impossibile creare il nuovo documento',
    errDuplicateFailed: 'Impossibile duplicare il file',
    errUnsupportedExt: 'i file .{ext} non sono supportati',
    copySuffix: 'copia',
    menuHelp: 'Aiuto',
    menuUserGuide: "Guida dell'utente",
    thirdPartyNotices: 'Note sul software di terze parti',
    menuExportDocx: 'Esporta come Word…',
    btnCancel: 'Annulla',
    pdfDocxFailedMsg: 'Esportazione in Word non riuscita',
    pdfConvertFailedMsg: 'Esportazione in Markdown / HTML non riuscita',
    pdfDocxBusyMsg: "Un'esportazione in Word è già in corso. Attendi il completamento.",
    menuExportPptx: 'Esporta come PowerPoint…',
    pdfPptxFailedMsg: 'Esportazione come PowerPoint non riuscita',
    pdfPptxBusyMsg: "Un'esportazione è già in corso. Attendere che finisca.",
    pdfPptxLocalScannedDetail:
      'Ogni pagina è stata esportata come immagine; il testo delle diapositive non è modificabile.',
    menuExportXlsx: 'Esporta come Excel…',
    pdfXlsxFailedMsg: 'Esportazione come Excel non riuscita',
    pdfXlsxBusyMsg: "Un'esportazione è già in corso. Attendere che finisca.",
    pdfXlsxLocalScannedDetail:
      'Le pagine scansionate non possono essere convertite in celle; il foglio di ogni pagina contiene una riga di avviso.',
    pdfXlsxLocalSkippedMsg: 'Alcune pagine non sono state convertite in celle',
    pdfXlsxLocalSkippedDetail:
      'Le pagine {pages} non hanno potuto essere convertite in celle; i loro fogli contengono una riga di avviso.',
    pdfDocxLocalScannedMsg: 'Rilevato documento scansionato',
    pdfMdLocalMissingMsg: 'Nel Markdown manca parte del contenuto',
    pdfMdLocalScannedDetail:
      'Non è stato riconosciuto testo modificabile, quindi il file Markdown non ha contenuto utilizzabile.',
    pdfMdLocalDroppedDetail:
      'Le pagine {pages} non sono state ricostruite in modo affidabile; il Markdown non può contenere immagini, quindi il loro contenuto manca.',
    pdfDocxLocalScannedDetail:
      "Le pagine sono state esportate come immagini per preservarne l'aspetto. Non è stato possibile riconoscere testo modificabile.",
    pdfDocxLocalDegradedMsg: 'Alcune pagine sono state esportate come immagini',
    pdfDocxLocalDegradedDetail:
      'Non è stato possibile ricostruire in modo affidabile le pagine {pages}; sono state esportate come immagini a pagina intera.',
    pdfDocxLocalOcrMsg: 'Pagine scansionate convertite in testo modificabile',
    pdfDocxLocalOcrDetail:
      'Le pagine {pages} erano scansioni; il testo è stato recuperato con OCR locale. Si consiglia di rileggere il risultato.',
    pdfDocxLocalEncryptedDetail:
      'Questo PDF è crittografato e non è stato possibile aprirlo senza la password corretta.',
    pdfDocxLocalUnsupportedEncDetail:
      'Questo PDF usa una crittografia basata su certificati o comunque non supportata e non può essere convertito.',
    pdfPwdTitle: 'Inserisci password',
    pdfPwdPrompt: 'Questo PDF è crittografato. Inserisci la password per aprirlo:',
    pdfPwdRetryPrompt: 'Password errata. Riprova.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Verifica della password…',
    pdfPwdLabel: 'Password',
    pdfPwdPlaceholder: 'Inserisci la password di apertura',
    pdfPwdShow: 'Mostra password',
    pdfPwdHide: 'Nascondi password',
    pdfDocxLocalCorruptDetail:
      'Il file è danneggiato o non è un PDF valido e non può essere convertito.',
    dlgPickSaveDir: 'Scegli la posizione di salvataggio predefinita',
    errSaveDirUnusable:
      'La cartella selezionata non è scrivibile e non può essere usata come posizione di salvataggio predefinita',
    browserConfirmClickMsg: 'L’assistente IA vuole fare clic su un elemento della pagina «{page}»',
    browserConfirmFillMsg: 'L’assistente IA vuole compilare un campo della pagina «{page}»',
    browserConfirmPage: 'Pagina: {url}',
    browserConfirmSelector: 'Elemento: {selector}',
    browserConfirmValue: 'Testo da digitare: {value}',
    browserConfirmAllow: 'Consenti',
    browserConfirmDeny: 'Nega',
  },
  pl: {
    menuTabSave: 'Zapisz',
    menuTabSaveAs: 'Zapisz jako…',
    menuTabPrint: 'Drukuj…',
    menuTabRename: 'Zmień nazwę',
    menuTabDuplicate: 'Powiel (skopiuj zapisany plik)',
    menuTabSplitBeside: 'Podziel obok siebie',
    menuTabCloseSplit: 'Zamknij widok podzielony',
    menuTabCompare: 'Porównaj różnice tekstu',
    menuTabCopyPath: 'Kopiuj ścieżkę',
    menuTabCopyName: 'Kopiuj nazwę pliku',
    menuTabReveal: 'Pokaż w folderze',
    menuTabOpenInTerminal: 'Otwórz w terminalu',
    menuTabOpenDefault: 'Otwórz w domyślnej aplikacji',
    menuTabMoveLeft: 'Przesuń w lewo',
    menuTabMoveRight: 'Przesuń w prawo',
    menuTabCloseOthers: 'Zamknij inne karty',
    menuTabCloseRight: 'Zamknij karty po prawej',
    menuTabCloseAll: 'Zamknij wszystkie karty',
    menuTabReopen: 'Otwórz ponownie zamkniętą kartę',
    menuTabPin: 'Przypnij kartę (nie usypiaj)',
    menuTabUnpin: 'Odepnij kartę',
    dlgAddFolderRoot: 'Dodaj folder do strony głównej',
    dlgAddKbFiles: 'Dodaj pliki do bazy wiedzy',
    watchdogTitle: 'Dokument zużywa zbyt dużo zasobów',
    watchdogBody:
      '„{title}” od kilku minut zużywa dużo pamięci lub procesora ({memory} MB, {cpu}% CPU). Możesz dalej czekać albo zamknąć dokument (najpierw pojawi się pytanie o zapisanie niezapisanych zmian). Dane diagnostyczne zostały zapisane.',
    watchdogWait: 'Czekaj dalej',
    watchdogClose: 'Zamknij dokument',
    watchdogIgnore: 'Nie przypominaj ponownie',
    watchdogSharedTitle: 'Wspólny proces dokumentów zużywa zbyt dużo zasobów',
    watchdogSharedBody:
      '{count} dokumenty współdzielą ten proces (łącznie {memory} MB, CPU {cpu}%). Możesz poczekać lub zamknąć jeden z dokumentów. Zapisano diagnostykę.',
    watchdogCloseNamed: 'Zamknij „{title}”',
    rendererGoneTitle: 'Dokument został nieoczekiwanie zamknięty',
    rendererGoneBody:
      'Renderer dla „{title}” został zakończony ({reason}). Możesz ponownie otworzyć plik lub zamknąć kartę. Zapisano diagnostykę.',
    rendererGoneReopen: 'Otwórz ponownie',
    errFolderRootUnusable: 'Nie można odczytać wybranego folderu',
    menuFile: 'Plik',
    menuSectionNew: 'Nowy',
    menuOpenInNewWindow: 'Otwórz w nowym oknie',
    menuTabPinToDesktop: 'Przypnij do pulpitu',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Arkusz bez tytułu',
    untitledDoc: 'Dokument bez tytułu',
    untitledDeck: 'Prezentacja bez tytułu',
    untitledMarkdown: 'Markdown bez tytułu',
    untitledHtml: 'HTML bez tytułu',
    untitledWhiteboard: "Tablica bez tytułu",
    untitledMedia: 'Plik multimedialny',
    untitledPdf: 'PDF bez tytułu',
    untitledBrowser: 'Przeglądarka',
    untitledCompare: 'Porównanie dokumentów',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Eksportuj jako PDF…',
    menuExportImages: 'Eksportuj jako obrazy…',
    menuExportHtml: 'Eksportuj jako pojedynczy plik HTML…',
    menuOpenInDocs: 'Konwertuj i otwórz w Docs',
    menuPrint: 'Drukuj…',
    menuFind: 'Znajdź',
    menuOpen: 'Otwórz…',
    menuSave: 'Zapisz',
    menuSaveAs: 'Zapisz jako…',
    menuClose: 'Zamknij',
    menuEdit: 'Edycja',
    menuView: 'Widok',
    menuUiZoomIn: 'Powiększ interfejs',
    menuUiZoomOut: 'Pomniejsz interfejs',
    menuUiZoomReset: 'Resetuj skalę interfejsu do 100%',
    menuWindow: 'Okno',
    menuHome: 'Strona główna',
    backToHome: 'Wróć do strony głównej',
    dlgOpenTitle: 'Otwieranie pliku',
    filterSupported: 'Obsługiwane pliki',
    filterWord: 'Dokumenty programu Word',
    filterExcel: 'Skoroszyty programu Excel',
    filterPpt: 'Prezentacje programu PowerPoint',
    filterMarkdown: 'Pliki tekstowe (Markdown, TXT, JSON)',
    filterHtml: 'Dokumenty HTML',
    filterMedia: 'Pliki multimedialne',
    filterPdf: 'Dokumenty PDF',
    errBadArgs: 'Nieprawidłowe argumenty',
    errBadName: 'Nieprawidłowa nazwa pliku',
    errBadExtension: 'To rozszerzenie nie jest obsługiwane i plik przestałby się otwierać',
    errMissing: 'Nie znaleziono pliku',
    errExists: 'Plik o tej nazwie już istnieje',
    errRenameFailed: 'Nie udało się zmienić nazwy',
    errPdfSaveAsFailed: 'Nie udało się zapisać kopii PDF',
    errNewTabFailed: 'Nie udało się utworzyć nowego dokumentu',
    errDuplicateFailed: 'Nie udało się zduplikować pliku',
    errUnsupportedExt: 'pliki .{ext} nie są obsługiwane',
    copySuffix: 'kopia',
    menuHelp: 'Pomoc',
    menuUserGuide: 'Podręcznik użytkownika',
    thirdPartyNotices: 'Informacje o oprogramowaniu innych firm',
    menuExportDocx: 'Eksportuj jako Word…',
    btnCancel: 'Anuluj',
    pdfDocxFailedMsg: 'Eksport do formatu Word nie powiódł się',
    pdfConvertFailedMsg: 'Eksport do formatu Markdown / HTML nie powiódł się',
    pdfDocxBusyMsg: 'Eksport do formatu Word już trwa. Poczekaj na jego zakończenie.',
    menuExportPptx: 'Eksportuj jako PowerPoint…',
    pdfPptxFailedMsg: 'Eksport jako PowerPoint nie powiódł się',
    pdfPptxBusyMsg: 'Eksport już trwa. Poczekaj na jego zakończenie.',
    pdfPptxLocalScannedDetail:
      'Każda strona została wyeksportowana jako obraz; tekst na slajdach nie jest edytowalny.',
    menuExportXlsx: 'Eksportuj jako Excel…',
    pdfXlsxFailedMsg: 'Eksport jako Excel nie powiódł się',
    pdfXlsxBusyMsg: 'Eksport już trwa. Poczekaj na jego zakończenie.',
    pdfXlsxLocalScannedDetail:
      'Zeskanowanych stron nie można przekształcić w komórki; arkusz każdej strony zawiera wiersz z informacją.',
    pdfXlsxLocalSkippedMsg: 'Niektóre strony nie zostały przekształcone w komórki',
    pdfXlsxLocalSkippedDetail:
      'Stron {pages} nie udało się przekształcić w komórki; ich arkusze zawierają wiersz z informacją.',
    pdfDocxLocalScannedMsg: 'Wykryto zeskanowany dokument',
    pdfMdLocalMissingMsg: 'W pliku Markdown brakuje części treści',
    pdfMdLocalScannedDetail:
      'Nie rozpoznano edytowalnego tekstu, więc plik Markdown nie zawiera użytecznej treści.',
    pdfMdLocalDroppedDetail:
      'Stron {pages} nie udało się wiarygodnie odtworzyć; Markdown nie może zawierać obrazów, więc ich treści brakuje.',
    pdfDocxLocalScannedDetail:
      'Strony zostały wyeksportowane jako obrazy, aby zachować ich wygląd. Nie udało się rozpoznać edytowalnego tekstu.',
    pdfDocxLocalDegradedMsg: 'Niektóre strony wyeksportowano jako obrazy',
    pdfDocxLocalDegradedDetail:
      'Stron {pages} nie udało się wiarygodnie odtworzyć; wyeksportowano je jako obrazy całych stron.',
    pdfDocxLocalOcrMsg: 'Zeskanowane strony przekonwertowano na edytowalny tekst',
    pdfDocxLocalOcrDetail:
      'Strony {pages} były skanami; tekst odzyskano lokalnym OCR. Sprawdź wynik.',
    pdfDocxLocalEncryptedDetail:
      'Ten PDF jest zaszyfrowany i nie można go otworzyć bez prawidłowego hasła.',
    pdfDocxLocalUnsupportedEncDetail:
      'Ten PDF używa szyfrowania opartego na certyfikatach lub innego nieobsługiwanego szyfrowania i nie można go przekonwertować.',
    pdfPwdTitle: 'Wprowadź hasło',
    pdfPwdPrompt: 'Ten PDF jest zaszyfrowany. Wprowadź hasło, aby go otworzyć:',
    pdfPwdRetryPrompt: 'Nieprawidłowe hasło. Spróbuj ponownie.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Weryfikowanie hasła…',
    pdfPwdLabel: 'Hasło',
    pdfPwdPlaceholder: 'Wprowadź hasło otwarcia',
    pdfPwdShow: 'Pokaż hasło',
    pdfPwdHide: 'Ukryj hasło',
    pdfDocxLocalCorruptDetail:
      'Plik jest uszkodzony lub nie jest prawidłowym plikiem PDF i nie można go przekonwertować.',
    dlgPickSaveDir: 'Wybierz domyślną lokalizację zapisu',
    errSaveDirUnusable:
      'Wybrany folder nie pozwala na zapis i nie może być domyślną lokalizacją zapisu',
    browserConfirmClickMsg: 'Asystent AI chce kliknąć element na stronie „{page}”',
    browserConfirmFillMsg: 'Asystent AI chce wypełnić pole na stronie „{page}”',
    browserConfirmPage: 'Strona: {url}',
    browserConfirmSelector: 'Element: {selector}',
    browserConfirmValue: 'Tekst do wpisania: {value}',
    browserConfirmAllow: 'Zezwól',
    browserConfirmDeny: 'Odmów',
  },
  cs: {
    menuTabSave: 'Uložit',
    menuTabSaveAs: 'Uložit jako…',
    menuTabPrint: 'Tisk…',
    menuTabRename: 'Přejmenovat',
    menuTabDuplicate: 'Duplikovat (zkopírovat uložený soubor)',
    menuTabSplitBeside: 'Rozdělit vedle sebe',
    menuTabCloseSplit: 'Ukončit rozdělené zobrazení',
    menuTabCompare: 'Porovnat rozdíly v textu',
    menuTabCopyPath: 'Kopírovat cestu',
    menuTabCopyName: 'Kopírovat název souboru',
    menuTabReveal: 'Zobrazit ve složce',
    menuTabOpenInTerminal: 'Otevřít v terminálu',
    menuTabOpenDefault: 'Otevřít ve výchozí aplikaci',
    menuTabMoveLeft: 'Přesunout vlevo',
    menuTabMoveRight: 'Přesunout vpravo',
    menuTabCloseOthers: 'Zavřít ostatní karty',
    menuTabCloseRight: 'Zavřít karty vpravo',
    menuTabCloseAll: 'Zavřít všechny karty',
    menuTabReopen: 'Znovu otevřít zavřenou kartu',
    menuTabPin: 'Připnout kartu (neuspávat)',
    menuTabUnpin: 'Odepnout kartu',
    dlgAddFolderRoot: 'Přidat složku na domovskou stránku',
    dlgAddKbFiles: 'Přidat soubory do znalostní báze',
    watchdogTitle: 'Dokument spotřebovává příliš mnoho prostředků',
    watchdogBody:
      '„{title}“ už několik minut využívá hodně paměti nebo procesoru ({memory} MB, {cpu} % CPU). Můžete dál čekat, nebo dokument zavřít (u neuložených změn se nejdřív zeptáme na uložení). Diagnostika byla zaznamenána.',
    watchdogWait: 'Dál čekat',
    watchdogClose: 'Zavřít dokument',
    watchdogIgnore: 'Znovu nepřipomínat',
    watchdogSharedTitle: 'Sdílený proces dokumentů spotřebovává příliš mnoho prostředků',
    watchdogSharedBody:
      'Tento proces sdílí {count} dokumentů (celkem {memory} MB, CPU {cpu}%). Můžete počkat nebo jeden z dokumentů zavřít. Diagnostika byla zaznamenána.',
    watchdogCloseNamed: 'Zavřít „{title}“',
    rendererGoneTitle: 'Dokument se neočekávaně zavřel',
    rendererGoneBody:
      'Renderer pro „{title}“ skončil ({reason}). Soubor můžete znovu otevřít nebo zavřít kartu. Diagnostika byla zaznamenána.',
    rendererGoneReopen: 'Znovu otevřít',
    errFolderRootUnusable: 'Vybranou složku nelze načíst',
    menuFile: 'Soubor',
    menuSectionNew: 'Nový',
    menuOpenInNewWindow: 'Otevřít v novém okně',
    menuTabPinToDesktop: 'Připnout na plochu',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Sešit bez názvu',
    untitledDoc: 'Dokument bez názvu',
    untitledDeck: 'Prezentace bez názvu',
    untitledMarkdown: 'Markdown bez názvu',
    untitledHtml: 'HTML bez názvu',
    untitledWhiteboard: "Tabule bez názvu",
    untitledMedia: 'Multimédia',
    untitledPdf: 'PDF bez názvu',
    untitledBrowser: 'Prohlížeč',
    untitledCompare: 'Porovnání dokumentů',
    untitledTerminal: 'Terminál',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Exportovat jako PDF…',
    menuExportImages: 'Exportovat jako obrázky…',
    menuExportHtml: 'Exportovat jako samostatné HTML…',
    menuOpenInDocs: 'Převést a otevřít v Docs',
    menuPrint: 'Tisk…',
    menuFind: 'Najít',
    menuOpen: 'Otevřít…',
    menuSave: 'Uložit',
    menuSaveAs: 'Uložit jako…',
    menuClose: 'Zavřít',
    menuEdit: 'Úpravy',
    menuView: 'Zobrazení',
    menuUiZoomIn: 'Zvětšit rozhraní',
    menuUiZoomOut: 'Zmenšit rozhraní',
    menuUiZoomReset: 'Obnovit měřítko rozhraní na 100%',
    menuWindow: 'Okno',
    menuHome: 'Domů',
    backToHome: 'Zpět na domovskou stránku',
    dlgOpenTitle: 'Otevřít soubor',
    filterSupported: 'Podporované soubory',
    filterWord: 'Dokumenty Word',
    filterExcel: 'Sešity Excel',
    filterPpt: 'Prezentace PowerPoint',
    filterMarkdown: 'Textové soubory (Markdown, TXT, JSON)',
    filterHtml: 'Dokumenty HTML',
    filterMedia: 'Mediální soubory',
    filterPdf: 'Dokumenty PDF',
    errBadArgs: 'Neplatné argumenty',
    errBadName: 'Neplatný název souboru',
    errBadExtension: 'Toto rozšíření není podporováno a soubor by se neotevíral',
    errMissing: 'Soubor nebyl nalezen',
    errExists: 'Soubor s tímto názvem už existuje',
    errRenameFailed: 'Přejmenování se nezdařilo',
    errPdfSaveAsFailed: 'Kopii PDF se nepodařilo uložit',
    errNewTabFailed: 'Nový dokument se nepodařilo vytvořit',
    errDuplicateFailed: 'Soubor se nepodařilo duplikovat',
    errUnsupportedExt: 'Soubory .{ext} nejsou podporovány',
    copySuffix: 'kopie',
    menuHelp: 'Nápověda',
    menuUserGuide: 'Uživatelská příručka',
    thirdPartyNotices: 'Informace o softwaru třetích stran',
    menuExportDocx: 'Exportovat jako Word…',
    btnCancel: 'Zrušit',
    pdfDocxFailedMsg: 'Export do Wordu se nezdařil',
    pdfConvertFailedMsg: 'Export do Markdown / HTMLu se nezdařil',
    pdfDocxBusyMsg: 'Export do Wordu už probíhá. Počkejte, až se dokončí.',
    menuExportPptx: 'Exportovat jako PowerPoint…',
    pdfPptxFailedMsg: 'Export do PowerPointu se nezdařil',
    pdfPptxBusyMsg: 'Export už probíhá. Počkejte, až se dokončí.',
    pdfPptxLocalScannedDetail:
      'Každá stránka byla exportována jako celostránkový obrázek; text na snímcích nelze upravovat.',
    menuExportXlsx: 'Exportovat jako Excel…',
    pdfXlsxFailedMsg: 'Export do Excelu se nezdařil',
    pdfXlsxBusyMsg: 'Export už probíhá. Počkejte, až se dokončí.',
    pdfXlsxLocalScannedDetail:
      'Naskenované stránky nelze převést na buňky; list každé stránky místo toho obsahuje řádek s upozorněním.',
    pdfXlsxLocalSkippedMsg: 'Některé stránky nebyly převedeny na buňky',
    pdfXlsxLocalSkippedDetail:
      'Stránky {pages} nebylo možné převést na buňky; jejich listy místo toho obsahují řádek s upozorněním.',
    pdfDocxLocalScannedMsg: 'Zjištěn naskenovaný dokument',
    pdfMdLocalMissingMsg: 'V Markdownu chybí část obsahu',
    pdfMdLocalScannedDetail:
      'Nepodařilo se rozpoznat upravitelný text, soubor Markdown proto neobsahuje použitelný obsah.',
    pdfMdLocalDroppedDetail:
      'Stránky {pages} se nepodařilo spolehlivě rekonstruovat; Markdown nemůže obsahovat obrázky, takže jejich obsah chybí.',
    pdfDocxLocalScannedDetail:
      'Stránky byly exportovány jako obrázky, aby se zachoval jejich vzhled; nepodařilo se rozpoznat žádný upravitelný text.',
    pdfDocxLocalDegradedMsg: 'Některé stránky byly exportovány jako obrázky',
    pdfDocxLocalDegradedDetail:
      'Stránky {pages} nebylo možné spolehlivě rekonstruovat a byly exportovány jako celostránkové obrázky.',
    pdfDocxLocalOcrMsg: 'Naskenované stránky převedeny na upravitelný text',
    pdfDocxLocalOcrDetail:
      'Stránky {pages} byly skeny; jejich text byl obnoven pomocí OCR v zařízení. Výsledek si prosím zkontrolujte.',
    pdfDocxLocalEncryptedDetail: 'Toto PDF je šifrované a bez správného hesla ho nelze otevřít.',
    pdfDocxLocalUnsupportedEncDetail:
      'Toto PDF používá šifrování založené na certifikátu nebo jiné nepodporované šifrování a nelze ho převést.',
    pdfPwdTitle: 'Zadejte heslo',
    pdfPwdPrompt: 'Toto PDF je šifrované. Pro otevření zadejte heslo:',
    pdfPwdRetryPrompt: 'Nesprávné heslo. Zkuste to znovu.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Ověřování hesla…',
    pdfPwdLabel: 'Heslo',
    pdfPwdPlaceholder: 'Zadejte heslo pro otevření',
    pdfPwdShow: 'Zobrazit heslo',
    pdfPwdHide: 'Skrýt heslo',
    pdfDocxLocalCorruptDetail: 'Soubor je poškozený nebo není platným PDF a nelze ho převést.',
    dlgPickSaveDir: 'Zvolte výchozí umístění pro ukládání',
    errSaveDirUnusable:
      'Do vybrané složky nelze zapisovat a nelze ji použít jako výchozí umístění pro ukládání',
    browserConfirmClickMsg: 'Asistent AI chce kliknout na prvek na stránce „{page}“',
    browserConfirmFillMsg: 'Asistent AI chce vyplnit pole na stránce „{page}“',
    browserConfirmPage: 'Stránka: {url}',
    browserConfirmSelector: 'Prvek: {selector}',
    browserConfirmValue: 'Text k zadání: {value}',
    browserConfirmAllow: 'Povolit',
    browserConfirmDeny: 'Zamítnout',
  },
  nl: {
    menuTabSave: 'Opslaan',
    menuTabSaveAs: 'Opslaan als…',
    menuTabPrint: 'Afdrukken…',
    menuTabRename: 'Naam wijzigen',
    menuTabDuplicate: 'Dupliceren (opgeslagen bestand kopiëren)',
    menuTabSplitBeside: 'Naast elkaar splitsen',
    menuTabCloseSplit: 'Gesplitste weergave sluiten',
    menuTabCompare: 'Tekstverschillen vergelijken',
    menuTabCopyPath: 'Pad kopiëren',
    menuTabCopyName: 'Bestandsnaam kopiëren',
    menuTabReveal: 'Weergeven in map',
    menuTabOpenInTerminal: 'Openen in terminal',
    menuTabOpenDefault: 'Openen met standaardapp',
    menuTabMoveLeft: 'Naar links verplaatsen',
    menuTabMoveRight: 'Naar rechts verplaatsen',
    menuTabCloseOthers: 'Andere tabbladen sluiten',
    menuTabCloseRight: 'Tabbladen rechts sluiten',
    menuTabCloseAll: 'Alle tabbladen sluiten',
    menuTabReopen: 'Gesloten tabblad opnieuw openen',
    menuTabPin: 'Tabblad vastmaken (geladen houden)',
    menuTabUnpin: 'Tabblad losmaken',
    dlgAddFolderRoot: 'Map toevoegen aan startpagina',
    dlgAddKbFiles: 'Bestanden toevoegen aan de kennisbank',
    watchdogTitle: 'Document gebruikt te veel systeembronnen',
    watchdogBody:
      '"{title}" gebruikt al enkele minuten veel geheugen of CPU ({memory} MB, {cpu}% CPU). U kunt blijven wachten of het document sluiten (bij niet-opgeslagen wijzigingen wordt eerst gevraagd of u wilt opslaan). Diagnostische gegevens zijn vastgelegd.',
    watchdogWait: 'Blijven wachten',
    watchdogClose: 'Document sluiten',
    watchdogIgnore: 'Niet opnieuw herinneren',
    watchdogSharedTitle: 'Gedeeld documentproces gebruikt te veel systeembronnen',
    watchdogSharedBody:
      '{count} documenten delen dit proces (totaal {memory} MB, {cpu}% CPU). U kunt wachten of een van de documenten sluiten. Diagnostische gegevens zijn vastgelegd.',
    watchdogCloseNamed: '"{title}" sluiten',
    rendererGoneTitle: 'Document onverwacht gesloten',
    rendererGoneBody:
      'De renderer voor "{title}" is gestopt ({reason}). U kunt het bestand opnieuw openen of het tabblad sluiten. Diagnostische gegevens zijn vastgelegd.',
    rendererGoneReopen: 'Opnieuw openen',
    errFolderRootUnusable: 'De geselecteerde map kan niet worden gelezen',
    menuFile: 'Bestand',
    menuSectionNew: 'Nieuw',
    menuOpenInNewWindow: 'Openen in nieuw venster',
    menuTabPinToDesktop: 'Vastmaken aan bureaublad',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Naamloze spreadsheet',
    untitledDoc: 'Naamloos document',
    untitledDeck: 'Naamloze presentatie',
    untitledMarkdown: 'Naamloos Markdown',
    untitledHtml: 'Naamloos HTML',
    untitledWhiteboard: "Naamloos whiteboard",
    untitledMedia: 'Media',
    untitledPdf: 'Naamloze PDF',
    untitledBrowser: 'Browser',
    untitledCompare: 'Documentvergelijking',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Exporteren als PDF…',
    menuExportImages: 'Exporteren als afbeeldingen…',
    menuExportHtml: 'Exporteren als één HTML-bestand…',
    menuOpenInDocs: 'Converteren en openen in Docs',
    menuPrint: 'Afdrukken…',
    menuFind: 'Zoeken',
    menuOpen: 'Openen…',
    menuSave: 'Opslaan',
    menuSaveAs: 'Opslaan als…',
    menuClose: 'Sluiten',
    menuEdit: 'Bewerken',
    menuView: 'Beeld',
    menuUiZoomIn: 'Interface vergroten',
    menuUiZoomOut: 'Interface verkleinen',
    menuUiZoomReset: 'Interfaceschaal herstellen naar 100%',
    menuWindow: 'Venster',
    menuHome: 'Start',
    backToHome: 'Terug naar start',
    dlgOpenTitle: 'Bestand openen',
    filterSupported: 'Ondersteunde bestanden',
    filterWord: 'Word-documenten',
    filterExcel: 'Excel-werkmappen',
    filterPpt: 'PowerPoint-presentaties',
    filterMarkdown: 'Tekstbestanden (Markdown, TXT, JSON)',
    filterHtml: 'HTML-documenten',
    filterMedia: 'Mediabestanden',
    filterPdf: 'PDF-documenten',
    errBadArgs: 'Ongeldige argumenten',
    errBadName: 'Ongeldige bestandsnaam',
    errBadExtension: 'Die extensie wordt niet ondersteund en het bestand zou niet meer openen',
    errMissing: 'Bestand niet gevonden',
    errExists: 'Er bestaat al een bestand met die naam',
    errRenameFailed: 'Naam wijzigen mislukt',
    errPdfSaveAsFailed: 'PDF-kopie kon niet worden opgeslagen',
    errNewTabFailed: 'Kan het nieuwe document niet maken',
    errDuplicateFailed: 'Kan het bestand niet dupliceren',
    errUnsupportedExt: '.{ext}-bestanden worden niet ondersteund',
    copySuffix: 'kopie',
    menuHelp: 'Help',
    menuUserGuide: 'Gebruikershandleiding',
    thirdPartyNotices: 'Kennisgevingen over software van derden',
    menuExportDocx: 'Exporteren als Word…',
    btnCancel: 'Annuleren',
    pdfDocxFailedMsg: 'Exporteren als Word mislukt',
    pdfConvertFailedMsg: 'Exporteren als Markdown / HTML mislukt',
    pdfDocxBusyMsg: 'Er is al een Word-export bezig. Wacht tot deze is voltooid.',
    menuExportPptx: 'Exporteren als PowerPoint…',
    pdfPptxFailedMsg: 'Exporteren als PowerPoint mislukt',
    pdfPptxBusyMsg: 'Er is al een export bezig. Wacht tot deze is voltooid.',
    pdfPptxLocalScannedDetail:
      'Elke pagina is als afbeelding geëxporteerd; de tekst op de dia’s is niet bewerkbaar.',
    menuExportXlsx: 'Exporteren als Excel…',
    pdfXlsxFailedMsg: 'Exporteren als Excel mislukt',
    pdfXlsxBusyMsg: 'Er is al een export bezig. Wacht tot deze is voltooid.',
    pdfXlsxLocalScannedDetail:
      "Gescande pagina's kunnen niet naar cellen worden omgezet; het werkblad van elke pagina bevat een meldingsrij.",
    pdfXlsxLocalSkippedMsg: "Sommige pagina's zijn niet naar cellen omgezet",
    pdfXlsxLocalSkippedDetail:
      "Pagina's {pages} konden niet naar cellen worden omgezet; hun werkbladen bevatten een meldingsrij.",
    pdfDocxLocalScannedMsg: 'Gescand document gedetecteerd',
    pdfMdLocalMissingMsg: 'Een deel van de inhoud ontbreekt in de Markdown',
    pdfMdLocalScannedDetail:
      'Er is geen bewerkbare tekst herkend, dus het Markdown-bestand bevat geen bruikbare inhoud.',
    pdfMdLocalDroppedDetail:
      "Pagina('s) {pages} konden niet betrouwbaar worden gereconstrueerd; Markdown kan geen afbeeldingen bevatten, dus hun inhoud ontbreekt.",
    pdfDocxLocalScannedDetail:
      "De pagina's zijn als afbeeldingen geëxporteerd om hun uiterlijk te behouden. Er kon geen bewerkbare tekst worden herkend.",
    pdfDocxLocalDegradedMsg: "Sommige pagina's zijn als afbeeldingen geëxporteerd",
    pdfDocxLocalDegradedDetail:
      "Pagina's {pages} konden niet betrouwbaar worden gereconstrueerd en zijn als paginagrote afbeeldingen geëxporteerd.",
    pdfDocxLocalOcrMsg: 'Gescande pagina’s omgezet naar bewerkbare tekst',
    pdfDocxLocalOcrDetail:
      'Pagina(’s) {pages} waren scans; de tekst is hersteld met lokale OCR. Controleer het resultaat.',
    pdfDocxLocalEncryptedDetail:
      'Deze PDF is versleuteld en kon niet worden geopend zonder het juiste wachtwoord.',
    pdfDocxLocalUnsupportedEncDetail:
      'Deze PDF gebruikt certificaatgebaseerde of anderszins niet-ondersteunde versleuteling en kan niet worden geconverteerd.',
    pdfPwdTitle: 'Wachtwoord invoeren',
    pdfPwdPrompt: 'Deze PDF is versleuteld. Voer het wachtwoord in om te openen:',
    pdfPwdRetryPrompt: 'Onjuist wachtwoord. Probeer het opnieuw.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Wachtwoord controleren…',
    pdfPwdLabel: 'Wachtwoord',
    pdfPwdPlaceholder: 'Voer het openingswachtwoord in',
    pdfPwdShow: 'Wachtwoord tonen',
    pdfPwdHide: 'Wachtwoord verbergen',
    pdfDocxLocalCorruptDetail:
      'Het bestand is beschadigd of geen geldige PDF en kan niet worden geconverteerd.',
    dlgPickSaveDir: 'Standaard opslaglocatie kiezen',
    errSaveDirUnusable:
      'De geselecteerde map is niet beschrijfbaar en kan niet als standaard opslaglocatie worden gebruikt',
    browserConfirmClickMsg: 'De AI-assistent wil op een element op de pagina ‘{page}’ klikken',
    browserConfirmFillMsg: 'De AI-assistent wil een veld op de pagina ‘{page}’ invullen',
    browserConfirmPage: 'Pagina: {url}',
    browserConfirmSelector: 'Element: {selector}',
    browserConfirmValue: 'In te voeren tekst: {value}',
    browserConfirmAllow: 'Toestaan',
    browserConfirmDeny: 'Weigeren',
  },
  ms: {
    menuTabSave: 'Simpan',
    menuTabSaveAs: 'Simpan sebagai…',
    menuTabPrint: 'Cetak…',
    menuTabRename: 'Namakan semula',
    menuTabDuplicate: 'Duplikasi (salin fail yang disimpan)',
    menuTabSplitBeside: 'Pisahkan bersebelahan',
    menuTabCloseSplit: 'Keluar paparan belah',
    menuTabCompare: 'Bandingkan perbezaan teks',
    menuTabCopyPath: 'Salin laluan',
    menuTabCopyName: 'Salin nama fail',
    menuTabReveal: 'Tunjukkan dalam folder',
    menuTabOpenInTerminal: 'Buka dalam Terminal',
    menuTabOpenDefault: 'Buka dengan aplikasi lalai',
    menuTabMoveLeft: 'Alih ke kiri',
    menuTabMoveRight: 'Alih ke kanan',
    menuTabCloseOthers: 'Tutup tab lain',
    menuTabCloseRight: 'Tutup tab di sebelah kanan',
    menuTabCloseAll: 'Tutup semua tab',
    menuTabReopen: 'Buka semula tab yang ditutup',
    menuTabPin: 'Semat tab (kekal dimuat)',
    menuTabUnpin: 'Nyahsemat tab',
    dlgAddFolderRoot: 'Tambah Folder ke Laman Utama',
    dlgAddKbFiles: 'Tambah fail ke Pangkalan Pengetahuan',
    watchdogTitle: 'Dokumen menggunakan terlalu banyak sumber',
    watchdogBody:
      '"{title}" telah menggunakan banyak memori atau CPU selama beberapa minit ({memory} MB, CPU {cpu}%). Anda boleh terus menunggu atau menutup dokumen ini (perubahan yang belum disimpan akan ditanya dahulu). Diagnostik telah direkodkan.',
    watchdogWait: 'Terus Menunggu',
    watchdogClose: 'Tutup Dokumen',
    watchdogIgnore: 'Jangan ingatkan lagi',
    watchdogSharedTitle: 'Proses dokumen kongsi menggunakan terlalu banyak sumber',
    watchdogSharedBody:
      '{count} dokumen berkongsi proses ini (jumlah {memory} MB, CPU {cpu}%). Anda boleh tunggu atau tutup salah satu dokumen. Diagnostik telah direkodkan.',
    watchdogCloseNamed: 'Tutup "{title}"',
    rendererGoneTitle: 'Dokumen ditutup secara tidak terduga',
    rendererGoneBody:
      'Renderer untuk "{title}" telah berhenti ({reason}). Anda boleh buka semula fail atau tutup tab. Diagnostik telah direkodkan.',
    rendererGoneReopen: 'Buka semula',
    errFolderRootUnusable: 'Folder yang dipilih tidak dapat dibaca',
    menuFile: 'Fail',
    menuSectionNew: 'Baharu',
    menuOpenInNewWindow: 'Buka dalam Tetingkap Baharu',
    menuTabPinToDesktop: 'Pin ke desktop',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'Hamparan tanpa tajuk',
    untitledDoc: 'Dokumen tanpa tajuk',
    untitledDeck: 'Persembahan tanpa tajuk',
    untitledMarkdown: 'Markdown tanpa tajuk',
    untitledHtml: 'HTML tanpa tajuk',
    untitledWhiteboard: "Papan putih tanpa tajuk",
    untitledMedia: 'Media',
    untitledPdf: 'PDF tanpa tajuk',
    untitledBrowser: 'Pelayar',
    untitledCompare: 'Perbandingan Dokumen',
    untitledTerminal: 'Terminal',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'Eksport sebagai PDF…',
    menuExportImages: 'Eksport sebagai imej…',
    menuExportHtml: 'Eksport sebagai HTML fail tunggal…',
    menuOpenInDocs: 'Tukar dan buka dalam Docs',
    menuPrint: 'Cetak…',
    menuFind: 'Cari',
    menuOpen: 'Buka…',
    menuSave: 'Simpan',
    menuSaveAs: 'Simpan Sebagai…',
    menuClose: 'Tutup',
    menuEdit: 'Edit',
    menuView: 'Lihat',
    menuUiZoomIn: 'Besarkan Antara Muka',
    menuUiZoomOut: 'Kecilkan Antara Muka',
    menuUiZoomReset: 'Set semula Skala Antara Muka kepada 100%',
    menuWindow: 'Tetingkap',
    menuHome: 'Laman Utama',
    backToHome: 'Kembali ke Laman Utama',
    dlgOpenTitle: 'Buka Fail',
    filterSupported: 'Fail yang Disokong',
    filterWord: 'Dokumen Word',
    filterExcel: 'Buku Kerja Excel',
    filterPpt: 'Persembahan PowerPoint',
    filterMarkdown: 'Fail teks (Markdown, TXT, JSON)',
    filterHtml: 'Dokumen HTML',
    filterMedia: 'Fail Media',
    filterPdf: 'Dokumen PDF',
    errBadArgs: 'Argumen tidak sah',
    errBadName: 'Nama fail tidak sah',
    errBadExtension: 'Sambungan itu tidak disokong dan fail tidak akan dibuka',
    errMissing: 'Fail tidak ditemui',
    errExists: 'Fail dengan nama yang sama sudah wujud',
    errRenameFailed: 'Gagal menamakan semula',
    errPdfSaveAsFailed: 'Gagal menyimpan salinan PDF',
    errNewTabFailed: 'Gagal mencipta dokumen baharu',
    errDuplicateFailed: 'Tidak dapat menduplikasi fail',
    errUnsupportedExt: 'fail .{ext} tidak disokong',
    copySuffix: 'salinan',
    menuHelp: 'Bantuan',
    menuUserGuide: 'Panduan Pengguna',
    thirdPartyNotices: 'Notis Perisian Pihak Ketiga',
    menuExportDocx: 'Eksport sebagai Word…',
    btnCancel: 'Batal',
    pdfDocxFailedMsg: 'Gagal mengeksport sebagai Word',
    pdfConvertFailedMsg: 'Gagal mengeksport sebagai Markdown / HTML',
    pdfDocxBusyMsg: 'Eksport ke Word sedang dijalankan. Sila tunggu sehingga selesai.',
    menuExportPptx: 'Eksport sebagai PowerPoint…',
    pdfPptxFailedMsg: 'Eksport sebagai PowerPoint gagal',
    pdfPptxBusyMsg: 'Eksport sedang berjalan. Sila tunggu sehingga selesai.',
    pdfPptxLocalScannedDetail:
      'Setiap halaman dieksport sebagai imej; teks pada slaid tidak boleh diedit.',
    menuExportXlsx: 'Eksport sebagai Excel…',
    pdfXlsxFailedMsg: 'Eksport sebagai Excel gagal',
    pdfXlsxBusyMsg: 'Eksport sedang berjalan. Sila tunggu sehingga selesai.',
    pdfXlsxLocalScannedDetail:
      'Halaman imbasan tidak boleh ditukar kepada sel; helaian setiap halaman mengandungi baris makluman.',
    pdfXlsxLocalSkippedMsg: 'Sesetengah halaman tidak ditukar kepada sel',
    pdfXlsxLocalSkippedDetail:
      'Halaman {pages} tidak dapat ditukar kepada sel; helaiannya mengandungi baris makluman.',
    pdfDocxLocalScannedMsg: 'Dokumen imbasan dikesan',
    pdfMdLocalMissingMsg: 'Sebahagian kandungan tiada dalam Markdown',
    pdfMdLocalScannedDetail:
      'Tiada teks boleh edit yang dapat dikenal pasti, jadi fail Markdown tidak mempunyai kandungan yang boleh digunakan.',
    pdfMdLocalDroppedDetail:
      'Halaman {pages} tidak dapat dibina semula dengan boleh dipercayai; Markdown tidak boleh memuatkan imej, jadi kandungannya tiada.',
    pdfDocxLocalScannedDetail:
      'Halaman dieksport sebagai imej untuk mengekalkan rupanya. Tiada teks boleh edit yang dapat dikenali.',
    pdfDocxLocalDegradedMsg: 'Sesetengah halaman dieksport sebagai imej',
    pdfDocxLocalDegradedDetail:
      'Halaman {pages} tidak dapat dibina semula dengan pasti dan telah dieksport sebagai imej halaman penuh.',
    pdfDocxLocalOcrMsg: 'Halaman imbasan ditukar kepada teks boleh edit',
    pdfDocxLocalOcrDetail:
      'Halaman {pages} ialah imbasan; teksnya dipulihkan dengan OCR setempat. Sila semak hasilnya.',
    pdfDocxLocalEncryptedDetail:
      'PDF ini disulitkan dan tidak dapat dibuka tanpa kata laluan yang betul.',
    pdfDocxLocalUnsupportedEncDetail:
      'PDF ini menggunakan penyulitan berasaskan sijil atau penyulitan yang tidak disokong dan tidak boleh ditukar.',
    pdfPwdTitle: 'Masukkan Kata Laluan',
    pdfPwdPrompt: 'PDF ini disulitkan. Masukkan kata laluan untuk membukanya:',
    pdfPwdRetryPrompt: 'Kata laluan salah. Sila cuba lagi.',
    pdfPwdOk: 'OK',
    pdfPwdVerifying: 'Mengesahkan kata laluan…',
    pdfPwdLabel: 'Kata laluan',
    pdfPwdPlaceholder: 'Masukkan kata laluan buka',
    pdfPwdShow: 'Tunjukkan kata laluan',
    pdfPwdHide: 'Sembunyikan kata laluan',
    pdfDocxLocalCorruptDetail: 'Fail rosak atau bukan PDF yang sah dan tidak dapat ditukar.',
    dlgPickSaveDir: 'Pilih Lokasi Simpanan Lalai',
    errSaveDirUnusable:
      'Folder yang dipilih tidak boleh ditulis dan tidak dapat digunakan sebagai lokasi simpanan lalai',
    browserConfirmClickMsg: 'Pembantu AI mahu mengklik elemen pada halaman “{page}”',
    browserConfirmFillMsg: 'Pembantu AI mahu mengisi medan pada halaman “{page}”',
    browserConfirmPage: 'Halaman: {url}',
    browserConfirmSelector: 'Elemen: {selector}',
    browserConfirmValue: 'Teks yang akan ditaip: {value}',
    browserConfirmAllow: 'Benarkan',
    browserConfirmDeny: 'Tolak',
  },
  he: {
    menuTabSave: 'שמירה',
    menuTabSaveAs: 'שמירה בשם…',
    menuTabPrint: 'הדפסה…',
    menuTabRename: 'שינוי שם',
    menuTabDuplicate: 'שכפול (העתקת הקובץ השמור)',
    menuTabSplitBeside: 'פיצול זה לצד זה',
    menuTabCloseSplit: 'יציאה מתצוגה מפוצלת',
    menuTabCompare: 'השוואת הבדלי טקסט',
    menuTabCopyPath: 'העתקת נתיב',
    menuTabCopyName: 'העתקת שם קובץ',
    menuTabReveal: 'הצגה בתיקייה',
    menuTabOpenInTerminal: 'פתיחה במסוף',
    menuTabOpenDefault: 'פתיחה ביישום ברירת המחדל',
    menuTabMoveLeft: 'העברה שמאלה',
    menuTabMoveRight: 'העברה ימינה',
    menuTabCloseOthers: 'סגירת הכרטיסיות האחרות',
    menuTabCloseRight: 'סגירת הכרטיסיות מימין',
    menuTabCloseAll: 'סגירת כל הכרטיסיות',
    menuTabReopen: 'פתיחה מחדש של הכרטיסייה שנסגרה',
    menuTabPin: 'הצמד כרטיסייה (השאר טעונה)',
    menuTabUnpin: 'בטל הצמדת כרטיסייה',
    dlgAddFolderRoot: 'הוספת תיקייה לדף הבית',
    dlgAddKbFiles: 'הוספת קבצים לבסיס הידע',
    watchdogTitle: 'המסמך צורך יותר מדי משאבים',
    watchdogBody:
      '"{title}" משתמש בהרבה זיכרון או מעבד כבר כמה דקות (זיכרון {memory} MB, מעבד {cpu}%). אפשר להמשיך לחכות או לסגור את המסמך (אם יש שינויים שלא נשמרו, תתבקשו לשמור קודם). נתוני האבחון נרשמו.',
    watchdogWait: 'להמשיך לחכות',
    watchdogClose: 'סגירת המסמך',
    watchdogIgnore: 'לא להזכיר שוב',
    watchdogSharedTitle: 'התהליך המשותף צורך יותר מדי משאבים',
    watchdogSharedBody:
      '{count} מסמכים חולקים תהליך זה (סה״כ {memory} MB, ‏{cpu}% CPU). אפשר להמשיך להמתין או לסגור אחד מהמסמכים. האבחון נרשם.',
    watchdogCloseNamed: 'סגירת "{title}"',
    rendererGoneTitle: 'המסמך נסגר באופן בלתי צפוי',
    rendererGoneBody:
      'המנוע של "{title}" נסגר ({reason}). אפשר לפתוח את הקובץ מחדש או לסגור את הלשונית. האבחון נרשם.',
    rendererGoneReopen: 'פתיחה מחדש',
    errFolderRootUnusable: 'לא ניתן לקרוא את התיקייה שנבחרה',
    menuFile: 'קובץ',
    menuSectionNew: 'חדש',
    menuOpenInNewWindow: 'פתח בחלון חדש',
    menuTabPinToDesktop: 'נעץ לשולחן העבודה',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'גיליון אלקטרוני ללא שם',
    untitledDoc: 'מסמך ללא שם',
    untitledDeck: 'מצגת ללא שם',
    untitledMarkdown: 'Markdown ללא שם',
    untitledHtml: 'HTML ללא שם',
    untitledWhiteboard: "לוח לבן ללא שם",
    untitledMedia: 'מדיה',
    untitledPdf: 'PDF ללא שם',
    untitledBrowser: 'דפדפן',
    untitledCompare: 'השוואת מסמכים',
    untitledTerminal: 'מסוף',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'ייצוא כ-PDF…',
    menuExportImages: 'ייצוא כתמונות…',
    menuExportHtml: 'ייצוא כ-HTML בקובץ יחיד…',
    menuOpenInDocs: 'המרה ופתיחה ב-Docs',
    menuPrint: 'הדפסה…',
    menuFind: 'חיפוש',
    menuOpen: 'פתיחה…',
    menuSave: 'שמירה',
    menuSaveAs: 'שמירה בשם…',
    menuClose: 'סגירה',
    menuEdit: 'עריכה',
    menuView: 'תצוגה',
    menuUiZoomIn: 'הגדלת ממשק',
    menuUiZoomOut: 'הקטנת ממשק',
    menuUiZoomReset: 'איפוס מקנה המידה של הממשק ל־100%',
    menuWindow: 'חלון',
    menuHome: 'דף הבית',
    backToHome: 'חזרה לדף הבית',
    dlgOpenTitle: 'פתיחת קובץ',
    filterSupported: 'קבצים נתמכים',
    filterWord: 'מסמכי Word',
    filterExcel: 'חוברות עבודה של Excel',
    filterPpt: 'מצגות PowerPoint',
    filterMarkdown: 'קובצי טקסט (Markdown, TXT, JSON)',
    filterHtml: 'מסמכי HTML',
    filterMedia: 'קובצי מדיה',
    filterPdf: 'מסמכי PDF',
    errBadArgs: 'ארגומנטים לא חוקיים',
    errBadName: 'שם קובץ לא חוקי',
    errBadExtension: 'הסיומת אינה נתמכת והקובץ לא ייפתח יותר',
    errMissing: 'הקובץ לא נמצא',
    errExists: 'כבר קיים קובץ באותו שם',
    errRenameFailed: 'שינוי השם נכשל',
    errPdfSaveAsFailed: 'לא ניתן לשמור את עותק ה-PDF',
    errNewTabFailed: 'יצירת המסמך החדש נכשלה',
    errDuplicateFailed: 'לא ניתן לשכפל את הקובץ',
    errUnsupportedExt: 'קובצי .{ext} אינם נתמכים',
    copySuffix: 'עותק',
    menuHelp: 'עזרה',
    menuUserGuide: 'מדריך למשתמש',
    thirdPartyNotices: 'הודעות על תוכנות צד שלישי',
    menuExportDocx: 'ייצוא כ-Word…',
    btnCancel: 'ביטול',
    pdfDocxFailedMsg: 'הייצוא כ-Word נכשל',
    pdfConvertFailedMsg: 'הייצוא כ-Markdown / HTML נכשל',
    pdfDocxBusyMsg: 'ייצוא ל-Word כבר מתבצע. נא להמתין לסיומו.',
    menuExportPptx: 'ייצוא כ-PowerPoint…',
    pdfPptxFailedMsg: 'הייצוא כ-PowerPoint נכשל',
    pdfPptxBusyMsg: 'ייצוא כבר מתבצע. יש להמתין לסיומו.',
    pdfPptxLocalScannedDetail: 'כל עמוד יוצא כתמונה; הטקסט בשקופיות אינו ניתן לעריכה.',
    menuExportXlsx: 'ייצוא כ-Excel…',
    pdfXlsxFailedMsg: 'הייצוא כ-Excel נכשל',
    pdfXlsxBusyMsg: 'ייצוא כבר מתבצע. יש להמתין לסיומו.',
    pdfXlsxLocalScannedDetail:
      'עמודים סרוקים אינם ניתנים להמרה לתאים; בגיליון של כל עמוד נוספה שורת הודעה.',
    pdfXlsxLocalSkippedMsg: 'חלק מהעמודים לא הומרו לתאים',
    pdfXlsxLocalSkippedDetail:
      'לא ניתן היה להמיר את העמודים {pages} לתאים; בגיליונות שלהם נוספה שורת הודעה.',
    pdfDocxLocalScannedMsg: 'זוהה מסמך סרוק',
    pdfMdLocalMissingMsg: 'חלק מהתוכן חסר ב-Markdown',
    pdfMdLocalScannedDetail: 'לא זוהה טקסט הניתן לעריכה, ולכן בקובץ ה-Markdown אין תוכן שימושי.',
    pdfMdLocalDroppedDetail:
      'לא ניתן היה לשחזר באופן אמין את עמוד(ים) {pages}; Markdown אינו יכול להכיל תמונות, ולכן תוכנם חסר.',
    pdfDocxLocalScannedDetail:
      'העמודים יוצאו כתמונות כדי לשמר את המראה. לא ניתן היה לזהות טקסט הניתן לעריכה.',
    pdfDocxLocalDegradedMsg: 'חלק מהעמודים יוצאו כתמונות',
    pdfDocxLocalDegradedDetail:
      'לא ניתן היה לשחזר באופן אמין את עמודים {pages}, והם יוצאו כתמונות של עמוד מלא.',
    pdfDocxLocalOcrMsg: 'עמודים סרוקים הומרו לטקסט הניתן לעריכה',
    pdfDocxLocalOcrDetail:
      'עמודים {pages} היו סריקות; הטקסט שוחזר באמצעות OCR מקומי. מומלץ להגיה את התוצאה.',
    pdfDocxLocalEncryptedDetail: 'קובץ PDF זה מוצפן ולא ניתן היה לפתוח אותו ללא הסיסמה הנכונה.',
    pdfDocxLocalUnsupportedEncDetail:
      'קובץ PDF זה משתמש בהצפנה מבוססת אישורים או בהצפנה שאינה נתמכת ולא ניתן להמירו.',
    pdfPwdTitle: 'הזנת סיסמה',
    pdfPwdPrompt: 'קובץ PDF זה מוצפן. הזינו את הסיסמה כדי לפתוח אותו:',
    pdfPwdRetryPrompt: 'סיסמה שגויה. נסו שוב.',
    pdfPwdOk: 'אישור',
    pdfPwdVerifying: 'מאמת את הסיסמה…',
    pdfPwdLabel: 'סיסמה',
    pdfPwdPlaceholder: 'הזינו את סיסמת הפתיחה',
    pdfPwdShow: 'הצג סיסמה',
    pdfPwdHide: 'הסתר סיסמה',
    pdfDocxLocalCorruptDetail: 'הקובץ פגום או שאינו PDF תקין ולא ניתן להמירו.',
    dlgPickSaveDir: 'בחירת מיקום שמירה כברירת מחדל',
    errSaveDirUnusable:
      'התיקייה שנבחרה אינה ניתנת לכתיבה ולא ניתן להשתמש בה כמיקום שמירה כברירת מחדל',
    browserConfirmClickMsg: 'העוזר החכם רוצה ללחוץ על רכיב בדף „{page}”',
    browserConfirmFillMsg: 'העוזר החכם רוצה למלא שדה בדף „{page}”',
    browserConfirmPage: 'דף: {url}',
    browserConfirmSelector: 'רכיב: {selector}',
    browserConfirmValue: 'טקסט שיוקלד: {value}',
    browserConfirmAllow: 'לאפשר',
    browserConfirmDeny: 'לדחות',
  },
  hi: {
    menuTabSave: 'सहेजें',
    menuTabSaveAs: 'इस रूप में सहेजें…',
    menuTabPrint: 'प्रिंट करें…',
    menuTabRename: 'नाम बदलें',
    menuTabDuplicate: 'प्रतिलिपि बनाएँ (सहेजी गई फ़ाइल की कॉपी)',
    menuTabSplitBeside: 'अगल-बगल विभाजित करें',
    menuTabCloseSplit: 'विभाजित दृश्य बंद करें',
    menuTabCompare: 'पाठ अंतर की तुलना करें',
    menuTabCopyPath: 'पथ कॉपी करें',
    menuTabCopyName: 'फ़ाइल का नाम कॉपी करें',
    menuTabReveal: 'फ़ोल्डर में दिखाएँ',
    menuTabOpenInTerminal: 'टर्मिनल में खोलें',
    menuTabOpenDefault: 'डिफ़ॉल्ट ऐप से खोलें',
    menuTabMoveLeft: 'बाईं ओर ले जाएँ',
    menuTabMoveRight: 'दाईं ओर ले जाएँ',
    menuTabCloseOthers: 'अन्य टैब बंद करें',
    menuTabCloseRight: 'दाईं ओर के टैब बंद करें',
    menuTabCloseAll: 'सभी टैब बंद करें',
    menuTabReopen: 'बंद किया गया टैब फिर से खोलें',
    menuTabPin: 'टैब पिन करें (लोड रखें)',
    menuTabUnpin: 'टैब अनपिन करें',
    dlgAddFolderRoot: 'होम में फ़ोल्डर जोड़ें',
    dlgAddKbFiles: 'फ़ाइलें नॉलेज बेस में जोड़ें',
    watchdogTitle: 'दस्तावेज़ बहुत अधिक संसाधन ले रहा है',
    watchdogBody:
      '"{title}" कई मिनटों से बहुत अधिक मेमोरी या CPU इस्तेमाल कर रहा है (मेमोरी {memory} MB, CPU {cpu}%)। आप इंतज़ार जारी रख सकते हैं या यह दस्तावेज़ बंद कर सकते हैं (बिना सहेजे बदलाव होने पर पहले सहेजने के लिए पूछा जाएगा)। निदान जानकारी दर्ज कर ली गई है।',
    watchdogWait: 'इंतज़ार जारी रखें',
    watchdogClose: 'दस्तावेज़ बंद करें',
    watchdogIgnore: 'दोबारा याद न दिलाएँ',
    watchdogSharedTitle: 'साझा दस्तावेज़ प्रक्रिया बहुत अधिक संसाधन ले रही है',
    watchdogSharedBody:
      '{count} दस्तावेज़ इस प्रक्रिया को साझा करते हैं (कुल {memory} MB, {cpu}% CPU)। आप प्रतीक्षा जारी रख सकते हैं या किसी एक दस्तावेज़ को बंद कर सकते हैं। निदान दर्ज हो गया है।',
    watchdogCloseNamed: '"{title}" बंद करें',
    rendererGoneTitle: 'दस्तावेज़ अप्रत्याशित रूप से बंद हो गया',
    rendererGoneBody:
      '"{title}" का रेंडरर बंद हो गया ({reason})। आप फ़ाइल दोबारा खोल सकते हैं या टैब बंद कर सकते हैं। निदान दर्ज हो गया है।',
    rendererGoneReopen: 'दोबारा खोलें',
    errFolderRootUnusable: 'चयनित फ़ोल्डर पढ़ा नहीं जा सका',
    menuFile: 'फ़ाइल',
    menuSectionNew: 'नया',
    menuOpenInNewWindow: 'नई विंडो में खोलें',
    menuTabPinToDesktop: 'डेस्कटॉप पर पिन करें',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: 'शीर्षकहीन स्प्रेडशीट',
    untitledDoc: 'बिना शीर्षक दस्तावेज़',
    untitledDeck: 'बिना शीर्षक प्रस्तुति',
    untitledMarkdown: 'अनाम Markdown',
    untitledHtml: 'अनाम HTML',
    untitledWhiteboard: "अनाम व्हाइटबोर्ड",
    untitledMedia: 'मीडिया',
    untitledPdf: 'अनाम PDF',
    untitledBrowser: 'ब्राउज़र',
    untitledCompare: 'दस्तावेज़ तुलना',
    untitledTerminal: 'टर्मिनल',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: 'PDF के रूप में निर्यात…',
    menuExportImages: 'छवियों के रूप में निर्यात…',
    menuExportHtml: 'एकल-फ़ाइल HTML के रूप में निर्यात…',
    menuOpenInDocs: 'Docs में बदलें और खोलें',
    menuPrint: 'प्रिंट करें…',
    menuFind: 'खोजें',
    menuOpen: 'खोलें…',
    menuSave: 'सहेजें',
    menuSaveAs: 'इस रूप में सहेजें…',
    menuClose: 'बंद करें',
    menuEdit: 'संपादन',
    menuView: 'दृश्य',
    menuUiZoomIn: 'इंटरफ़ेस बड़ा करें',
    menuUiZoomOut: 'इंटरफ़ेस छोटा करें',
    menuUiZoomReset: 'इंटरफ़ेस स्केल को 100% पर रीसेट करें',
    menuWindow: 'विंडो',
    menuHome: 'होम',
    backToHome: 'होम पर वापस जाएँ',
    dlgOpenTitle: 'फ़ाइल खोलें',
    filterSupported: 'समर्थित फ़ाइलें',
    filterWord: 'Word दस्तावेज़',
    filterExcel: 'Excel वर्कबुक',
    filterPpt: 'PowerPoint प्रस्तुतियाँ',
    filterMarkdown: 'पाठ फ़ाइलें (Markdown, TXT, JSON)',
    filterHtml: 'HTML दस्तावेज़',
    filterMedia: 'मीडिया फ़ाइलें',
    filterPdf: 'PDF दस्तावेज़',
    errBadArgs: 'अमान्य आर्ग्युमेंट',
    errBadName: 'अमान्य फ़ाइल नाम',
    errBadExtension: 'वह एक्सटेंशन समर्थित नहीं है और फ़ाइल फिर नहीं खुलेगी',
    errMissing: 'फ़ाइल नहीं मिली',
    errExists: 'इस नाम की फ़ाइल पहले से मौजूद है',
    errRenameFailed: 'नाम बदलने में विफल',
    errPdfSaveAsFailed: 'PDF की प्रति सहेजी नहीं जा सकी',
    errNewTabFailed: 'नया दस्तावेज़ बनाने में विफल',
    errDuplicateFailed: 'फ़ाइल की प्रतिलिपि नहीं बनाई जा सकी',
    errUnsupportedExt: '.{ext} फ़ाइलें समर्थित नहीं हैं',
    copySuffix: 'प्रतिलिपि',
    menuHelp: 'सहायता',
    menuUserGuide: 'उपयोगकर्ता गाइड',
    thirdPartyNotices: 'तृतीय-पक्ष सॉफ़्टवेयर सूचनाएँ',
    menuExportDocx: 'Word के रूप में निर्यात करें…',
    btnCancel: 'रद्द करें',
    pdfDocxFailedMsg: 'Word के रूप में निर्यात विफल रहा',
    pdfConvertFailedMsg: 'Markdown / HTML के रूप में निर्यात विफल रहा',
    pdfDocxBusyMsg: 'Word के रूप में निर्यात पहले से चल रहा है। कृपया पूरा होने तक प्रतीक्षा करें।',
    menuExportPptx: 'PowerPoint के रूप में निर्यात करें…',
    pdfPptxFailedMsg: 'PowerPoint के रूप में निर्यात विफल रहा',
    pdfPptxBusyMsg: 'एक निर्यात पहले से चल रहा है। कृपया उसके पूरा होने की प्रतीक्षा करें।',
    pdfPptxLocalScannedDetail:
      'प्रत्येक पृष्ठ छवि के रूप में निर्यात किया गया; स्लाइड का टेक्स्ट संपादन योग्य नहीं है।',
    menuExportXlsx: 'Excel के रूप में निर्यात करें…',
    pdfXlsxFailedMsg: 'Excel के रूप में निर्यात विफल रहा',
    pdfXlsxBusyMsg: 'एक निर्यात पहले से चल रहा है। कृपया उसके पूरा होने की प्रतीक्षा करें।',
    pdfXlsxLocalScannedDetail:
      'स्कैन किए गए पेज सेल में परिवर्तित नहीं किए जा सकते; प्रत्येक पेज की वर्कशीट में एक सूचना पंक्ति जोड़ी गई है।',
    pdfXlsxLocalSkippedMsg: 'कुछ पेज सेल में परिवर्तित नहीं हुए',
    pdfXlsxLocalSkippedDetail:
      'पेज {pages} सेल में परिवर्तित नहीं किए जा सके; उनकी वर्कशीट में एक सूचना पंक्ति जोड़ी गई है।',
    pdfDocxLocalScannedMsg: 'स्कैन किया गया दस्तावेज़ मिला',
    pdfMdLocalMissingMsg: 'Markdown में कुछ सामग्री गायब है',
    pdfMdLocalScannedDetail:
      'कोई संपादन योग्य पाठ पहचाना नहीं जा सका, इसलिए Markdown फ़ाइल में उपयोगी सामग्री नहीं है।',
    pdfMdLocalDroppedDetail:
      'पृष्ठ {pages} को विश्वसनीय रूप से पुनर्निर्मित नहीं किया जा सका; Markdown में छवियाँ नहीं रखी जा सकतीं, इसलिए उनकी सामग्री गायब है।',
    pdfDocxLocalScannedDetail:
      'पृष्ठों का स्वरूप बनाए रखने के लिए उन्हें छवियों के रूप में निर्यात किया गया। संपादन योग्य टेक्स्ट को पहचाना नहीं जा सका।',
    pdfDocxLocalDegradedMsg: 'कुछ पृष्ठ छवियों के रूप में निर्यात किए गए',
    pdfDocxLocalDegradedDetail:
      'पृष्ठ {pages} का लेआउट विश्वसनीय रूप से पुनर्निर्मित नहीं हो सका, इसलिए उन्हें पूर्ण-पृष्ठ छवियों के रूप में निर्यात किया गया।',
    pdfDocxLocalOcrMsg: 'स्कैन किए गए पृष्ठ संपादन योग्य टेक्स्ट में बदले गए',
    pdfDocxLocalOcrDetail:
      'पृष्ठ {pages} स्कैन थे; स्थानीय OCR से टेक्स्ट पुनर्प्राप्त किया गया। कृपया परिणाम जाँचें।',
    pdfDocxLocalEncryptedDetail:
      'यह PDF एन्क्रिप्टेड है और सही पासवर्ड के बिना इसे खोला नहीं जा सका।',
    pdfDocxLocalUnsupportedEncDetail:
      'यह PDF प्रमाणपत्र-आधारित या असमर्थित एन्क्रिप्शन का उपयोग करता है और इसे परिवर्तित नहीं किया जा सकता।',
    pdfPwdTitle: 'पासवर्ड दर्ज करें',
    pdfPwdPrompt: 'यह PDF एन्क्रिप्टेड है। खोलने के लिए पासवर्ड दर्ज करें:',
    pdfPwdRetryPrompt: 'पासवर्ड गलत है। कृपया फिर से प्रयास करें।',
    pdfPwdOk: 'ठीक है',
    pdfPwdVerifying: 'पासवर्ड सत्यापित किया जा रहा है…',
    pdfPwdLabel: 'पासवर्ड',
    pdfPwdPlaceholder: 'खोलने का पासवर्ड दर्ज करें',
    pdfPwdShow: 'पासवर्ड दिखाएँ',
    pdfPwdHide: 'पासवर्ड छिपाएँ',
    pdfDocxLocalCorruptDetail:
      'फ़ाइल क्षतिग्रस्त है या मान्य PDF नहीं है, इसलिए रूपांतरण नहीं हो सकता।',
    dlgPickSaveDir: 'डिफ़ॉल्ट सहेजने का स्थान चुनें',
    errSaveDirUnusable:
      'चयनित फ़ोल्डर में लिखा नहीं जा सकता, इसलिए इसे डिफ़ॉल्ट सहेजने के स्थान के रूप में उपयोग नहीं किया जा सकता',
    browserConfirmClickMsg: 'AI सहायक “{page}” पेज के तत्व पर क्लिक करना चाहता है',
    browserConfirmFillMsg: 'AI सहायक “{page}” पेज के फ़ील्ड में टेक्स्ट भरना चाहता है',
    browserConfirmPage: 'पेज: {url}',
    browserConfirmSelector: 'तत्व: {selector}',
    browserConfirmValue: 'टाइप किया जाने वाला टेक्स्ट: {value}',
    browserConfirmAllow: 'अनुमति दें',
    browserConfirmDeny: 'अस्वीकार करें',
  },
  'zh-TW': {
    menuTabSave: '儲存',
    menuTabSaveAs: '另存新檔…',
    menuTabPrint: '列印…',
    menuTabRename: '重新命名',
    menuTabDuplicate: '建立複本（複製已儲存的檔案）',
    menuTabSplitBeside: '並排顯示',
    menuTabCloseSplit: '結束並排顯示',
    menuTabCompare: '比較文字差異',
    menuTabCopyPath: '複製路徑',
    menuTabCopyName: '複製檔案名稱',
    menuTabReveal: '在資料夾中顯示',
    menuTabOpenInTerminal: '在終端機中開啟',
    menuTabOpenDefault: '使用預設應用程式開啟',
    menuTabMoveLeft: '向左移動',
    menuTabMoveRight: '向右移動',
    menuTabCloseOthers: '關閉其他分頁',
    menuTabCloseRight: '關閉右側分頁',
    menuTabCloseAll: '關閉所有分頁',
    menuTabReopen: '重新開啟已關閉的分頁',
    menuTabPin: '釘選標籤頁（不休眠）',
    menuTabUnpin: '取消釘選標籤頁',
    dlgAddFolderRoot: '將資料夾加入首頁',
    dlgAddKbFiles: '將檔案加入知識庫',
    watchdogTitle: '文件佔用資源過高',
    watchdogBody:
      '「{title}」已持續數分鐘佔用大量記憶體或 CPU（記憶體 {memory} MB，CPU {cpu}%）。可以繼續等待，或關閉這個文件（有未儲存的變更會先詢問是否儲存）。診斷資訊已記錄。', // public-hygiene: allow
    watchdogWait: '繼續等待',
    watchdogClose: '關閉文件',
    watchdogIgnore: '本次不再提醒',
    watchdogSharedTitle: '多個文件佔用了過多資源',
    watchdogSharedBody:
      '共有 {count} 個文件共享同一個處理程序，目前總計佔用 {memory} MB 記憶體、{cpu}% CPU。可以繼續等待，或選擇關閉其中一個文件。診斷資訊已記錄。',
    watchdogCloseNamed: '關閉「{title}」',
    rendererGoneTitle: '文件意外關閉',
    rendererGoneBody:
      '「{title}」所在的轉譯程序已結束（{reason}）。可以重新開啟該檔案，或直接關閉分頁。診斷資訊已記錄。',
    rendererGoneReopen: '重新開啟',
    errFolderRootUnusable: '無法讀取所選資料夾',
    menuFile: '檔案',
    menuSectionNew: '新增',
    menuOpenInNewWindow: '在新視窗中開啟',
    menuTabPinToDesktop: '釘選到桌面',
    menuNewDoc: 'AI Docs',
    menuNewSheet: 'AI Sheets',
    untitledSheet: '未命名試算表',
    untitledDoc: '未命名文件',
    untitledDeck: '未命名簡報',
    untitledMarkdown: '未命名 Markdown',
    untitledHtml: '未命名 HTML',
    untitledWhiteboard: "未命名白板",
    untitledMedia: '媒體檔案',
    untitledPdf: '未命名 PDF',
    untitledBrowser: '瀏覽器',
    untitledCompare: '文件比較',
    untitledTerminal: '終端機',
    menuNewSlide: 'AI Slides',
    menuNewMarkdown: 'AI Markdown',
    menuNewHtml: 'AI HTML',
    menuNewWhiteboard: 'AI Whiteboard',
    menuNewPdf: 'AI PDF',
    menuExportPdf: '匯出為 PDF…',
    menuExportImages: '匯出為圖片…',
    menuExportHtml: '匯出為單檔 HTML…',
    menuOpenInDocs: '轉換為 Docs 文件並開啟',
    menuPrint: '列印…',
    menuFind: '尋找',
    menuOpen: '開啟…',
    menuSave: '儲存',
    menuSaveAs: '另存新檔…',
    menuClose: '關閉',
    menuEdit: '編輯',
    menuView: '檢視',
    menuUiZoomIn: '放大介面',
    menuUiZoomOut: '縮小介面',
    menuUiZoomReset: '將介面縮放重設為 100%',
    menuWindow: '視窗',
    menuHome: '首頁',
    backToHome: '返回首頁',
    dlgOpenTitle: '開啟檔案',
    filterSupported: '支援的檔案',
    filterWord: 'Word 文件',
    filterExcel: 'Excel 活頁簿',
    filterPpt: 'PowerPoint 簡報',
    filterMarkdown: '文字檔 (Markdown, TXT, JSON)',
    filterHtml: 'HTML 文件',
    filterMedia: '媒體檔案',
    filterPdf: 'PDF 文件',
    errBadArgs: '參數無效',
    errBadName: '檔案名稱不合法',
    errBadExtension: '這個副檔名不受支援，改了檔案就打不開了',
    errMissing: '檔案不存在',
    errExists: '同名檔案已存在',
    errRenameFailed: '重新命名失敗',
    errPdfSaveAsFailed: '另存為 PDF 失敗',
    errNewTabFailed: '新建文件失敗',
    errDuplicateFailed: '複製檔案失敗',
    errUnsupportedExt: '暫不支援 .{ext} 類型',
    copySuffix: '副本',
    menuHelp: '說明',
    menuUserGuide: '使用手冊',
    thirdPartyNotices: '第三方軟體聲明',
    menuExportDocx: '匯出為 Word…',
    btnCancel: '取消',
    pdfDocxFailedMsg: '匯出為 Word 失敗',
    pdfConvertFailedMsg: '匯出為 Markdown / HTML 失敗',
    pdfDocxBusyMsg: '正在轉換中，請等待目前的匯出完成。',
    menuExportPptx: '匯出為 PPT…',
    pdfPptxFailedMsg: '匯出為 PPT 失敗',
    pdfPptxBusyMsg: '正在轉換中，請等待目前匯出完成。',
    pdfPptxLocalScannedDetail: '本機轉換已將各頁以圖片保真匯出，簡報中的文字無法編輯。',
    menuExportXlsx: '匯出為 Excel…',
    pdfXlsxFailedMsg: '匯出為 Excel 失敗',
    pdfXlsxBusyMsg: '正在轉換中，請等待目前匯出完成。',
    pdfXlsxLocalScannedDetail: '掃描頁無法轉換為儲存格，對應工作表中已寫入提示列。',
    pdfXlsxLocalSkippedMsg: '部分頁面未轉換為儲存格',
    pdfXlsxLocalSkippedDetail: '第 {pages} 頁無法轉換為儲存格，對應工作表中已寫入提示列。',
    pdfDocxLocalScannedMsg: '偵測到掃描文件',
    pdfMdLocalMissingMsg: 'Markdown 中缺少部分內容',
    pdfMdLocalScannedDetail: '未能辨識出可編輯的文字，Markdown 檔案沒有可用內容。',
    pdfMdLocalDroppedDetail: '第 {pages} 頁無法可靠重建，Markdown 不含圖片，該頁內容已缺失。',
    pdfDocxLocalScannedDetail: '本機轉換已將各頁以圖片方式保真匯出，未能辨識出可編輯的文字。',
    pdfDocxLocalDegradedMsg: '部分頁面已以圖片匯出',
    pdfDocxLocalDegradedDetail: '第 {pages} 頁的版面無法可靠重建，已以整頁圖片保真匯出。',
    pdfDocxLocalOcrMsg: '掃描頁已轉換為可編輯文字',
    pdfDocxLocalOcrDetail:
      '第 {pages} 頁為掃描件，已透過本機 OCR 辨識為可編輯文字，建議校對辨識結果。',
    pdfDocxLocalEncryptedDetail: '此 PDF 已加密，未提供正確的密碼，無法轉換。',
    pdfDocxLocalUnsupportedEncDetail: '該檔案使用憑證加密或不支援的加密方式，無法轉換。',
    pdfPwdTitle: '輸入密碼',
    pdfPwdPrompt: '此 PDF 已加密，請輸入開啟密碼：',
    pdfPwdRetryPrompt: '密碼不正確，請重試。',
    pdfPwdOk: '確定',
    pdfPwdVerifying: '正在驗證密碼…',
    pdfPwdLabel: '密碼',
    pdfPwdPlaceholder: '輸入開啟密碼',
    pdfPwdShow: '顯示密碼',
    pdfPwdHide: '隱藏密碼',
    pdfDocxLocalCorruptDetail: '檔案已損壞或不是有效的 PDF，無法轉換。',
    dlgPickSaveDir: '選擇預設儲存位置',
    errSaveDirUnusable: '所選資料夾無法寫入，無法作為預設儲存位置',
    browserConfirmClickMsg: 'AI 助理要點擊網頁「{page}」中的元素',
    browserConfirmFillMsg: 'AI 助理要在網頁「{page}」中填寫內容',
    browserConfirmPage: '頁面：{url}',
    browserConfirmSelector: '目標元素：{selector}',
    browserConfirmValue: '填入內容：{value}',
    browserConfirmAllow: '允許',
    browserConfirmDeny: '拒絕',
  },
})

const tm = (key: Parameters<typeof tMain>[1], params?: Parameters<typeof tMain>[2]) =>
  tMain(currentLang(), key, params)

// ---- the shell window + its tab manager (recreated if the user closes it on macOS) ----

let shellWindow: BrowserWindow | null = null
let tabManager: TabManager | null = null

/**
 * The main-side gate for the dock's browser fill/click tools (P1-4), mode-aware
 * since the permission-mode wave: the person is asked exactly ONCE per action.
 * The verdict order (shouldAskBrowserPageAction, all readable synchronously
 * here because they are main-side already):
 *
 * - full auto (auto) — no ask at all.
 * - the renderer gate's `confirmed` marker (the delete_file precedent) — the
 *   dock's card, or the mode / app-session verdict that stood behind the call,
 *   already asked; a second native dialog on top of an answered card is the
 *   "keeps asking" the person was hitting. The marker is RENDERER-ASSERTED: a
 *   wiring guard, not proof against a compromised renderer — and it only ever
 *   skips THIS ask; the channel's sender gate and the input validation stand
 *   regardless.
 * - smart + a recorded Always Allow for the tool (the main-side app-session set)
 *   — dialog-free even for a marker-less call.
 * - anything else (a marker-less call: a bypassed or stale renderer) gets the
 *   native dialog below — a dialog parented to the shell window whenever it
 *   still exists, asking the person to allow exactly this action on exactly
 *   this page. That dialog can only pass through a click in a window this
 *   process owns; deny is the default button, and a dialog that fails (no
 *   window, API error) denies too: the gate fails closed.
 */
async function confirmBrowserPageAction(request: BrowserPageActionConfirm): Promise<boolean> {
  // the mode is read from the same store the panel's dropdown writes
  // (app-settings.json) — a synchronous read, one per gated action; the
  // session set is this process's own memory
  if (
    !shouldAskBrowserPageAction({
      mode: readAiPermissions(APP_SETTINGS_PATH()),
      confirmed: request.confirmed === true,
      sessionAllowed: aiSessionAllows.has(request.tool),
    })
  ) {
    return true
  }
  const host = shellWindow && !shellWindow.isDestroyed() ? shellWindow : undefined
  const label = request.pageTitle || request.pageUrl
  // the value can be long; the dialog is a decision surface, not a viewer
  const value = request.value.slice(0, 200) + (request.value.length > 200 ? '…' : '')
  try {
    const options = {
      type: 'question' as const,
      buttons: [tm('browserConfirmAllow'), tm('browserConfirmDeny')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      message: tm(request.action === 'fill' ? 'browserConfirmFillMsg' : 'browserConfirmClickMsg', {
        page: label,
      }),
      detail:
        tm('browserConfirmPage', { url: request.pageUrl }) +
        '\n' +
        tm('browserConfirmSelector', { selector: request.selector }) +
        (request.action === 'fill' ? '\n' + tm('browserConfirmValue', { value }) : ''),
    }
    // the parent is the shell window when it still exists (error-dialog.ts's
    // pattern); an unprompted dialog still blocks the action until answered
    const { response } =
      host && !host.isDestroyed()
        ? await dialog.showMessageBox(host, options)
        : await dialog.showMessageBox(options)
    return response === 0
  } catch {
    return false
  }
}

// ---- system presence: tray, global hotkey, login item, genoffice:// deep links ----

let systemPresence: SystemPresence | null = null
let butlerHud: ButlerHudWindow | null = null
let activeButlerMissionEngine: ButlerMissionEngine | null = null
let activeButlerAutopilot: ButlerAutopilotService | null = null
let activeButlerVoiceService: ButlerVoiceService | null = null
let stopButlerVoiceWatch: (() => void) | null = null

function summonButler(): boolean {
  const prefs = readButlerPrefs(APP_SETTINGS_PATH())
  if (!prefs.enabled || !butlerHud) return false
  const wasVisible = butlerHud.isVisible()
  butlerHud.toggle()
  if (!wasVisible && butlerHud.isVisible()) {
    const voiceCfg = readButlerVoiceConfig(APP_SETTINGS_PATH())
    if (prefs.voice && voiceCfg.hotkeyAutoListen) {
      butlerHud.send(HOME_CHANNELS.butlerVoiceWakePrompt, {
        autoListen: true,
        wakeAck: false,
      } satisfies ButlerWakePromptPayload)
    }
  }
  return true
}

/**
 * Push an event to the shell (Home) renderer once it can listen: immediately
 * when loaded, else right after did-finish-load. Tray clicks, the global
 * hotkey and deep links can all arrive while the window is still booting
 * (e.g. reopened from the tray on macOS).
 */
function sendToShellRenderer(channel: string, payload?: unknown): void {
  const win = shellWindow
  if (!win || win.isDestroyed()) return
  const wc = win.webContents
  const send = () => {
    if (!wc.isDestroyed()) wc.send(channel, payload)
  }
  if (wc.isLoading()) wc.once('did-finish-load', send)
  else send()
}

/** focus the main window on its Home tab — the tray/hotkey/deep-link common ground */
function summonHome(): void {
  revealShellWindow()
  tabManager?.openHomeTab()
}

/** the global hotkey and tray action: Home with the command palette open */
function summonPalette(): void {
  summonHome()
  sendToShellRenderer(HOME_CHANNELS.paletteOpen)
}

/** genoffice://ask?q=… → Home's Ask AI view, carrying the query when present;
 *  genoffice://palette → the command palette; genoffice://open?path=… → the
 *  document in its owning app (the same router a file drop takes);
 *  genoffice://desktop → the desktop surface. ask and desktop are Home view
 *  state, so they ride the deep-link channel to the renderer. The routing
 *  body lives in deep-link-router.ts with every window-shaped effect
 *  injected, so the verb matrix is unit-tested without booting Electron;
 *  below, this file just supplies the real windows. */
const deepLinkRouter = makeDeepLinkRouter({
  isReady: () => app.isReady(),
  // declared further down as a const — read it through a closure so the
  // reference resolves at call time, not at module-scope creation
  revealShellWindow: () => revealShellWindow(),
  summonHome,
  summonPalette,
  summonButler,
  routeDocumentPath,
  sendToShellRenderer,
})
/** the single entry the open-url listener, second-instance handler and the
 *  cold-start argv scan all share; queues pre-ready links for the flush */
const deliverDeepLink = deepLinkRouter.deliver

/**
 * New file from a folder view: the click remembers the folder per kind, the
 * new-tab code consumes it right away. Sheets / PDF write their blank file
 * straight into that folder; the editors that save untitled files themselves
 * (docs, slides, markdown, html) get the folder bound to the tab that was just
 * created, and the tab's first save moves the fresh file there.
 * key: 'doc' | 'sheet' | 'slide' | 'markdown' | 'html' | 'pdf'
 */
/** folders the user excluded from recents, search and session restore (#2844) */
function excludedFolderPaths(): string[] {
  return readExcludedFolders(readAppSettings(APP_SETTINGS_PATH()))
}

/** folders the user added to the home tree beside the default save folder */
function extraFolderRoots(): string[] {
  return readExtraRoots(readAppSettings(APP_SETTINGS_PATH()), defaultSaveDir())
}

function folderRootPaths(): string[] {
  return [defaultSaveDir(), ...extraFolderRoots()]
}

function insideAnyRoot(path: string): boolean {
  return folderRootPaths().some((root) => isInsideRoot(root, path))
}

function isAnyRoot(path: string): boolean {
  const key = resolve(path)
  return folderRootPaths().some((root) => resolve(root) === key)
}

const pendingNewFileDir = new Map<string, { dir: string; setAt: number }>()
/** folder bound to a freshly created editor tab, keyed by its webContents id; consumed by the first save */
const pendingDirByWc = new Map<number, { dir: string; setAt: number }>()
/** a pending folder only applies to a file created within this window after the click */
const PENDING_DIR_TTL_MS = 30 * 60 * 1000

function rememberPendingDir(kind: string, opts?: NewFileOpts): void {
  const dir = opts?.dir
  if (!dir || resolve(dir) === resolve(defaultSaveDir()) || !insideAnyRoot(dir)) {
    pendingNewFileDir.delete(kind)
    return
  }
  pendingNewFileDir.set(kind, { dir, setAt: Date.now() })
}

/** the folder remembered for this kind, consumed; null when none, expired or gone */
function takePendingDir(kind: string): { dir: string; setAt: number } | null {
  const pending = pendingNewFileDir.get(kind)
  pendingNewFileDir.delete(kind)
  if (!pending) return null
  if (Date.now() - pending.setAt > PENDING_DIR_TTL_MS) return null
  return existsSync(pending.dir) ? pending : null
}

/** where a shell-created blank file (sheet, pdf) lands: the remembered folder, else the root */
function newFileDir(kind: string): string {
  return takePendingDir(kind)?.dir ?? defaultSaveDir()
}

/** hand the remembered folder to the tab that was just opened for it */
function bindPendingDir(kind: string, tabId: string | undefined): void {
  const pending = takePendingDir(kind)
  const wc = tabId ? tabManager?.webContentsForTab(tabId) : undefined
  if (pending && wc) pendingDirByWc.set(wc.id, pending)
}

/**
 * A tab's file first hit disk (silent first save, Save As, or an open): if a
 * folder is bound to that tab and the file is a fresh one in the root, move
 * it there. A pre-existing file opened in the tab never qualifies: its birth
 * time (or, where the filesystem reports none, its mtime) predates the click.
 */
function applyPendingDir(wcId: number, filePath: string): string {
  const pending = pendingDirByWc.get(wcId)
  if (!pending) return filePath
  if (Date.now() - pending.setAt > PENDING_DIR_TTL_MS) {
    pendingDirByWc.delete(wcId)
    return filePath
  }
  if (resolve(dirname(filePath)) !== resolve(defaultSaveDir())) return filePath
  try {
    const stat = statSync(filePath)
    const born = stat.birthtimeMs || stat.mtimeMs
    if (born < pending.setAt - 2000) return filePath
  } catch {
    return filePath
  }
  pendingDirByWc.delete(wcId)
  if (!existsSync(pending.dir)) return filePath
  // a clash with an existing name takes the "(2)" suffix rather than staying in the root
  const target = join(pending.dir, uniqueNameIn(pending.dir, basename(filePath)))
  try {
    renameSync(filePath, target)
  } catch (err) {
    console.warn('[shell] move new file into folder failed:', err)
    return filePath
  }
  afterFileMoved(filePath, target)
  return target
}

/**
 * Everything that keys on a file path follows a rename/move: recents, stars,
 * the AI chat history (project-store), the slides start-screen list and any
 * open tab (which re-grants the new path and refreshes its title).
 */
function afterFileMoved(oldPath: string, newPath: string): void {
  replaceRecentFile(oldPath, newPath)
  projectFileRenamed(oldPath, newPath)
  if (/\.pptx$/i.test(newPath)) void replaceSlidesRecentFile(oldPath, newPath)
  const affected = tabManager?.renameTabFile(oldPath, newPath) ?? []
  const detachedAffected = detachedRenameFile(oldPath, newPath)
  if (detachedAffected) affected.push(detachedAffected)
  for (const t of affected) {
    if (t.kind === 'slides') slidesFileRenamed(t.webContents, oldPath, newPath)
    else if (t.kind === 'docs') docsFileRenamed(t.webContents, oldPath, newPath)
    else if (t.kind === 'sheets') sheetsFileRenamed(t.webContents, oldPath, newPath)
    else if (t.kind === 'markdown') markdownFileRenamed(t.webContents, oldPath, newPath)
    else if (t.kind === 'html') htmlFileRenamed(t.webContents, oldPath, newPath)
    else if (t.kind === 'whiteboard') whiteboardFileRenamed(t.webContents, newPath)
    else if (t.kind === 'pdf') pdfFileRenamed(t.webContents, oldPath, newPath)
  }
}

function trackedFilesUnder(dir: string): string[] {
  return pathsUnder(dir, [
    ...readRecentFiles(),
    ...readStarredFiles(),
    ...projectFilePaths(),
    ...readSlidesRecentFiles(),
    ...(tabManager?.openFilePaths() ?? []),
    ...detachedFilePaths(),
  ])
}

function statMaybeFile(path: string): { isFile: () => boolean } | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

/** a directory stat the agent write executors use (missing = not one) */
function isDirectoryAt(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function fileTargetSources(): FileTargetSources {
  return {
    insideAnyRoot: (p) => insideAnyRoot(p),
    trackedPaths: [
      ...readRecentFiles(),
      ...readStarredFiles(),
      ...projectFilePaths(),
      ...readSlidesRecentFiles(),
      ...(tabManager?.openFilePaths() ?? []),
      ...detachedFilePaths(),
    ],
  }
}

/** a folder moved/renamed: re-key every tracked file that lived under it */
function afterFolderMoved(oldDir: string, newDir: string, filesBefore: readonly string[]): void {
  for (const file of filesBefore) afterFileMoved(file, rebasePath(file, oldDir, newDir))
}

const folderWatchers = new Map<string, FolderWatcher>()

let fileIndexStore: IndexStore | null = null
let fileIndexer: FileIndexer | null = null
let kbFolderWatcher: KbFolderWatcher | null = null
let searchReranker: SearchReranker | null = null

/** the rerank handler's lazy singleton; null while no index store is up */
function ensureSearchReranker(): SearchReranker | null {
  if (searchReranker) return searchReranker
  if (!fileIndexStore) return null
  searchReranker = new SearchReranker(fileIndexStore)
  return searchReranker
}

function readFileSearchSettings(): FileSearchSettings {
  return normalizeFileSearchSettings(readAppSettings(APP_SETTINGS_PATH()).fileSearch)
}

/**
 * Coalesced broadcast behind HOME_CHANNELS.indexUpdated: the indexer reports
 * extraction landings at per-file rate, so pushes fold into one send every
 * INDEX_UPDATED_COALESCE_MS — the renderers re-query a live search on each
 * push instead of the old blind 1.5 s poll while the index is busy.
 */
const INDEX_UPDATED_COALESCE_MS = 300
let indexUpdatedTimer: NodeJS.Timeout | null = null
function broadcastIndexUpdated(): void {
  if (indexUpdatedTimer) return
  indexUpdatedTimer = setTimeout(() => {
    indexUpdatedTimer = null
    for (const wc of webContents.getAllWebContents()) {
      if (!wc.isDestroyed()) wc.send(HOME_CHANNELS.indexUpdated)
    }
  }, INDEX_UPDATED_COALESCE_MS)
  indexUpdatedTimer.unref?.()
}

/**
 * The search index lives in userData and follows the save folder plus
 * recents/starred. The store itself is a worker thread (StoreClient): search
 * and writes never block the main process — the process serving every
 * window's IPC.
 */
function ensureFileIndexer(): FileIndexer | null {
  if (fileIndexer) return fileIndexer
  try {
    fileIndexStore = new StoreClient(
      storeWorkerPath,
      join(app.getPath('userData'), 'file-index.db'),
    )
  } catch (e) {
    console.warn('[file-index] unavailable:', e instanceof Error ? e.message : e)
    return null
  }
  fileIndexer = new FileIndexer(fileIndexStore, extractWorkerPath, {
    roots: () => folderRootPaths().filter((root) => existsSync(root)),
    extraPaths: () => [...readRecentFiles(), ...readStarredFiles()],
    excludedFolders: excludedFolderPaths,
    onUpdated: broadcastIndexUpdated,
  })
  return fileIndexer
}

// (SEARCH_EXT_FAMILY moved to home-ipc.ts)

/** one recursive watcher per tree root; follows the save-folder setting and the added folders */
function ensureFolderWatchers(): void {
  const excluded = excludedFolderPaths()
  const wanted = new Set(
    folderRootPaths().filter(
      (root) =>
        existsSync(root) && (excluded.length === 0 || !isUnderExcludedFolder(root, excluded)),
    ),
  )
  for (const [root, watcher] of folderWatchers) {
    if (wanted.has(root) && watcher.active) continue
    watcher.close()
    folderWatchers.delete(root)
  }
  for (const root of wanted) {
    if (folderWatchers.has(root)) continue
    const watcher = new FolderWatcher(root, (dirs) => {
      fileIndexer?.refresh()
      for (const wc of webContents.getAllWebContents()) {
        if (!wc.isDestroyed()) wc.send(HOME_CHANNELS.folderChanged, dirs)
      }
    })
    folderWatchers.set(root, watcher)
  }
  if (!kbFolderWatcher) {
    kbFolderWatcher = createKbIndexWatcher({ roots: [...wanted], getStore: () => fileIndexStore, onUpdated: broadcastIndexUpdated })
  } else {
    kbFolderWatcher.setRoots([...wanted])
  }
}

// the app registry installs the editor menu for the app that owns the kind;
// home/help tabs (and any kind no app claims) get the home menu
function applyMenuFor(kind: TabKind): void {
  if (!installAppMenu(kind)) buildHomeMenu()
  withUserGuide()
  withViewMenu()
}

// The pdf/markdown/html editor menus are chrome the shell builds around those
// apps' views (their apps have no menu of their own; docs/sheets/slides menus
// live in the apps and are referenced by the registry directly). The builders
// close over this module's state, so they are handed to the registry here
// instead of the registry importing index.ts back. Function declarations are
// hoisted, so registering at module scope is safe.
setShellMenuBuilders({
  pdf: buildPdfMenu,
  markdown: buildMarkdownMenu,
  html: buildHtmlMenu,
})

/// Interface scale (genoffice#1913). Read once at boot, then replaced by the View menu.
let currentUiScale = 1

/**
 * Stamp the stored interface scale into every renderer — now, and for any
 * window created later.
 *
 * `web-contents-created` is the hook that covers all three window kinds at
 * once: the shell window, every tab's WebContentsView, and a detached editor
 * window. Each gets it on `did-finish-load`, because a stylesheet inserted
 * before the document exists is thrown away.
 */
function installUiScale(): void {
  currentUiScale = readUiScale(APP_SETTINGS_PATH())
  app.on('web-contents-created', (_event, contents) => {
    contents.on('did-finish-load', () => applyUiScaleTo(contents, currentUiScale))
  })
  applyUiScaleToAll(currentUiScale)
  // A scale change moves the tab strip, so the editor views below it have to
  // move too — and the Windows/Linux caption band is sized from it.
  onUiScaleChanged((scale) => {
    currentUiScale = scale
    tabManager?.layout()
    // the scale can move every view and zooms some renderers: the docs app's
    // measured AI slot is stale by construction, so ask the active docs tab
    // for a fresh report (the tracker refuses the old one until it lands)
    tabManager?.requestAiSlotRect()
    refreshTitleBarOverlay()
  })
}

/** Shared per-view path grant ledger: capture preload drop/paste observations and clean up on destroy. */
function installGrantBridgeAndRelease(): void {
  const grants = sharedPathGrants()
  ipcMain.on(USER_FILE_PATHS_SEEN_CHANNEL, (event, raw: unknown) => {
    const wcId = event.sender?.id
    if (typeof wcId !== 'number') return
    const paths = seenFilePaths(raw)
    if (paths.length > 0) grants.grant(wcId, paths)
  })
  app.on('web-contents-created', (_event, contents) => {
    const wcId = contents.id
    contents.once('destroyed', () => grants.release(wcId))
  })
}

/** Platform tab switching and Ctrl+F4 closing keys (tab-keys.ts). */
function installTabKeys(): void {
  const isMac = process.platform === 'darwin'
  app.on('web-contents-created', (_event, contents) => {
    contents.on('before-input-event', (event, input) => {
      const action = tabKeyAction(input, isMac)
      if (!action) return
      const inShell =
        contents === shellWindow?.webContents ||
        tabManager?.tabIdForWebContents(contents.id) !== undefined
      if (action === 'close') {
        const owner = BrowserWindow.fromWebContents(contents)
        if (!inShell && !(owner && isDetachedEditorWindow(owner))) return
        event.preventDefault()
        closeFocusedEditor()
        return
      }
      if (!inShell) return
      event.preventDefault()
      tabManager?.activateAdjacentTab(action === 'next' ? 1 : -1)
    })
  })
}

/** Observe document-tab renderer crashes, dump diagnostics, and offer Reopen/Close. */
function installRendererGoneGuard(): void {
  const goneInFlight = new Set<number>()
  app.on('web-contents-created', (_event, contents) => {
    const wcId = contents.id
    contents.on('render-process-gone', (_ev, details) => {
      if (goneInFlight.has(wcId)) return
      goneInFlight.add(wcId)
      void handleRendererGone(wcId, details, {
        describe: (id) => tabManager?.describeWebContents(id) ?? null,
        record: async (name, data) => {
          const { writeFile } = await import('node:fs/promises')
          await writeFile(join(app.getPath('userData'), name), JSON.stringify(data, null, 2))
        },
        ask: async (options) => {
          const parent =
            shellWindow && !shellWindow.isDestroyed() ? shellWindow : BrowserWindow.getFocusedWindow()
          const result =
            parent && !parent.isDestroyed()
              ? await dialog.showMessageBox(parent, { type: 'error', ...options })
              : await dialog.showMessageBox({ type: 'error', ...options })
          return result.response
        },
        closeTab: (id) => {
          const tabId = tabManager?.tabIdForWebContents(id)
          if (tabId) tabManager?.closeTabWithoutPrompt(tabId)
        },
        reopen: (filePath) => {
          openDocumentPath(filePath)
        },
        t: (key, params) => tm(key, params),
        metrics: () => ({
          appMetrics: app.getAppMetrics(),
          systemMemory: process.getSystemMemoryInfo(),
        }),
      }).finally(() => {
        goneInFlight.delete(wcId)
      })
    })
  })
}

let desktopTitleBarDark = false

function refreshTitleBarOverlay(): void {
  if (process.platform === 'darwin' || !shellWindow || shellWindow.isDestroyed()) return
  const hidden = tabManager?.shouldHideTitleBarOverlay() ?? false
  shellWindow.setTitleBarOverlay(
    tabStripOverlay(nativeTheme.shouldUseDarkColors || desktopTitleBarDark, currentUiScale, hidden),
  )
}

let activeSplash: SplashHandle | null = null
let bootTelemetry: BootTelemetry = createBootTelemetry()
let scheduleDeferredStartupTasks: () => void = () => {}

// ── the shell window's lifecycle (creation/reveal/detach/pin/tear-off) ──
// The implementation lives in window-lifecycle.ts; index.ts still owns the
// shellWindow/tabManager singletons and hands them over through these deps.
const splitScrollSync = new SplitScrollSyncController({
  resolveScrollWebContents: (_tabId, kind, wc) =>
    kind === 'browser' ? browserPageWebContentsFor(wc) : wc,
})

const shellWindowDeps: ShellWindowDeps = {
  appSettingsPath: APP_SETTINGS_PATH,
  userDataDir: () => app.getPath('userData'),
  uiScale: () => currentUiScale,
  // the dock's live composition: the cached open-target report knows the
  // login state, and the logged-in cloud launcher widens the pill by one
  // item; the cached prefs count knows the dragged-in custom launchers —
  // every layout pass cuts the rect from the composition actually mounted
  dockItemCount: () =>
    DOCK_ITEM_COUNT +
    (cachedDockOpen.loggedIn ? 1 : 0) +
    cachedDockCustomCount +
    (cachedDockOpen.player && !cachedDockHasPlayerCustom ? 1 : 0),
  tabSleepEnabled,
  untitledTitle: (kind) =>
    kind === 'help'
      ? tm('menuUserGuide')
      : kind === 'compare'
        ? tm('untitledCompare')
        : kind === 'terminal'
          ? tm('untitledTerminal')
          : appForKind(kind)
            ? tm(appForKind(kind)!.untitledTitleKey)
            : tm('untitledSheet'),
  applyMenuFor,
  getTabManager: () => tabManager,
  setTabManager: (manager) => {
    tabManager = manager
    if (manager) {
      manager.setSplitChangeListener(() => {
        const binding = manager.getSplitTabs()
        splitScrollSync.sync(
          binding
            ? {
                enabled: binding.syncScroll,
                left: binding.left
                  ? {
                      tabId: binding.left.id,
                      kind: binding.left.kind,
                      webContents: binding.left.webContents,
                    }
                  : null,
                right: binding.right
                  ? {
                      tabId: binding.right.id,
                      kind: binding.right.kind,
                      webContents: binding.right.webContents,
                    }
                  : null,
              }
            : null,
        )
      })
    } else {
      splitScrollSync.sync(null)
    }
  },
  getShellWindow: () => shellWindow,
  setShellWindow: (win) => {
    shellWindow = win
  },
  onShellWindowClosed: (win, manager) => {
    if (shellWindow === win) {
      shellWindow = null
      desktopTitleBarDark = false
    }
    if (tabManager === manager) {
      tabManager = null
      splitScrollSync.dispose()
      setDockHost(null)
      publishAllOpenDocuments()
    }
  },
  onTabsClosed: (closed) => recentlyClosed.push(closed),
  publishOpenDocumentsIfOwner,
  broadcastChromePressed,
  refreshTitleBarOverlay,
  applyPendingDir,
  openDocumentPath,
  openGeneratedDocument,
  takeLastDockIndex: () => {
    const index = lastDockIndex
    lastDockIndex = undefined
    return index
  },
  sendToShellRenderer,
  splash: () => activeSplash,
  clearSplash: () => {
    activeSplash = null
  },
  bootSnapshot: () => ({
    lang: currentLang(),
    onboardingSeen: readAppSettings(APP_SETTINGS_PATH()).onboardingSeen === true,
    theme: currentTheme(),
  }),
  onFirstRevealed: () => scheduleDeferredStartupTasks(),
  get telemetry() {
    return bootTelemetry
  },
}

const createShellWindow = () => createShellWindowIn(shellWindowDeps)
const ensureTabManager = () => ensureTabManagerIn(shellWindowDeps)
const revealShellWindow = () => revealShellWindowIn(shellWindowDeps)
const detachTabToWindow = (id: string) => detachTabToWindowIn(shellWindowDeps, id)
const pinTabToDesktop = (id: string, bounds?: Rectangle) =>
  pinTabToDesktopIn(shellWindowDeps, id, bounds)
const restoreDesktopPins = () => restoreDesktopPinsIn(shellWindowDeps)
const tearOffTabToWindow = (id: string, x: number, y: number) =>
  tearOffTabToWindowIn(shellWindowDeps, id, x, y)

// ---- routing: one dispatch function for every open path ----

/**
 * Single source of truth for the open-dialog filter: every extension the
 * registry routes to an app, plus the legacy .doc/.ppt binaries so they are
 * selectable and surface the explicit "not supported" dialog via
 * openDocumentPath instead of being grayed out.
 */
const OPEN_DIALOG_EXTENSIONS = [
  ...new Set([...documentApps.flatMap((app) => app.extensions), 'doc', 'ppt']),
]

// ── the shared menu machinery (icons, injections, dock menu, target
// resolution) lives in menus.ts; the host wires it to this module's state ──
const menuHost: MenuHost = {
  translate: tm,
  appSettingsPath: APP_SETTINGS_PATH,
  getTabManager: () => tabManager,
  getShellWindow: () => shellWindow,
  openDocumentPath,
  openDialogExtensions: OPEN_DIALOG_EXTENSIONS,
  newDocTab,
  newSheetTab,
  newSlideTab,
  newMarkdownTab,
  newHtmlTab,
  newWhiteboardTab,
  newPdfTab,
}

const withUserGuide = () => withUserGuideIn(menuHost)
const withViewMenu = () => withViewMenuIn(menuHost)
const viewMenuTemplate = () => viewMenuTemplateIn(menuHost)
const activePdfTarget = () =>
  activeEditorTargetIn(menuHost, 'pdf', () => tabManager?.activePdfTab())
const activeMarkdownTarget = () =>
  activeEditorTargetIn(menuHost, 'markdown', () => tabManager?.activeMarkdownTab())
const activeHtmlTarget = () =>
  activeEditorTargetIn(menuHost, 'html', () => tabManager?.activeHtmlTab())
const closeFocusedEditor = () => closeFocusedEditorIn(menuHost)
const openFileViaDialog = () => openFileViaDialogIn(menuHost)
const installBackToHomeItems = () => installBackToHomeItemsIn(menuHost)
const installDockMenu = () => installDockMenuIn(menuHost)

function notifyUnsupportedFile(filePath: string): void {
  const ext = extname(filePath).slice(1).toLowerCase() || basename(filePath)
  showAppWarning(tm('errUnsupportedExt', { ext }))
}

/** shell-hosted warning box; focused when a shell window exists, standalone otherwise */
function showAppWarning(message: string): void {
  const options = { type: 'warning' as const, message }
  if (shellWindow) {
    shellWindow.show()
    shellWindow.focus()
    void dialog.showMessageBox(shellWindow, options)
  } else {
    void dialog.showMessageBox(options)
  }
}

/**
 * Files dropped from the OS into any renderer arrive via installDropOpenBridge
 * and route through the normal File > Open pipeline; detached editor windows
 * can host the drop target, so the shell must reveal itself after opening.
 */
const droppedFilesDeps = () => ({
  openDocumentPath: (path: string) =>
    openDocumentPath(path, { deferReveal: /\.docx$/i.test(path) }),
  revealShellWindow,
  showWarning: showAppWarning,
  unsupportedMessage: (exts: string[]) => tm('errUnsupportedExt', { ext: exts.join(', ') }),
})

function registerDroppedFilesIpc(): void {
  ipcMain.on(DROP_OPEN_CHANNEL, (_event, raw: unknown) =>
    handleDroppedFiles(raw, droppedFilesDeps()),
  )
}

/** the single router: the extension decides which registered app owns the file; false = nothing opened */
function openDocumentPath(filePath: string, options?: { deferReveal?: boolean }): boolean {
  const opened = routeDocumentPath(filePath, options)
  if (opened) {
    recordStarPromptDocOpen()
    // extension only — never the file name or path
    analytics.track('file_open', { ext: extname(filePath).slice(1).toLowerCase() })
  }
  return opened
}

/**
 * The search deep link's reveal half (issue #56): the file's tab is already
 * open/focused by openDocumentPath, and this jumps to the first text match —
 * same tab resolution as the CLI control route, so a detached editor window
 * showing the file reveals too.
 */
function revealDocumentAtText(filePath: string, text: string): void {
  openDocumentAtText(
    { findTab: (path) => tabManager?.findTabByPath(path) ?? findDetachedTabByPath(path) },
    filePath,
    text,
  )
}

/**
 * PDF citation deep link (#3228): after openDocumentPath opens/focuses the
 * tab, jump to the requested 1-based page on either an embedded or detached tab.
 */
function revealDocumentAtPage(filePath: string, page: number): void {
  const tab = tabManager?.findTabByPath(filePath) ?? findDetachedTabByPath(filePath)
  if (!tab || tab.kind !== 'pdf') return
  void gotoTabTarget(tab.webContents, { kind: 'page', page })
}

/**
 * Open a just-written export. Unlike File > Open, an already-open PDF tab is
 * reloaded from disk so a re-export to the same path shows the new bytes
 * instead of the previous in-memory document (which may also hold unsaved
 * annotations). In-memory edits on that tab are discarded — Save would
 * overwrite the file we just exported.
 */
function openGeneratedDocument(filePath: string): boolean {
  if (tabManager && appForPath(filePath) === 'pdf') {
    const existing = tabManager.findPdfTabByPath(filePath)
    if (existing) {
      tabManager.reloadTab(existing)
      tabManager.activateTab(existing)
      return true
    }
  }
  return openDocumentPath(filePath)
}

function routeDocumentPath(filePath: string, options?: { deferReveal?: boolean }): boolean {
  if (!existsSync(filePath)) return false
  // a detached editor window already shows this file — focus it, never a second copy
  if (focusDetachedByPath(filePath)) return true
  if (!tabManager) return false
  const kind = appForPath(filePath)
  if (!kind) {
    notifyUnsupportedFile(filePath)
    return false
  }
  if (kind === 'media' && isPlayableMediaExt(extname(filePath))) {
    recordRecentFile(filePath)
    return openDesktopMediaPlayer(filePath)
  }
  recordRecentFile(filePath)
  const existing = tabManager.findTabOfKindByPath(kind, filePath)
  if (existing) {
    tabManager.activateTab(existing)
  } else {
    tabManager.openDocumentTab(kind, filePath, options)
    // the sheets renderer subscribes to menu actions only after Univer mounts,
    // so a fresh workbook tab needs the queued-path nudge (its handshake with
    // the renderer is the one app-specific step of an otherwise table-driven route)
    if (kind === 'sheets') startQueuedWorkbookNudge()
  }
  return true
}

/**
 * "New spreadsheet" no longer drops a file in the default folder up front: the
 * blank workbook is created in a temp directory and its first Save goes through
 * Save As (the same path an .xls/.tsv import takes), so a new tab that is
 * closed without saving leaves nothing behind to delete by hand — the temp
 * directory is discarded with the session. The save pipeline still needs a real
 * file to edit, hence the backing workbook rather than the in-memory blank grid.
 * Falls back to a file in the default folder, then to the in-memory blank tab.
 */
async function newSheetTab(recoverAs?: string): Promise<void> {
  // recoverAs: the would-be path of a new workbook whose recovery copy
  // survived a crash; the sheets module offers it under that name
  const dir = newFileDir('sheet')
  let suggestedPath = recoverAs ?? uniquePathIn(dir, `${tm('untitledSheet')}.xlsx`)
  // nothing is on disk yet, so two new tabs would otherwise be promised the same name
  for (let i = 2; !recoverAs && sheetsSuggestedPathTaken(suggestedPath); i++)
    suggestedPath = uniquePathIn(dir, `${tm('untitledSheet')} ${i}.xlsx`)
  try {
    // under the import root so the session-close cleanup removes it like an import copy
    const tempDir = join(app.getPath('temp'), 'genoffice-imports', randomUUID())
    mkdirSync(tempDir, { recursive: true })
    const backingPath = join(tempDir, basename(suggestedPath))
    // reserve the name before the first await so a second new tab picks another;
    // the first Save As starts from the name the file would have had
    markSheetsUnsavedNew(backingPath, suggestedPath, tempDir)
    try {
      await atomicWriteFile(backingPath, await blankXlsxBuffer())
    } catch (err) {
      unmarkSheetsUnsavedNew(backingPath)
      throw err
    }
    // eligible for content-derived auto-rename after the first AI generation
    markSheetsUntitledPath(backingPath)
    tabManager?.openSheetsTab(backingPath)
    startQueuedWorkbookNudge()
    // no recent-file entry yet: there is no user-visible file until it is saved
    recordStarPromptDocOpen()
    analytics.track('file_new', { kind: 'xlsx' })
  } catch (err) {
    console.warn('[shell] temp workbook create failed, writing to the default folder:', err)
    try {
      await atomicWriteFile(suggestedPath, await blankXlsxBuffer())
      markSheetsUntitledPath(suggestedPath)
      // route directly (not via openDocumentPath) so creating a sheet emits
      // only file_new — the file_open event is reserved for opening existing files
      if (routeDocumentPath(suggestedPath)) recordStarPromptDocOpen()
      analytics.track('file_new', { kind: 'xlsx' })
    } catch (fallbackErr) {
      console.warn(
        '[shell] blank workbook create failed, opening in-memory blank tab:',
        fallbackErr,
      )
      try {
        tabManager?.openSheetsTab(undefined, { newBlank: true })
      } catch (finalErr) {
        surfaceNewTabError(finalErr)
      }
    }
  }
}

/**
 * A throw anywhere in the create-tab path (view creation, sidecar resolution,
 * renderer load) used to be swallowed by `void`-ed promises and ipc-invoke
 * rejections, so the click looked like a pure no-op — the exact "AI Sheets /
 * AI Slides do nothing" alpha report. Surface the failure instead.
 */
function surfaceNewTabError(err: unknown): void {
  console.error('[shell] new tab failed:', err)
  showErrorDialog(shellWindow, tm('errNewTabFailed'), err)
}

function newDocTab(): void {
  try {
    bindPendingDir('doc', tabManager?.openDocsTab(undefined, { newBlank: true }))
    // creating a document is as much a value moment as opening one
    recordStarPromptDocOpen()
    analytics.track('file_new', { kind: 'docx' })
  } catch (err) {
    surfaceNewTabError(err)
  }
}

/** MCP: open a blank docs tab and return its webContents id, for the visible-editor bridge */
function openBlankDocsTabForMcp(): number {
  if (!tabManager) throw new Error('GenOffice is not ready')
  const tabId = tabManager.openDocsTab(undefined, { newBlank: true })
  const view = tabManager.docsTabs().find((t) => t.id === tabId)
  if (!view) throw new Error('the new document tab could not be opened')
  recordStarPromptDocOpen()
  analytics.track('file_new', { kind: 'docx' })
  return view.webContents.id
}

/**
 * MCP: open a blank sheets tab and return its webContents id, for the
 * visible-grid bridge. Like the app's own "new spreadsheet", a real blank
 * .xlsx is created up front (the save pipeline needs an on-disk workbook;
 * the fallback in-memory demo grid cannot save) — but the AI auto-rename
 * marking is skipped, the file name is the agent's business.
 */
async function openBlankSheetsTabForMcp(): Promise<number> {
  if (!tabManager) throw new Error('GenOffice is not ready')
  const filePath = uniquePathIn(defaultSaveDir(), `${tm('untitledSheet')}.xlsx`)
  await atomicWriteFile(filePath, await blankXlsxBuffer())
  const tabId = tabManager.openSheetsTab(filePath)
  const view = tabManager.sheetsTabs().find((t) => t.id === tabId)
  if (!view) {
    // the tab never appeared, so nothing will ever consume this file
    try {
      rmSync(filePath)
    } catch (error) {
      console.warn('[mcp] could not remove the unused blank workbook:', error)
    }
    throw new Error('the new spreadsheet tab could not be opened')
  }
  const wcId = view.webContents.id
  mcpBlankSheetPaths.set(wcId, filePath)
  view.webContents.once('destroyed', () => mcpBlankSheetPaths.delete(wcId))
  // Same nudge the interactive path uses: the renderer subscribes to the open
  // action only after Univer mounts, so a single push can land in the void on a
  // cold start and leave the tab sitting on a blank in-memory workbook.
  startQueuedWorkbookNudge()
  recordStarPromptDocOpen()
  analytics.track('file_new', { kind: 'xlsx' })
  return view.webContents.id
}

/** backing files of blank sheets tabs created by the MCP session tools */
const mcpBlankSheetPaths = new Map<number, string>()

/**
 * MCP: drop a blank sheets tab whose session never became ready, and delete the
 * empty workbook created for it. Without this a failed `create_session` leaves
 * an orphan tab plus an .xlsx in the default save folder that the user never
 * asked for — and nothing in the MCP surface can clean either one up.
 */
function abandonBlankSheetsTabForMcp(wcId: number): void {
  const manager = tabManager
  const filePath = mcpBlankSheetPaths.get(wcId)
  mcpBlankSheetPaths.delete(wcId)
  if (!manager) return
  // the grid may already be usable while the MCP bridge is not: keep anything the user typed
  if (manager.dirtySheetsTabs().some((t) => t.webContents.id === wcId)) return
  if (!abandonBlankTabForMcp(manager.sheetsTabs(), wcId)) return
  if (!filePath) return
  try {
    if (existsSync(filePath)) rmSync(filePath)
  } catch (error) {
    console.warn('[mcp] could not remove the unused blank workbook:', error)
  }
}

/**
 * MCP: close a tab whose session never became ready. Returns false when the
 * tab could not be closed (it is already gone, or the close failed).
 */
function abandonBlankTabForMcp(
  tabs: Array<{ id: string; webContents: WebContents }>,
  wcId: number,
): boolean {
  const tab = tabs.find((t) => t.webContents.id === wcId)
  if (!tab || !tabManager) return false
  try {
    return tabManager.closeTabWithoutPrompt(tab.id)
  } catch (error) {
    console.warn('[mcp] could not close the unused tab:', error)
    return false
  }
}

/** MCP: open a blank slides tab and return its webContents id, for the visible-deck bridge */
function openBlankSlidesTabForMcp(): number {
  if (!tabManager) throw new Error('GenOffice is not ready')
  const tabId = tabManager.openSlidesTab()
  const view = tabManager.slidesTabs().find((t) => t.id === tabId)
  if (!view) throw new Error('the new presentation tab could not be opened')
  recordStarPromptDocOpen()
  analytics.track('file_new', { kind: 'pptx' })
  return view.webContents.id
}

function newSlideTab(): void {
  try {
    bindPendingDir('slide', tabManager?.openSlidesTab())
    recordStarPromptDocOpen()
    analytics.track('file_new', { kind: 'pptx' })
  } catch (err) {
    surfaceNewTabError(err)
  }
}

function newMarkdownTab(): void {
  try {
    bindPendingDir('markdown', tabManager?.openMarkdownTab())
    recordStarPromptDocOpen()
    analytics.track('file_new', { kind: 'md' })
  } catch (err) {
    surfaceNewTabError(err)
  }
}

function newHtmlTab(): void {
  try {
    bindPendingDir('html', tabManager?.openHtmlTab())
    recordStarPromptDocOpen()
    analytics.track('file_new', { kind: 'html' })
  } catch (err) {
    surfaceNewTabError(err)
  }
}

function newWhiteboardTab(): void {
  try {
    bindPendingDir('whiteboard', tabManager?.openWhiteboardTab())
    recordStarPromptDocOpen()
    analytics.track('file_new', { kind: 'whiteboard' })
  } catch (err) {
    surfaceNewTabError(err)
  }
}

/** the desktop's Web tile and the palette's open-browser action land here */
function newBrowserTab(): void {
  try {
    tabManager?.openBrowserTab()
    analytics.track('file_new', { kind: 'browser' })
  } catch (err) {
    surfaceNewTabError(err)
  }
}

/** Open or focus the persistent desktop media player window hosted on the Home surface. */
function openDesktopMediaPlayer(
  filePath?: string,
  command?: DesktopMediaOpenPayload['command'],
): boolean {
  if (!shellWindow || shellWindow.isDestroyed()) return false
  const wc = shellWindow.webContents
  if (command === 'close') {
    sendToShellRenderer(HOME_CHANNELS.desktopMediaOpen, { command: 'close' })
    return true
  }
  const entry =
    filePath || !command ? prepareMediaSessionForWebContents(wc.id, filePath) : undefined
  tabManager?.openHomeTab()
  revealShellWindow()
  const payload: DesktopMediaOpenPayload = {
    ...(filePath ? { filePath: entry?.filePath ?? filePath } : {}),
    ...(entry ? { token: entry.token } : {}),
    ...(command ? { command } : {}),
  }
  if (wc.isLoadingMainFrame()) {
    wc.once('did-finish-load', () => {
      if (!wc.isDestroyed()) sendToShellRenderer(HOME_CHANNELS.desktopMediaOpen, payload)
    })
  } else {
    sendToShellRenderer(HOME_CHANNELS.desktopMediaOpen, payload)
  }
  return true
}

/** the desktop's Media Player tile opens or focuses the desktop media player window */
function openMediaPlayerTab(): void {
  try {
    if (!openDesktopMediaPlayer()) {
      tabManager?.openMediaPlayerTab()
      revealShellWindow()
    }
  } catch (err) {
    surfaceNewTabError(err)
  }
}

/** Explicit opt-in escape hatch to open media playback inside a standalone document tab. */
function openMediaInTab(filePath?: string): void {
  try {
    if (filePath && existsSync(filePath)) {
      const existing = tabManager?.findTabOfKindByPath('media', filePath)
      if (existing) tabManager?.activateTab(existing)
      else tabManager?.openDocumentTab('media', filePath)
    } else {
      tabManager?.openMediaPlayerTab()
    }
    revealShellWindow()
  } catch (err) {
    surfaceNewTabError(err)
  }
}

/**
 * "New PDF" creates a blank single-page .pdf in the default folder up front and
 * opens it as a regular file tab — the PDF module has no in-memory blank mode
 * (openPdfTab requires a path), same pattern as the blank workbook above.
 */
async function newPdfTab(): Promise<void> {
  try {
    const filePath = uniquePathIn(newFileDir('pdf'), `${tm('untitledPdf')}.pdf`)
    await atomicWriteFile(filePath, await blankPdfBuffer())
    // Opt the file into content-derived auto-naming on its first save
    markPdfUntitledPath(filePath)
    // route directly (not via openDocumentPath) so creating a pdf emits only
    // file_new and counts one doc-open — same as the blank workbook above
    if (routeDocumentPath(filePath)) recordStarPromptDocOpen()
    analytics.track('file_new', { kind: 'pdf' })
  } catch (err) {
    surfaceNewTabError(err)
  }
}

/**
 * The sheets renderer subscribes to menu actions only after Univer finishes
 * mounting (seconds on cold start), so a single 'open' can fire into the
 * void. Re-send until the queued workbook is consumed; consumption clears the
 * queue entry main-side (sheets-main), which stops the loop. The nudge only
 * reaches the active tab, so it gates on that tab's own queue entry —
 * background tabs from a multi-select Open pull their path themselves via the
 * renderer's has-queued-workbook poll.
 */
let workbookNudgeTimer: ReturnType<typeof setInterval> | null = null

function startQueuedWorkbookNudge(): void {
  if (workbookNudgeTimer) clearInterval(workbookNudgeTimer)
  const startedAt = Date.now()
  sendSheetsMenuAction('open')
  workbookNudgeTimer = setInterval(() => {
    if (
      !hasActiveQueuedWorkbook() ||
      Date.now() - startedAt > 30_000 ||
      !tabManager?.findSheetsTab()
    ) {
      if (workbookNudgeTimer) clearInterval(workbookNudgeTimer)
      workbookNudgeTimer = null
      return
    }
    sendSheetsMenuAction('open')
  }, 700)
}

// ---- home IPC ----

// (statEntries moved to home-ipc.ts)

function registerHomeIpc(): void {
  // signed-in means GenOffice's own device-code login; the shared gsk CLI key
  // is only a silent fallback, deliberately not shown here to nudge users onto our key
  ipcMain.handle(HOME_CHANNELS.accountStatus, async () => {
    if (!loadGenofficeAuth()) return { loggedIn: false }
    await proxyBootstrap
    const info = await gskLoginInfo()
    if (info) return { loggedIn: true, email: info.email, creditBalance: info.creditBalance }
    // login-info answering 401 drops an expired key: report signed-out right away
    return { loggedIn: !!loadGenofficeAuth() }
  })

  // login progress is streamed to the requesting renderer; the auth URL is
  // kept main-side so the "open manually" rescue never opens a renderer-supplied URL
  let pendingLoginUrl = ''
  ipcMain.handle(HOME_CHANNELS.accountLogin, async (event) => {
    analytics.track('login_click')
    const sender = event.sender
    pendingLoginUrl = ''
    await proxyBootstrap
    const send = (payload: AccountLoginEvent) => {
      if (!sender.isDestroyed()) sender.send(HOME_CHANNELS.accountLoginEvent, payload)
    }
    // open the browser on the first url event only; later events refresh the rescue URL
    let opened = false
    const launched = startGenofficeLogin((progress) => {
      if (progress.url) {
        pendingLoginUrl = progress.url
        if (!opened) {
          opened = true
          void shell.openExternal(progress.url)
        }
      }
      if (progress.phase === 'success') analytics.track('login_success')
      send(progress)
    })
    if (launched) send({ phase: 'launched' })
    return launched
  })

  ipcMain.handle(HOME_CHANNELS.accountLoginOpenUrl, () => {
    if (pendingLoginUrl) void shell.openExternal(pendingLoginUrl)
  })

  ipcMain.handle(HOME_CHANNELS.accountLogout, async () => {
    await genofficeLogout()
    // the cloud projects cache belongs to the account that just signed out
    clearCloudProjectsStore(cloudProjectsStorePath())
  })

  ipcMain.handle(HOME_CHANNELS.getAppVersion, (): string => app.getVersion())

  // ── the file-domain handlers (search/kb/lists/folders/new-file/rename/
  // move/delete-folder/links) live in home-ipc.ts; the host hands them this
  // module's singletons and routing ──
  registerHomeFileIpc({
    translate: tm,
    appSettingsPath: APP_SETTINGS_PATH,
    getShellWindow: () => shellWindow,
    getTabManager: () => tabManager,
    ensureFileIndexer,
    indexStore: () => fileIndexStore,
    refreshIndexer: () => fileIndexer?.refresh(),
    indexNow: (paths) => fileIndexer?.indexNow(paths) ?? Promise.resolve(),
    getKbWatchOcrStatus: () => kbFolderWatcher?.getStatus() ?? null,
    readFileSearchSettings,
    ensureSearchReranker,
    openDocumentPath,
    openDocumentAtText: revealDocumentAtText,
    openDocumentAtPage: revealDocumentAtPage,
    rememberPendingDir,
    newDocTab,
    newSheetTab,
    newSlideTab,
    newMarkdownTab,
    newHtmlTab,
    newWhiteboardTab,
    newBrowserTab,
    newPdfTab,
    openMediaPlayerTab,
    openMediaInTab,
    afterFileMoved,
    afterFolderMoved,
    trackedFilesUnder,
    fileTargetSources,
    statMaybeFile,
    // the edit_file open-document guard's truth: the paths every app has
    // open (strip tabs + detached editor windows) with their kind — the same
    // enumerations the document-agent bridge routes by
    openDocumentPaths: async () => {
      const tabs = tabManager ? await tabManager.openDocuments() : []
      const detached = await detachedOpenDocuments({ dirty: false })
      return [...tabs, ...detached]
        .filter((doc) => typeof doc.filePath === 'string' && doc.filePath !== '')
        .map((doc) => ({ path: doc.filePath as string, kind: doc.kind }))
    },
    extraFolderRoots,
    insideAnyRoot,
    isAnyRoot,
    // the kb read gate's round-scope whitelist reads the same store the
    // desktop's alias channels own (desktop-ipc's layout file), fresh per call
    desktopAliases: () => readDesktopLayout(app.getPath('userData')).aliases,
    getProjectStore: () => getSharedProjectStoreFromMain(),
    runEditorCommand: (kind, command, tabId) => {
      // the home:run-command rail: home-ipc already validated the pair's shape;
      // the dispatch table owns pair validity (listed ⇒ runnable) and resolves
      // the pinned tab id the renderer listed the row for, falling back to the
      // family's most recently used tab
      if (tabManager) dispatchEditorCommand(documentActionDeps(tabManager), kind, command, tabId)
    },
    ensureFolderWatchers,
    droppedFilesDeps,
    cliRunner: bundledCliRunner,
    fetchGithubStars,
    openDialogExtensions: OPEN_DIALOG_EXTENSIONS,
  })

  ipcMain.handle(HOME_CHANNELS.duplicateFile, async (_event, path: unknown) => {
    if (typeof path !== 'string' || !existsSync(path)) return
    if (!isUserVisibleFile(path, fileTargetSources())) return
    await duplicateFile(path)
  })

  ipcMain.handle(HOME_CHANNELS.deleteFiles, async (_event, paths: unknown) => {
    const targets = fileTargetSources()
    // a missing path still passes so the ghost recent/star entry gets cleaned up
    const list = stringPaths(paths).filter(
      (p) => isUserVisibleFile(p, targets) && statMaybeFile(p)?.isFile() !== false,
    )
    for (const p of list) {
      try {
        await shell.trashItem(p)
      } catch {
        // file already gone or trash unavailable; still drop it from the list
      }
    }
    removeRecentFiles(list)
    // the files were deliberately destroyed — stars must not survive as ghosts
    removeStarredFiles(list)
  })

  // (openTrash/openHelp moved to home-ipc.ts)
  ipcMain.handle(HOME_CHANNELS.getLanguage, (): Lang => currentLang())

  ipcMain.handle(HOME_CHANNELS.setLanguage, (_event, lang: unknown) => {
    if (!isLang(lang) || lang === currentLang()) return
    persistLang(lang)
    // the switcher lives on the home page, so the home menu is the active one
    buildHomeMenu()
    installDockMenu()
    installBackToHomeItems()
    for (const wc of webContents.getAllWebContents()) wc.send('app:language-changed', lang)
  })

  ipcMain.handle(HOME_CHANNELS.getUpdateChannel, (): UpdateChannel => currentUpdateChannel())

  ipcMain.handle(HOME_CHANNELS.setUpdateChannel, (_event, channel: unknown) => {
    if (!isUpdateChannel(channel) || channel === currentUpdateChannel()) return
    cachedUpdateChannel = channel
    writeAppSetting(APP_SETTINGS_PATH(), 'updateChannel', channel)
    applyUpdateChannel(channel)
  })

  ipcMain.handle(
    HOME_CHANNELS.onboardingSeen,
    (): boolean => readAppSettings(APP_SETTINGS_PATH()).onboardingSeen === true,
  )

  ipcMain.handle(HOME_CHANNELS.setOnboardingSeen, (): boolean => {
    try {
      writeAppSetting(APP_SETTINGS_PATH(), 'onboardingSeen', true)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle(HOME_CHANNELS.getTheme, (): UiTheme => currentTheme())
  // editor tabs ask via the app-wide channel (symmetric with app:get-language)
  ipcMain.handle('app:get-theme', (): UiTheme => currentTheme())

  ipcMain.handle(HOME_CHANNELS.setTheme, (_event, theme: unknown) => {
    if (theme !== 'light' && theme !== 'dark' && theme !== 'system') return
    if (theme === currentTheme()) return
    cachedTheme = theme
    writeAppSetting(APP_SETTINGS_PATH(), 'theme', theme)
    nativeTheme.themeSource = theme
    refreshTitleBarOverlay()
    for (const wc of webContents.getAllWebContents()) wc.send('app:theme-changed', theme)
  })

  ipcMain.on(HOME_CHANNELS.titleBarDark, (event, dark: unknown) => {
    if (!shellWindow || shellWindow.isDestroyed() || event.sender !== shellWindow.webContents)
      return
    const next = dark === true
    if (next === desktopTitleBarDark) return
    desktopTitleBarDark = next
    refreshTitleBarOverlay()
  })

  ipcMain.handle(HOME_CHANNELS.getDocumentTheme, (): DocTheme => currentDocTheme())
  // editor tabs ask via the app-wide channel (symmetric with app:get-theme)
  ipcMain.handle('app:get-document-theme', (): DocTheme => currentDocTheme())

  ipcMain.handle(HOME_CHANNELS.setDocumentTheme, (_event, theme: unknown) => {
    if (theme !== 'light' && theme !== 'dark' && theme !== 'follow') return
    if (theme === currentDocTheme()) return
    cachedDocTheme = theme
    writeAppSetting(APP_SETTINGS_PATH(), 'documentTheme', theme)
    // the native theme is untouched — only the editors' canvas/paper follows this
    for (const wc of webContents.getAllWebContents()) wc.send('app:document-theme-changed', theme)
  })

  // comment / tracked-change author (Word: Options → General → User name);
  // the editor mains resolve the same key via configuredAuthorName
  const authorNameSetting = (): AuthorNameSetting => ({
    value: readAuthorNameSetting(APP_SETTINGS_PATH()),
    fallback: systemAuthorName(),
  })
  ipcMain.handle(HOME_CHANNELS.getAuthorName, (): AuthorNameSetting => authorNameSetting())
  ipcMain.handle('app:get-author-name', (): string => {
    const { value, fallback } = authorNameSetting()
    return value || fallback
  })
  ipcMain.handle(HOME_CHANNELS.setAuthorName, (_event, raw: unknown): AuthorNameSetting => {
    const value = sanitizeAuthorName(raw)
    if (value !== readAuthorNameSetting(APP_SETTINGS_PATH())) {
      writeAppSetting(APP_SETTINGS_PATH(), AUTHOR_NAME_KEY, value)
      const effective = value || systemAuthorName()
      for (const wc of webContents.getAllWebContents())
        wc.send('app:author-name-changed', effective)
    }
    return authorNameSetting()
  })

  ipcMain.handle(HOME_CHANNELS.getAutoSaveDefault, (): AutoSaveDefault => currentAutoSaveDefault())
  ipcMain.handle('app:get-auto-save-default', (): AutoSaveDefault => currentAutoSaveDefault())

  ipcMain.handle(HOME_CHANNELS.setAutoSaveDefault, (_event, on: unknown) => {
    if (typeof on !== 'boolean') return
    if (on === currentAutoSaveDefault().on) return
    const next: AutoSaveDefault = { on, updatedAt: Date.now() }
    cachedAutoSaveDefault = next
    writeAppSettings(APP_SETTINGS_PATH(), {
      autoSaveDefault: next.on,
      autoSaveDefaultUpdatedAt: next.updatedAt,
    })
    for (const wc of webContents.getAllWebContents()) wc.send('app:auto-save-default-changed', next)
  })

  ipcMain.handle(HOME_CHANNELS.getCsvImportLimit, (): number => currentCsvImportLimitMb())
  ipcMain.handle('app:get-csv-import-limit', (): number => currentCsvImportLimitMb())
  ipcMain.handle(HOME_CHANNELS.setCsvImportLimit, (_event, mb: unknown) => {
    if (typeof mb !== 'number' || !Number.isInteger(mb)) return
    if (!CSV_IMPORT_LIMIT_CHOICES_MB.includes(mb as (typeof CSV_IMPORT_LIMIT_CHOICES_MB)[number])) {
      return
    }
    if (mb === currentCsvImportLimitMb()) return
    writeAppSettings(APP_SETTINGS_PATH(), { csvImportLimitMb: mb })
    setDelimitedImportLimit(mb * 1024 * 1024)
  })

  ipcMain.handle(HOME_CHANNELS.getTabSleepEnabled, () => tabSleepEnabled())
  ipcMain.handle(HOME_CHANNELS.setTabSleepEnabled, (_event, on: unknown) => {
    if (typeof on !== 'boolean') return
    cachedTabSleepEnabled = on
    writeAppSettings(APP_SETTINGS_PATH(), { tabSleepEnabled: on })
  })

  ipcMain.handle(HOME_CHANNELS.getExcludedFolders, () => excludedFolderPaths())
  ipcMain.handle(HOME_CHANNELS.setExcludedFolders, (_event, paths: unknown) => {
    const next = normalizeExcludedFolders(Array.isArray(paths) ? paths : [])
    // the key carries the list; an empty exclusion clears it entirely
    writeAppSettings(APP_SETTINGS_PATH(), {
      ...(next.length > 0
        ? { [EXCLUDED_FOLDERS_KEY]: next }
        : { [EXCLUDED_FOLDERS_KEY]: undefined }),
    })
    // the surfaces re-read the list on their next pass; the watchers and the
    // search index re-decide now
    ensureFolderWatchers()
    fileIndexer?.refresh()
    return next
  })
  ipcMain.handle(HOME_CHANNELS.pickExcludedFolder, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? shellWindow
    if (!win) return null
    // no custom title: the OS's own localized "Select Folder" wording
    const result = await showOpenDialogWithMemory(dialog, win, {
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]!
  })

  ipcMain.handle(HOME_CHANNELS.getMcpStatus, () => mcpStatus())

  ipcMain.handle(HOME_CHANNELS.setMcpSettings, async (_event, patch: unknown) => {
    if (!patch || typeof patch !== 'object') return mcpStatus()
    const request = patch as {
      enabled?: unknown
      port?: unknown
      background?: unknown
      logging?: unknown
    }
    const current = currentMcpSettings()
    const enabled = typeof request.enabled === 'boolean' ? request.enabled : current.enabled
    const port =
      typeof request.port === 'number' &&
      Number.isInteger(request.port) &&
      request.port > 0 &&
      request.port < 65536
        ? request.port
        : current.port
    const background =
      typeof request.background === 'boolean' ? request.background : current.background
    const logging = typeof request.logging === 'boolean' ? request.logging : current.logging
    writeAppSettings(APP_SETTINGS_PATH(), {
      mcpEnabled: enabled,
      mcpPort: port,
      mcpBackground: background,
      mcpLogging: logging,
    })
    try {
      return await applyMcpSettings({ enabled, port, background, logging })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ...mcpStatus(), error: message }
    }
  })

  ipcMain.handle(HOME_CHANNELS.getMcpLogs, () => getMcpRecentLogs())

  ipcMain.handle(HOME_CHANNELS.clearMcpLogs, () => {
    clearMcpLogs()
  })

  ipcMain.handle(HOME_CHANNELS.openMcpLogFile, () => {
    revealMcpLogFile()
    const logPath = mcpLogFilePath()
    if (logPath) shell.showItemInFolder(logPath)
  })

  ipcMain.handle(HOME_CHANNELS.getMcpAuditSnapshot, () => getMcpAuditSnapshot())

  ipcMain.handle(HOME_CHANNELS.clearMcpAudit, () => clearMcpAudit())

  ipcMain.handle(HOME_CHANNELS.setMcpApprovalMode, (_event, mode: unknown) =>
    setMcpApprovalMode(mode === 'mutating' ? 'mutating' : 'off'),
  )

  ipcMain.handle(HOME_CHANNELS.resolveMcpApproval, (_event, payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      return { ok: false, approvalId: '', reason: 'invalid_decision' as const }
    }
    const { approvalId, decision } = payload as { approvalId?: unknown; decision?: unknown }
    if (typeof approvalId !== 'string' || !approvalId.trim()) {
      return { ok: false, approvalId: '', reason: 'not_found' as const }
    }
    if (decision !== 'approve' && decision !== 'deny') {
      return { ok: false, approvalId, reason: 'invalid_decision' as const }
    }
    return resolveMcpApproval(approvalId, decision, 'user')
  })

  ipcMain.handle(HOME_CHANNELS.denyAllMcpApprovals, (_event, reason: unknown) =>
    denyAllMcpApprovals(reason === 'cancel' ? 'cancel' : 'escape'),
  )

  ipcMain.handle(HOME_CHANNELS.getAnalyticsEnabled, (): boolean => analyticsEnabled())

  ipcMain.handle(HOME_CHANNELS.setAnalyticsEnabled, (_event, enabled: unknown): boolean => {
    if (typeof enabled !== 'boolean') return false
    return persistAnalyticsPreference(enabled)
  })

  ipcMain.handle(HOME_CHANNELS.getAiPanelPrefs, (): AiPanelPrefs => currentAiPanelPrefs())
  ipcMain.handle('app:get-ai-panel-prefs', (): AiPanelPrefs => currentAiPanelPrefs())

  const setAiPanelPrefs = (patch: unknown): AiPanelPrefs => {
    const prev = currentAiPanelPrefs()
    const raw =
      patch !== null && typeof patch === 'object' ? (patch as Record<string, unknown>) : {}
    // unknown/malformed fields fall back to the previous value, not the default
    const next = normalizeAiPanelPrefs({
      side: raw.side === 'left' || raw.side === 'right' ? raw.side : prev.side,
      fontSize: 'fontSize' in raw ? raw.fontSize : prev.fontSize,
      customFontSize: 'customFontSize' in raw ? raw.customFontSize : prev.customFontSize,
      spellcheck: 'spellcheck' in raw ? raw.spellcheck : prev.spellcheck,
      openInNewDocs: 'openInNewDocs' in raw ? raw.openInNewDocs : prev.openInNewDocs,
      showAiSidebar: 'showAiSidebar' in raw ? raw.showAiSidebar : prev.showAiSidebar,
      showStreaming: 'showStreaming' in raw ? raw.showStreaming : prev.showStreaming,
      showThinking: 'showThinking' in raw ? raw.showThinking : prev.showThinking,
      showToolCalls: 'showToolCalls' in raw ? raw.showToolCalls : prev.showToolCalls,
      replyStyle: 'replyStyle' in raw ? raw.replyStyle : prev.replyStyle,
    })
    if (sameAiPanelPrefs(next, prev)) return prev
    cachedAiPanelPrefs = next
    writeAppSettings(APP_SETTINGS_PATH(), {
      aiPanelSide: next.side,
      aiPanelFontSize: next.fontSize,
      aiPanelCustomFontSize: next.customFontSize,
      aiPanelSpellcheck: next.spellcheck,
      aiPanelOpenInNewDocs: next.openInNewDocs,
      aiPanelShowSidebar: next.showAiSidebar,
      aiPanelShowStreaming: next.showStreaming,
      aiPanelShowThinking: next.showThinking,
      aiPanelShowToolCalls: next.showToolCalls,
      aiPanelReplyStyle: next.replyStyle,
    })
    for (const wc of webContents.getAllWebContents()) wc.send('app:ai-panel-prefs-changed', next)
    return next
  }
  ipcMain.handle(HOME_CHANNELS.setAiPanelPrefs, (_event, patch) => setAiPanelPrefs(patch))
  ipcMain.handle('app:set-ai-panel-prefs', (_event, patch) => setAiPanelPrefs(patch))

  // (the folder-tree family, the default-save-dir pickers, the default-app
  // service, the outgoing links and the cloud-projects handlers moved to
  // home-ipc.ts)

  // returning true also counts as "shown": the renderer displays it
  // unconditionally, so no separate mark-shown round-trip is needed
  ipcMain.handle(HOME_CHANNELS.starPromptShouldShow, (): StarPromptShow => {
    if (starPromptSessionGrant) return starPromptSessionGrant
    const now = Date.now()
    const state = readStarPrompt()
    const docOpens = state.docOpens ?? 0
    // dev preview of the card without waiting out the value thresholds
    // (same pattern as GENOFFICE_FAKE_UPDATE); nothing is recorded
    if (!app.isPackaged && process.env.GENOFFICE_FORCE_STAR_PROMPT) return { show: true, docOpens }
    const grant = (): StarPromptShow => {
      writeStarPrompt(withShown(state, now))
      starPromptSessionGrant = { show: true, docOpens }
      return starPromptSessionGrant
    }
    // first launch after an upgrade: skip the value gates once for a
    // never-prompted user (they are a proven repeat user already)
    if (upgradeStarPromptPending) {
      upgradeStarPromptPending = false
      if (shouldShowUpgradeStarPrompt(state)) return grant()
    }
    if (!shouldShowStarPrompt(state, now)) return { show: false, docOpens }
    return grant()
  })

  ipcMain.handle(HOME_CHANNELS.starPromptAction, (_event, action: unknown) => {
    if (action !== 'starred' && action !== 'later') return
    // the card was reacted to — drop the session grant so a later query (new
    // shell window on macOS) re-evaluates the real rules (snooze / resolved)
    starPromptSessionGrant = null
    // 'later' needs no write: the display was already counted by the query
    if (action === 'starred') writeStarPrompt(withResolved(readStarPrompt()))
  })

  const cloudProjectsStorePath = () => join(app.getPath('userData'), 'cloud-projects.json')
}

// (menu icons, TAB_MENU_ICON and loadMenuIcon moved to menus.ts)

// tab views see neither DOM events nor a focus change when the user clicks the
// shell chrome — relay the press so open popovers in documents can dismiss.
// The pressed document must be excluded: it already dismissed (or is opening)
// its own popovers via its local pointerdown listeners, and the async IPC
// round-trip would otherwise close a popover that very press just opened
// (home row menus died this way: pointerdown → broadcast → menu unmounts
// before the click event ever reached the menu item).
function broadcastChromePressed(exclude?: WebContents): void {
  for (const wc of webContents.getAllWebContents()) {
    if (wc !== exclude) wc.send('app:chrome-pressed')
  }
}

/** the detach/pin/tear-off family moved to window-lifecycle.ts (shellWindowDeps) */

/** insertion slot the shell strip reported for the current dock preview */
let lastDockIndex: number | undefined

/** the window a pdf command's dialogs and progress belong to: the detached
 *  editor hosting the tab when there is one, else the shell */
function pdfHostWindow(tab: { webContents: WebContents } | undefined): BrowserWindow | null {
  if (!tab) return null
  return detachedWindowForWebContents(tab.webContents.id) ?? shellWindow
}

/** files of tabs that were closed, newest last, so "Reopen closed tab" can bring them back */
const recentlyClosed = createRecentlyClosedTracker()

function duplicateFile(path: string): Promise<string | undefined> {
  return duplicateDocumentFile(path, {
    copySuffix: tm('copySuffix'),
    recordRecentFile,
    onError: (error) => showErrorDialog(shellWindow, tm('errDuplicateFailed'), error),
  })
}

/** the save/save-as/print rail, shared by the tab menu and the palette's
 *  editor-command rows (issue #56 P0 #2) — one code path, one pdf dialog */
function documentActionDeps(tabs: TabManager): TabDocumentActionDeps {
  return {
    tabs,
    savePdf: (contents) => {
      void flushPdfSave(contents)
    },
    savePdfAs: (target) => {
      void savePdfAs(target)
    },
    printPdf: sendPdfPrintRequest,
    saveMarkdown: (contents, mode) => {
      void requestMarkdownSave(contents, mode)
    },
    printMarkdown: sendMarkdownPrintRequest,
    saveHtml: (contents, mode) => {
      void requestHtmlSave(contents, mode)
    },
    printHtml: sendHtmlPrintRequest,
    saveWhiteboard: (contents, mode) => {
      requestWhiteboardSave(contents, mode === 'saveAs')
    },
  }
}

function openCompareForTab(id: string): void {
  if (!tabManager) return
  const split = tabManager.getSplitState()
  if (split && !split.suspended && (split.leftTabId === id || split.rightTabId === id)) {
    tabManager.openCompareTab({
      left: { kind: 'tab', tabId: split.leftTabId },
      right: { kind: 'tab', tabId: split.rightTabId },
    })
    return
  }
  const activeId = tabManager.activeTabId()
  const candidates = tabManager
    .list()
    .filter(
      (t) =>
        t.id !== id &&
        t.kind !== 'home' &&
        t.kind !== 'compare' &&
        t.kind !== 'help' &&
        t.kind !== 'terminal' &&
        !t.present,
    )
    .sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0))
  const other = candidates.find((t) => t.id === activeId) ?? candidates[0]
  tabManager.openCompareTab({
    left: { kind: 'tab', tabId: id },
    ...(other ? { right: { kind: 'tab', tabId: other.id } } : {}),
  })
}

function openTerminalDrawerAt(targetPath?: string): void {
  const res = terminalWorkspace?.openInDirectory(targetPath)
  tabManager?.activateTab('home')
  sendToShellRenderer(TERMINAL_CHANNELS.drawerCommand, {
    action: 'open',
    ...(res ? { sessionId: res.sessionId } : {}),
  })
}

/** The shell's side of every entry of the tab menu (see tab-menu.ts for what is offered). */
function tabMenuActions(): TabMenuActions {
  const documentAction = (id: string, action: TabDocumentAction) => {
    if (!tabManager) return
    runTabDocumentAction(documentActionDeps(tabManager), id, action)
  }
  return {
    save: (id) => documentAction(id, 'save'),
    saveAs: (id) => documentAction(id, 'saveAs'),
    print: (id) => documentAction(id, 'print'),
    openInNewWindow: (id) => detachTabToWindow(id),
    pinToDesktop: (id) => pinTabToDesktop(id),
    pin: (id, pinned) => tabManager?.setPinned(id, pinned),
    splitBeside: (id) => {
      tabManager?.openSplit(id, 'right')
    },
    closeSplit: () => {
      tabManager?.closeSplit()
    },
    compareWith: (id) => {
      openCompareForTab(id)
    },
    rename: (id) => {
      if (shellWindow && !shellWindow.isDestroyed())
        shellWindow.webContents.send(TABS_CHANNELS.startRename, id)
    },
    duplicate: (path) => {
      void duplicateFile(path).then((target) => {
        if (target) openDocumentPath(target)
      })
    },
    copyText: (text) => clipboard.writeText(text),
    reveal: (path) => shell.showItemInFolder(path),
    openInTerminal: (filePath) => openTerminalDrawerAt(filePath),
    openDefault: (path) => {
      // a document tab is a document, never a program; keep it that way for a renamed one
      if (!isProgramFile(path)) void shell.openPath(path)
    },
    move: (id, toIndex) => tabManager?.reorderTab(id, toIndex),
    closeTabs: (ids) => void (tabManager && closeTabsInOrder(tabManager, ids)),
    reopenClosed: () => recentlyClosed.reopenNext(openDocumentPath, existsSync),
  }
}

function registerTabsIpc(): void {
  ipcMain.on(TABS_CHANNELS.chromePressed, (event) => broadcastChromePressed(event.sender))
  ipcMain.handle(SPLIT_CHANNELS.open, (_event, targetTabId: unknown, side: unknown) => {
    const id = typeof targetTabId === 'string' && targetTabId ? targetTabId : undefined
    const pane = side === 'left' || side === 'right' ? side : undefined
    return tabManager?.openSplit(id, pane) ?? null
  })
  ipcMain.handle(SPLIT_CHANNELS.close, () => {
    tabManager?.closeSplit()
  })
  ipcMain.handle(SPLIT_CHANNELS.swap, () => tabManager?.swapSplit() ?? null)
  ipcMain.on(SPLIT_CHANNELS.setRatio, (_event, ratio: unknown, commit: unknown) => {
    if (typeof ratio === 'number' && Number.isFinite(ratio)) {
      tabManager?.setSplitRatio(ratio, commit === true)
    }
  })
  ipcMain.handle(SPLIT_CHANNELS.setSyncScroll, (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return tabManager?.getSplitState() ?? null
    return tabManager?.setSplitSyncScroll(enabled) ?? null
  })
  ipcMain.handle(SPLIT_CHANNELS.focusPane, (_event, side: unknown) => {
    if (side === 'left' || side === 'right') tabManager?.focusSplitPane(side)
  })
  ipcMain.handle(SPLIT_CHANNELS.getState, () => tabManager?.getSplitState() ?? null)
  ipcMain.handle(TABS_CHANNELS.list, () => tabManager?.list() ?? [])
  ipcMain.handle(TABS_CHANNELS.activate, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) return
    tabManager?.activateTab(id)
  })
  ipcMain.handle(TABS_CHANNELS.close, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) return
    return tabManager?.closeTab(id)
  })
  ipcMain.handle(TABS_CHANNELS.reorder, (_event, id: string, toIndex: number) => {
    if (typeof id === 'string' && Number.isInteger(toIndex)) tabManager?.reorderTab(id, toIndex)
  })
  // "all tabs" overflow menu — native popup because the editors' WebContentsView
  // would cover any DOM dropdown the shell renderer draws below the tab strip
  ipcMain.handle(TABS_CHANNELS.showAppMenu, (_event, x: unknown, y: unknown) => {
    if (!shellWindow) return
    const appMenu = Menu.getApplicationMenu()
    if (!appMenu) return
    tabManager?.reportTopBarHotEdge({ pin: true })
    appMenu.popup({
      window: shellWindow,
      ...(typeof x === 'number' && typeof y === 'number'
        ? { x: Math.round(x), y: Math.round(y) }
        : {}),
      callback: () => {
        setImmediate(() => tabManager?.reportTopBarHotEdge({ pin: false }))
      },
    })
  })
  ipcMain.handle(TABS_CHANNELS.showMenu, (_event, x: unknown, y: unknown) => {
    if (!tabManager || !shellWindow) return
    const menu = Menu.buildFromTemplate(
      tabManager.list().map((tab) => ({
        label: tab.title,
        type: 'checkbox' as const,
        checked: tab.active,
        icon: menuIcons()[TAB_MENU_ICON[tab.kind]],
        click: () => tabManager?.activateTab(tab.id),
      })),
    )
    menu.popup({
      window: shellWindow,
      ...(typeof x === 'number' && typeof y === 'number'
        ? { x: Math.round(x), y: Math.round(y) }
        : {}),
    })
  })
  ipcMain.handle(TABS_CHANNELS.detach, (_event, id: unknown) => {
    if (typeof id !== 'string' || !tabManager?.canDetachTab(id)) return
    detachTabToWindow(id)
  })
  // drag-to-tear-off: the strip drives the window until the pointer lifts
  ipcMain.handle(TABS_CHANNELS.tearOff, (_event, id: unknown, x: unknown, y: unknown) => {
    if (typeof id !== 'string' || typeof x !== 'number' || typeof y !== 'number') return false
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false
    return tearOffTabToWindow(id, x, y)
  })
  ipcMain.on(TABS_CHANNELS.dragTornWindow, (_event, x: unknown, y: unknown) => {
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y))
      dragTornWindow(x, y)
  })
  ipcMain.handle(TABS_CHANNELS.dockTornWindow, (_event, index: unknown) => {
    const tab = takeTornTab()
    if (!tab) return
    ensureTabManager().attachTab(tab, typeof index === 'number' ? index : undefined)
  })
  ipcMain.handle(TABS_CHANNELS.endTornDrag, () => endTornDrag())
  ipcMain.on(TABS_CHANNELS.dockIndex, (_event, index: unknown) => {
    lastDockIndex = typeof index === 'number' && Number.isInteger(index) ? index : undefined
  })
  // per-tab context menu — native for the same reason as the tab list above
  ipcMain.handle(TABS_CHANNELS.showTabMenu, (_event, id: unknown, x: unknown, y: unknown) => {
    if (!tabManager || !shellWindow || typeof id !== 'string') return
    const allTabs = tabManager.list()
    const tab = allTabs.find((t) => t.id === id)
    if (!tab || tab.kind === 'home') return
    const template = tabMenuTemplate({
      tab,
      tabs: allTabs,
      canDetach: tabManager.canDetachTab(id),
      split: tabManager.getSplitState(),
      canSplitInWindow: allTabs.filter((t) => t.kind !== 'home').length >= 2,
      canCompare: tab.kind !== 'compare' && tab.kind !== 'terminal',
      fileExists: !!tab.filePath && existsSync(tab.filePath),
      canReopen: recentlyClosed.getEntries().length > 0,
      tm,
      actions: tabMenuActions(),
    })
    Menu.buildFromTemplate(template).popup({
      window: shellWindow,
      ...(typeof x === 'number' && typeof y === 'number'
        ? { x: Math.round(x), y: Math.round(y) }
        : {}),
    })
  })
  // "+" new-file menu — native for the same reason as the tab list above
  ipcMain.handle(TABS_CHANNELS.showNewMenu, (_event, x: unknown, y: unknown) => {
    if (!tabManager || !shellWindow) return
    const menu = Menu.buildFromTemplate([
      // enabled:false so pre-Sonoma macOS / Windows (no 'header' support) degrade
      // to an inert label instead of a clickable no-op item
      { label: tm('menuSectionNew'), type: 'header', enabled: false },
      {
        label: tm('menuNewDoc'),
        icon: menuIcons().docx,
        click: () => newDocTab(),
      },
      {
        label: tm('menuNewSheet'),
        icon: menuIcons().xlsx,
        click: () => void newSheetTab(),
      },
      {
        label: tm('menuNewSlide'),
        icon: menuIcons().pptx,
        click: () => newSlideTab(),
      },
      {
        label: tm('menuNewMarkdown'),
        icon: menuIcons().md,
        click: () => newMarkdownTab(),
      },
      {
        label: tm('menuNewHtml'),
        icon: menuIcons().html,
        click: () => newHtmlTab(),
      },
      {
        label: tm('menuNewWhiteboard'),
        icon: menuIcons().whiteboard,
        click: () => newWhiteboardTab(),
      },
      {
        label: tm('menuNewPdf'),
        icon: menuIcons().pdf,
        click: () => void newPdfTab(),
      },
      { type: 'separator' },
      { label: tm('menuOpen'), click: () => void openFileViaDialog() },
    ])
    menu.popup({
      window: shellWindow,
      ...(typeof x === 'number' && typeof y === 'number'
        ? { x: Math.round(x), y: Math.round(y) }
        : {}),
    })
  })
}

// ---- home menu ----

// (openFileViaDialog moved to menus.ts)

function buildHomeMenu(): void {
  const labels = appMenuLabels(currentLang())
  // macOS only: the application menu is spelled out so it can carry a
  // Settings entry of our own (role:'appMenu' is a fixed template)
  const appMenu = appMenuTemplate(process.platform, labels, {
    appLabel: app.name,
    extra: [settingsMenuItem(labels)],
  })
  const template: MenuItemConstructorOptions[] = [
    ...(appMenu ? [appMenu] : []),
    {
      label: tm('menuFile'),
      submenu: [
        { label: tm('menuSectionNew'), type: 'header', enabled: false },
        {
          label: tm('menuNewDoc'),
          accelerator: 'CmdOrCtrl+N',
          click: () => newDocTab(),
        },
        {
          label: tm('menuNewSheet'),
          click: () => void newSheetTab(),
        },
        { label: tm('menuNewSlide'), click: () => newSlideTab() },
        { label: tm('menuNewMarkdown'), click: () => newMarkdownTab() },
        { label: tm('menuNewHtml'), click: () => newHtmlTab() },
        { label: tm('menuNewWhiteboard'), click: () => newWhiteboardTab() },
        { label: tm('menuNewPdf'), click: () => void newPdfTab() },
        { type: 'separator' },
        {
          label: tm('menuOpen'),
          accelerator: 'CmdOrCtrl+O',
          click: () => void openFileViaDialog(),
        },
        { type: 'separator' },
        { role: 'close', label: tm('menuClose') },
      ],
    },
    viewMenuTemplate(),
    editMenuTemplate(process.platform, appMenuLabels(currentLang())),
    settingsMenuTemplate(labels),
    windowMenuTemplate(process.platform, appMenuLabels(currentLang())),
    {
      role: 'help',
      label: tm('menuHelp'),
      submenu: [
        { label: tm('menuUserGuide'), accelerator: 'F1', click: () => tabManager?.openHelpTab() },
        { type: 'separator' },
        { label: tm('thirdPartyNotices'), click: () => void openThirdPartyNotices() },
        { type: 'separator' },
        checkUpdatesMenuItem(appMenuLabels(currentLang())),
        aboutMenuItem(appMenuLabels(currentLang())),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---- pdf menu (pdf-main has no menu of its own; the shell owns pdf tabs, so it builds one) ----

function buildPdfMenu(): void {
  const labels = appMenuLabels(currentLang())
  // macOS only: the application menu is spelled out so it can carry a
  // Settings entry of our own (role:'appMenu' is a fixed template)
  const appMenu = appMenuTemplate(process.platform, labels, {
    appLabel: app.name,
    extra: [settingsMenuItem(labels)],
  })
  const template: MenuItemConstructorOptions[] = [
    ...(appMenu ? [appMenu] : []),
    {
      label: tm('menuFile'),
      submenu: [
        {
          label: tm('menuOpen'),
          accelerator: 'CmdOrCtrl+O',
          click: () => void openFileViaDialog(),
        },
        { type: 'separator' },
        {
          label: tm('backToHome'),
          accelerator: 'Shift+CmdOrCtrl+H',
          click: () => tabManager?.openHomeTab(),
        },
        { type: 'separator' },
        {
          label: tm('menuSave'),
          accelerator: 'CmdOrCtrl+S',
          click: () => {
            const tab = activePdfTarget()
            if (tab) void flushPdfSave(tab.webContents)
          },
        },
        {
          label: tm('menuSaveAs'),
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => void savePdfAs(),
        },
        { type: 'separator' },
        // local pdf2docx (P4): in-process PDFium wasm, no cloud counterpart
        {
          label: tm('menuExportDocx'),
          click: () => void exportPdfAsDocxLocal(),
        },
        // local pdf2pptx (P25): one slide per page, no cloud counterpart
        {
          label: tm('menuExportPptx'),
          click: () => void exportPdfAsPptxLocal(),
        },
        // local pdf2xlsx (P26): one worksheet per page, no cloud counterpart
        {
          label: tm('menuExportXlsx'),
          click: () => void exportPdfAsXlsxLocal(),
        },
        { type: 'separator' },
        {
          // the menu's discoverable find entry (issue #56 P1 #6): the item
          // carries the chord's accelerator, so the menu path and the ⌘F
          // path meet at the same find bar
          label: tm('menuFind'),
          accelerator: 'CmdOrCtrl+F',
          click: () => {
            const tab = activePdfTarget()
            if (tab) sendPdfFindRequest(tab.webContents)
          },
        },
        {
          label: tm('menuPrint'),
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            const tab = activePdfTarget()
            if (tab) sendPdfPrintRequest(tab.webContents)
          },
        },
        { type: 'separator' },
        {
          label: tm('menuClose'),
          accelerator: 'CmdOrCtrl+W',
          click: () => closeFocusedEditor(),
        },
      ],
    },
    editMenuTemplate(process.platform, appMenuLabels(currentLang())),
    settingsMenuTemplate(labels),
    windowMenuTemplate(process.platform, appMenuLabels(currentLang())),
    {
      role: 'help',
      label: tm('menuHelp'),
      submenu: [
        { label: tm('thirdPartyNotices'), click: () => void openThirdPartyNotices() },
        { type: 'separator' },
        checkUpdatesMenuItem(appMenuLabels(currentLang())),
        aboutMenuItem(appMenuLabels(currentLang())),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---- markdown menu (markdown-main has no menu of its own; the shell owns markdown tabs) ----

function buildMarkdownMenu(): void {
  const labels = appMenuLabels(currentLang())
  // macOS only: the application menu is spelled out so it can carry a
  // Settings entry of our own (role:'appMenu' is a fixed template)
  const appMenu = appMenuTemplate(process.platform, labels, {
    appLabel: app.name,
    extra: [settingsMenuItem(labels)],
  })
  const template: MenuItemConstructorOptions[] = [
    ...(appMenu ? [appMenu] : []),
    {
      label: tm('menuFile'),
      submenu: [
        {
          label: tm('menuOpen'),
          accelerator: 'CmdOrCtrl+O',
          click: () => void openFileViaDialog(),
        },
        { type: 'separator' },
        {
          label: tm('backToHome'),
          accelerator: 'Shift+CmdOrCtrl+H',
          click: () => tabManager?.openHomeTab(),
        },
        { type: 'separator' },
        {
          label: tm('menuSave'),
          accelerator: 'CmdOrCtrl+S',
          click: () => {
            const tab = activeMarkdownTarget()
            if (tab) void requestMarkdownSave(tab.webContents, 'save')
          },
        },
        {
          label: tm('menuSaveAs'),
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => {
            const tab = activeMarkdownTarget()
            if (tab) void requestMarkdownSave(tab.webContents, 'saveAs')
          },
        },
        { type: 'separator' },
        {
          label: tm('menuExportDocx'),
          click: () => {
            const tab = activeMarkdownTarget()
            if (tab) sendMarkdownExportRequest(tab.webContents, 'docx')
          },
        },
        {
          label: tm('menuExportPdf'),
          click: () => {
            const tab = activeMarkdownTarget()
            if (tab) sendMarkdownExportRequest(tab.webContents, 'pdf')
          },
        },
        {
          label: tm('menuExportImages'),
          click: () => {
            const tab = activeMarkdownTarget()
            if (tab) sendMarkdownExportRequest(tab.webContents, 'png')
          },
        },
        {
          label: tm('menuOpenInDocs'),
          click: () => {
            const tab = activeMarkdownTarget()
            if (tab) sendMarkdownExportRequest(tab.webContents, 'docs')
          },
        },
        { type: 'separator' },
        {
          label: tm('menuPrint'),
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            const tab = activeMarkdownTarget()
            if (tab) sendMarkdownPrintRequest(tab.webContents)
          },
        },
        { type: 'separator' },
        {
          label: tm('menuClose'),
          accelerator: 'CmdOrCtrl+W',
          click: () => closeFocusedEditor(),
        },
      ],
    },
    editMenuTemplate(process.platform, appMenuLabels(currentLang())),
    settingsMenuTemplate(labels),
    windowMenuTemplate(process.platform, appMenuLabels(currentLang())),
    {
      role: 'help',
      label: tm('menuHelp'),
      submenu: [
        { label: tm('thirdPartyNotices'), click: () => void openThirdPartyNotices() },
        { type: 'separator' },
        checkUpdatesMenuItem(appMenuLabels(currentLang())),
        aboutMenuItem(appMenuLabels(currentLang())),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ---- html menu (html-main has no menu of its own; the shell owns html tabs) ----

function buildHtmlMenu(): void {
  const labels = appMenuLabels(currentLang())
  // macOS only: the application menu is spelled out so it can carry a
  // Settings entry of our own (role:'appMenu' is a fixed template)
  const appMenu = appMenuTemplate(process.platform, labels, {
    appLabel: app.name,
    extra: [settingsMenuItem(labels)],
  })
  const template: MenuItemConstructorOptions[] = [
    ...(appMenu ? [appMenu] : []),
    {
      label: tm('menuFile'),
      submenu: [
        {
          label: tm('menuOpen'),
          accelerator: 'CmdOrCtrl+O',
          click: () => void openFileViaDialog(),
        },
        { type: 'separator' },
        {
          label: tm('backToHome'),
          accelerator: 'Shift+CmdOrCtrl+H',
          click: () => tabManager?.openHomeTab(),
        },
        { type: 'separator' },
        {
          label: tm('menuSave'),
          accelerator: 'CmdOrCtrl+S',
          click: () => {
            const tab = activeHtmlTarget()
            if (tab) void requestHtmlSave(tab.webContents, 'save')
          },
        },
        {
          label: tm('menuSaveAs'),
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => {
            const tab = activeHtmlTarget()
            if (tab) void requestHtmlSave(tab.webContents, 'saveAs')
          },
        },
        { type: 'separator' },
        {
          label: tm('menuExportDocx'),
          click: () => {
            const tab = activeHtmlTarget()
            if (tab) sendHtmlExportRequest(tab.webContents, 'docx')
          },
        },
        {
          label: tm('menuExportPdf'),
          click: () => {
            const tab = activeHtmlTarget()
            if (tab) sendHtmlExportRequest(tab.webContents, 'pdf')
          },
        },
        {
          label: tm('menuExportHtml'),
          click: () => {
            const tab = activeHtmlTarget()
            if (tab) sendHtmlExportRequest(tab.webContents, 'html')
          },
        },
        { type: 'separator' },
        {
          label: tm('menuPrint'),
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            const tab = activeHtmlTarget()
            if (tab) sendHtmlPrintRequest(tab.webContents)
          },
        },
        { type: 'separator' },
        {
          label: tm('menuClose'),
          accelerator: 'CmdOrCtrl+W',
          click: () => closeFocusedEditor(),
        },
      ],
    },
    editMenuTemplate(process.platform, appMenuLabels(currentLang())),
    settingsMenuTemplate(labels),
    windowMenuTemplate(process.platform, appMenuLabels(currentLang())),
    {
      role: 'help',
      label: tm('menuHelp'),
      submenu: [
        { label: tm('thirdPartyNotices'), click: () => void openThirdPartyNotices() },
        { type: 'separator' },
        checkUpdatesMenuItem(appMenuLabels(currentLang())),
        aboutMenuItem(appMenuLabels(currentLang())),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * Save As for pdf tabs: write pending edits to the picked path only, then open the copy.
 * Non-destructive: the original file is never written, and a cancelled dialog changes
 * nothing on disk (dialog first, no flush into the source).
 */
/** In-flight guard (same pattern as exportPdfAsDocxLocal): a re-trigger while the dialog
    or write is active must not start a second flow that overwrites the first one's
    waiter/target grant or clears its autosave pause early */
let savingPdfAs = false

async function savePdfAs(tab = activePdfTarget()): Promise<void> {
  const host = pdfHostWindow(tab)
  if (!tab?.filePath || !host || savingPdfAs) return
  savingPdfAs = true
  // Pause renderer autosave for the whole flow: the dialog blurs the window, and a
  // blur-triggered autosave would write the pending edits into the original file
  setPdfSaveAsInFlight(tab.webContents, true)
  try {
    const picked = await showSaveDialogWithMemory(dialog, host, {
      defaultPath: tab.filePath,
      filters: [{ name: tm('filterPdf'), extensions: ['pdf'] }],
    })
    const target = pdfSaveAsTarget(picked, tab.filePath)
    if (!target) return
    if (pdfIsDirty(tab.webContents.id)) {
      // Renderer applies its pending edits onto the source bytes; the pdf main
      // process writes the result to the picked path only
      if (!(await requestPdfSaveAs(tab.webContents, target))) return
    } else {
      // No pending edits → a byte-identical copy
      await atomicCopyFile(tab.filePath, target)
    }
    openDocumentPath(target)
  } catch (err) {
    console.error('[shell] pdf save as failed:', err)
    showErrorDialog(host, tm('errPdfSaveAsFailed'), err)
  } finally {
    savingPdfAs = false
    setPdfSaveAsInFlight(tab.webContents, false)
  }
}

/**
 * In-flight guard: covers the whole flow (dialogs included) so re-triggering
 * from the menu can never start a second conversion
 */
let exportingPdfDocx = false

/**
 * Export as Word for pdf tabs, fully local (pdf2docx P4): flush pending
 * edits, pick the destination, convert in-process via PDFium wasm, write the
 * file and open it in a Docs tab. No login, no credits.
 */
async function exportPdfAsDocxLocal(format: 'docx' | 'md' | 'html' = 'docx'): Promise<void> {
  const tab = activePdfTarget()
  const host = pdfHostWindow(tab)
  if (!tab?.filePath || !host) return
  if (exportingPdfDocx) {
    void dialog.showMessageBox(host, {
      type: 'info',
      message: tm('pdfDocxBusyMsg'),
    })
    return
  }
  exportingPdfDocx = true
  try {
    if (!(await flushPdfSave(tab.webContents, true))) return
    const picked = await showSaveDialogWithMemory(dialog, host, {
      defaultPath: tab.filePath.replace(/\.pdf$/i, `.${format}`),
      filters: [
        format === 'docx'
          ? { name: tm('filterWord'), extensions: ['docx'] }
          : format === 'md'
            ? { name: 'Markdown', extensions: ['md'] }
            : { name: tm('filterHtml'), extensions: ['html'] },
      ],
    })
    if (picked.canceled || !picked.filePath) return
    // If the destination is already open in a docs tab, close it first (its
    // normal unsaved-changes guard applies) so the converted file opens fresh
    // instead of leaving a stale tab whose next save would clobber the result.
    const findStaleTab = () =>
      format === 'docx'
        ? tabManager?.findDocsTabByPath(picked.filePath)
        : format === 'md'
          ? tabManager?.findMarkdownTabByPath(picked.filePath)
          : tabManager?.findHtmlTabByPath(picked.filePath)
    const staleTabId = findStaleTab()
    if (staleTabId) {
      await tabManager?.closeTab(staleTabId)
      tabManager?.activateTab(tab.id)
      if (findStaleTab()) return
    }
    host.setProgressBar(2)
    // encrypted PDFs prompt for the password (P23), looping on wrong entries;
    // null result = user cancelled the prompt → abort silently
    const pdfPath = tab.filePath
    const result = await convertPdfFileToDocxLocalWithPrompt(
      pdfPath,
      (retry) =>
        promptPdfPassword(host, {
          fileName: basename(pdfPath),
          retry,
          busy: false,
          lang: currentLang(),
          strings: {
            title: tm('pdfPwdTitle'),
            prompt: tm('pdfPwdPrompt'),
            retryPrompt: tm('pdfPwdRetryPrompt'),
            ok: tm('pdfPwdOk'),
            cancel: tm('btnCancel'),
            verifying: tm('pdfPwdVerifying'),
            label: tm('pdfPwdLabel'),
            placeholder: tm('pdfPwdPlaceholder'),
            show: tm('pdfPwdShow'),
            hide: tm('pdfPwdHide'),
          },
        }),
      (page, total) => {
        if (host && !host.isDestroyed() && total > 0) {
          host.setProgressBar(page / total)
        }
      },
    )
    if (result === null) return
    if (format === 'docx') await atomicWriteFile(picked.filePath, result.docx)
    else await exportDocxBytesHeadless(result.docx, picked.filePath, format, basename(pdfPath))

    // degrade transparency (plan §7.6 dual-track split): whole scan → say so
    // once; individual image-fallback pages → name them;
    // OCR-recovered scans ('ocr') are SUCCESSES — announce the recovery (the
    // user should proofread machine-read text), never the image-export notice
    const ocrPages = result.pageResults.filter((r) => r.status === 'ocr').map((r) => r.page)
    const imagePages = result.pageResults
      .filter((r) => r.status !== 'ok' && r.status !== 'ocr')
      .map((r) => r.page)
    // Markdown cannot carry the image fallback, so for it those pages are
    // missing rather than "exported as images"; HTML keeps them like Word
    const imagesLost = format === 'md'
    // scannedDocument means "mostly scanned"; for Markdown only a document
    // where every page is an unrecognized scan is really empty (degraded
    // pages had text, so even a fully degraded file is reported page by page)
    const nothingLeft = imagesLost
      ? result.pageResults.every((r) => r.status === 'scanned')
      : result.scannedDocument
    if (nothingLeft) {
      await dialog.showMessageBox(host, {
        type: 'info',
        message: tm(imagesLost ? 'pdfMdLocalMissingMsg' : 'pdfDocxLocalScannedMsg'),
        detail: tm(imagesLost ? 'pdfMdLocalScannedDetail' : 'pdfDocxLocalScannedDetail'),
      })
    } else if (imagePages.length > 0 && ocrPages.length > 0) {
      // mixed documents surface BOTH facts in one dialog: which pages shipped
      // as images and which carry machine-read text the user should proofread
      await dialog.showMessageBox(host, {
        type: 'info',
        message: tm(imagesLost ? 'pdfMdLocalMissingMsg' : 'pdfDocxLocalDegradedMsg'),
        detail:
          tm(imagesLost ? 'pdfMdLocalDroppedDetail' : 'pdfDocxLocalDegradedDetail', {
            pages: imagePages.join(', '),
          }) +
          '\n\n' +
          tm('pdfDocxLocalOcrDetail', { pages: ocrPages.join(', ') }),
      })
    } else if (imagePages.length > 0) {
      await dialog.showMessageBox(host, {
        type: 'info',
        message: tm(imagesLost ? 'pdfMdLocalMissingMsg' : 'pdfDocxLocalDegradedMsg'),
        detail: tm(imagesLost ? 'pdfMdLocalDroppedDetail' : 'pdfDocxLocalDegradedDetail', {
          pages: imagePages.join(', '),
        }),
      })
    } else if (ocrPages.length > 0) {
      await dialog.showMessageBox(host, {
        type: 'info',
        message: tm('pdfDocxLocalOcrMsg'),
        detail: tm('pdfDocxLocalOcrDetail', { pages: ocrPages.join(', ') }),
      })
    }
    openDocumentPath(picked.filePath)
  } catch (err) {
    if (host && !host.isDestroyed()) {
      // structured load failures (P22): password-protected / damaged PDFs get
      // a human-readable explanation instead of the raw PDFium error string
      const detail =
        err instanceof PdfLoadError
          ? err.code === 'password-required'
            ? tm('pdfDocxLocalEncryptedDetail')
            : err.code === 'unsupported'
              ? // certificate-based or otherwise unsupported security (FPDF
                // error 5): a hard PDFium boundary — no password can open it
                // locally, so the message must NOT suggest one (P24 C)
                tm('pdfDocxLocalUnsupportedEncDetail')
              : tm('pdfDocxLocalCorruptDetail')
          : err instanceof Error
            ? err.message
            : String(err)
      void dialog.showMessageBox(host, {
        type: 'error',
        message: tm(format === 'docx' ? 'pdfDocxFailedMsg' : 'pdfConvertFailedMsg'),
        detail,
      })
    }
  } finally {
    // the prompt window may still be open when the loop exits through cancel
    // or a non-password error thrown mid-retry
    closePdfPasswordDialog()
    exportingPdfDocx = false
    if (host && !host.isDestroyed()) host.setProgressBar(-1)
  }
}

/**
 * Markdown / HTML come out of the Word reconstruction: the in-memory .docx
 * is parked in a temp dir and the hidden Docs exporter serializes it.
 */
async function exportDocxBytesHeadless(
  docx: Uint8Array,
  outPath: string,
  format: 'md' | 'html',
  sourceName: string,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'genoffice-pdf-convert-'))
  try {
    const docxPath = join(dir, sourceName.replace(/\.pdf$/i, '') + '.docx')
    await atomicWriteFile(docxPath, docx)
    await exportDocsHeadless(docxPath, outPath, format)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * Export as PowerPoint for pdf tabs, fully local (pdf2pptx P25): flush
 * pending edits, pick the destination, convert in-process via PDFium wasm,
 * write the file and open it in a Slides tab. No login, no credits. Shares
 * the in-flight guard with the Word exports so pdfium never runs two
 * conversions at once.
 */
async function exportPdfAsPptxLocal(): Promise<void> {
  const tab = activePdfTarget()
  const host = pdfHostWindow(tab)
  if (!tab?.filePath || !host) return
  if (exportingPdfDocx) {
    void dialog.showMessageBox(host, {
      type: 'info',
      message: tm('pdfPptxBusyMsg'),
    })
    return
  }
  exportingPdfDocx = true
  try {
    if (!(await flushPdfSave(tab.webContents, true))) return
    const picked = await showSaveDialogWithMemory(dialog, host, {
      defaultPath: tab.filePath.replace(/\.pdf$/i, '.pptx'),
      filters: [{ name: tm('filterPpt'), extensions: ['pptx'] }],
    })
    if (picked.canceled || !picked.filePath) return
    // same stale-tab handling as the Word export (see exportPdfAsDocxLocal),
    // against the slides tab that may already show the destination file
    const staleTabId = tabManager?.findSlidesTabByPath(picked.filePath)
    if (staleTabId) {
      await tabManager?.closeTab(staleTabId)
      tabManager?.activateTab(tab.id)
      if (tabManager?.findSlidesTabByPath(picked.filePath)) return
    }
    host.setProgressBar(2)
    // encrypted PDFs prompt for the password (P23), looping on wrong entries;
    // null result = user cancelled the prompt → abort silently
    const pdfPath = tab.filePath
    const result = await convertPdfFileToPptxLocalWithPrompt(
      pdfPath,
      (retry) =>
        promptPdfPassword(host, {
          fileName: basename(pdfPath),
          retry,
          busy: false,
          lang: currentLang(),
          strings: {
            title: tm('pdfPwdTitle'),
            prompt: tm('pdfPwdPrompt'),
            retryPrompt: tm('pdfPwdRetryPrompt'),
            ok: tm('pdfPwdOk'),
            cancel: tm('btnCancel'),
            verifying: tm('pdfPwdVerifying'),
            label: tm('pdfPwdLabel'),
            placeholder: tm('pdfPwdPlaceholder'),
            show: tm('pdfPwdShow'),
            hide: tm('pdfPwdHide'),
          },
        }),
      (page, total) => {
        if (host && !host.isDestroyed() && total > 0) {
          host.setProgressBar(page / total)
        }
      },
    )
    if (result === null) return
    await atomicWriteFile(picked.filePath, result.pptx)

    // degrade transparency (same split as the Word export): whole scan vs
    // individual image-fallback pages
    const imagePages = result.pageResults.filter((r) => r.status !== 'ok').map((r) => r.page)
    if (result.scannedDocument) {
      await dialog.showMessageBox(host, {
        type: 'info',
        message: tm('pdfDocxLocalScannedMsg'),
        detail: tm('pdfPptxLocalScannedDetail'),
      })
    } else if (imagePages.length > 0) {
      await dialog.showMessageBox(host, {
        type: 'info',
        message: tm('pdfDocxLocalDegradedMsg'),
        detail: tm('pdfDocxLocalDegradedDetail', { pages: imagePages.join(', ') }),
      })
    }
    openDocumentPath(picked.filePath)
  } catch (err) {
    if (host && !host.isDestroyed()) {
      // structured load failures (P22): same explanations as the Word export
      const detail =
        err instanceof PdfLoadError
          ? err.code === 'password-required'
            ? tm('pdfDocxLocalEncryptedDetail')
            : err.code === 'unsupported'
              ? tm('pdfDocxLocalUnsupportedEncDetail')
              : tm('pdfDocxLocalCorruptDetail')
          : err instanceof Error
            ? err.message
            : String(err)
      void dialog.showMessageBox(host, {
        type: 'error',
        message: tm('pdfPptxFailedMsg'),
        detail,
      })
    }
  } finally {
    closePdfPasswordDialog()
    exportingPdfDocx = false
    if (host && !host.isDestroyed()) host.setProgressBar(-1)
  }
}

/**
 * Export as Excel for pdf tabs, fully local (pdf2xlsx P26): flush pending
 * edits, pick the destination, convert in-process via PDFium wasm, write the
 * file and open it in a Sheets tab. No login, no credits. Shares the
 * in-flight guard with the Word/PowerPoint exports so pdfium never runs two
 * conversions at once.
 */
async function exportPdfAsXlsxLocal(): Promise<void> {
  const tab = activePdfTarget()
  const host = pdfHostWindow(tab)
  if (!tab?.filePath || !host) return
  if (exportingPdfDocx) {
    void dialog.showMessageBox(host, {
      type: 'info',
      message: tm('pdfXlsxBusyMsg'),
    })
    return
  }
  exportingPdfDocx = true
  try {
    if (!(await flushPdfSave(tab.webContents, true))) return
    const picked = await showSaveDialogWithMemory(dialog, host, {
      defaultPath: tab.filePath.replace(/\.pdf$/i, '.xlsx'),
      filters: [{ name: tm('filterExcel'), extensions: ['xlsx'] }],
    })
    if (picked.canceled || !picked.filePath) return
    // same stale-tab handling as the Word export (see exportPdfAsDocxLocal),
    // against the sheets tab that may already show the destination file
    const staleTabId = tabManager?.findSheetsTabByPath(picked.filePath)
    if (staleTabId) {
      await tabManager?.closeTab(staleTabId)
      tabManager?.activateTab(tab.id)
      if (tabManager?.findSheetsTabByPath(picked.filePath)) return
    }
    host.setProgressBar(2)
    // encrypted PDFs prompt for the password (P23), looping on wrong entries;
    // null result = user cancelled the prompt → abort silently
    const pdfPath = tab.filePath
    const result = await convertPdfFileToXlsxLocalWithPrompt(
      pdfPath,
      (retry) =>
        promptPdfPassword(host, {
          fileName: basename(pdfPath),
          retry,
          busy: false,
          lang: currentLang(),
          strings: {
            title: tm('pdfPwdTitle'),
            prompt: tm('pdfPwdPrompt'),
            retryPrompt: tm('pdfPwdRetryPrompt'),
            ok: tm('pdfPwdOk'),
            cancel: tm('btnCancel'),
            verifying: tm('pdfPwdVerifying'),
            label: tm('pdfPwdLabel'),
            placeholder: tm('pdfPwdPlaceholder'),
            show: tm('pdfPwdShow'),
            hide: tm('pdfPwdHide'),
          },
        }),
      (page, total) => {
        if (host && !host.isDestroyed() && total > 0) {
          host.setProgressBar(page / total)
        }
      },
    )
    if (result === null) return
    await atomicWriteFile(picked.filePath, result.xlsx)

    // degrade transparency: pages that could not become cells got a notice
    // row on their worksheet instead of an image (a spreadsheet has none)
    const noticePages = result.pageResults.filter((r) => r.status !== 'ok').map((r) => r.page)
    if (result.scannedDocument) {
      await dialog.showMessageBox(host, {
        type: 'info',
        message: tm('pdfDocxLocalScannedMsg'),
        detail: tm('pdfXlsxLocalScannedDetail'),
      })
    } else if (noticePages.length > 0) {
      await dialog.showMessageBox(host, {
        type: 'info',
        message: tm('pdfXlsxLocalSkippedMsg'),
        detail: tm('pdfXlsxLocalSkippedDetail', { pages: noticePages.join(', ') }),
      })
    }
    openDocumentPath(picked.filePath)
  } catch (err) {
    if (host && !host.isDestroyed()) {
      // structured load failures (P22): same explanations as the Word export
      const detail =
        err instanceof PdfLoadError
          ? err.code === 'password-required'
            ? tm('pdfDocxLocalEncryptedDetail')
            : err.code === 'unsupported'
              ? tm('pdfDocxLocalUnsupportedEncDetail')
              : tm('pdfDocxLocalCorruptDetail')
          : err instanceof Error
            ? err.message
            : String(err)
      void dialog.showMessageBox(host, {
        type: 'error',
        message: tm('pdfXlsxFailedMsg'),
        detail,
      })
    }
  } finally {
    closePdfPasswordDialog()
    exportingPdfDocx = false
    if (host && !host.isDestroyed()) host.setProgressBar(-1)
  }
}

// The pdf renderer's converter dropdown funnels into the same local conversion
// flows as the File menu items (dialogs, password prompt, in-flight guard included)
ipcMain.handle(PDF_CHANNELS.convertOffice, async (e, format: unknown) => {
  // only the active pdf tab may trigger a conversion (its file is the source)
  if (activePdfTarget()?.webContents.id !== e.sender.id) return
  if (format === 'docx' || format === 'md' || format === 'html') await exportPdfAsDocxLocal(format)
  else if (format === 'xlsx') await exportPdfAsXlsxLocal()
  else if (format === 'pptx') await exportPdfAsPptxLocal()
})

function openThirdPartyNotices(): Promise<string> {
  const path = app.isPackaged
    ? join(process.resourcesPath, 'THIRD-PARTY-NOTICES.txt')
    : join(app.getAppPath(), 'build', 'THIRD-PARTY-NOTICES.txt')
  return shell.openPath(path)
}

/** every module's File menu gets a way back to the launcher */
// (installBackToHomeItems moved to menus.ts)

/** The Settings view lives in the Home tab, so every app's menu points here:
 *  ⌘, lands on it from anywhere in the suite. The window comes back first if
 *  it was hidden or minimized, and asking again re-opens the same panel —
 *  the renderer keeps one. */
function openSettingsView(): void {
  const win = shellWindow ?? BrowserWindow.getFocusedWindow()
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  tabManager?.openHomeTab()
  win.webContents.send(HOME_CHANNELS.openSettings, { section: 'aiModel' })
}

// (installDockMenu moved to menus.ts)

// On mainland-China networks the main process's Node fetch (undici) bypasses the system proxy,
// so direct calls to overseas LLM/image-search APIs time out or get region-blocked (403).
// Prefer proxy env vars (terminal launch); a packaged app launched from Finder inherits no shell
// env vars, so fall back to the system HTTP proxy. The renderer uses Chromium's system proxy and
// is unaffected. Same bootstrap as slides-main startSlidesStandalone.
// awaited by login IPC so the first status probe / login click cannot race the proxy resolution
let proxyBootstrap: Promise<void> = Promise.resolve()

async function installMainProcessProxy(): Promise<void> {
  let proxyUrl = [
    process.env.HTTPS_PROXY,
    process.env.https_proxy,
    process.env.HTTP_PROXY,
    process.env.http_proxy,
    process.env.ALL_PROXY,
    process.env.all_proxy,
  ].find((v) => v && /^https?:\/\//.test(v))
  if (!proxyUrl) {
    try {
      // PAC/rule proxies answer per-host: probe the host the login flow, the
      // Genspark LLM proxy and the gsk CLI actually target
      const resolved = await session.defaultSession.resolveProxy('https://www.genspark.ai/')
      const m = /PROXY\s+([^;\s]+)/.exec(resolved)
      if (m) proxyUrl = `http://${m[1]}`
    } catch {
      /* no system proxy */
    }
  }
  if (!proxyUrl) return
  // spawned gsk CLI children (login/search/…) do their own fetch and never see
  // the dispatcher below — forward the proxy to them via env
  setGskProxyUrl(proxyUrl)
  try {
    const { setGlobalDispatcher } = await import('undici')
    // loopback stays direct: a Custom provider on 127.0.0.1 must not ride
    // the proxy as an absolute-form request (genoffice#2084)
    setGlobalDispatcher(await createMainProcessProxyDispatcher(proxyUrl))
    // strip user:pass credentials before logging
    console.log('[proxy] main-process fetch via', proxyUrl.replace(/\/\/[^@/]*@/, '//***@'))
  } catch (e) {
    console.warn('[proxy] failed to set proxy dispatcher:', e)
  }
}

// ---- lifecycle (the shell is the only owner) ----

let pendingLaunchPaths = collectLaunchPaths(process.argv)
let controlServer: ControlServer | null = null

// show() does not un-minimize, and on macOS ⌘W destroys the shell window while the
// app keeps running — either way a file opened from Finder would land out of sight.
// revealShellWindow moved to window-lifecycle.ts (shellWindowDeps)

function openLaunchPaths(paths: readonly string[]): void {
  let opened = false
  for (const filePath of paths) opened = openDocumentPath(filePath) || opened
  if (!opened) tabManager?.openHomeTab()
}

// On macOS a file opened from Finder is not in argv; it arrives via the open-file event (before ready).
// If another instance already holds the lock, this process exits, and the path must ride along in
// the lock request's additionalData to the surviving instance — so the lock request is deferred
// until ready, after the path is known.
app.on('open-file', (event, filePath) => {
  event.preventDefault()
  if (!app.isReady()) {
    if (!pendingLaunchPaths.includes(filePath)) pendingLaunchPaths.push(filePath)
    return
  }
  revealShellWindow()
  openLaunchPaths([filePath])
})

function handleSecondInstanceArgs(argv: readonly string[], additionalData: unknown): void {
  // a genoffice:// launch on Windows/Linux arrives as a plain argv entry;
  // several protocol launches can queue up in one argv, all in order
  const links = deepLinksFromArgv(argv)
    .map(parseDeepLink)
    .filter((payload): payload is DeepLinkPayload => payload !== null)
  if (links.length > 0) {
    for (const payload of links) deliverDeepLink(payload)
    return
  }
  const paths = collectLaunchPaths(argv, additionalData)
  revealShellWindow()
  openLaunchPaths(paths)
}

app.on('second-instance', (_event, argv, _cwd, additionalData) => {
  handleSecondInstanceArgs(argv, additionalData)
})

// macOS deep links arrive via open-url (possibly before ready; the listener
// queues through sendToShellRenderer); win/linux links ride argv instead.
installDeepLinkListener(deliverDeepLink)

installNavigationGuard(app)
installContextMenu(app, () => contextMenuLabels(currentLang()))
registerAiIpc()
registerAiNamingIpc(() => currentLang())
const openHomeSettings = (section: 'aiModel' | 'skills' | 'aiPet' | 'butler'): void => {
  const win = shellWindow
  if (!win || win.isDestroyed()) return
  // the request may come from a detached window or while the shell is minimized
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  tabManager?.openHomeTab()
  win.webContents.send(HOME_CHANNELS.openSettings, { section })
}
ipcMain.handle('ai:open-model-settings', () => openHomeSettings('aiModel'))
ipcMain.handle('ai:open-skills-settings', () => openHomeSettings('skills'))
ipcMain.handle(HOME_CHANNELS.openAiPetSettings, () => openHomeSettings('aiPet'))
registerProjectIpc()
registerDocsIpc()
registerHomeIpc()
registerIntegrationsIpc({
  settingsPath: APP_SETTINGS_PATH,
  window: () => shellWindow,
  cliDir: app.isPackaged
    ? join(process.resourcesPath, 'cli')
    : join(APPS_ROOT, '..', 'packages', 'cli', 'bin'),
  skillPath: app.isPackaged
    ? join(process.resourcesPath, 'cli', 'skills', 'genoffice', 'SKILL.md')
    : join(APPS_ROOT, '..', 'skills', 'genoffice', 'SKILL.md'),
  cliPackageJson: app.isPackaged
    ? join(process.resourcesPath, 'cli', 'package.json')
    : join(APPS_ROOT, '..', 'packages', 'cli', 'package.json'),
  recommendedSkillsDir: app.isPackaged
    ? join(process.resourcesPath, 'cli', 'skills', 'recommended')
    : join(APPS_ROOT, '..', 'skills', 'recommended'),
})
registerTabsIpc()
// the desktop tab strip's two actions (activate/close) route to the shell's
// tabs or the detached editor windows by id, the same ids home:tabs-changed pushes
registerHomeTabsIpc({
  getTabManager: () => tabManager,
  listDetached: detachedOpenDocuments,
  isDetachedTab: isDetachedTabId,
  activateDetachedTab: activateDetached,
  closeDetachedTab: requestDetachedClose,
})
// the surface context's one source, shared by the home:surface-tabs channel
// and the shell operator tools' list_tabs (one truth for both): the shell
// strip's tabs, then the detached editor windows. The detached enumeration is
// the lean one — no per-window dirty query, a round trip every window answers
// over IPC that the surface reads none of, and this pull rides every send.
const surfaceTabsSource = (): SurfaceContextDeps => ({
  listTabs: async () => [
    ...(tabManager?.list() ?? []).map((tab) => ({
      id: tab.id,
      kind: tab.kind,
      title: tab.title,
      active: tab.active,
      ...(tab.filePath !== undefined ? { filePath: tab.filePath } : {}),
    })),
    ...(await detachedOpenDocuments({ dirty: false })).map((doc) => ({
      id: doc.id,
      kind: doc.kind,
      title: doc.title,
      active: doc.active,
      ...(doc.filePath !== undefined ? { filePath: doc.filePath } : {}),
      detached: true,
    })),
  ],
  urlOf: urlOfWith(
    (tabId) => tabManager?.webContentsForTab(tabId) ?? detachedWebContentsFor(tabId),
    (chrome) => browserModule.browserTabUrlOf(chrome),
  ),
  selectionOf: (tabId) => {
    const wc = tabManager?.webContentsForTab(tabId) ?? detachedWebContentsFor(tabId)
    return wc && !wc.isDestroyed() ? selectionForWebContents(wc.id) : undefined
  },
})
// the surface context (`home:surface-tabs`): both panel mounts pull this
// before every send to feed the agent loop's "current surface" prompt
// section. No sender gate here, on purpose: the channel only answers the open
// tabs' titles, paths and URLs — rows the desktop's own tab strips already
// render to whoever is at the machine — and every webContents in this process
// is the app's own code (the browser page views run sandboxed, without this
// bridge). The channels that ACT (browserskill:execute) keep their panel
// sender gate.
ipcMain.handle(HOME_CHANNELS.surfaceTabs, () => collectSurfaceTabs(surfaceTabsSource()))
// The docs app's reserved AI slot (hosted): its renderer reports the slot's
// live rect here (view-local px) on mount, on resize, when the drawer flips
// and when asked (`docs:ai-slot-rect-request`); the TabManager converts it
// to window px — and drops it unless the sender is the ACTIVE docs tab's
// view (a background tab's, a detached window's or any other renderer's
// layout is not the surface the drawer docks into). The drawer overlay fits
// exactly the accepted slot while a docs tab is active. Shape-validated
// whole — a malformed payload is dropped, never half-applied.
ipcMain.on('docs:ai-slot-rect', (event, raw: unknown) => {
  const wc = event.sender
  if (!wc || wc.isDestroyed()) return
  const r = raw as { x?: unknown; y?: unknown; width?: unknown; height?: unknown }
  if (!r || typeof r.x !== 'number' || typeof r.y !== 'number') return
  if (typeof r.width !== 'number' || typeof r.height !== 'number') return
  if (!Number.isFinite(r.x) || !Number.isFinite(r.y)) return
  if (!Number.isFinite(r.width) || !Number.isFinite(r.height)) return
  tabManager?.reportAiSlotRect(wc, { x: r.x, y: r.y, width: r.width, height: r.height })
})
/**
 * The renderers allowed to summon the global drawer and forward asks
 * (MED-3 / LOW-8): the shell's own renderer plus every hosted app-tab
 * renderer — the strip's tabs and the detached editor windows. Browser page
 * views never qualify.
 */
const isAppRendererSender = async (sender: WebContents): Promise<boolean> => {
  const shellWc = shellWindow && !shellWindow.isDestroyed() ? shellWindow.webContents : null
  if (shellWc && shellWc === sender) return true
  const manager = tabManager
  if (manager?.list().some((tab) => manager.webContentsForTab(tab.id) === sender)) return true
  for (const doc of await detachedOpenDocuments()) {
    if (detachedWebContentsFor(doc.id) === sender) return true
  }
  return false
}

// hosted apps summon the global drawer here: their own AI panel is suppressed
// while the shell hosts them (the dock is the one AI face), so their open
// affordances — toolbar button, shortcut, View menu — route to this handler
// and the shell reveals itself with the drawer open. Sender-gated to the
// hosted app renderers (LOW-8): a page view cannot summon the drawer
ipcMain.handle('docs:open-global-ai', async (event) => {
  if (!(await isAppRendererSender(event.sender))) return false
  revealShellWindow()
  const settingsPath = APP_SETTINGS_PATH()
  const current = readAiDock(settingsPath)
  writeAppSetting(
    settingsPath,
    AI_DOCK_KEY,
    normalizeAiDock({
      width: current.width,
      collapsed: false,
      petPos: current.petPos,
      panelPos: current.panelPos,
    }),
  )
  return true
})
// the workbench's dock and stage channels: the docked AI panel's prefs
// (app-settings.json `aiDock`) and the renderer's measured content-stage rect
// the dock-nav intent routed while Home's renderer was still mounting (its
// `home:dock-nav` listener not yet armed); drained by Home's mount-time pull
let pendingDockNav: DockNavIntent | null = null
// Home's latest open-target report (which dock surfaces are open), cached
// for the doc-mode overlay dock's mount-time pull and pushed live on change
let cachedDockOpen: DockOpenState = DOCK_OPEN_NONE
// the dock's live custom-launcher count, mirrored from the prefs watcher so
// every composition consumer (the overlay rect's item count) reads one
// cached number instead of re-parsing app-settings.json per layout pass
let cachedDockCustomCount = 0
let cachedDockHasPlayerCustom = false
registerSelectionStore()
registerHomeWorkbenchIpc({
  appSettingsPath: () => APP_SETTINGS_PATH(),
  getTabManager: () => tabManager,
  // the app-session tool-allow set (the confirm card's Always allow (this session)):
  // one main-side set both panel mounts consult, surviving thread switches
  // and dying with the process — see ai-session-allows.ts for why it is not
  // persisted. A module-level instance: the set's lifetime IS the app's.
  sessionAllows: aiSessionAllows,
  // the lineage store (lazily created above): the record/get channels' backing
  aiLineage: {
    record: (entry) => aiLineage().record(entry),
    lineageFor: (path) => aiLineage().lineageFor(path),
  },
  // the live shell content area a stage report is clamped into (0x0 while the
  // window is minimized/mid-restore, which skips the clamp)
  contentBounds: () => {
    if (!shellWindow || shellWindow.isDestroyed()) return { width: 0, height: 0 }
    const { width, height } = shellWindow.getContentBounds()
    return { width, height }
  },
  // P0-2: while a document tab is active, the drawer the person sees is the
  // native overlay's panel copy (Home's HTML copy is display:none under the
  // document), so an ask-intent handoff is routed there — the drawer's prefs
  // no longer gate it: the overlay is the drawer's whole document-mode
  // presence (collapsed included, when it shrinks to the floating pet), the
  // panel copy stays mounted behind the pet, and every handoff's sender opens
  // the dock first anyway, so the question lands expanded. Main decides by
  // its own live truth rather than trusting the forwarding renderer's view of
  // the active tab — a deep link that lands while a switch to Home is still
  // propagating would otherwise park the question in a drawer nobody can see.
  forwardAskQuery: (query) => {
    const manager = tabManager
    if (!manager) return
    if (manager.drawerOverlayLive()) {
      manager.deliverToDrawerOverlay(HOME_CHANNELS.askForwarded, query)
      return
    }
    // not the overlay's moment (Home active, or the tab switched between the
    // handoff and here): the shell renderer's own panel is the drawer the
    // person sees — bounce it back
    sendToShellRenderer(HOME_CHANNELS.askForwarded, query)
  },
  sendToShellRenderer,
  // MED-3's sender gate: the shell renderer and every hosted app-tab
  // renderer (strip + detached) whose bridge can summon the drawer
  // (openGlobalAi forwards through this channel); the live enumerations are
  // the truth
  isTrustedAskSender: (sender) => isAppRendererSender(sender),
  // the aiDock-get gate: the sender must live in THIS window — its own
  // renderer, the overlay views, the tab views in its contentView. A
  // detached editor is its own BrowserWindow, so fromWebContents answers
  // that window instead of the shell's: its getAiDockState reads null and
  // its hosted slot reserves nothing (HIGH: the empty-slot bug)
  isShellWindowSender: (sender) => {
    // null-safe: before the shell window exists no sender lives in it
    const shell = shellWindow
    if (!shell || shell.isDestroyed()) return false
    if (shell.webContents === sender) return true
    return BrowserWindow.fromWebContents(sender) === shell
  },
  // the shell renderer already received the original browser:ask-about push;
  // this route only exists so the overlay's panel parks the annotation where
  // the person can see it (pet-only included — the panel is mounted behind
  // the pet and Home's dock-open write precedes the forward), so there is
  // nothing to bounce
  forwardBrowserAskAbout: (note) => {
    if (tabManager?.drawerOverlayLive()) {
      tabManager.deliverToDrawerOverlay(BROWSER_CHANNELS.askAbout, note)
    }
  },
  // the overlay's panel copy finished booting: only its own renderer's ping
  // (checked by identity inside the overlay) releases the messages buffered
  // for it — a flush keyed on the load alone would beat the panel's listeners
  markDrawerOverlayReadyFor: (sender) => {
    tabManager?.markDrawerOverlayReadyFor(sender)
  },
  // the overlay pet's drag surface: the overlay checks the sender and its own
  // pet-only state, hosts the gesture on a window-wide view, and the release
  // shrinks it back — the position persists through the ordinary aiDock write
  applyDrawerOverlayPetDrag: (sender, report) => {
    tabManager?.applyDrawerOverlayPetDrag(sender, report)
  },
  // the floating overlay panel's header-drag surface: honored only while the
  // panel is expanded AND floating (no host slot) — the overlay checks both
  applyDrawerOverlayPanelDrag: (sender, report) => {
    tabManager?.applyDrawerOverlayPanelDrag(sender, report)
  },
  applyDrawerOverlayPanelResize: (sender, report) =>
    tabManager?.applyDrawerOverlayPanelResize(sender, report) ?? null,
  // the doc-mode dock overlay's state machine: the overlay checks the sender
  // and the strip/dock shape; the identity gate means a foreign renderer's
  // report is a no-op
  reportDockHotEdge: (sender, report) => {
    tabManager?.reportDockHotEdge(sender, report)
  },
  // a routed doc-mode dock action: the intent lands in Home BEFORE the tab
  // rise (the same-beat ordering the dock-open write uses — Home flips its
  // state as it becomes visible, never one broadcast late), then the Home
  // tab activates so the clicked surface is actually seen. A close intent
  // (the dock context menu's Close Tab) skips the raise: the surface it
  // closes is covered by the document anyway, and stealing focus to show a
  // close would be the wrong verb. The push can beat Home's subscription
  // (cold boot: the renderer is still mounting, and a push nobody is
  // listening for is lost), so the intent is buffered here too — Home pulls
  // the buffer once its subscription is armed (takeDockNavPending below)
  // and this buffer drains on that pull
  dockNavAction: (intent) => {
    pendingDockNav = intent
    sendToShellRenderer(HOME_CHANNELS.dockNav, intent)
    const keepCurrentTab =
      intent.kind === 'close' ||
      (intent.kind === 'player' &&
        (intent.action === 'toggle-play' ||
          intent.action === 'next' ||
          intent.action === 'prev' ||
          intent.action === 'close'))
    if (!keepCurrentTab) tabManager?.openHomeTab()
  },
  // the cold-boot pull: answer the buffered intent exactly once (the
  // return-and-clear makes the push the fast path once armed and this the
  // gap-filler for the clicks that beat the mount)
  takeDockNavPending: () => {
    const pending = pendingDockNav
    pendingDockNav = null
    return pending
  },
  // Home's open-target report: cache it and push it to the overlay dock's
  // renderer — the running dots and the bounce-ready signal both ride this
  // view. Home reports on change only, so a static state costs one send.
  // The identity gate is reportHotEdge's lesson: only the shell window's
  // own webContents (Home, the surface that owns the targets) may state
  // which are open — any other renderer sharing the preload is ignored.
  // A login flip changes the dock's composition (the cloud launcher), so
  // the pass also re-lays the tab manager out: the overlay's rect re-cuts
  // from the new item count the same beat the pill re-renders
  applyDockOpen: (sender, state) => {
    if (!shellWindow || shellWindow.isDestroyed() || sender !== shellWindow.webContents) return
    const compositionChanged =
      state.loggedIn !== cachedDockOpen.loggedIn ||
      Boolean(state.player) !== Boolean(cachedDockOpen.player)
    cachedDockOpen = state
    tabManager?.dockOverlayWebContents()?.send(HOME_CHANNELS.dockOpen, state)
    if (compositionChanged) tabManager?.layout()
  },
  // the overlay dock's mount-time pull: the cached report (all-closed until
  // Home's first one — the state is a fact, not an event, so unlike the
  // dock-nav buffer it is never drained)
  takeDockOpen: () => cachedDockOpen,
  loadStoredChat: (projectId, chatId, limit) =>
    getSharedProjectStoreFromMain()?.loadChat(projectId, chatId, limit) ?? [],
})
registerDroppedFilesIpc()
registerUserSkillsIpc({
  cliRunner: makeUserCliRunner,
  folderRoots: folderRootPaths,
  senderFile: (wcId) =>
    tabManager?.describeWebContents(wcId)?.filePath ?? detachedFileForWebContents(wcId),
})
registerPluginsIpc({ window: () => shellWindow })
registerTemplatesIpc()
registerTodosIpc()
registerDesktopIpc({
  onDesktopPrefsChanged: (prefs) => {
    tabManager?.setTopBarAutoHideEnabled(prefs.autoHideTopBarOnMaximize !== false)
  },
})
registerDesktopWidgetsIpc({
  openDocumentPath: (filePath) => openDocumentPath(filePath),
  listOpenDocuments: async () =>
    (tabManager ? await tabManager.listWithDirty() : []).map((t) => ({
      id: t.id,
      kind: t.kind,
      title: t.title,
      ...(t.filePath !== undefined ? { filePath: t.filePath } : {}),
      dirty: t.dirty,
      active: t.active,
    })),
})
registerDetachedPinsIpc()
registerSystemPresenceIpc(() => systemPresence)

/**
 * The pinned widgets' persistence: desktop-pins.json through the same
 * scratch-then-rename write the layout and prefs use, written by
 * detached-windows on every pin mutation (debounced for moves) and read once
 * at launch by restoreDesktopPins.
 */
setDesktopPinStore({
  read: () => readDesktopPins(app.getPath('userData')),
  write: (pins) => {
    void writeDesktopPins(app.getPath('userData'), pins).catch((err: unknown) => {
      console.warn('[shell] desktop pins save failed:', err)
    })
  },
})
// the shell renderer re-pulls the widget list when a pin lands or leaves
setPinsChangedListener((pins) => sendToShellRenderer(HOME_CHANNELS.desktopPinsChanged, pins))

/**
 * The CLI/MCP `desktop` domain's live stores: the same files registerDesktopIpc
 * and registerTodosIpc serve, plus the running window/tab enumeration. Reads
 * are always fresh from disk; the prefs and todo writes broadcast so a
 * mounted Home view can re-pull or merge (the renderer subscribes via
 * onDesktopPrefsChanged / onTodosChanged).
 */
const desktopControlDeps: DesktopControlDeps = {
  userDataDir: () => app.getPath('userData'),
  wallpapersDir: defaultWallpapersDir,
  customWallpapersDir: () => join(app.getPath('userData'), 'wallpapers'),
  listWindows: listDesktopWindows,
  notifyDesktopPrefsChanged: (prefs) => {
    tabManager?.setTopBarAutoHideEnabled(prefs.autoHideTopBarOnMaximize !== false)
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(HOME_CHANNELS.desktopPrefsChanged, prefs)
    }
  },
  notifyTodosChanged: broadcastTodosChanged,
}

async function listDesktopWindows(): Promise<DesktopWindowInfo[]> {
  // the shell tabs carry their unsaved-changes state like the detached ones
  // do (tabToWindowInfo), so the agent's window list sees pending work
  // wherever it lives
  const tabs: DesktopWindowInfo[] = (await (tabManager?.listWithDirty() ?? [])).map(tabToWindowInfo)
  const detached: DesktopWindowInfo[] = (await detachedOpenDocuments()).map(detachedToWindowInfo)
  return [...tabs, ...detached]
}

// sheets' project:resolveChat goes through the handler registered by docs-main; the sessionId reverse lookup hooks in here
setSessionPathResolver(resolveSheetsSessionPath)

/** Dev-only pid marker for the takeover below; scoped to userData like the lock itself. */
const devPidFile = devPidFilePath

/** Hidden-window exporters, one per editor module (HEADLESS_TARGETS says which formats each takes). */
const headlessExporters: HeadlessExporters = {
  docs: exportDocsHeadless,
  sheets: (input, outPath) => exportSheetsPdfHeadless(input, outPath),
  slides: (input, outPath) => exportSlidesPdfHeadless(input, outPath),
  markdown: (input, outPath) => exportMarkdownPdfHeadless(input, outPath),
  html: exportHtmlHeadless,
}

/**
 * The whole `--headless-export` run: no shell window, no menus, no updater,
 * no single-instance lock (a GUI instance may well be running). Prints
 * exactly one line and exits with the genoffice convention (0/1/2/3).
 */
async function runHeadlessExportEntry(
  parsed: Exclude<HeadlessArgvParse, { kind: 'none' }>,
): Promise<void> {
  const outcome =
    parsed.kind === 'error'
      ? ({ ok: false, code: HEADLESS_EXIT.badArgs, message: parsed.message } as const)
      : await runHeadlessExport(parsed.request, headlessExporters)
  const json = parsed.kind === 'error' ? parsed.json : parsed.request.json
  stopSheetsSidecar()
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.destroy()
  // Writing to a pipe can finish asynchronously, and app.exit() would cut the
  // envelope off mid-line; wait for the flush (but never longer than 2s).
  const line = formatHeadlessEnvelope(outcome, json) + '\n'
  await new Promise<void>((resolve) => {
    const bail = setTimeout(resolve, 2000)
    process.stdout.write(line, () => {
      clearTimeout(bail)
      resolve()
    })
  })
  // app.quit() always exits 0; the genoffice envelope needs the real code, and
  // every teardown this run owns has already happened.
  app.exit(headlessExitCode(outcome))
}

export interface ShellBootHandoff {
  hasSingleInstanceLock: boolean
  splash: SplashHandle | null
  earlyOpenFiles: readonly string[]
  earlyOpenUrls: readonly string[]
  earlySecondInstances: ReadonlyArray<{
    argv: readonly string[]
    cwd: string
    additionalData: unknown
  }>
  detachEarlyListeners: () => void
  telemetry?: BootTelemetry
}

export async function bootShellCore(handoff?: ShellBootHandoff): Promise<void> {
  if (process.platform === 'win32') app.setAppUserModelId('com.genoffice.app')
  // the editors take the ceiling before anything can be opened: the headless
  // export opens documents too
  setDelimitedImportLimit(currentCsvImportLimitMb() * 1024 * 1024)
  if (handoff) {
    handoff.detachEarlyListeners()
    for (const filePath of handoff.earlyOpenFiles) {
      if (!pendingLaunchPaths.includes(filePath)) pendingLaunchPaths.push(filePath)
    }
    activeSplash = handoff.splash
    if (handoff.telemetry) bootTelemetry = handoff.telemetry
  }

  installRendererProtocol({
    docs: join(DOCS_OUT, 'renderer'),
    sheets: join(SHEETS_OUT, 'renderer'),
    slides: join(SLIDES_OUT, 'renderer'),
    pdf: join(PDF_OUT, 'renderer'),
    markdown: join(MARKDOWN_OUT, 'renderer'),
    html: join(HTML_OUT, 'renderer'),
    whiteboard: join(WHITEBOARD_OUT, 'renderer'),
    browser: join(BROWSER_OUT, 'renderer'),
    // the manual shares the shell's own renderer bundle (help mode)
    help: join(__dirname, '../renderer'),
  })
  registerMediaProtocol()
  registerMediaIpc()
  registerWhiteboardIpc()
  if (headlessArgv.kind !== 'none') {
    activeSplash?.destroyImmediate()
    activeSplash = null
    await runHeadlessExportEntry(headlessArgv)
    return
  }

  if (!handoff?.hasSingleInstanceLock) {
    const lockData = () =>
      pendingLaunchPaths.length > 0
        ? { launchPath: pendingLaunchPaths[0], launchPaths: pendingLaunchPaths }
        : {}
    let hasLock = app.requestSingleInstanceLock(lockData())
    if (!hasLock && !app.isPackaged && shouldReclaimDevLock(process.argv, pendingLaunchPaths)) {
      hasLock = await reclaimDevSingleInstanceLock(() => app.requestSingleInstanceLock(lockData()))
    }
    if (!hasLock) {
      app.quit()
      return
    }
  }

  activeSplash?.setStage('workspace')

  // another GenOffice-family app re-logging in rotates the shared key; the
  // home page re-reads its account status. A logout that leaves only the
  // gsk CLI fallback key is not a login
  stopAuthWatch = watchGskApiKey(() => {
    piRuntime?.syncEnvironmentAndConfig()
    if (!loadGenofficeAuth()) return
    for (const w of BrowserWindow.getAllWindows())
      w.webContents.send(HOME_CHANNELS.accountLoginEvent, { phase: 'success' })
  })
  // a registry left by a crashed instance must not block genoffice writes
  ownsOpenDocumentsRegistry = true
  publishOpenDocuments(OPEN_DOCUMENTS_PATH(), [])
  if (!app.isPackaged) {
    try {
      writeFileSync(devPidFile(), String(process.pid))
    } catch {
      // best-effort: without the marker the next restart just retries the lock
    }
  }

  let resolveProxyReady: (() => void) | null = null
  let proxyStarted = false
  proxyBootstrap = new Promise<void>((resolve) => {
    resolveProxyReady = resolve
  })
  const ensureProxyStarted = (): void => {
    if (proxyStarted) return
    proxyStarted = true
    void installMainProcessProxy().finally(() => resolveProxyReady?.())
  }

  app.setAccessibilitySupportEnabled(true)
  // Settle the shared uiLang from saved settings BEFORE any tab renderer can
  // ask 'app:get-language': the editor handlers return the i18n module's
  // mutable lang, whose 'zh' default otherwise wins the race for whichever
  // tab loads first (e.g. sheets booting in Chinese while docs shows English).
  currentLang()
  // native menus/dialogs/scrollbars follow the persisted theme from first paint
  nativeTheme.themeSource = currentTheme()
  // stamp the star-prompt install-age clock on the first launch carrying the feature,
  // and detect upgrade launches (version changed since the previous run)
  try {
    const settings = readAppSettings(APP_SETTINGS_PATH())
    const starState = readStarPrompt()
    const stamped = withFirstRun(starState, Date.now())
    if (stamped !== starState) writeStarPrompt(stamped)

    const prevVersion =
      typeof settings[LAST_RUN_VERSION_KEY] === 'string'
        ? (settings[LAST_RUN_VERSION_KEY] as string)
        : null
    const currentVersion = app.getVersion()
    upgradeStarPromptPending = isUpgradeLaunch(
      prevVersion,
      currentVersion,
      settings.onboardingSeen === true,
    )
    if (prevVersion !== currentVersion)
      writeAppSetting(APP_SETTINGS_PATH(), LAST_RUN_VERSION_KEY, currentVersion)
  } catch {
    // settings write failures must never block startup
  }
  // Register the docs renderer bridge listeners before the MCP server can take
  // a visible-editing request.
  installDocsBridge()
  installSheetsBridge()
  // MCP server: localhost-only, docx generation for external agents. Deps are
  // injected so the mcp module never imports this file back.
  // family controls are referenced twice (their own tools + the open-documents
  // tool), so create them once here
  const mcpDocsControl = createDocsControl({
    openBlankTab: () => openBlankDocsTabForMcp(),
    authorizeSave: authorizeMcpDocWrite,
    abandonBlankTab: (wcId) => {
      if (tabManager) abandonBlankTabForMcp(tabManager.docsTabs(), wcId)
    },
  })
  const mcpSlidesControl = createSlidesControl({
    openBlankTab: () => openBlankSlidesTabForMcp(),
    abandonBlankTab: (wcId) => {
      if (tabManager) abandonBlankTabForMcp(tabManager.slidesTabs(), wcId)
    },
  })
  const mcpSheetsControl = createSheetsControl({
    openBlankTab: () => openBlankSheetsTabForMcp(),
    authorizeSave: authorizeMcpSheetWrite,
    abandonBlankTab: (wcId) => abandonBlankSheetsTabForMcp(wcId),
  })
  // The shell-level desktop loop (charter D3): the home Ask panel's read tools
  // over the other apps' open windows. The manifest pulls the same
  // desktop-control enumeration the CLI/MCP `desktop windows list` serves, and
  // the readers are the registry's per-family read surfaces — sheets goes
  // through its control directly so a read can carry the workbook payload.
  // Read-only by design: no write executor is wired here (writes stay in each
  // app's own panel, behind its confirmation flow).
  const mcpAgentIo = registryAgentIo({
    docs: mcpDocsControl,
    sheets: mcpSheetsControl,
    slides: mcpSlidesControl,
  })
  registerAppSkillIpc({
    listWindows: listDesktopWindows,
    webContentsFor: (tabId) =>
      tabManager?.webContentsForTab(tabId) ?? detachedWebContentsFor(tabId),
    readers: {
      docs: (wc, payload) => mcpDocsControl.runCommand(wc.id, 'read_document', payload),
      sheets: (wc, payload) => mcpSheetsControl.runCommand(wc.id, 'read_sheet', payload),
      slides: (wc, payload) =>
        mcpSlidesControl.readDeck(
          wc.id,
          Object.keys(payload).length > 0 ? (payload as SlidesReadOptions) : undefined,
        ),
      pdf: (wc, payload) => pdfReadText(wc, payload as { start?: number; end?: number }),
      markdown: mcpAgentIo.markdown?.read,
      html: mcpAgentIo.html?.read,
      media: (wc, payload) => mediaReadSnapshot(wc, payload as { timestampSec?: number }),
    },
    toolReaders: {
      'media:analyze_media': async (wc, payload) => {
        const filePath = mediaFilePathForWebContents(wc.id)
        if (!filePath) throw new Error('the media tab has no backing file on disk')
        const requirements =
          typeof payload.requirements === 'string' ? payload.requirements.trim() : ''
        const outcome = await analyzeMediaTool(
          AI_SETTINGS_PATH(),
          { mediaUrls: [filePath], requirements },
          { mediaRoots: [dirname(filePath)] },
        )
        if (outcome.error) throw new Error(outcome.error)
        return { text: outcome.text ?? '' }
      },
    },
  })
  const detachedSourceCache = new Map<
    string,
    { id: string; kind: TabKind; title: string; filePath?: string }
  >()
  const compareExtractor = createDocumentTextExtractor({
    findTab: (tabId) => {
      const shellTab = tabManager?.list().find((t) => t.id === tabId)
      if (shellTab) {
        return {
          id: shellTab.id,
          kind: shellTab.kind,
          title: shellTab.title,
          filePath: shellTab.filePath,
          webContents: tabManager?.webContentsForTab(tabId),
        }
      }
      if (isDetachedTabId(tabId)) {
        const wc = detachedWebContentsFor(tabId)
        const cached = detachedSourceCache.get(tabId)
        const livePath = wc ? detachedFileForWebContents(wc.id) : undefined
        const filePath = livePath ?? cached?.filePath
        if (cached || wc) {
          return {
            id: tabId,
            kind: cached?.kind ?? 'docs',
            title: cached?.title ?? (filePath ? basename(filePath) : tabId),
            ...(filePath ? { filePath } : {}),
            ...(wc ? { webContents: wc } : {}),
          }
        }
      }
      return undefined
    },
    readLiveDocs: (wc, payload) =>
      mcpDocsControl.runCommand(wc.id, 'read_document', payload ?? {}) as Promise<{
        text?: string
      }>,
    readLiveSheets: (wc, payload) =>
      mcpSheetsControl.runCommand(wc.id, 'read_sheet', payload ?? {}),
    readLiveSlides: (wc, payload) =>
      mcpSlidesControl.readDeck(
        wc.id,
        payload && Object.keys(payload).length > 0 ? (payload as SlidesReadOptions) : undefined,
      ),
    readLivePdf: (wc) => pdfReadText(wc),
    readLiveMarkdown: async (wc) => String((await mcpAgentIo.markdown?.read?.(wc)) ?? ''),
    readLiveHtml: async (wc) => String((await mcpAgentIo.html?.read?.(wc)) ?? ''),
    readLiveBrowser: async (chromeWc) => {
      const pageWc = browserPageWebContentsFor(chromeWc)
      if (!pageWc || pageWc.isDestroyed()) return ''
      const result: unknown = await pageWc
        .executeJavaScript('document.body?.innerText || ""')
        .catch(() => '')
      return typeof result === 'string' ? result : ''
    },
    parseFileOnDisk: (filePath) => parseFileToText(filePath),
  })
  registerCompareIpc({
    openCompareTab: (opts) => ensureTabManager().openCompareTab(opts),
    getCompareInitForSender: (wcId) => tabManager?.getCompareInitForWebContents(wcId),
    listSources: async () => {
      const shellEntries = tabManager ? await tabManager.listWithDirty() : []
      const detachedEntries = await detachedOpenDocuments()
      detachedSourceCache.clear()
      for (const d of detachedEntries) {
        detachedSourceCache.set(d.id, {
          id: d.id,
          kind: d.kind,
          title: d.title,
          ...(d.filePath ? { filePath: d.filePath } : {}),
        })
      }
      return [
        ...shellEntries
          .filter(
            (t) =>
              t.kind !== 'home' &&
              t.kind !== 'compare' &&
              t.kind !== 'help' &&
              t.kind !== 'media' &&
              t.kind !== 'terminal' &&
              !t.present,
          )
          .map((t) => ({
            tabId: t.id,
            title: t.title,
            kind: t.kind,
            ...(t.filePath ? { filePath: t.filePath } : {}),
            dirty: t.dirty === true,
          })),
        ...detachedEntries
          .filter((d) => d.kind !== 'media')
          .map((d) => ({
            tabId: d.id,
            title: d.title,
            kind: d.kind,
            ...(d.filePath ? { filePath: d.filePath } : {}),
            dirty: d.dirty,
          })),
      ]
    },
    pickFile: async () => {
      const opts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        filters: [
          {
            name: tm('filterSupported'),
            extensions: [
              'docx',
              'doc',
              'pdf',
              'pptx',
              'ppt',
              'xlsx',
              'xls',
              'xlsm',
              'csv',
              'md',
              'markdown',
              'txt',
              'html',
              'htm',
              'board',
              'whiteboard',
              'vsdx',
              'vsdm',
              'drawio',
              'dio',
            ],
          },
          { name: '*', extensions: ['*'] },
        ],
      }
      const picked =
        shellWindow && !shellWindow.isDestroyed()
          ? await dialog.showOpenDialog(shellWindow, opts)
          : await dialog.showOpenDialog(opts)
      return picked.canceled ? null : (picked.filePaths[0] ?? null)
    },
    extractor: compareExtractor,
    askAi: (payload) => {
      const currentDock = readAiDock(APP_SETTINGS_PATH())
      if (currentDock.collapsed) {
        writeAppSetting(APP_SETTINGS_PATH(), AI_DOCK_KEY, {
          ...currentDock,
          collapsed: false,
        })
      }
      const prompt = `Please summarize the key text differences between "${payload.leftLabel}" and "${payload.rightLabel}":\n\n${payload.summaryMarkdown}`
      const query: PendingAskQuery = {
        text: prompt,
        seq: Date.now(),
        origin: 'palette',
      }
      if (tabManager?.drawerOverlayLive()) {
        tabManager.deliverToDrawerOverlay(HOME_CHANNELS.askForwarded, query)
      } else {
        sendToShellRenderer(HOME_CHANNELS.askForwarded, query)
      }
    },
  })
  const emitTerminalEvent = (event: import('../shared/terminal-api').TerminalEvent): void => {
    for (const wc of webContents.getAllWebContents()) {
      if (!wc.isDestroyed()) wc.send(TERMINAL_CHANNELS.event, event)
    }
  }
  terminalManager = new TerminalSessionManager({
    defaultCwd: () => defaultSaveDir(),
    emit: emitTerminalEvent,
  })
  terminalWorkspace = new TerminalWorkspaceManager({
    sessionManager: terminalManager,
    persistence: new TerminalPersistence(app.getPath('userData')),
    emit: emitTerminalEvent,
  })
  registerTerminalIpc({
    manager: terminalManager,
    workspace: terminalWorkspace,
    openTerminalTab: (opts) => {
      const id = ensureTabManager().openTerminalTab(opts)
      sendToShellRenderer(TERMINAL_CHANNELS.drawerCommand, { action: 'close' })
      return id
    },
    dockToDrawer: (sessionId) => {
      tabManager?.closeTerminalTabs()
      sendToShellRenderer(TERMINAL_CHANNELS.drawerCommand, {
        action: 'open',
        sessionId,
      })
    },
    requestDrawer: (req) => {
      if (req.action === 'open' && (req.path !== undefined || req.createNew)) {
        openTerminalDrawerAt(req.path)
        return
      }
      sendToShellRenderer(TERMINAL_CHANNELS.drawerCommand, req)
    },
    pickDirectory: async (defaultPath) => {
      const opts: Electron.OpenDialogOptions = {
        properties: ['openDirectory'],
        ...(defaultPath ? { defaultPath } : {}),
      }
      const picked =
        shellWindow && !shellWindow.isDestroyed()
          ? await dialog.showOpenDialog(shellWindow, opts)
          : await dialog.showOpenDialog(opts)
      return picked.canceled ? null : (picked.filePaths[0] ?? null)
    },
    askAi: (payload) => {
      const currentDock = readAiDock(APP_SETTINGS_PATH())
      if (currentDock.collapsed) {
        writeAppSetting(APP_SETTINGS_PATH(), AI_DOCK_KEY, {
          ...currentDock,
          collapsed: false,
        })
      }
      const clippedOutput =
        payload.output.length > 6000
          ? `${payload.output.slice(0, 6000)}\n...(truncated)`
          : payload.output
      const prompt = `Please help diagnose this failed terminal command and suggest a fix:\n\n- Working Directory: \`${payload.cwd}\`\n- Exit Code: ${payload.exitCode}\n- Command:\n\`\`\`sh\n${payload.command}\n\`\`\`\n- Output:\n\`\`\`text\n${clippedOutput}\n\`\`\``
      const query: PendingAskQuery = {
        text: prompt,
        seq: Date.now(),
        origin: 'palette',
      }
      if (tabManager?.drawerOverlayLive()) {
        tabManager.deliverToDrawerOverlay(HOME_CHANNELS.askForwarded, query)
      } else {
        sendToShellRenderer(HOME_CHANNELS.askForwarded, query)
      }
    },
  })
  // The dock's browser skill (charter W2b): browser:* tool calls land here —
  // the active browser tab resolves from this enumeration (detached browser
  // windows first, so a focused one outranks the shell strip's active tab),
  // and the page webContents behind the tab's chrome view comes from the
  // creation-order pairing browser-agent tracks. Reads run freely; the
  // risk:'high' fill/click calls were already gated by the dock's confirmTool
  // before they crossed this IPC, and the main-side gate below asks the person
  // once more with a native dialog — the dock's card is renderer state, this
  // process's ask is not. The same channel now also serves the shell operator
  // tools (open_browser / navigate / list_tabs / switch_tab / open_path):
  // user-instructed, visible, reversible acts the prompt grades as ungated,
  // with the URL scheme gate (http/https only) enforced where the load runs.
  /**
   * The agent write powers' shared scope verdict (open-editor-guard's sibling
   * seam): kb:read's corpus verdicts — the same sources the open_path dep
   * reads — re-run on the realpath so a symlink whose target sits outside
   * the scope cannot smuggle a file past the location verdict.
   */
  const agentPathAllowed = async (path: string): Promise<boolean> => {
    const sources = {
      indexHas: (p: string) => fileIndexStore?.has(p) ?? false,
      starred: readStarredFiles(),
      recents: readRecentFiles(),
      aliases: readDesktopLayout(app.getPath('userData')).aliases,
      insideAnyRoot,
      scope: normalizeKbScope(readAppSettings(APP_SETTINGS_PATH()).kbScope),
      scopeFolders: normalizeKbScopeFolders(readAppSettings(APP_SETTINGS_PATH()).kbScopeFolders),
      statFile: statMaybeFile,
    }
    return kbAgentPathAllows(path, sources)
  }
  /** the refusal every agent write shares when the scope verdict says no */
  const agentScopeRefusal = (path: string): Error =>
    new Error(
      `"${path.slice(0, 120)}" is outside the desktop's file scope — the agent may change files ` +
        'the person has surfaced (starred or recent, inside a knowledge folder, or indexed). Ask ' +
        'the person to handle this one themselves, or to add the file to the knowledge base first',
    )
  /** the open-document enumeration the write/move/rename guards read */
  const agentOpenDocuments = async (): Promise<Array<{ path: string; kind: string }>> => {
    const tabs = tabManager ? await tabManager.openDocuments() : []
    const detached = await detachedOpenDocuments({ dirty: false })
    return [...tabs, ...detached]
      .filter((doc) => typeof doc.filePath === 'string' && doc.filePath !== '')
      .map((doc) => ({ path: doc.filePath as string, kind: doc.kind }))
  }
  // Activate one tab across the strip or detached editor windows, revealing the
  // shell window when a strip tab comes forward so the user sees every switch.
  const activateSurfaceTab = (id: string): boolean => {
    if (isDetachedTabId(id)) return activateDetached(id)
    const ok = tabManager?.activateTab(id) === true
    if (ok) revealShellWindow()
    return ok
  }
  registerBrowserSkillIpc({
    listBrowserTabs: async () => [
      ...(await detachedOpenDocuments()).filter((doc) => doc.kind === 'browser'),
      ...(tabManager?.list().filter((tab) => tab.kind === 'browser') ?? []),
    ],
    webContentsFor: (tabId) =>
      tabManager?.webContentsForTab(tabId) ?? detachedWebContentsFor(tabId),
    // the shell operator tools' deps: the tab strip's own operations, the
    // surface enumeration (the same truth home:surface-tabs serves), the
    // kb:read scope verdicts open_path consults, and the desktop's document
    // router (a detached window showing the file is focused before a second
    // copy ever opens)
    openBrowserTab: (url) => {
      const manager = tabManager
      const id = manager ? manager.openBrowserTab() : ''
      // fire-and-forget by design: the tool's answer is the tab id (the page
      // settles behind it); the navigate tool is the one that awaits a load
      if (manager && id && url !== undefined) {
        const chrome = manager.webContentsForTab(id)
        if (chrome && !chrome.isDestroyed()) void browserModule.browserNavigate(chrome, url)
      }
      return id
    },
    // a strip tab must come FORWARD when the model switches to it — the same
    // reveal the home tabs-activate path does: an activation nobody can see
    // would put the surface somewhere the person is not looking
    activateTab: activateSurfaceTab,
    listSurfaceTabs: () => collectSurfaceTabs(surfaceTabsSource()),
    // the open_path scope verdict: kb:read's corpus (starred / index / the
    // folders scope's roots) plus the round-scope location whitelist (folder
    // roots, desktop aliases, recents, stars) — an arbitrary absolute path
    // the desktop never surfaced is refused (browser-agent re-runs this on
    // the realpath, so a symlink cannot smuggle an out-of-scope target)
    pathAllowed: (path) =>
      kbOpenPathAllows(path, {
        indexHas: (p) => fileIndexStore?.has(p) ?? false,
        starred: readStarredFiles(),
        recents: readRecentFiles(),
        aliases: readDesktopLayout(app.getPath('userData')).aliases,
        insideAnyRoot,
        scope: normalizeKbScope(readAppSettings(APP_SETTINGS_PATH()).kbScope),
        scopeFolders: normalizeKbScopeFolders(readAppSettings(APP_SETTINGS_PATH()).kbScopeFolders),
        statFile: statMaybeFile,
      }),
    openPath: (path) => routeDocumentPath(path),
    // the senders the channel serves: the shell window's own renderer (the
    // dock's home) and the drawer overlay's panel copy — the standalone panel
    // a document tab leaves visible, whose AgentLoop calls the same tools and
    // whose annotation reads need the same channel — never an app tab, a
    // detached window or a page view
    panelWebContents: () => {
      const shellWc =
        shellWindow && !shellWindow.isDestroyed() ? shellWindow.webContents : undefined
      const overlayWc = tabManager?.drawerOverlayWebContents()
      return [shellWc, overlayWc].filter((wc): wc is WebContents => !!wc && !wc.isDestroyed())
    },
    confirmPageAction: (request) => confirmBrowserPageAction(request),
    // ── the shell's desktop powers (the new shell:* tools): each executor
    // reuses the very helpers the Home channels own — the same scope
    // verdicts, the same folder-tree and starred stores, the same atomic
    // write and rename rules — so the agent's powers and the desktop's own
    // behaviors cannot drift apart ──
    closeTab: async (id) => {
      if (!tabManager) return false
      const manager = tabManager
      // the strip's own close verb: the unsaved-changes guard runs, and a
      // refused close answers false (the person kept the tab open)
      await manager.closeTab(id)
      return !manager.list().some((tab) => tab.id === id)
    },
    openFolder: (path) => {
      // the folder view exists only for the knowledge folders' roots: the
      // same verdict the folder tree's own navigation rests on
      if (!insideAnyRoot(path)) return false
      if (!shellWindow || shellWindow.isDestroyed()) return false
      tabManager?.activateTab('home')
      shellWindow.webContents.send(HOME_CHANNELS.openFolder, path)
      revealShellWindow()
      return true
    },
    listDirectory: async (path) => {
      // the scope family: inside a folder root OR a desktop alias target
      const aliases = readDesktopLayout(app.getPath('userData')).aliases
      const allowed = insideAnyRoot(path) || aliases.includes(path)
      if (!allowed) {
        throw new Error(
          `"${path.slice(0, 120)}" is outside the desktop's file scope — the agent lists ` +
            'directories inside the knowledge folders and the desktop aliases. Ask the person to ' +
            "add the folder from the desktop's folder menu first",
        )
      }
      const entries: Array<{ name: string; kind: 'file' | 'folder'; size?: number }> = []
      let truncated = false
      const dirents = readdirSync(path, { withFileTypes: true })
      dirents.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of dirents) {
        if (entries.length >= 200) {
          truncated = true
          break
        }
        const full = join(path, entry.name)
        const isFolder = entry.isDirectory()
        if (isFolder || entry.isFile()) {
          let size: number | undefined
          if (!isFolder) {
            try {
              size = statSync(full).size
            } catch {
              size = undefined
            }
          }
          entries.push({
            name: entry.name,
            kind: isFolder ? 'folder' : 'file',
            ...(size !== undefined ? { size } : {}),
          })
        }
      }
      return { dir: path, entries, truncated }
    },
    createDirectory: async (path) => {
      if (!(await agentPathAllowed(path))) {
        throw agentScopeRefusal(path)
      }
      // the parent must be an in-scope directory that exists
      const parent = dirname(path)
      if (!isDirectoryAt(parent)) {
        throw new Error(
          `"${parent.slice(0, 120)}" is not a directory — create the folder inside an existing one`,
        )
      }
      if (existsSync(path)) {
        // the folder-tree's own rule: a name collision is not an error, it
        // is a new unique name (the desktop never clobbers)
        const unique = uniqueNameIn(parent, basename(path), true)
        mkdirSync(unique, { recursive: true })
        return unique
      }
      mkdirSync(path, { recursive: false })
      return path
    },
    writeTextFile: async (path, content) => {
      if (!(await agentPathAllowed(path))) throw agentScopeRefusal(path)
      // an app holding the file open owns its content — the edit_file guard,
      // shared through open-editor-guard
      const open = await agentOpenDocuments()
      const openKind = openEditorGuard(path, open)
      if (openKind !== null) {
        throw openDocumentRefusal(path, openKind, 'writing')
      }
      const parent = dirname(path)
      if (!isDirectoryAt(parent)) {
        throw new Error(
          `"${parent.slice(0, 120)}" is not a directory — write the file inside an existing one`,
        )
      }
      await atomicWriteFile(path, Buffer.from(content, 'utf8'))
      return path
    },
    moveFile: async (from, to) => {
      for (const p of [from, to]) {
        if (!(await agentPathAllowed(p))) throw agentScopeRefusal(p)
      }
      const open = await agentOpenDocuments()
      for (const p of [from, to]) {
        const openKind = openEditorGuard(p, open)
        if (openKind !== null) {
          throw openDocumentRefusal(p, openKind, 'moving')
        }
      }
      if (!statMaybeFile(from)?.isFile()) {
        throw new Error(
          `"${from.slice(0, 120)}" is not a file — check the path with shell:list_directory`,
        )
      }
      // the target: a directory moves the file under it; a full path must not
      // exist (the desktop never clobbers — a collision takes a unique name)
      let target = to
      if (isDirectoryAt(to)) {
        target = uniqueNameIn(to, basename(from))
      } else if (existsSync(to)) {
        target = uniqueNameIn(dirname(to), basename(to))
      }
      renameSync(from, target)
      return target
    },
    renameFile: async (path, name) => {
      if (!(await agentPathAllowed(path))) throw agentScopeRefusal(path)
      const open = await agentOpenDocuments()
      const openKind = openEditorGuard(path, open)
      if (openKind !== null) {
        throw openDocumentRefusal(path, openKind, 'renaming')
      }
      if (!statMaybeFile(path)?.isFile()) {
        throw new Error(
          `"${path.slice(0, 120)}" is not a file — check the path with shell:list_directory`,
        )
      }
      if (!isValidRawRenameName(name)) {
        throw new Error(
          `"${name.slice(0, 80)}" is not a usable file name — it must keep the file's app ` +
            'family (a .docx stays a document extension) and hold no path separators',
        )
      }
      const target = join(dirname(path), name)
      if (existsSync(target)) {
        throw new Error(
          `"${name.slice(0, 80)}" already exists in that folder — pick another name, or move the file instead`,
        )
      }
      renameSync(path, target)
      return target
    },
    starFile: (path) => {
      if (!statMaybeFile(path)?.isFile()) return false
      if (!readStarredFiles().includes(path)) {
        toggleStarredFile(path)
      }
      return true
    },
    unstarFile: (path) => {
      removeStarredFiles([path])
      return true
    },
    addTodo: async (text) => {
      const list = await addTodo(app.getPath('userData'), text)
      broadcastTodosChanged(list)
      return list[0]!
    },
  })
  // The document-agent delegation (W2): the dock's document_agent tool lands
  // here and routes to the ACTIVE docs tab's headless agent. The tab
  // enumeration reuses the surface context's source (the strip plus the
  // detached editors, with a focused detached window outranking the strip's
  // active flag), and the sender gate serves the same panel copies the
  // browser skill's channel does.
  const askPanelWebContents = (): WebContents[] => {
    const shellWc = shellWindow && !shellWindow.isDestroyed() ? shellWindow.webContents : undefined
    const overlayWc = tabManager?.drawerOverlayWebContents()
    return [shellWc, overlayWc].filter((wc): wc is WebContents => !!wc && !wc.isDestroyed())
  }
  const aiCheckpointHooks = installAiCheckpoints({
    storeDir: join(app.getPath('userData'), 'ai-checkpoints'),
    isTrustedSender: (sender) => askPanelWebContents().some((wc) => wc === sender),
    resolveTabFilePath: async (tabId) =>
      (await collectSurfaceTabs(surfaceTabsSource())).find((t) => t.id === tabId)?.filePath,
    broadcastTargets: askPanelWebContents,
  })
  installDocumentAgentBridge({
    listDocumentTabs: async () =>
      (await collectSurfaceTabs(surfaceTabsSource())).map(({ id, kind, title, active }) => ({
        id,
        kind,
        title,
        active,
      })),
    webContentsFor: (tabId) =>
      tabManager?.webContentsForTab(tabId) ?? detachedWebContentsFor(tabId),
    activateTab: activateSurfaceTab,
    panelWebContents: askPanelWebContents,
    ...aiCheckpointHooks,
  })
  const workbenchTools = createWorkbenchToolsService({
    aiLineage: () => aiLineage(),
  })
  let butlerMissionEngine: ButlerMissionEngine | null = null
  const piRuntimeInstance = new PiAgentRuntimeManager({
    userDataDir: app.getPath('userData'),
    getDefaultWorkingDir: () => defaultSaveDir(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appRoot: APPS_ROOT,
    getPrefs: () => readPiAgentPrefs(APP_SETTINGS_PATH()),
    getAiSettings: () => readLiveAiSettingsFromMain(),
    getGskApiKey: () => gskApiKey(),
    getPermissionMode: () => readAiPermissions(APP_SETTINGS_PATH()),
    sessionAllows: aiSessionAllows,
    workbench: workbenchTools,
    getProjectStore: () => getSharedProjectStoreFromMain(),
    getPersonaSection: () => buildButlerPersonaSection(readButlerPrefs(APP_SETTINGS_PATH())),
    interceptConfirmRequest: (req) =>
      butlerMissionEngine ? butlerMissionEngine.interceptWorkerConfirm(req) : Promise.resolve(null),
    resolveSessionThinkingOverride: (sessionKey) => {
      const bp = readButlerPrefs(APP_SETTINGS_PATH())
      if (isButlerChiefSession(sessionKey) && bp.chiefFastMode) {
        return { mode: 'off' }
      }
      if (isButlerWorkerSession(sessionKey) && bp.workerThinkingEffort !== 'follow') {
        return { mode: 'effort', effort: bp.workerThinkingEffort }
      }
      return undefined
    },
    resolveSessionExtensions: (sessionKey) => {
      if (!butlerMissionEngine) return null
      if (isButlerChiefSession(sessionKey)) {
        const bp = readButlerPrefs(APP_SETTINGS_PATH())
        return {
          key: bp.planConfirmBeforeDispatch ? 'butler:chief:plan-gate' : 'butler:chief',
          factories: [
            createButlerChiefExtension(butlerMissionEngine, {
              prefs: bp,
            }),
          ],
        }
      }
      if (isButlerWorkerSession(sessionKey)) {
        const role = butlerMissionEngine.recoverWorkerRoleForSession(sessionKey) ?? 'general'
        const excludeBuiltinTools = resolveWorkerExcludedBuiltinTools(role)
        const task = butlerMissionEngine
          .getSnapshot()
          .tasks.find((item) => item.sessionKey === sessionKey)
        return {
          key: `butler:worker:${role}:${sessionKey}`,
          factories: [
            createButlerWorkerExtension(butlerMissionEngine, role, {
              sessionKey,
              ...(task?.title ? { title: task.title } : {}),
              ...(task?.scopePaths ? { scopePaths: task.scopePaths } : {}),
            }),
          ],
          excludeBuiltinTools,
        }
      }
      return null
    },
    sendConfirmRequest: (req) => {
      for (const wc of askPanelWebContents()) {
        wc.send(PI_AGENT_CHANNELS.confirmRequest, req)
      }
    },
    sendStatusEvent: (status) => {
      for (const wc of askPanelWebContents()) {
        wc.send(PI_AGENT_CHANNELS.statusEvent, status)
      }
    },
    sendNoticeEvent: (notice) => {
      for (const wc of askPanelWebContents()) {
        wc.send(PI_AGENT_CHANNELS.noticeEvent, notice)
      }
    },
    resolveSkillPathsByName: (names) => {
      const root = skillsRoot(app.getPath('userData'))
      return names.map((name) => join(root, name, 'SKILL.md')).filter((p) => existsSync(p))
    },
  })
  piRuntime = piRuntimeInstance
  piRuntimeInstance.syncEnvironmentAndConfig()
  const piEcosystem = createPiEcosystemService({
    userDataDir: app.getPath('userData'),
    getDefaultWorkingDir: () => defaultSaveDir(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appRoot: APPS_ROOT,
    getPrefs: () => readPiAgentPrefs(APP_SETTINGS_PATH()),
    runtime: piRuntimeInstance,
    envOverrideLegacy: isEnvLegacyEngineForced(),
  })
  registerPiAgentIpc({
    appSettingsPath: APP_SETTINGS_PATH,
    panelWebContents: askPanelWebContents,
    isShellWindowWebContents: (sender) =>
      Boolean(shellWindow && !shellWindow.isDestroyed() && shellWindow.webContents === sender),
    runtime: piRuntimeInstance,
    ecosystem: piEcosystem,
  })
  const hudWindow = createButlerHudWindow({
    url: () => rendererUrl(process.env.ELECTRON_RENDERER_URL, 'help', { view: 'butler-hud' }),
    workArea: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
  })
  butlerHud = hudWindow
  const butlerVoiceService = createButlerVoiceService({
    settingsPath: APP_SETTINGS_PATH,
    cloneStorePath: () => butlerVoiceClonePath(app.getPath('userData')),
  })
  activeButlerVoiceService = butlerVoiceService
  const openButlerSession = (sessionKey: string): void => {
    const sep = sessionKey.indexOf(':')
    const projectId = sep > 0 ? sessionKey.slice(0, sep) : 'default'
    const chatId = sep >= 0 ? sessionKey.slice(sep + 1) : sessionKey
    summonHome()
    if (chatId) {
      getLiveAskRunHub()?.setActiveSession({ projectId, chatId, docPath: null })
    }
    deliverDeepLink({ view: 'ask' })
  }
  const butlerService = createButlerService({
    readPrefs: () => readButlerPrefs(APP_SETTINGS_PATH()),
    readState: () => readButlerState(app.getPath('userData')),
    writeState: (state) => writeButlerState(app.getPath('userData'), state),
    now: () => Date.now(),
    lang: () => currentLang(),
    isShellFocused: () =>
      Boolean(shellWindow && !shellWindow.isDestroyed() && shellWindow.isFocused()),
    activeSessionKey: () => {
      const sessionTarget = getLiveAskRunHub()?.getActiveState().session
      return sessionTarget ? `${sessionTarget.projectId}:${sessionTarget.chatId}` : null
    },
    notify: ({ title, body, onClick }) => {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title, body, silent: false })
      notification.on('click', () => onClick())
      notification.show()
    },
    flashFrame: (on) => {
      if (shellWindow && !shellWindow.isDestroyed()) shellWindow.flashFrame(on)
    },
    hud: hudWindow,
    openSession: openButlerSession,
    prompt: (req) => piRuntimeInstance.prompt(req),
    engine: () =>
      isEnvLegacyEngineForced() || readPiAgentPrefs(APP_SETTINGS_PATH()).engine === 'legacy'
        ? 'legacy'
        : 'pi',
    ensureDefaultProject: () => {
      getSharedProjectStoreFromMain()?.ensureDefaultProject()
    },
    readTodos: () => readTodos(app.getPath('userData')),
    readRecents: () =>
      statPathEntries(readRecentFiles().slice(0, 20), new Set()).map((entry) => ({
        path: entry.path,
        name: entry.name,
        mtimeMs: entry.mtimeMs,
        ...(entry.missing ? { missing: true } : {}),
      })),
    hotkey: () => {
      const sp = systemPresence?.settings()
      return sp && sp.hotkey.enabled && sp.hotkeyActive ? sp.hotkey.accelerator : null
    },
  })
  const openButlerDesk = (payload?: ButlerOpenDeskPayload): void => {
    summonHome()
    sendToShellRenderer(HOME_CHANNELS.butlerOpenDesk, payload ?? {})
  }
  const showButlerOsNotification = (title: string, body: string, onClick: () => void): void => {
    const prefs = readButlerPrefs(APP_SETTINGS_PATH())
    if (!prefs.enabled || prefs.dnd || !Notification.isSupported()) return
    const notification = new Notification({ title, body, silent: false })
    notification.on('click', () => onClick())
    notification.show()
    if (shellWindow && !shellWindow.isDestroyed() && !shellWindow.isFocused()) {
      shellWindow.flashFrame(true)
    }
  }
  const formatButlerLocalizedSpeech = (rawSpeak: string, honorific: string): string =>
    honorific.length > 0 ? rawSpeak.trim() : rawSpeak.replace(/^[\s,，、.。:：،—-]+/, '').trim()

  const sendHudSpeechIfEnabled = (req: ButlerSpeakRequest): boolean => {
    const text = req.text.trim()
    if (!text) return false
    const prefs = readButlerPrefs(APP_SETTINGS_PATH())
    const voiceCfg = readButlerVoiceConfig(APP_SETTINGS_PATH())
    if (!prefs.enabled || !prefs.voice || prefs.dnd || !voiceCfg.autoSpeakReplies) return false
    hudWindow.send(HOME_CHANNELS.butlerSpeak, { ...req, text } satisfies ButlerSpeakRequest)
    return true
  }

  let chiefStreamCounter = 0
  let chiefStream: {
    readonly turnId: string
    readonly chunker: StreamingSpeechChunker
    lastMsgRaw: string
    emittedChunks: number
    aborted: boolean
    active: boolean
    callbackSuppressed: boolean
  } | null = null
  let chiefLastTurnStreamSpoken = false
  let chiefEndedVoiceCallThisTurn = false

  const emitChiefStreamSpeech = (sentence: string, isFinal: boolean): void => {
    if (!chiefStream || !chiefStream.active || chiefStream.aborted) return
    const clean = sentence.trim()
    if (!clean) return
    const isFirst = chiefStream.emittedChunks === 0
    if (
      sendHudSpeechIfEnabled({
        text: clean,
        enqueue: !isFirst,
        phase: 'stream',
        openFollowUp: !chiefEndedVoiceCallThisTurn,
        streamTurnId: chiefStream.turnId,
        streamFinal: isFinal,
      })
    ) {
      chiefStream.emittedChunks += 1
    }
  }

  const consumeChiefStreamSpoken = (): boolean => {
    if (chiefStream && chiefStream.active) {
      if (!chiefStream.aborted && chiefStream.emittedChunks > 0) {
        chiefStream.callbackSuppressed = true
        return true
      }
      return false
    }
    if (!chiefLastTurnStreamSpoken) return false
    chiefLastTurnStreamSpoken = false
    return true
  }

  const collectButlerMediaLibraryTracks = (): readonly ButlerMediaTrackCandidate[] => {
    const store = readMediaLibrary(mediaLibraryStorePath())
    const folders = [...store.folders]
    try {
      const musicDir = app.getPath('music')
      if (musicDir) folders.push(musicDir)
    } catch {
      // Ignore unavailable OS music folder paths.
    }
    return collectPlayableMediaFiles({
      folders,
      pinnedFiles: store.pinnedFiles,
      lastFilePath: store.lastFilePath,
      isSupportedExt: isPlayableMediaExt,
    })
  }

  const executeButlerDesktopAction = async (
    req: ButlerDesktopActionRequest,
  ): Promise<ButlerDesktopActionResult> => {
    switch (req.target) {
      case 'media-player': {
        const mediaCommand = req.mediaCommand
        const query = req.query?.trim()
        const explicitPath = req.pathOrUrl?.trim()

        if (mediaCommand === 'close') {
          const ok = openDesktopMediaPlayer(undefined, 'close')
          return ok
            ? { ok: true }
            : { ok: false, error: 'Main shell window is not available to close media player' }
        }

        if (mediaCommand === 'list') {
          const allTracks = collectButlerMediaLibraryTracks()
          if (allTracks.length === 0) {
            return {
              ok: false,
              error: 'No local audio or video tracks were found in your media library or Music folder.',
              tracks: [],
            }
          }
          const matched = query
            ? searchLocalMediaTracks(allTracks, query, 15).matches
            : listSampleMediaTracks(allTracks, 15)
          return {
            ok: true,
            tracks: matched.map((track) => track.title),
          }
        }

        if (
          mediaCommand === 'pause' ||
          mediaCommand === 'toggle-play' ||
          mediaCommand === 'next' ||
          mediaCommand === 'prev'
        ) {
          if (!query && !explicitPath) {
            const ok = openDesktopMediaPlayer(undefined, mediaCommand)
            return ok
              ? { ok: true }
              : {
                  ok: false,
                  error: 'Main shell window is not available for media playback control',
                }
          }
        }

        if (explicitPath) {
          if (!existsSync(explicitPath)) {
            return { ok: false, error: `Media file not found: ${explicitPath}` }
          }
          recordRecentFile(explicitPath)
          const ok = openDesktopMediaPlayer(explicitPath)
          if (!ok) {
            return { ok: false, error: 'Main shell window is not available to open media player' }
          }
          return {
            ok: true,
            openedPath: explicitPath,
            matchedTitle: basename(explicitPath, extname(explicitPath)),
          }
        }

        if (query) {
          const allTracks = collectButlerMediaLibraryTracks()
          const result = searchLocalMediaTracks(allTracks, query, 8)
          if (!result.bestMatch) {
            const suggestions = listSampleMediaTracks(allTracks, 8).map((track) => track.title)
            return {
              ok: false,
              error:
                allTracks.length === 0
                  ? 'No local audio or video tracks were found in your media library.'
                  : `No track matching "${query}" was found in your local media library.`,
              tracks: suggestions,
            }
          }
          recordRecentFile(result.bestMatch.path)
          const ok = openDesktopMediaPlayer(result.bestMatch.path)
          if (!ok) {
            return { ok: false, error: 'Main shell window is not available to open media player' }
          }
          return {
            ok: true,
            openedPath: result.bestMatch.path,
            matchedTitle: result.bestMatch.title,
            tracks: result.matches.map((track) => track.title),
          }
        }

        openMediaPlayerTab()
        return { ok: true }
      }
      case 'settings':
        openHomeSettings('butler')
        return { ok: true }
      case 'butler-desk':
        openButlerDesk()
        return { ok: true }
      case 'browser': {
        const manager = tabManager
        if (!manager) return { ok: false, error: 'Tab manager is unavailable' }
        const tabId = manager.openBrowserTab()
        revealShellWindow()
        const rawUrl = req.pathOrUrl?.trim()
        if (tabId && rawUrl) {
          const targetUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl)
            ? rawUrl
            : `https://${rawUrl}`
          const chrome = manager.webContentsForTab(tabId)
          if (chrome && !chrome.isDestroyed()) {
            void browserModule.browserNavigate(chrome, targetUrl)
          }
        }
        return { ok: true }
      }
      case 'file': {
        const targetPath = req.pathOrUrl?.trim()
        if (!targetPath) return { ok: false, error: 'pathOrUrl is required for file target' }
        routeDocumentPath(targetPath)
        revealShellWindow()
        return { ok: true }
      }
    }
  }

  const butlerMemoryFile = butlerMemoriesPath(app.getPath('userData'))
  const butlerActiveContextBridge = createButlerActiveContextBridge({
    statePath: butlerActiveContextPath(app.getPath('userData')),
    getActiveTab: () => {
      if (!tabManager) return null
      const activeId = tabManager.activeTabId()
      const eligible = tabManager
        .list()
        .filter(
          (item) =>
            item.kind !== 'home' &&
            item.kind !== 'help' &&
            item.kind !== 'terminal' &&
            item.kind !== 'compare',
        )
      // When the user opens Butler Desk on the Home desktop tab, fall back to
      // the most recently active eligible editor tab so context stays useful.
      const tab =
        eligible.find((item) => item.id === activeId) ??
        eligible.sort((a, b) => (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0))[0]
      if (!tab) return null
      return {
        id: tab.id,
        kind: tab.kind,
        title: tab.title,
        ...(tab.filePath ? { filePath: tab.filePath } : {}),
      }
    },
    isPathGranted: (filePath) => {
      if (!shellWindow || shellWindow.isDestroyed()) return false
      return sharedPathGrants().has(shellWindow.webContents.id, filePath)
    },
  })
  const butlerAutopilotService = createButlerAutopilotService({
    statePath: butlerAutopilotPath(app.getPath('userData')),
    readTodos: () => readTodos(app.getPath('userData')),
    readRecents: () =>
      statPathEntries(readRecentFiles().slice(0, 20), new Set()).map((entry) => ({
        path: entry.path,
        name: entry.name,
        mtimeMs: entry.mtimeMs,
        ...(entry.missing ? { missing: true } : {}),
      })),
    readTasks: () => readButlerState(app.getPath('userData')).tasks,
    readMemoryCount: () => butlerMissionEngine?.getSnapshot().memoryCount ?? 0,
    onBriefingGenerated: (record) => {
      const prefs = readButlerPrefs(APP_SETTINGS_PATH())
      if (prefs.enabled && prefs.voice && !prefs.dnd) {
        sendHudSpeechIfEnabled({
          text: record.summaryText.slice(0, 260),
          enqueue: true,
          phase: 'briefing',
          openFollowUp: false,
        })
      }
    },
    onStateChanged: (state) => {
      sendToShellRenderer(HOME_CHANNELS.butlerAutopilotUpdated, state)
    },
  })
  activeButlerAutopilot = butlerAutopilotService
  butlerAutopilotService.start()

  butlerMissionEngine = createButlerMissionEngine({
    statePath: butlerMissionsPath(app.getPath('userData')),
    memoryPath: butlerMemoryFile,
    activeContextBridge: butlerActiveContextBridge,
    resetChiefSession: () => {
      piRuntimeInstance.deleteSession(BUTLER_CHIEF_SESSION_KEY)
    },
    onEndVoiceSession: () => {
      chiefEndedVoiceCallThisTurn = true
      const now = Date.now()
      const arbitration = {
        deskMicActive: false,
        ttsSpeaking: false,
        updatedAt: now,
        liveCallEndedAt: now,
      }
      sendToShellRenderer(HOME_CHANNELS.butlerVoiceArbitration, arbitration)
      hudWindow.send(HOME_CHANNELS.butlerVoiceArbitration, arbitration)
      return { ok: true }
    },
    defaultWorkdir: () => defaultSaveDir(),
    requirePlanApproval: () => readButlerPrefs(APP_SETTINGS_PATH()).planConfirmBeforeDispatch,
    conversationalMode: () => true,
    executeDesktopAction: executeButlerDesktopAction,
    manageDesktopTodos: (req) =>
      manageDesktopTodos(app.getPath('userData'), req, broadcastTodosChanged),
    runPrompt: async (sessionKey, promptText) => {
      const sep = sessionKey.indexOf(':')
      const projectId = sep > 0 ? sessionKey.slice(0, sep) : 'default'
      const chatId = sep >= 0 ? sessionKey.slice(sep + 1) : sessionKey
      if (projectId === 'default') {
        getSharedProjectStoreFromMain()?.ensureDefaultProject()
      }
      const task = butlerMissionEngine
        ?.getSnapshot()
        .tasks.find((item) => item.sessionKey === sessionKey)
      return piRuntimeInstance.prompt({
        sessionKey,
        projectId,
        chatId,
        docPath: null,
        instruction: promptText,
        lang: currentLang(),
        ignoreActiveTabContext: true,
        ...(task?.scopePaths && task.scopePaths.length > 0 ? { scopePaths: task.scopePaths } : {}),
      })
    },
    abortSession: async (sessionKey) => {
      await piRuntimeInstance.abort(sessionKey)
    },
    onSnapshotUpdated: (snapshot) => {
      sendToShellRenderer(HOME_CHANNELS.butlerDeskUpdated, snapshot)
      hudWindow.sendDeskUpdated(snapshot)
    },
    onMissionAccepted: (mission) => {
      const ackTimer = setTimeout(() => {
        const latest = butlerMissionEngine
          ?.getSnapshot()
          .missions.find((item) => item.id === mission.id)
        if (!latest || latest.status !== 'planning') return
        const honorific = readButlerPrefs(APP_SETTINGS_PATH()).honorific.trim()
        const text = formatButlerLocalizedSpeech(
          tButler(currentLang(), 'speakAckReceived', { honorific }),
          honorific,
        )
        sendHudSpeechIfEnabled({
          text,
          enqueue: false,
          phase: 'ack',
          openFollowUp: false,
        })
      }, 220)
      ackTimer.unref?.()
    },
    onMissionPlanned: (_mission, dispatchedTasks, chiefReplyText) => {
      if (consumeChiefStreamSpoken()) return
      const honorific = readButlerPrefs(APP_SETTINGS_PATH()).honorific.trim()
      const cleanChief = chiefReplyText?.trim() ?? ''
      const text =
        cleanChief.length > 0
          ? cleanChief.slice(0, 240)
          : formatButlerLocalizedSpeech(
              tButler(currentLang(), 'speakMissionPlanned', {
                honorific,
                count: dispatchedTasks.length,
              }),
              honorific,
            )
      sendHudSpeechIfEnabled({
        text,
        enqueue: true,
        phase: 'planned',
        openFollowUp: true,
      })
    },
    onClarificationAsked: (_mission, replyText) => {
      if (consumeChiefStreamSpoken()) return
      const cleanText = replyText.trim().slice(0, 320)
      if (cleanText.length > 0) {
        sendHudSpeechIfEnabled({
          text: cleanText,
          enqueue: true,
          phase: 'clarifying',
          openFollowUp: true,
        })
      }
    },
    onPlanProposed: (_mission, plan, chiefReplyText) => {
      if (consumeChiefStreamSpoken()) return
      const honorific = readButlerPrefs(APP_SETTINGS_PATH()).honorific.trim()
      const cleanChief = chiefReplyText?.trim() ?? ''
      const text =
        cleanChief.length > 0
          ? cleanChief.slice(0, 320)
          : formatButlerLocalizedSpeech(
              tButler(currentLang(), 'speakPlanReview', {
                honorific,
                count: plan.steps.length,
                summary: plan.summary,
              }),
              honorific,
            )
      sendHudSpeechIfEnabled({
        text,
        enqueue: true,
        phase: 'plan_review',
        openFollowUp: true,
      })
    },
    onConversationalReply: (replyText) => {
      if (consumeChiefStreamSpoken()) return
      const cleanText = replyText.trim().slice(0, 320)
      if (cleanText.length > 0) {
        sendHudSpeechIfEnabled({
          text: cleanText,
          enqueue: true,
          phase: 'completed',
          openFollowUp: !chiefEndedVoiceCallThisTurn,
        })
      }
    },
    onDecisionCreated: (decision, task) => {
      const lang = currentLang()
      const taskLabel = task?.title ?? decision.title
      showButlerOsNotification(
        tButler(lang, 'notifyDecisionTitle', { title: decision.title }),
        tButler(lang, 'notifyDecisionBody', { task: taskLabel, summary: decision.summary }),
        () => openButlerDesk({ missionId: decision.missionId, decisionId: decision.id }),
      )
      const honorific = readButlerPrefs(APP_SETTINGS_PATH()).honorific.trim()
      const text = formatButlerLocalizedSpeech(
        tButler(lang, 'speakDecisionNeeded', {
          honorific,
          task: taskLabel,
          title: decision.title,
        }),
        honorific,
      )
      sendHudSpeechIfEnabled({
        text,
        enqueue: true,
        phase: 'decision',
        openFollowUp: true,
      })
    },
    onMissionCompleted: (mission, report) => {
      const prefs = readButlerPrefs(APP_SETTINGS_PATH())
      const lang = currentLang()
      const shellFocused = Boolean(
        shellWindow && !shellWindow.isDestroyed() && shellWindow.isFocused(),
      )
      if (prefs.notifyDone && !shellFocused) {
        showButlerOsNotification(
          tButler(lang, 'notifyDoneTitle', { name: prefs.name }),
          tButler(lang, 'notifyMissionDoneBody', { headline: report.headline }),
          () => openButlerDesk({ missionId: mission.id }),
        )
      }
      if (consumeChiefStreamSpoken()) return
      let text = ''
      if (mission.taskIds.length === 0) {
        text = report.summary.trim() || report.headline.trim()
      } else {
        const nonListLines = report.summary
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !line.startsWith('- '))
        const conciseSummary = (
          nonListLines.length > 0
            ? nonListLines.join(' ')
            : report.summary
                .split(/\r?\n/)
                .map((line) => line.replace(/^-\s*/, '').trim())
                .filter(Boolean)
                .slice(0, 2)
                .join(' ')
        ).slice(0, 260)
        const honorific = prefs.honorific.trim()
        text = formatButlerLocalizedSpeech(
          tButler(lang, 'speakMissionDone', {
            honorific,
            headline: report.headline,
            summary: conciseSummary,
          }),
          honorific,
        )
      }
      sendHudSpeechIfEnabled({
        text,
        enqueue: true,
        phase: 'completed',
        openFollowUp: true,
      })
    },
  })
  activeButlerMissionEngine = butlerMissionEngine
  void butlerMissionEngine.init()
  addAskRunObserver({
    onBegin: (input) => {
      if (isButlerChiefSession(input.sessionKey)) {
        chiefStreamCounter += 1
        chiefLastTurnStreamSpoken = false
        chiefEndedVoiceCallThisTurn = false
        chiefStream = {
          turnId: `chief-${chiefStreamCounter}`,
          chunker: createStreamingSpeechChunker(),
          lastMsgRaw: '',
          emittedChunks: 0,
          aborted: false,
          active: true,
          callbackSuppressed: false,
        }
        return
      }
      if (isButlerWorkerSession(input.sessionKey)) return
      butlerService.observer.onBegin?.(input)
    },
    onEvent: (event) => {
      if (event.sessionKey && isButlerWorkerSession(event.sessionKey)) {
        if (event.type === 'tool-start') {
          const payloadObj =
            event.payload && typeof event.payload === 'object'
              ? (event.payload as { name?: unknown; input?: unknown })
              : null
          const toolName = typeof payloadObj?.name === 'string' ? payloadObj.name.trim() : ''
          if (toolName.length > 0) {
            const toolInput =
              payloadObj?.input &&
              typeof payloadObj.input === 'object' &&
              !Array.isArray(payloadObj.input)
                ? (payloadObj.input as Record<string, unknown>)
                : undefined
            butlerMissionEngine?.recordWorkerEvent(event.sessionKey, {
              type: 'tool-start',
              toolName,
              input: toolInput,
              kind: stepKindForTool(toolName),
            })
          }
        } else if (event.type === 'tool-executed') {
          const payloadObj =
            event.payload && typeof event.payload === 'object'
              ? (event.payload as {
                  call?: { name?: unknown }
                  execution?: { isError?: unknown; summary?: unknown }
                })
              : null
          const toolName =
            typeof payloadObj?.call?.name === 'string' ? payloadObj.call.name.trim() : ''
          if (toolName.length > 0) {
            butlerMissionEngine?.recordWorkerEvent(event.sessionKey, {
              type: 'tool-executed',
              toolName,
              isError: payloadObj?.execution?.isError === true,
              ...(typeof payloadObj?.execution?.summary === 'string'
                ? { summary: payloadObj.execution.summary }
                : {}),
            })
          }
        } else if (event.type === 'text' && typeof event.payload === 'string') {
          butlerMissionEngine?.recordWorkerEvent(event.sessionKey, {
            type: 'text',
            text: event.payload,
          })
        } else if (event.type === 'reasoning') {
          butlerMissionEngine?.recordWorkerEvent(event.sessionKey, {
            type: 'reasoning',
          })
        }
        return
      }
      if (event.sessionKey && isButlerChiefSession(event.sessionKey)) {
        if (!chiefStream || !chiefStream.active || chiefStream.aborted) return
        if (event.type === 'tool-start') {
          chiefStream.lastMsgRaw = ''
          return
        }
        if (event.type === 'stop' || event.type === 'error') {
          chiefStream.aborted = true
          chiefStream.chunker.reset()
          return
        }
        if (event.type === 'text' && typeof event.payload === 'string') {
          const payloadText = event.payload
          let delta = ''
          if (!chiefStream.lastMsgRaw) {
            delta = payloadText
          } else if (payloadText.startsWith(chiefStream.lastMsgRaw)) {
            delta = payloadText.slice(chiefStream.lastMsgRaw.length)
          } else if (chiefStream.lastMsgRaw.startsWith(payloadText)) {
            return
          } else {
            delta = `\n${payloadText}`
          }
          chiefStream.lastMsgRaw = payloadText
          if (delta) {
            const sentences = chiefStream.chunker.push(delta, 'delta')
            for (const s of sentences) {
              emitChiefStreamSpeech(s, false)
            }
          }
        }
        return
      }
      butlerService.observer.onEvent?.(event)
    },
    onConfirm: (sessionKey, req) => {
      if (isButlerChiefSession(sessionKey) || isButlerWorkerSession(sessionKey)) return
      butlerService.observer.onConfirm?.(sessionKey, req)
    },
    onFinish: (sessionKey) => {
      if (isButlerChiefSession(sessionKey)) {
        if (chiefStream && chiefStream.active) {
          if (!chiefStream.aborted) {
            const tail = chiefStream.chunker.flush()
            for (let i = 0; i < tail.length; i += 1) {
              emitChiefStreamSpeech(tail[i]!, i === tail.length - 1)
            }
          }
          chiefLastTurnStreamSpoken =
            !chiefStream.aborted &&
            chiefStream.emittedChunks > 0 &&
            !chiefStream.callbackSuppressed
          chiefStream.active = false
          chiefStream = null
        }
        return
      }
      if (isButlerWorkerSession(sessionKey)) {
        butlerMissionEngine?.recordWorkerStep(sessionKey, null)
        return
      }
      butlerService.observer.onFinish?.(sessionKey)
    },
  })
  registerButlerIpc({
    settingsPath: APP_SETTINGS_PATH,
    service: butlerService,
    missionEngine: butlerMissionEngine,
    memoryPath: () => butlerMemoryFile,
    autopilot: butlerAutopilotService,
    activeContextBridge: butlerActiveContextBridge,
    openDesk: openButlerDesk,
    voiceService: butlerVoiceService,
    showHud: () => {
      if (!hudWindow.isVisible()) hudWindow.show()
    },
    focusHud: () => {
      if (!hudWindow.isVisible()) {
        hudWindow.show()
      } else {
        hudWindow.webContents()?.focus()
      }
    },
    broadcastShell: (channel, payload) => {
      sendToShellRenderer(channel, payload)
      tabManager?.drawerOverlayWebContents()?.send(channel, payload)
    },
    broadcastHud: (channel, payload) => {
      hudWindow.send(channel, payload)
    },
    isHudSender: (wc) => hudWindow.isHudSender(wc),
    isShellSender: (wc) =>
      Boolean(shellWindow && !shellWindow.isDestroyed() && shellWindow.webContents === wc),
    openTarget: (target: ButlerOpenTarget) => {
      if (target.type === 'file') {
        routeDocumentPath(target.path)
        revealShellWindow()
      } else if (target.type === 'session') {
        openButlerSession(target.sessionKey)
      } else if (target.type === 'desk') {
        openButlerDesk({
          ...(target.missionId ? { missionId: target.missionId } : {}),
          ...(target.decisionId ? { decisionId: target.decisionId } : {}),
        })
      } else if (target.type === 'todo') {
        deliverDeepLink({ view: 'desktop' })
      } else if (target.type === 'settings') {
        openHomeSettings('butler')
      }
      hudWindow.hide()
    },
    hideHud: () => hudWindow.hide(),
    resizeHud: (height) => hudWindow.setHeight(height),
  })
  setProjectChatLifecycleHooks({
    onDeleteChat: ({ projectId, chatId }) => {
      const key = `${projectId}:${chatId}`
      clearAskSessionInMain(key)
      piRuntime?.deleteSession(key)
    },
    onRebindChat: ({ projectId, oldChatId, newChatId }) =>
      piRuntime?.rebindSession(`${projectId}:${oldChatId}`, `${projectId}:${newChatId}`),
  })
  stopAiSettingsSync = onAiSettingsUpdated(() => {
    piRuntime?.syncEnvironmentAndConfig()
  })
  configureMcpRuntime({
    version: app.getVersion(),
    defaultSaveDir: () => defaultSaveDir(),
    openPath: (filePath) => routeDocumentPath(filePath),
    docsControl: mcpDocsControl,
    slidesControl: mcpSlidesControl,
    sheetsControl: mcpSheetsControl,
    // documents the user has open: the tab list plus each family's own bridge,
    // so an agent reaches a tab nobody but the user opened
    openDocumentsControl: createOpenDocumentsControl({
      list: async () => {
        const tabs = tabManager ? await tabManager.openDocuments() : []
        return [...tabs, ...(await detachedOpenDocuments())]
      },
      webContentsFor: (tabId) =>
        tabManager?.webContentsForTab(tabId) ?? detachedWebContentsFor(tabId),
      closeTab: (tabId) =>
        closeDetachedWithoutPrompt(tabId) || (tabManager?.closeTabWithoutPrompt(tabId) ?? false),
      defaultSaveDir: () => defaultSaveDir(),
      // each app's read/save/discard from the registry: markdown/html/pdf are
      // the apps' own functions, the three session families wrap the controls above
      agents: mcpAgentIo,
    }),
    // the headless create_*/read_* tools delegate to the bundled genoffice CLI
    // (the same engines, no second implementation); it runs on the app's own
    // Node runtime via ELECTRON_RUN_AS_NODE
    cliRunner: bundledCliRunner(),
    // the Home desktop's state for the `desktop` tool; the same deps the
    // control socket's desktop domain serves
    desktopControl: desktopControlDeps,
    // lets the content tools take a `document` argument (tab id or path) and edit
    // a tab the *user* has open, with no create_session involved
    resolveTarget: createOpenTargetResolver({
      list: async () => {
        const tabs = tabManager ? await tabManager.openDocuments() : []
        return [...tabs, ...(await detachedOpenDocuments())]
      },
      webContentsFor: (tabId) =>
        tabManager?.webContentsForTab(tabId) ?? detachedWebContentsFor(tabId),
      // an agent editing a background tab would otherwise work where nobody can
      // see it: switch to that tab and bring its window forward first
      activate: (tabId) => {
        if (!activateDetached(tabId)) tabManager?.activateTab(tabId)
      },
      revealWindow: (tabId) => {
        if (!isDetachedTabId(tabId)) revealShellWindow()
      },
    }),
    logFilePath: join(app.getPath('userData'), 'mcp-log.txt'),
    auditFilePath: join(app.getPath('userData'), 'mcp-audit.json'),
    onAuditChanged: (snapshot) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(HOME_CHANNELS.mcpAuditChanged, snapshot)
      }
    },
  })
  installUiScale()
  installGrantBridgeAndRelease()
  installTabKeys()
  installRendererGoneGuard()
  // The desktop's AI drawer rides app-settings.json (`aiDock`, renderer-owned
  // writes): a change must re-fit the embedded document views even when no
  // resize or activation happens to trigger a layout pass. That pass is also
  // what re-fits the drawer's native overlay view over the active document
  // (ai-drawer-view.ts, mounted by the TabManager wiring): a drawer opened,
  // closed, resized or pet-dragged while a document is showing lands here,
  // and the layout hands the new state to the overlay along with the document
  // geometry. The broadcasts go out BEFORE the layout on purpose: the
  // overlay's renderer flips its shape (drawer or pet) on the broadcast while
  // the layout hands the view its new bounds — sending them first closes the
  // gap to the same beat, so the two never paint a half-flipped frame (a
  // transparent drawer hole, or a panel crammed into the pet rect). The
  // settled value reaches the Home renderer and the overlay's own panel copy
  // alike: the pet-only mode IS this broadcast's consumer.
  watchAiDock(APP_SETTINGS_PATH(), (dock) => {
    sendToShellRenderer(HOME_CHANNELS.aiDockChanged, dock)
    tabManager?.drawerOverlayWebContents()?.send(HOME_CHANNELS.aiDockChanged, dock)
    // All hosted editor tab renderers hear the same broadcast so each reserves
    // or releases its own AI slot from it.
    for (const tab of tabManager?.list() ?? []) {
      if (
        tab.kind !== 'docs' &&
        tab.kind !== 'sheets' &&
        tab.kind !== 'slides' &&
        tab.kind !== 'pdf' &&
        tab.kind !== 'markdown' &&
        tab.kind !== 'html'
      ) {
        continue
      }
      const wc = tabManager?.webContentsForTab(tab.id)
      if (wc && !wc.isDestroyed()) wc.send(HOME_CHANNELS.aiDockChanged, dock)
    }
    tabManager?.layout()
  })
  // the dock's own prefs, the same shape: a settings write (or a drag's
  // order commit on either mount, or a custom launcher added/removed)
  // settles in app-settings.json and lands here — the broadcast reaches
  // both dock renderers (Home's pill and the doc-mode overlay view, which
  // sizes itself from the same numbers), and the layout re-cuts the
  // overlay's rect for the new base size / strength / item count the way
  // the aiDock watcher re-fits the drawer's view
  const initialDockPrefs = readDockPrefs(APP_SETTINGS_PATH())
  cachedDockCustomCount = initialDockPrefs.customItems.length
  cachedDockHasPlayerCustom = initialDockPrefs.customItems.some(
    (item) => item.kind === 'app' && item.target === 'app:player',
  )
  watchDockPrefs(APP_SETTINGS_PATH(), (prefs) => {
    cachedDockCustomCount = prefs.customItems.length
    cachedDockHasPlayerCustom = prefs.customItems.some(
      (item) => item.kind === 'app' && item.target === 'app:player',
    )
    sendToShellRenderer(HOME_CHANNELS.dockPrefsChanged, prefs)
    tabManager?.dockOverlayWebContents()?.send(HOME_CHANNELS.dockPrefsChanged, prefs)
    tabManager?.layout()
  })
  // Broadcast AI pet preference updates (species, toggles, interaction counts)
  // to both the shell renderer and the floating drawer overlay view.
  watchAiPetPrefs(APP_SETTINGS_PATH(), (prefs) => {
    sendToShellRenderer(HOME_CHANNELS.aiPetChanged, prefs)
    tabManager?.drawerOverlayWebContents()?.send(HOME_CHANNELS.aiPetChanged, prefs)
  })
  // the AI panel's global permission mode, the same store-watch shape: a
  // write from either panel mount (the dropdown) settles in app-settings.json
  // and lands here — the broadcast reaches BOTH panel mounts (Home's copy
  // and the doc-mode overlay's), so the confirm gate and the mode chip flip
  // on the same beat. No layout follows: the mode is trust posture, not
  // geometry; the next gated tool call (or the chip's re-render) reads it
  // immediately through each panel's own mode ref.
  watchAiPermissions(APP_SETTINGS_PATH(), (mode) => {
    sendToShellRenderer(HOME_CHANNELS.aiPermissionsChanged, mode)
    tabManager?.drawerOverlayWebContents()?.send(HOME_CHANNELS.aiPermissionsChanged, mode)
  })
  watchPiAgentPrefs(APP_SETTINGS_PATH(), (prefs) => {
    const effective = isEnvLegacyEngineForced() ? { ...prefs, engine: 'legacy' as const } : prefs
    sendToShellRenderer(PI_AGENT_CHANNELS.prefsChanged, effective)
    tabManager?.drawerOverlayWebContents()?.send(PI_AGENT_CHANNELS.prefsChanged, effective)
    piRuntime?.syncEnvironmentAndConfig()
  })
  watchButlerPrefs(APP_SETTINGS_PATH(), (prefs) => {
    sendToShellRenderer(HOME_CHANNELS.butlerChanged, prefs)
    tabManager?.drawerOverlayWebContents()?.send(HOME_CHANNELS.butlerChanged, prefs)
    butlerHud?.send(HOME_CHANNELS.butlerChanged, prefs)
  })
  stopButlerVoiceWatch = watchButlerVoiceConfig(APP_SETTINGS_PATH(), (voiceCfg) => {
    sendToShellRenderer(HOME_CHANNELS.butlerVoiceChanged, voiceCfg)
    tabManager?.drawerOverlayWebContents()?.send(HOME_CHANNELS.butlerVoiceChanged, voiceCfg)
    butlerHud?.send(HOME_CHANNELS.butlerVoiceChanged, voiceCfg)
  })
  let deferredScheduled = false
  let deferredExecuted = false
  const runDeferredStartupTasks = (): void => {
    if (deferredExecuted) return
    deferredExecuted = true
    ensureProxyStarted()
    initAnalytics()
    analytics.track('app_launch')
    startSheetsCaptureServer()
    void startMcpFromSettings(currentMcpSettings()).catch((error) => {
      console.error('[mcp] failed to start on boot:', error)
    })
    // deferred to ready: labels need currentLang(), which reads app.getLocale()
    installBackToHomeItems()
    installDockMenu()
    initAutoUpdater(() => shellWindow, currentUpdateChannel())
    // resource watchdog: a renderer that stays hot for minutes gets diagnostics
    // recorded and the user an offer to close the document (headless exports
    // are short-lived and unattended)
    if (headlessArgv.kind === 'none') {
      startRendererWatchdog({
        describe: (wc) => tabManager?.describeWebContents(wc.id) ?? null,
        parentWindow: (wc) => BrowserWindow.fromWebContents(wc) ?? shellWindow,
        closeDocument: async (wc) => {
          const id = tabManager?.tabIdForWebContents(wc.id)
          if (id && tabManager) await tabManager.closeTab(id)
          else BrowserWindow.fromWebContents(wc)?.close()
        },
        t: (key, params) => tm(key, params),
      })
    }
    // last session's pinned widgets reopen onto the desktop (after the launch
    // paths, so a pinned file the CLI also asked for is one tab, pinned once)
    restoreDesktopPins()

    const tabControl = controlHandler({
      reveal: revealShellWindow,
      openDocument: openDocumentPath,
      activateTab: (id) => {
        if (!activateDetached(id)) tabManager?.activateTab(id)
      },
      findTab: (path) => tabManager?.findTabByPath(path) ?? findDetachedTabByPath(path),
    })
    const desktopControl = desktopControlHandler(desktopControlDeps)
    startControlServer(app.getPath('userData'), (req) =>
      req.cmd === 'desktop' ? desktopControl(req) : tabControl(req),
    ).then(
      (server) => {
        controlServer = server
      },
      (err: unknown) => console.warn('[control] not listening:', err),
    )

    systemPresence = installSystemPresence({
      settingsPath: APP_SETTINGS_PATH,
      lang: () => currentLang(),
      // the brand icon through the same ?asset pipeline as the menu icons
      // (hashed asset names break nativeImage's @2x sibling lookup, so the
      // retina frame attaches by hand); template-rendered on macOS
      trayIcon: () => {
        const icon = loadMenuIcon(trayIcon1x, trayIcon2x)
        if (process.platform === 'darwin') icon.setTemplateImage(true)
        return icon
      },
      showMainWindow: summonHome,
      summonPalette,
      summonButler,
      openAsk: (query) => deliverDeepLink(query ? { view: 'ask', query } : { view: 'ask' }),
    })
    registerDeepLinkClient()

    // first index scan and CLI link registration run after the first paint settles
    const indexTimer = setTimeout(() => ensureFileIndexer()?.refresh(), 4000)
    indexTimer.unref?.()
    const cliTimer = setTimeout(() => installCliLinkBestEffort(APP_SETTINGS_PATH()), 3000)
    cliTimer.unref?.()
    if (readButlerPrefs(APP_SETTINGS_PATH()).enabled) {
      const prewarmButlerTimer = setTimeout(() => butlerHud?.prewarm(), 2500)
      prewarmButlerTimer.unref?.()
    }
  }

  scheduleDeferredStartupTasks = () => {
    if (deferredScheduled) return
    deferredScheduled = true
    setImmediate(runDeferredStartupTasks)
  }

  // Fallback timer ensures deferred services still initialize even if reveal takes longer.
  const deferredFallback = setTimeout(scheduleDeferredStartupTasks, 1800)
  deferredFallback.unref?.()

  setUpdateCheckInvoker(() => void checkForUpdatesNow())
  // every app's Settings entry (⌘, / Ctrl+,) lands on the shell's Settings view
  setSettingsInvoker(() => openSettingsView())

  createShellWindow()
  bootTelemetry.mark('tShellCreated')

  openLaunchPaths(pendingLaunchPaths)
  pendingLaunchPaths = []
  for (const recoverAs of pendingUnsavedNewRecoveries()) void newSheetTab(recoverAs)

  // a cold win/linux protocol launch carries its links in this process's argv
  for (const link of deepLinksFromArgv(process.argv)) {
    const payload = parseDeepLink(link)
    if (payload) deliverDeepLink(payload)
  }
  for (const link of handoff?.earlyOpenUrls ?? []) {
    const payload = parseDeepLink(link)
    if (payload) deliverDeepLink(payload)
  }
  // deliver anything that queued before app ready, in arrival order
  deepLinkRouter.flushPending()

  for (const second of handoff?.earlySecondInstances ?? []) {
    handleSecondInstanceArgs(second.argv, second.additionalData)
  }

  // a failed hotkey registration is not permanent: whatever held the
  // accelerator may have quit since, so each time one of our windows gains
  // focus is a free moment to try again (retryHotkey no-ops while active)
  app.on('browser-window-focus', () => {
    systemPresence?.retryHotkey()
    if (shellWindow && !shellWindow.isDestroyed()) shellWindow.flashFrame(false)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createShellWindow()
  })
}

// Standalone fallback when index.ts is launched directly outside boot.ts.
if (
  !(globalThis as { __genofficeBootDriven?: boolean }).__genofficeBootDriven &&
  !process.env.VITEST
) {
  void app.whenReady().then(() => bootShellCore())
}

app.on('window-all-closed', () => {
  // A headless export destroys its hidden window between documents; only
  // runHeadlessExportEntry decides when that run is over.
  if (headlessArgv.kind !== 'none') return
  // close-to-tray: the tray and the global hotkey keep the app alive and either
  // reopens the window (charter Gate B — reachable on every platform now);
  // a missing presence means no tray and no hotkey, so there is no way back
  // and quitting stays the only sane default. macOS outlives its windows by
  // convention (see 'activate'), so the pref is a no-op there.
  if (process.platform !== 'darwin' && !(systemPresence?.settings().closeToTray ?? false)) {
    app.quit()
  }
})

app.on('before-quit', () => {
  void backUpWhiteboards()
  activeButlerAutopilot?.dispose()
  activeButlerAutopilot = null
  void activeButlerMissionEngine?.dispose()
  activeButlerMissionEngine = null
  piRuntime?.disposeAll()
  terminalWorkspace?.dispose()
  terminalManager?.disposeAll()
  stopAiSettingsSync?.()
  stopAiSettingsSync = null
  // No close prompt may fall through to "Save" during shutdown
  markSheetsShuttingDown()
  stopSheetsSidecar()
  // release the MCP port synchronously (macOS keeps the process alive after
  // the last window closes, so window-all-closed is not enough)
  stopMcpSync()
})

// after every window has closed, so the shell window's own 'closed' republish cannot revive the file
app.on('will-quit', () => {
  terminalWorkspace?.dispose()
  terminalWorkspace = null
  terminalManager?.disposeAll()
  terminalManager = null
  fileIndexer?.stop()
  kbFolderWatcher?.dispose()
  kbFolderWatcher = null
  fileIndexStore?.close()
  stopAuthWatch?.()
  for (const watcher of folderWatchers.values()) watcher.close()
  controlServer?.close()
  // global shortcuts and the tray icon must not outlive the process
  systemPresence?.dispose()
  systemPresence = null
  stopButlerVoiceWatch?.()
  stopButlerVoiceWatch = null
  activeButlerVoiceService?.dispose()
  activeButlerVoiceService = null
  butlerHud?.dispose()
  butlerHud = null
  // a second instance that lost the lock quits too; it must not delete the running editor's list
  if (ownsOpenDocumentsRegistry) clearOpenDocuments(OPEN_DOCUMENTS_PATH())
})
