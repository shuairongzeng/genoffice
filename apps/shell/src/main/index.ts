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
import { isLang, normalizeLang, setUiLang, type Lang } from '@genoffice/i18n'
import { tMain } from './main-menu-i18n'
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
import { LIVE_LINK_CHANNELS } from '../shared/live-link-api'
import { LiveLinkService, createGrantBasedPathPolicy } from './live-link-service'
import { registerLiveLinkIpc, toLiveLinkChangedEvent } from './live-link-ipc'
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
import { butlerPlaybooksPath, readButlerPlaybooks, resolvePlaybookContextForTask } from './butler/butler-playbook-store'
import { butlerMissionsPath } from './butler/butler-mission-store'
import { createButlerMissionEngine, type ButlerMissionEngine } from './butler/butler-mission-engine'
import {
  applyPlaybookToolAllowlist,
  createButlerChiefExtension,
  createButlerWorkerExtension,
} from './butler/butler-orchestrator-extension'
import { createButlerHudWindow, type ButlerHudWindow } from './butler/butler-hud-window'
import { createButlerVoiceHudRuntime, type ButlerVoiceHudRuntime } from './butler/butler-voice-hud-runtime'
import { butlerWorkflowStatePath, createButlerWorkflowScheduler, type ButlerWorkflowScheduler } from './butler/butler-workflow-scheduler'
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
let activeButlerWorkflow: ButlerWorkflowScheduler | null = null
let activeButlerVoiceService: ButlerVoiceService | null = null
let activeButlerVoiceHudRuntime: ButlerVoiceHudRuntime | null = null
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
        const task = butlerMissionEngine.getSnapshot().tasks.find((item) => item.sessionKey === sessionKey)
        const playbook = resolvePlaybookContextForTask(butlerPlaybooksPath(app.getPath('userData')), { title: task?.title, brief: task?.brief, role })
        const excludeBuiltinTools = applyPlaybookToolAllowlist(resolveWorkerExcludedBuiltinTools(role), playbook?.allowedTools)
        return {
          key: `butler:worker:${role}:${playbook?.id ?? 'none'}:${sessionKey}`,
          factories: [createButlerWorkerExtension(butlerMissionEngine, role, { sessionKey, ...(task?.title ? { title: task.title } : {}), ...(task?.scopePaths ? { scopePaths: task.scopePaths } : {}), playbook })],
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
  const butlerVoiceHudRuntime = createButlerVoiceHudRuntime({
    userDataDir: app.getPath('userData'),
    hud: hudWindow,
    reservedAccelerators: () => {
      const sp = systemPresence?.settings()
      return sp && sp.hotkey.enabled ? [sp.hotkey.accelerator] : []
    },
  })
  activeButlerVoiceHudRuntime = butlerVoiceHudRuntime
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
  const butlerPlaybookFile = butlerPlaybooksPath(app.getPath('userData'))
  void readButlerPlaybooks(butlerPlaybookFile)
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
    getSplitTabs: () => {
      if (!tabManager) return []
      const pair = tabManager.getSplitTabs()
      if (!pair) return []
      const byId = new Map(tabManager.list().map((item) => [item.id, item]))
      return [pair.left, pair.right].flatMap((entry) => {
        const meta = entry ? byId.get(entry.id) : undefined
        return meta ? [{ id: meta.id, kind: meta.kind, title: meta.title, ...(meta.filePath ? { filePath: meta.filePath } : {}) }] : []
      })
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
  const butlerWorkflowScheduler = createButlerWorkflowScheduler({
    statePath: butlerWorkflowStatePath(app.getPath('userData')),
    workspaceRoot: app.getPath('userData'),
    engineDeps: { listOpenDocuments: () => (tabManager?.list() ?? []).map((i) => ({ id: i.id, kind: i.kind, title: i.title, ...(i.filePath ? { filePath: i.filePath } : {}), active: i.id === tabManager?.activeTabId() })) },
    onSnapshotChanged: (snap) => sendToShellRenderer(HOME_CHANNELS.butlerWorkflowUpdated, snap),
  })
  activeButlerWorkflow = butlerWorkflowScheduler; butlerWorkflowScheduler.start()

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
    playbookPath: () => butlerPlaybookFile,
    autopilot: butlerAutopilotService,
    workflowScheduler: butlerWorkflowScheduler,
    activeContextBridge: butlerActiveContextBridge,
    voiceHudRuntime: butlerVoiceHudRuntime,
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
  const liveLinkService = new LiveLinkService({
    storePath: join(app.getPath('userData'), 'live-links.json'),
    pathPolicy: createGrantBasedPathPolicy(sharedPathGrants()),
    onManifestChanged: (manifest) => {
      const event = toLiveLinkChangedEvent(manifest)
      sendToShellRenderer(LIVE_LINK_CHANNELS.changed, event)
    },
  })
  registerLiveLinkIpc({
    service: liveLinkService,
    resolveDocumentPath: (documentKey) => {
      const tabs = tabManager?.list() ?? []
      const match = tabs.find((tab) => tab.filePath === documentKey || tab.id === documentKey)
      return match?.filePath
    },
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
  activeButlerWorkflow?.dispose()
  activeButlerWorkflow = null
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
  activeButlerVoiceHudRuntime?.dispose()
  activeButlerVoiceHudRuntime = null
  activeButlerVoiceService?.dispose()
  activeButlerVoiceService = null
  butlerHud?.dispose()
  butlerHud = null
  // a second instance that lost the lock quits too; it must not delete the running editor's list
  if (ownsOpenDocumentsRegistry) clearOpenDocuments(OPEN_DOCUMENTS_PATH())
})
