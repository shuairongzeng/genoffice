import type {
  AiChatResponse,
  AiCustomProtocol,
  AiMediaProviderConfig,
  AiMediaProviderId,
  AiMediaProviderMeta,
  AiProviderMeta,
  AiSearchProviderId,
  AiSearchProviderMeta,
  AiSettings,
  AiStreamChunk,
  AiStreamRequest,
  CodexModelCatalog,
} from '@genoffice/ai-provider'
import type { UpdateChannel, UpdateUiState } from './update-api'
import type { RunEvent, RunSummary } from '@genoffice/project-store'
import type { DesktopArrangeMode } from '@genoffice/cli/control-protocol'
import type { AiDockPrefs } from './desktop-geometry'
import type { DockCustomItem, DockOpenState, DockPrefs } from './dock-prefs'
import type { AiPetPrefs, AiPetPrefsPatch } from './ai-pet-prefs'
import type { ButlerPrefs, ButlerPrefsPatch, ButlerWorkerThinkingEffort } from './butler-prefs'
import type {
  ButlerActionResult,
  ButlerActiveContextConfigPatch,
  ButlerActiveContextState,
  ButlerApproveMissionPlanRequest,
  ButlerArchiveResult,
  ButlerAutopilotConfigPatch,
  ButlerAutopilotRunResult,
  ButlerAutopilotState,
  ButlerWorkflowCancelResponse,
  ButlerWorkflowDryRunResult,
  ButlerWorkflowResumeRequest,
  ButlerWorkflowRunRequest,
  ButlerWorkflowRunResponse,
  ButlerWorkflowSchedulePatch,
  ButlerWorkflowScheduleSaveResponse,
  ButlerWorkflowStudioSnapshot,
  ButlerDelegateResult,
  ButlerDeskSnapshot,
  ButlerDesktopActionRequest,
  ButlerDesktopActionResult,
  ButlerDesktopActionTarget,
  ButlerDesktopTodoAction,
  ButlerDesktopTodoItem,
  ButlerDesktopTodoRequest,
  ButlerDesktopTodoResult,
  ButlerHudState,
  ButlerMediaCommand,
  ButlerMemoryExportResult,
  ButlerMemoryImportRequest,
  ButlerMemoryImportResult,
  ButlerMemoryListQuery,
  ButlerMemoryListResult,
  ButlerMemoryMutationResult,
  ButlerMemoryUpdateRequest,
  ButlerMicArbitrationPatch,
  ButlerMicArbitrationState,
  ButlerMissionListFilter,
  ButlerMissionPlan,
  ButlerOpenDeskPayload,
  ButlerOpenTarget,
  ButlerProposedTaskStep,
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
} from './butler-api'
import type { ButlerPlaybookExportResult, ButlerPlaybookImportRequest, ButlerPlaybookImportResult, ButlerPlaybookInput, ButlerPlaybookListResult, ButlerPlaybookMatchQuery, ButlerPlaybookMatchResult, ButlerPlaybookMutationResult } from './butler-playbook-api'
import type {
  PiAgentCommandInfo,
  PiAgentConfirmReply,
  PiAgentConfirmRequest,
  PiAgentNoticePayload,
  PiAgentPromptRequest,
  PiAgentPromptResult,
  PiAgentStatusPayload,
  PiDiagnosticReport,
  PiEcosystemOverview,
  PiMagicMemoryEntry,
  PiPackageActionResult,
} from './pi-agent-api'
import type { PiAgentPrefs, PiAgentPrefsPatch } from './pi-agent-prefs'
import type { PendingAskQuery } from './ask-forward'
import type {
  AttachmentInfo,
  BrowserActionResult,
  BrowserAnnotationShot,
  BrowserPageAnnotation,
  BrowserPageRead,
  BrowserScreenshot,
  CliContext,
  CliRunRequest,
  CliRunResult,
  KbFileInfo,
  KbReadPage,
  KbSearchHit,
  ProxiedAppExecuteResult,
  ProxiedAppManifest,
  AgentTaskResult,
  AgentTaskStatus,
} from '@genoffice/agent-core'

// re-exported for the preload, which types its bridge against this module
export type {
  DockCustomItem,
  DockCustomCandidate,
  DockCustomKind,
  DockOpenState,
  DockPrefs,
} from './dock-prefs'
export type { AiPetBondStage, AiPetId, AiPetPrefs, AiPetPrefsPatch } from './ai-pet-prefs'
export type {
  ButlerPrefs,
  ButlerPrefsPatch,
  ButlerWorkerThinkingEffort,
} from './butler-prefs'
export type {
  ButlerArtifactRef,
  ButlerActiveContextConfig,
  ButlerActiveContextConfigPatch,
  ButlerActiveContextSnapshot,
  ButlerActiveContextState,
  ButlerApproveMissionPlanRequest,
  ButlerArchiveResult,
  ButlerAutopilotConfig,
  ButlerAutopilotConfigPatch,
  ButlerAutopilotIntervalMinutes,
  ButlerAutopilotRunRecord,
  ButlerAutopilotRunResult,
  ButlerAutopilotRunStatus,
  ButlerAutopilotState,
  ButlerWorkflowCancelResponse,
  ButlerWorkflowDryRunResult,
  ButlerWorkflowResumeRequest,
  ButlerWorkflowRunRequest,
  ButlerWorkflowRunResponse,
  ButlerWorkflowSchedulePatch,
  ButlerWorkflowScheduleSaveResponse,
  ButlerWorkflowStudioSnapshot,
  ButlerAutopilotTrigger,
  ButlerBriefing,
  ButlerBriefingItem,
  ButlerBriefingKind,
  ButlerBriefingRef,
  ButlerActionResult,
  ButlerConversationEntry,
  ButlerMemoryExportEnvelope,
  ButlerMemoryExportResult,
  ButlerMemoryImportRequest,
  ButlerMemoryImportResult,
  ButlerMemoryListQuery,
  ButlerMemoryListResult,
  ButlerMemoryMutationResult,
  ButlerMemoryStats,
  ButlerMemoryUpdateRequest,
  ButlerDecisionItem,
  ButlerDecisionKind,
  ButlerDecisionOption,
  ButlerDecisionResolution,
  ButlerDelegateResult,
  ButlerDeskSnapshot,
  ButlerDesktopActionRequest,
  ButlerDesktopActionResult,
  ButlerDesktopActionTarget,
  ButlerDesktopTodoAction,
  ButlerDesktopTodoItem,
  ButlerDesktopTodoRequest,
  ButlerDesktopTodoResult,
  ButlerHudState,
  ButlerMediaCommand,
  ButlerMicArbitrationPatch,
  ButlerMicArbitrationState,
  ButlerMission,
  ButlerMissionListFilter,
  ButlerMissionPlan,
  ButlerMissionReport,
  ButlerMissionStatus,
  ButlerOpenDeskPayload,
  ButlerOpenTarget,
  ButlerPartOfDay,
  ButlerProposedTaskStep,
  ButlerResolveDecisionRequest,
  ButlerResolveDecisionResult,
  ButlerRetryTaskRequest,
  ButlerSpeakRequest,
  ButlerSteerTaskRequest,
  ButlerStep,
  ButlerStepKind,
  ButlerSttLanguage,
  ButlerSttTranscribeRequest,
  ButlerSttTranscribeResult,
  ButlerSubTask,
  ButlerSubTaskStatus,
  ButlerSubmitError,
  ButlerSubmitResult,
  ButlerTaskStatus,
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
  ButlerVoiceProvider,
  ButlerWakePromptPayload,
  ButlerWakeSummonRequest,
  ButlerWakeSummonResult,
  ButlerWorkerActivityEntry,
  ButlerWorkerHealth,
  ButlerWorkerRole,
} from './butler-api'
export {
  BUTLER_DESKTOP_TODO_ACTIONS,
  BUTLER_MEDIA_COMMANDS,
  BUTLER_WORKER_ROLES,
  evaluateWorkerHealth,
  extractWorkerProgressNote,
  inferButlerWorkerRole,
  redactTelemetrySecrets,
  summarizeWorkerToolCall,
} from './butler-api'
export type {
  MagicContextEmbeddingMode,
  MagicContextStorageMode,
  PiAgentEngine,
  PiAgentPrefs,
  PiAgentPrefsPatch,
} from './pi-agent-prefs'
export type {
  PiAgentCommandInfo,
  PiAgentConfirmReply,
  PiAgentConfirmRequest,
  PiAgentNoticePayload,
  PiAgentPromptRequest,
  PiAgentPromptResult,
  PiAgentStatusPayload,
  PiDiagnosticItem,
  PiDiagnosticReport,
  PiDocCheckpoint,
  PiEcosystemOverview,
  PiInstalledPackageInfo,
  PiLoadedExtensionInfo,
  PiLoadedSkillInfo,
  PiMagicMemoryEntry,
  PiPackageActionResult,
} from './pi-agent-api'
export type {
  AgentTaskResult,
  AgentTaskStatus,
  BrowserActionResult,
  BrowserAnnotationShot,
  BrowserPageAnnotation,
  BrowserPageRead,
  BrowserScreenshot,
  ProxiedAppExecuteResult,
  ProxiedAppManifest,
} from '@genoffice/agent-core'

/** the describe answer: which document a delegation targets right now (main/document-agent.ts's shape) */
export interface DocumentAgentTarget {
  tabId: string
  kind: string
  title: string
}

/** result returned by `documentAgentUndo` */
export interface DocumentAgentUndoResult {
  ok: boolean
  error?: string
}

/** the `browser:ask-about` push's payload: the annotation the "ask AI" entry sent */
export type BrowserAskAboutPayload = BrowserPageAnnotation
export type { RunEvent, RunSummary } from '@genoffice/project-store'
import type { ButlerVoiceHudPreloadBridge } from './butler-voice-hud-api'
import type { AiPanelPrefs } from '@genoffice/ui/ai-panel-prefs'
import type { AiPermissionMode } from '@genoffice/ui/ai-permission-mode'
export type { AiPermissionMode }
/** one "this document came from an AI task" fact (main/ai-lineage.ts's shape) */
export interface AiLineageEntry {
  path: string
  task: string
  summary: string
  at: string
}

// ---- the Knowledge Base center's answer shapes ----

/** one corpus source's readiness, as the center lists it */
export interface KbSourceEntry {
  kind: 'folder' | 'file'
  path: string
  name: string
  /** entries extracted and searchable (files: 1 or 0) */
  indexed: number
  /** entries whose extraction failed (error or name-only) */
  errors: number
  status: 'ready' | 'indexing' | 'error' | 'empty'
}

/** the sources report: every source plus the pipeline's own state */
export interface KbSourcesReport {
  /** a walk or extraction batch is in flight (the report's global half) */
  scanning: boolean
  /** files waiting for extraction */
  pending: number
  sources: KbSourceEntry[]
  /** the entry cap cut the file list (the index holds more than it showed) */
  truncated: boolean
  /** live folder watcher and offline local OCR status snapshot */
  watchOcr?: KbWatchOcrStatus
}

/** one recall-test hit: the path plus the matched excerpt */
export interface KbRecallHit {
  path: string
  name: string
  ext: string
  snippet: string
}
import type { FoundSkill, ForeignSkillCandidate, InstalledPlugin } from './found-skill'
import type { KbWatchOcrStatus } from './kb-watch-ocr'
import type { DocumentTabKind, TabKind } from './tabs-api'
import type { EditorCommandId } from './editor-commands'
import type { SplitPaneSide, SplitState } from './split-api'
import type {
  CompareAskAiPayload,
  CompareOpenOptions,
  CompareResult,
  CompareRunRequest,
  CompareTabSource,
} from './compare-api'

export type { SplitPaneSide, SplitState } from './split-api'
export type {
  CompareAskAiPayload,
  CompareDocumentMeta,
  CompareOpenOptions,
  CompareResult,
  CompareRunRequest,
  CompareSourceRef,
  CompareTabSource,
  DiffRow,
  DiffStats,
  InlineDiffSegment,
} from './compare-api'
import type {
  TerminalAskAiPayload,
  TerminalBlock,
  TerminalCommandSnippet,
  TerminalCreateOpts,
  TerminalDrawerRequest,
  TerminalEvent,
  TerminalOpenTabOpts,
  TerminalSaveProfileInput,
  TerminalSaveSnippetInput,
  TerminalSessionSnapshot,
  TerminalSessionSummary,
  TerminalShellOption,
  TerminalWorkspaceAction,
  TerminalWorkspaceProfile,
  TerminalWorkspaceSnapshot,
} from './terminal-api'

export type {
  TerminalAskAiPayload,
  TerminalBlock,
  TerminalBlockStatus,
  TerminalCommandSnippet,
  TerminalCreateOpts,
  TerminalDrawerRequest,
  TerminalDropZone,
  TerminalEvent,
  TerminalGroup,
  TerminalGroupColor,
  TerminalLayoutNode,
  TerminalLayoutPreset,
  TerminalLeafNode,
  TerminalMode,
  TerminalOpenTabOpts,
  TerminalProfileLayoutNode,
  TerminalSaveProfileInput,
  TerminalSaveSnippetInput,
  TerminalSessionSnapshot,
  TerminalSessionSummary,
  TerminalShellKind,
  TerminalShellOption,
  TerminalSplitDirection,
  TerminalSplitNode,
  TerminalWorkspaceAction,
  TerminalWorkspaceProfile,
  TerminalWorkspaceSnapshot,
} from './terminal-api'

export interface AttachmentAddResult {
  accepted: AttachmentInfo[]
  /** per-file rejection messages, already localized by the main process */
  rejected: string[]
}

export interface AttachmentReadResult {
  ok: boolean
  error?: string
  totalChars?: number
  text?: string
  offset?: number
}

export interface AttachmentImageResult {
  ok: boolean
  /** raw base64 (no data: URL prefix) */
  base64?: string
  mime?: string
  error?: string
}

/**
 * One agent-run lifecycle event crossing the runs IPC. The main process stamps
 * the timestamp; the caps (instruction 200 / chatId 100 / error 500 chars) are
 * the store's own.
 */
export type RunEventInput = Omit<RunEvent, 'ts'>

/** args of the runs IPC's append (project-store's first-class runs API) */
export interface AppendRunEventRequest {
  projectId: string
  runId: string
  kind: RunEvent['kind']
  instruction?: string
  chatId?: string
  outcome?: 'done' | 'cancelled' | 'discarded'
  error?: string
}

/** UI language; kept self-contained here (mirrors Lang in @genoffice/i18n) */

export type UiLanguage =
  | 'zh'
  | 'en'
  | 'ja'
  | 'ko'
  | 'fr'
  | 'de'
  | 'es'
  | 'th'
  | 'id'
  | 'ru'
  | 'ar'
  | 'pt'
  | 'it'
  | 'pl'
  | 'cs'
  | 'nl'
  | 'ms'
  | 'he'
  | 'hi'
  | 'zh-TW'
  | 'vi'

/** UI theme preference */
export type UiTheme = 'light' | 'dark' | 'system'

/**
 * Document page theme preference (genoffice#1811): what the editors' canvas/paper does
 * relative to the UI theme. 'follow' reproduces the previous single-theme
 * behavior; 'light'/'dark' pin the paper regardless of the UI theme.
 */
export type DocTheme = 'follow' | 'light' | 'dark'

/** shell-wide AutoSave default for every editor; updatedAt is 0 until first set */
/** mirrors AUTHOR_NAME_MAX in @genoffice/electron-utils (the renderer cannot import it) */
export const AUTHOR_NAME_MAX = 120

export interface AuthorNameSetting {
  /** stored override; '' means "use fallback" */
  value: string
  /** the OS account name */
  fallback: string
}

export interface AutoSaveDefault {
  on: boolean
  updatedAt: number
}

/**
 * The ceilings a delimited import (a .csv/.tsv opened as a workbook) may
 * reach, in megabytes. The core owns them (the gateway's csv-limits); the
 * shell offers them as a setting.
 */
export {
  CSV_IMPORT_DEFAULT_LIMIT_MB,
  CSV_IMPORT_LIMIT_CHOICES_MB,
} from '@genoffice/xlsx-gateway/gateway/csv-limits'

/** local MCP server state (persisted in userData/app-settings.json) */
import type {
  McpApprovalDecision,
  McpApprovalMode,
  McpApprovalResolveResult,
  McpAuditSnapshot,
} from './mcp-audit-api'
export * from './mcp-audit-api'

export interface McpStatus {
  running: boolean
  enabled: boolean
  port: number
  /** headless generation (create_docx without opening the UI) is allowed */
  background: boolean
  /** server/tool activity is recorded to the local log file */
  logging: boolean
  /** base URL when running, else null */
  url: string | null
  /** capability families the running build exposes, e.g. ['docs', 'slides'] */
  capabilities: string[]
  /** present when the last start attempt failed (e.g. port in use) */
  error?: string
}

/**
 * One open tab as the surface context reports it (`home:surface-tabs`): the
 * shell strip's tabs and the detached editor windows both satisfy it. The
 * agent loop's "current surface" prompt section is built from this — the
 * model learns which tab the person is looking at, which document is open,
 * and what else a `shell:switch_tab` away (agent-core's SurfaceTab is the
 * structural twin this answer feeds).
 */
export interface SurfaceTabInfo {
  id: string
  /** the tab's app family ('home' | 'browser' | 'docs' | … | 'help') */
  kind: string
  title: string
  active: boolean
  /** browser tabs: the page's current URL */
  url?: string
  /** document tabs: the absolute path behind the tab (absent while untitled) */
  filePath?: string
  /** the tab lives in its own OS window (a detached editor) */
  detached?: boolean
}

/** a recent file entry shown on the home screen; type derives from the extension */
export interface RecentEntry {
  path: string
  name: string
  /** lowercased extension without the dot ('docx' | 'xlsx' | 'pptx') */
  ext: string
  /** last-modified time, ms since epoch */
  mtimeMs: number
  /** file size in bytes */
  sizeBytes: number
  /** whether the user starred this file */
  starred: boolean
  /** the starred group this file belongs to (absent when ungrouped); only
      populated by the starred() query — the other list queries omit it */
  group?: string
  /** the path failed to stat (disconnected drive, moved, deleted) — kept
      listed like Word's recents instead of silently dropped (r158) */
  missing?: boolean
  /** the path is a directory (set by statPaths; drives icon shape and opens) */
  directory?: boolean
}

/** paged query for the home file lists */
export interface RecentQuery {
  /** number of entries to skip (default 0) */
  offset?: number
  /** page size; 0 returns no entries but still reports totals (default 50) */
  limit?: number
  /** restrict to one extension ('docx' | 'xlsx' | 'pptx'); omit for all */
  ext?: string
  /** starred() only: restrict to one starred group; omit for all */
  group?: string
}

export interface RecentPage {
  entries: RecentEntry[]
  /** total matching the query's ext filter */
  total: number
  /** total ignoring the ext filter (for the sidebar counters) */
  totalAll: number
}

/** local file search over names, folders and extracted text */
export interface FileSearchQuery {
  q: string
  /** sidebar filter key ('docx' | 'xlsx' | ...); omit for all */
  ext?: string
  offset?: number
  limit?: number
}

export interface FileSearchSnippetPart {
  text: string
  hit: boolean
}

export interface FileSearchHit extends RecentEntry {
  /** excerpt around the first content match; null when only the name or folder matched */
  snippet: FileSearchSnippetPart[] | null
  /** folded query fragments the file matched; highlight them in the name and folder */
  needles: string[]
}

/**
 * The hit's deep-link target (issue #56): the exact document text of the
 * first matched run — the snippet's first `hit` part. Opening the hit with
 * this as `openPath`'s text lands the reader on the match; undefined when
 * only the name or folder matched (then the open is a plain path open).
 * Structural: any hit shape carrying a snippet works, so the palette's
 * trimmed hit rows share it with Home's.
 */
export function hitTargetText(hit: {
  snippet?: readonly FileSearchSnippetPart[] | null
}): string | undefined {
  const text = hit.snippet?.find((part) => part.hit)?.text?.trim()
  return text ? text : undefined
}

/**
 * The decision-model routes the app can call. Several vendors publish more
 * than one size or generation behind the same URL, and the difference is only
 * the `model` in the body — but they are listed separately rather than folded
 * into one option with a model picker, because picking the wrong one costs
 * real money per call and a dropdown that names them is the safer surface.
 */
export type DecisionEndpoint =
  | 'openrouter'
  | 'direct'
  | 'perplexity'
  | 'perplexity-v12'
  | 'perplexity-flash'
  | 'liquid'
  | 'liquid-ultra'
  | 'cloudflare'
  | 'cloudflare-flash'
  | 'kev'
  | 'rizzo'
  | 'custom'

export function isCloudflareEndpoint(endpoint: DecisionEndpoint): boolean {
  return endpoint === 'cloudflare' || endpoint === 'cloudflare-flash'
}

/** home search options persisted in app-settings.json under `fileSearch` */
export interface FileSearchSettings {
  /** send the top local hits to a decision model for reranking; default off */
  rerank: boolean
  endpoint: DecisionEndpoint
  /** one API key per endpoint; local endpoints (kev/rizzo/custom) may stay empty */
  keys: Record<DecisionEndpoint, string>
  /** `custom` endpoint only: base URL of a /v1/systemone-compatible server */
  customBaseUrl: string
  /** `custom` endpoint only: model id the server expects */
  customModel: string
  /** `cloudflare`/`cloudflare-flash` only: Workers AI account id */
  cloudflareAccountId: string
  /** `cloudflare`/`cloudflare-flash` only: Workers AI model path, e.g. @cf/cloudflare/clef */
  cloudflareModel: string
}

export interface FileSearchRerank {
  /** paths in the decision model's order, most relevant first; paths not judged keep their local order after these */
  order: string[]
  /** calibrated 0–2 relevance per judged path */
  scores: Record<string, number>
}

export interface FileSearchPage {
  hits: FileSearchHit[]
  total: number
  index: {
    indexed: number
    pending: number
    scanning: boolean
  }
}

/**
 * Default-app ownership of the Office document types. `others` lists the apps
 * (display names) currently holding at least one type; `manualOnly` means the
 * platform (Windows) only lets us open the system page.
 */
export interface DefaultAppStatus {
  state: 'unsupported' | 'unknown' | 'default' | 'other'
  others: string[]
  manualOnly: boolean
}

export interface UserSkillEntry {
  name: string
  description: string
  relevant: boolean
}

/** one document template the template center offers */
export interface TemplateInfo {
  id: string
  title: string
  description: string
  /** which app the generated file opens in */
  kind: 'docx' | 'xlsx' | 'pptx' | 'md'
  /** grouping, following the skills pane's categories (office, business, ...) */
  category: string
}

/** one todo item on the Home sidebar widget */
export interface TodoItem {
  id: string
  text: string
  done: boolean
}

export type DesktopBoxColor = 'glass' | 'blue' | 'emerald' | 'amber' | 'rose' | 'violet'

/** A user-created desktop container box that organizes desktop icons inside a collapsible surface card. */
export interface DesktopGroupBox {
  readonly id: string
  readonly title: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly collapsed: boolean
  readonly color: DesktopBoxColor
  readonly locked?: boolean
  readonly itemIds: readonly string[]
}

/**
 * The Home desktop's persisted surface. `positions` maps icon id
 * (`app:docs`, `file:<path>`, `folder:<path>`, `alias:<path>`) to its saved
 * spot; `aliases` lists the real paths the person dragged onto the desktop
 * from the OS — alias semantics: the file is never copied or moved, removing
 * the icon only drops the stored path. Missing entries lay out in grid order;
 * the renderer owns grid math, this is just the persisted map.
 */
export interface DesktopLayout {
  positions: Record<string, { x: number; y: number }>
  /** real file/folder paths pinned as desktop aliases, first-added first */
  readonly aliases: readonly string[]
  /** user-created desktop grouping boxes, rendered in z-order (last = topmost) */
  readonly boxes?: readonly DesktopGroupBox[]
}

/**
 * The Ask AI corpus scope (app-settings.json `kbScope`); default: the whole
 * index. `'folders'` narrows the corpus to the roots in `kbScopeFolders`.
 */
export type KbScope = 'indexed' | 'starred' | 'folders'

/**
 * The `kb:search` answer when the query carried `onlyPaths` (the round scope:
 * an explicit file selection as this conversation's corpus): the hits that
 * fall inside the selection, plus the requested paths the index does not
 * cover — not searchable, not citable; the panel shows them as the chip's
 * "not indexed" hint. Unscoped queries keep answering a bare `KbSearchHit[]`.
 */
export interface KbScopedSearchResult {
  hits: KbSearchHit[]
  notIndexed: string[]
}

/**
 * What `desktopLayoutSave` accepts: positions only. The alias list is the
 * launch whitelist the `desktopOpenExternal` gate checks against, so a
 * renderer must not be able to grow it by writing the layout file — aliases
 * move through `desktopAddAlias` / `desktopRemoveAlias`, which validate on
 * the main-process side. An `aliases` field in the payload is ignored by the
 * save (kept for a stale preload that still sends it), never written.
 */
export type DesktopLayoutSave = Pick<DesktopLayout, 'positions'> & {
  readonly boxes?: readonly DesktopGroupBox[]
}

/** the editor kinds a tab can be pinned to the desktop as a live widget */
export type DesktopPinKind = 'docs' | 'sheets' | 'slides' | 'pdf' | 'markdown' | 'html' | 'whiteboard'

/** a pinned desktop widget as the renderer sees it: the live window's identity and screen rect */
export interface DesktopPinInfo {
  /** the `detached:<webContents id>` id the control host / MCP uses */
  id: string
  kind: DesktopPinKind
  title: string
  /** absolute path of the document; null while it is untitled (not restorable) */
  filePath: string | null
  /** screen-space rect of the widget window */
  bounds: { x: number; y: number; width: number; height: number }
}

/**
 * A pinned widget as `desktop-pins.json` stores it: what to reopen and where.
 * Identity is the file path — one pinned widget per document; the runtime id
 * (webContents id) is per-session and never persisted.
 */
export interface DesktopPinRecord {
  kind: DesktopPinKind
  filePath: string
  bounds: { x: number; y: number; width: number; height: number }
}

/**
 * The desktop's tab strip's view of one open tab: a shell tab or a document
 * living in its own OS window. The strip lives in the Home renderer (the
 * persistent base layer), so it reads this push instead of rendering its own
 * state. Every field is always present — the renderer never branches on
 * optionality.
 */
export interface HomeTabEntry {
  id: string
  kind: TabKind
  title: string
  /** the tab's page favicon (browser tabs); absent when the page has none */
  faviconUrl?: string
  /** the shell's active tab, or (for a detached entry) its window has OS focus */
  active: boolean
  /** the tab has unsaved changes */
  dirty: boolean
  /** the document lives in its own OS window — the id is a `detached:` id, and
   *  activating it brings that window forward instead of switching the shell's tab */
  detached: boolean
}

/**
 * A full snapshot of the tab state pushed on `home:tabs-changed`: every shell
 * tab (Home first) plus every detached editor window, and the shell's active
 * tab id — the tab whose document fills the desktop's content area. A detached
 * entry may also be `active` (its window has focus); `activeId` always names a
 * shell tab.
 */
export interface HomeTabsState {
  tabs: HomeTabEntry[]
  activeId: string
  /** Active in-window split pane state, or null/absent when viewing single pane. */
  split?: SplitState | null
}

/** runtime guard for {@link HomeTabEntry.kind} — mirrors the TabKind union in tabs-api */
export const HOME_TAB_KINDS: readonly TabKind[] = [
  'home',
  'docs',
  'sheets',
  'slides',
  'pdf',
  'markdown',
  'html',
  'whiteboard',
  'media',
  'browser',
  'help',
  'compare',
  'terminal',
]

export type MediaKind = 'image' | 'audio' | 'video'

export interface MediaInfo {
  token: string
  streamUrl: string
  filePath: string
  fileName: string
  ext: string
  mediaKind: MediaKind
  mime: string
  sizeBytes: number
}

export type MediaPlayMode = 'list' | 'loop-all' | 'loop-one' | 'shuffle'

export type MediaVisualizerMode = 'vinyl' | 'bars' | 'wave'

export interface MediaLyricLine {
  timeSec: number
  text: string
}

export interface MediaAudioMetadata {
  title?: string
  artist?: string
  album?: string
  sampleRateHz?: number
  bitDepth?: number
  coverUrl?: string
  lyrics?: MediaLyricLine[]
}

export interface MediaPlaylistItem {
  filePath: string
  fileName: string
  ext: string
  mediaKind: 'audio' | 'video'
  mime: string
  sizeBytes: number
  dirPath: string
  dirName: string
  source: 'session' | 'folder' | 'pinned'
}

export interface MediaFolderEntry {
  path: string
  name: string
  count: number
  persisted: boolean
  missing?: boolean
}

export interface MediaSubtitleTrack {
  id: string
  label: string
  url: string
  ext: 'vtt' | 'srt'
}

export interface MediaPlayerPrefs {
  playMode: MediaPlayMode
  volume: number
  muted: boolean
  playbackRate: number
  playlistCollapsed: boolean
  autoPlay: boolean
  visualizerMode?: MediaVisualizerMode
}

export interface MediaPlayerStateSnapshot {
  current: MediaInfo | null
  subtitles: MediaSubtitleTrack[]
  items: MediaPlaylistItem[]
  folders: MediaFolderEntry[]
  prefs: MediaPlayerPrefs
  resumePositionSec: number
  playerMode: boolean
  audioMeta?: MediaAudioMetadata
}

export interface MediaSavePrefsPatch {
  lastFilePath?: string | null
  position?: {
    filePath: string
    sec: number
    durationSec?: number
  }
  prefs?: Partial<MediaPlayerPrefs>
}

export interface MediaStateMutationResult {
  ok: boolean
  cancelled?: boolean
  added?: number
  state?: MediaPlayerStateSnapshot
  error?: string
}

export interface MediaSnapshotRequest {
  requestId: string
  timestampSec?: number
}

export interface MediaSnapshotImage {
  base64: string
  mime: string
}

export interface MediaSnapshotReply {
  requestId: string
  text: string
  images?: MediaSnapshotImage[]
}

/**
 * The desktop's look-and-feel prefs. `wallpaper`: 'default' (the animated
 * aurora), 'builtin:<id>' (a shipped generated wallpaper), or
 * 'custom:<name>' (a picked image copied under userData/wallpapers).
 * `carouselMinutes` 0 = no rotation; it cycles the built-in statics.
 * `wallpaperFit` follows the Windows desktop fill modes; `labelColor` is a
 * hex color for desktop text ('' = automatic per theme/wallpaper).
 */
export type DesktopRecentsMode = 'stack' | 'spread' | 'off'

export interface DesktopPrefs {
  wallpaper: string
  carouselMinutes: number
  iconSize: 'sm' | 'md' | 'lg'
  /** custom = free drag placement; the others are read-only sorted flows —
   *  the control protocol's arrange-mode tuple is the one runtime source */
  sortMode: DesktopArrangeMode
  /** how a wallpaper image fills the surface */
  wallpaperFit: 'cover' | 'contain' | 'stretch' | 'tile' | 'center'
  /** desktop label color, hex (#rgb/#rrggbb); '' = automatic */
  labelColor: string
  /** how recent files are surfaced on desktop; defaults to 'stack' when omitted */
  recentsMode?: DesktopRecentsMode
  /** group desktop files by category into interactive stacks */
  useStacks?: boolean
  /** recent file paths hidden from desktop surface without removing from global recents */
  hiddenRecentPaths?: string[]
  /** auto-hide the shell window top tab bar and window header when maximized or fullscreen (defaults to true) */
  autoHideTopBarOnMaximize?: boolean
  /** mirror system desktop shortcut and local drives directly on the desktop grid */
  showSystemDrivesOnDesktop?: boolean
}

/** Main-window chrome visibility and top-bar auto-hide state pushed to renderers. */
export interface WindowChromeState {
  readonly maximized: boolean
  readonly fullScreen: boolean
  readonly autoHideEnabled: boolean
  readonly autoHideActive: boolean
  readonly revealed: boolean
}

/** Renderer -> main hot-edge transitions for the top tab strip while maximized auto-hide is active. */
export interface TopBarHotEdgeReport {
  enter?: boolean
  leave?: boolean
  pin?: boolean
}

// The dock prefs' shape and clamps live in desktop-geometry.ts, shared with
// the main process (it reserves the same footprint for document views); the
// type rides along here for the preload's HomeApi bridge.
export type { AiDockPrefs } from './desktop-geometry'

/**
 * A genoffice:// deep link. `ask` focuses Home's docked Ask AI panel (optionally
 * carrying the query text the link embedded), `palette` summons the command
 * palette, `open` opens a document by absolute path, and `desktop` shows the
 * desktop surface. `ask` and `desktop` are forwarded to the renderer (they
 * are Home view state); the main process handles the other two itself.
 */
export interface DeepLinkPayload {
  view: 'ask' | 'palette' | 'open' | 'desktop' | 'butler'
  /** ask: the query text the link embedded */
  query?: string
  /** open: absolute path of the document to open */
  path?: string
}

/** the system-presence prefs (login item + global hotkey + close-to-tray), persisted in app-settings.json */
export interface SystemPresenceSettings {
  /** launch GenOffice at login (macOS/Windows; unsupported on Linux) */
  loginItem: boolean
  hotkey: {
    enabled: boolean
    /** Electron accelerator, e.g. 'Alt+Space' */
    accelerator: string
  }
  /** whether the OS accepted the current accelerator's registration */
  hotkeyActive: boolean
  /** false on platforms where the login item cannot be driven (Linux) */
  loginItemSupported: boolean
  /** keep running after the last window closes; the tray/hotkey reopen it */
  closeToTray: boolean
  /** false on macOS: the app already outlives its windows, so the toggle stays hidden */
  closeToTraySupported: boolean
}

/**
 * The pet drag's surface requests (`home:ai-pet-drag`): the pet-only pet's
 * drag runs in a surface main temporarily expands to the whole window,
 * because a pet-sized renderer cannot capture the pointer and a view that
 * *follows* the pointer would make the drag's math depend on the input
 * device (a real pointer's client coordinates shift with the moved view, a
 * synthetic or assistive trajectory's do not — only a static, window-wide
 * surface makes every event's client position the pointer's window
 * position, for every input model). `start` asks main for that surface;
 * `end` returns it. The dragged position itself never rides this channel:
 * the release persists it through the ordinary `home:ai-dock-set` write.
 */
export interface AiPetDragReport {
  /** the gesture began: expand the view to the whole window for its duration */
  start?: boolean
  /** the gesture ended: re-fit the view to the synced footprint */
  end?: boolean
}

/** Resize surface transition sent by the overlay panel while edge-dragging. */
export interface AiPanelResizeReport {
  readonly start?: boolean
  readonly end?: boolean
}

/** Snapshot returned on resize start so the overlay can preview bounds across the full window. */
export interface AiPanelResizeGeometry {
  readonly panel: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  }
  readonly window: { readonly width: number; readonly height: number }
}

export type AiPetMenuAction =
  'toggle' | 'feed' | 'play' | 'sleep' | 'next-pet' | 'settings' | 'reset'

/** Native context menu request sent by the compact transparent overlay pet view */
export interface AiPetMenuRequest {
  readonly collapsed: boolean
  readonly sleeping: boolean
  readonly labels: {
    readonly toggle: string
    readonly sleep: string
    readonly reset: string
    readonly feed?: string
    readonly play?: string
    readonly nextPet?: string
    readonly settings?: string
  }
}

/** Canonical session coordinate managed by the main-process AI workbench hub. */
export interface AskActiveSessionTarget {
  readonly projectId: string
  readonly chatId: string
  readonly docPath?: string | null
}

/** Authoritative main-process AI workbench session state and live running keys. */
export interface AskActiveSessionState {
  readonly session: AskActiveSessionTarget | null
  readonly runningSessionKeys: string[]
}

/** one of the Home loop's run events, relayed to every mirror mount (pub/sub) */
export interface AskRunEvent {
  type:
    | 'text'
    | 'reasoning'
    | 'tool-start'
    | 'tool-executed'
    | 'done'
    | 'usage'
    | 'error'
    | 'confirm-state'
    | 'confirm-action'
    | 'stop'
    | 'user-message'
    | 'snapshot'
    | 'switch-session'
    | 'running-sessions'
    | 'checkpoint-added'
    | 'checkpoint-updated'
    | 'subagent-progress'
  /** Optional session routing key ("<projectId>:<chatId>") for multi-doc isolation */
  sessionKey?: string
  /** Monotonic hub sequence number assigned in main to deduplicate snapshot + stream races */
  seq?: number
  payload: unknown
}

/** a mirror mount's initial state: the shared message list plus any
 *  in-flight run's live state at publish time */
export interface AskRunSnapshot {
  sessionKey?: string
  projectId?: string
  chatId?: string
  docPath?: string | null
  messages: unknown[]
  liveRun?: { text: string; reasoning?: string; busy: boolean } | null
  confirmCard?: unknown | null
  /** Pending Pi confirm request payload when awaiting user approval */
  piConfirm?: PiAgentConfirmRequest | null
  /** Latest hub event sequence incorporated into this snapshot */
  eventSeq?: number
}

/**
 * The doc-mode dock's hot-edge reports (`home:dock-hot-edge`): the dock
 * overlay is one native view that is either the 3px strip along the window's
 * bottom edge (its rest state, invisible) or the revealed dock rect. The
 * entry reports `enter` when a pointer enters its surface — from the strip
 * that is the summon, from the dock it is the re-enter that cancels a
 * pending hide — and `leave` when the pointer departs the revealed dock,
 * which arms the short grace timer (diagonal travel toward an icon must not
 * flicker-hide). Identity-checked by the overlay: only its own live
 * webContents may drive the state machine.
 */
export interface DockHotEdgeReport {
  /** a pointer entered the overlay's surface (summon, or re-enter cancel) */
  enter?: boolean
  /** the pointer left the revealed dock (arms the grace hide) */
  leave?: boolean
}

/**
 * One routed dock action (`home:dock-action`, delivered to Home as
 * `home:dock-nav`): the doc-mode dock's clicks whose outcome lives in Home's
 * own surface — the nav view switches and the settings/templates launchers
 * — so main activates the Home tab and hands the intent over in the same
 * beat (the intent lands before the tab rise, the same ordering the dock
 * open write uses). The ask item needs no routing: its prefs write is the
 * drawer overlay's own contract, which already works over documents.
 *
 * `close` is the dock context menu's "close tab" verb for a launcher whose
 * target is open: Home closes the named surface (the settings modal for
 * settings/plugins, the template gallery for templates) WITHOUT raising the
 * Home tab — the closed surface is covered anyway, and a close that steals
 * focus from the document the person is reading would be the wrong verb.
 *
 * `custom` is a dragged-in launcher's click: the whole item rides the intent
 * (not just its id) so Home can act even while its own prefs pull is still
 * in flight — the doc-mode overlay rendered the item from the prefs it
 * already holds, and the cold-boot race (a click that beats Home's mount)
 * must not turn into a lost launch. Home resolves the verb live: the file
 * may have vanished, the folder may no longer be a root, the app tile's
 * surface may open as a modal over the rising tab.
 */
export type DockPlayerAction = 'show' | 'toggle-play' | 'next' | 'prev' | 'mini' | 'close'

export interface DesktopMediaOpenPayload {
  filePath?: string
  token?: string
  mode?: 'normal' | 'mini'
  command?: 'toggle-play' | 'pause' | 'next' | 'prev' | 'close'
}

export type DockNavIntent =
  | { kind: 'nav'; view: 'desktop' | 'recent' | 'starred' | 'cloud' | 'sessions' }
  | { kind: 'settings'; section: 'general' | 'plugins' }
  | { kind: 'templates' }
  | { kind: 'close'; target: 'settings' | 'templates' | 'plugins' }
  | { kind: 'custom'; custom: DockCustomItem }
  | { kind: 'player'; action: DockPlayerAction }

import type { AiCheckpointBridgeApi } from './ai-checkpoint-api'
export interface HomeApi {
  /** AI Edit Safety Net: unified checkpoints, diff preview, and conflict-guarded rollback */
  aiCheckpoints?: AiCheckpointBridgeApi
  /** unified recents across document types, newest first (paged) */
  recents(query?: RecentQuery): Promise<RecentPage>
  /** search indexed files by name, folder and content */
  searchFiles(query: FileSearchQuery): Promise<FileSearchPage>
  /** decision-model order for the hits currently shown (≤ 20 paths); null when reranking is off or unavailable */
  rerankSearch(query: { q: string; paths: string[] }): Promise<FileSearchRerank | null>
  getFileSearchSettings(): Promise<FileSearchSettings>
  setFileSearchSettings(patch: Partial<FileSearchSettings>): Promise<FileSearchSettings>
  /** one two-document judgement against the (possibly unsaved) settings */
  testFileSearchRerank(settings: FileSearchSettings): Promise<{ ok: boolean; error?: string }>
  /** starred files (independent of the recent list), newest first (paged) */
  starred(query?: RecentQuery): Promise<RecentPage>
  /** starred group names that currently have at least one file, in creation order */
  starredGroups(): Promise<string[]>
  /** put each starred path into `group` (null = remove from its group) */
  setStarredGroup(paths: string[], group: string | null): Promise<void>
  /** stat a specific set of paths (project view); unstat-able files come back flagged `missing` */
  statPaths(paths: string[]): Promise<RecentEntry[]>
  /** star / unstar a file */
  toggleStar(path: string): Promise<void>
  // ---- knowledge-base ask panel: the local corpus (scope: index-wide by default), askable ----
  /** the knowledge base's prompt window: starred files first, then recent indexed files */
  kbList(): Promise<KbFileInfo[]>
  /** the skills the user installed into GenOffice */
  skillsList(): Promise<UserSkillEntry[]>
  /** one installed skill's body, by name */
  skillText(name: string): Promise<string>
  /** the raw SKILL.md of one listed skill (frontmatter included), for the editor */
  skillsRawText(name: string): Promise<string>
  /** write a skill from the settings editor; `allowOverwrite` replaces an existing one */
  skillsSave(
    name: string,
    description: string,
    body: string,
    allowOverwrite?: boolean,
  ): Promise<FoundSkill>
  /** prompt files other agent products keep on this machine, offered for import */
  skillsForeignList(): Promise<ForeignSkillCandidate[]>
  /** import one scanner-vouched foreign file as a skill */
  skillsImportForeign(sourcePath: string): Promise<FoundSkill>
  /** installed plugins (newest first), each with its component summary */
  pluginsList(): Promise<InstalledPlugin[]>
  /** pick a plugin folder and install it; null when the dialog is cancelled */
  pluginsImportFolder(): Promise<InstalledPlugin | null>
  /** pick a plugin zip and install it; null when the dialog is cancelled */
  pluginsImportZip(): Promise<InstalledPlugin | null>
  /** enable/disable one installed plugin by name */
  pluginsSetEnabled(name: string, enabled: boolean): Promise<void>
  /** remove one installed plugin by name */
  pluginsRemove(name: string): Promise<void>
  /** the template center's offerings */
  templatesList(): Promise<TemplateInfo[]>
  /** create a new document from one listed template and open it */
  newFromTemplate(id: string): Promise<void>
  /** the Home todo widget's items */
  todosList(): Promise<TodoItem[]>
  /** persist the todo list (whole-list write-through) */
  todosSave(items: TodoItem[]): Promise<void>
  /** Desktop Widgets 2.0: Drop Shelf staging CRUD & safe open */
  dropShelfList?(): Promise<import('./desktop-widgets-api').DropShelfItem[]>
  dropShelfAdd?(
    input: import('./desktop-widgets-api').DropShelfAddInput,
  ): Promise<import('./desktop-widgets-api').DropShelfAddResult>
  dropShelfRemove?(id: string): Promise<import('./desktop-widgets-api').DropShelfActionResult>
  dropShelfClear?(
    opts?: import('./desktop-widgets-api').DropShelfClearOptions,
  ): Promise<import('./desktop-widgets-api').DropShelfActionResult>
  dropShelfOpen?(id: string): Promise<import('./desktop-widgets-api').DropShelfOpenResult>
  /** Desktop Widgets 2.0: Quick Workflow Tiles list/run/cancel */
  workflowsList?(): Promise<import('./desktop-widgets-api').QuickWorkflowSummary[]>
  workflowsRun?(recipeId: string): Promise<import('./desktop-widgets-api').QuickWorkflowRunResult>
  workflowsCancel?(
    recipeId?: string,
  ): Promise<import('./desktop-widgets-api').QuickWorkflowCancelResult>
  /** the todo list changed outside this renderer (CLI `desktop todo add`,
   *  another window's widget): carries the list as written, so a mounted
   *  widget can adopt or merge it instead of clobbering it on its next save */
  onTodosChanged(handler: (items: TodoItem[]) => void): () => void
  /** the Home desktop's icon positions and dragged-in file aliases */
  desktopLayout(): Promise<DesktopLayout>
  /** persist the desktop layout's icon positions (whole-map write-through);
   *  an `aliases` field in the payload is ignored — the stored alias list is
   *  only ever changed by the two dedicated, main-process-validated channels
   *  below, so a compromised renderer cannot self-grant launch whitelist
   *  entries through a layout save */
  desktopLayoutSave(layout: DesktopLayoutSave): Promise<void>
  /** drag-in landing: add one path to the stored alias list after the main
   *  process validates it (exists, absolute, not a program package); resolves
   *  to the current list — a refused path just never joins it */
  desktopAddAlias(path: string): Promise<readonly string[]>
  /** "Remove from desktop": drop one path from the stored alias list; resolves
   *  to the current list; the file on disk is never touched */
  desktopRemoveAlias(path: string): Promise<readonly string[]>
  /** open a desktop alias with the OS default app; the main process validates
   *  it against the stored alias list before handing it to the OS */
  desktopOpenExternal(path: string): Promise<boolean>
  /** the document widgets currently pinned to the desktop */
  desktopPins(): Promise<DesktopPinInfo[]>
  /** raise one pinned widget without stealing keyboard focus */
  desktopPinsActivate(id: string): Promise<void>
  /** the desktop view's mount state: pinned widgets show only while it is up */
  setDesktopPinsVisible(visible: boolean): Promise<void>
  /** a tab was pinned to the desktop: main asks Home to show the widget's surface */
  onShowDesktop(handler: () => void): () => void
  /** the pinned widgets changed in the main process */
  onDesktopPinsChanged(handler: (pins: DesktopPinInfo[]) => void): () => void
  /** the desktop tab strip's tab state: every shell tab plus detached editor
   *  windows, pushed on every open/close/activate/title/dirty/detach change;
   *  a state delivered before this handler attached replays on attach */
  onTabsChanged(handler: (state: HomeTabsState) => void): () => void
  /** activate one tab of the pushed state: a shell tab switches the shell's
   *  active tab, a `detached:` id brings that window forward */
  tabsActivate(id: string): Promise<void>
  /** close one tab of the pushed state through the same unsaved-changes guards
   *  as every other close (a detached id closes its window's own way) */
  tabsClose(id: string): Promise<void>
  /** the desktop's look prefs (wallpaper, carousel, icon size, sort) */
  desktopPrefs(): Promise<DesktopPrefs>
  /** persist the desktop prefs (whole-object write-through) */
  desktopPrefsSave(prefs: DesktopPrefs): Promise<void>
  /** a wallpaper as a data URL by id ('builtin:<id>' or 'custom:<name>'); '' when unknown */
  wallpaperImage(id: string): Promise<string>
  /** pick an image file as a custom wallpaper; resolves to its id, '' when cancelled */
  wallpaperPickCustom(): Promise<string>
  /** the command palette was summoned globally (Ctrl/Cmd+K in the shell window) */
  onPaletteOpen(handler: () => void): () => void
  /** a genoffice:// deep link was routed to Home (e.g. genoffice://ask?q=…) */
  onDeepLink(handler: (payload: DeepLinkPayload) => void): () => void
  /** the desktop prefs were changed outside this renderer (CLI / MCP desktop domain) */
  onDesktopPrefsChanged(handler: (prefs: DesktopPrefs) => void): () => void
  /** current shell window chrome state (maximized, fullscreen, auto-hide active/revealed) */
  getWindowChromeState?(): Promise<WindowChromeState>
  /** subscribe to shell window chrome state updates from main */
  onWindowChromeStateChanged?(handler: (state: WindowChromeState) => void): () => void
  /** report pointer enter/leave/pin on the top bar edge while maximized auto-hide is active */
  topBarHotEdge?(report: TopBarHotEdgeReport): void
  // ---- the AI drawer's prefs (app-settings.json `aiDock`) ----
  // Optional so partial test stubs (and a preload from before the workbench)
  // keep typing: the renderer clamps whatever it reads and falls back to a
  // localStorage copy while a channel is absent (see AiDock.tsx), so the
  // drawer works — and degrades — without them.
  /** the AI drawer's prefs (`home:ai-dock-get`); the renderer clamps what it reads */
  getAiDock?(): Promise<AiDockPrefs>
  /** persist a patch of the AI drawer's prefs (`home:ai-dock-set`); resolves to the effective prefs */
  setAiDock?(patch: Partial<AiDockPrefs>): Promise<AiDockPrefs>
  /**
   * The drawer's prefs changed outside this renderer (`home:ai-dock-changed`):
   * the main process broadcasts every settled store change, so a write made
   * by another surface of the same prefs — the native overlay drawer's pet
   * collapsing it while a document is active (panel-entry.tsx) — reaches this
   * copy instead of leaving it stale. Home's own writes ride it too, with the
   * same value they just applied, so the broadcast never reverts anything.
   */
  onAiDockChanged?(handler: (prefs: AiDockPrefs) => void): () => void
  /**
   * The drawer panel's docked/floating shape (`home:ask-panel-embedded`,
   * pushed by the overlay host when it flips): true while the drawer fits the
   * docs app's reserved AI slot — the panel's chrome then reads as the app's
   * own panel; false while it floats at the window's right edge.
   */
  onAskPanelEmbedded?(handler: (embedded: boolean) => void): () => void
  // ---- the ask-intent forward between the drawer's two surfaces (P0-2) ----
  // Optional so partial test stubs (and a preload from before the forward)
  // keep typing: without the channels a doc-mode handoff degrades to the
  // pre-forward behavior — it stays in Home's own (covered) panel copy.
  /**
   * Forward one ask-intent handoff to the drawer's live surface
   * (`home:ask-forward`): while a document tab is active the native overlay's
   * panel copy is the only one the person can see, so main routes the handoff
   * there; otherwise it bounces back over {@link onForwardedAskQuery} and
   * consumes exactly like a local one.
   */
  forwardAskQuery?(query: PendingAskQuery): Promise<void>
  /**
   * Forward a browser annotation's "ask AI about this" push to the overlay's
   * panel copy (`home:browser-ask-about-forward`), so it parks its draft where
   * the person can see it; this renderer's own panel received the original
   * browser:ask-about push already.
   */
  forwardBrowserAskAbout?(note: BrowserAskAboutPayload): Promise<void>
  /**
   * An ask-intent handoff landed on this surface (`home:ask-forwarded`): the
   * overlay's standalone mount consumes the forwarded ones as pending queries
   * (the same semantics Home's own panel applies), and Home consumes the ones
   * main bounced back because the overlay was not the drawer's live host.
   */
  onForwardedAskQuery?(handler: (query: PendingAskQuery) => void): () => void
  /**
   * Report the pet-only pet's drag surface transitions (`home:ai-pet-drag`):
   * `start` asks main to expand the overlay view to the whole window for the
   * gesture — the pointer then cannot leave the renderer (the release always
   * arrives) and its client coordinates are its window position whatever the
   * input device — and `end` returns the view to the synced footprint. The
   * dragged position never rides this channel: the release persists it
   * through the ordinary `home:ai-dock-set` write. Fire-and-forget like
   * homeContentRect, and guard-checked the same way: a stale preload without
   * the channel keeps the pet click-only, never a dead boot.
   */
  aiPetDrag?(report: AiPetDragReport): void
  /**
   * The floating overlay panel's header-drag surface reports
   * (`home:ask-panel-drag`): the same window-wide-surface contract as the
   * pet drag's (aiPetDrag), but for the EXPANDED panel while no host app
   * reserves a slot for it — main honors it only in that floating state.
   * The dragged position never rides this channel either: the release
   * persists it through the ordinary `home:ai-dock-set` write (panelPos).
   */
  aiPanelDrag?(report: AiPetDragReport): void
  /** Requests a window-wide capture layer while edge-resizing the overlay panel. */
  aiPanelResize?(report: AiPanelResizeReport): Promise<AiPanelResizeGeometry | null>
  /**
   * Native context menu popup for the overlay pet view (`home:ai-pet-menu`):
   * the transparent pet-only view is clamped to 68x62, so a DOM popup would
   * clip inside it; main builds and pops the OS menu and resolves with the
   * chosen action (or null when dismissed).
   */
  aiPetMenu?(request: AiPetMenuRequest): Promise<AiPetMenuAction | null>
  /** Read the persisted AI pet preferences (`home:ai-pet-get`). */
  getAiPetPrefs?(): Promise<AiPetPrefs>
  /** Persist a partial patch or atomic interaction increment (`home:ai-pet-set`). */
  setAiPetPrefs?(patch: AiPetPrefsPatch): Promise<AiPetPrefs>
  /** Subscribe to cross-surface AI pet preference updates (`home:ai-pet-changed`). */
  onAiPetPrefsChanged?(handler: (prefs: AiPetPrefs) => void): () => void
  /** Open Settings directly on the AI Pets section (`home:open-ai-pet-settings`). */
  openAiPetSettings?(): Promise<void>
  /** Read the persisted AI butler preferences (`home:butler-get`). */
  getButlerPrefs?(): Promise<ButlerPrefs>
  /** Persist a partial patch for AI butler preferences (`home:butler-set`). */
  setButlerPrefs?(patch: ButlerPrefsPatch): Promise<ButlerPrefs>
  /** Subscribe to AI butler preference updates (`home:butler-changed`). */
  onButlerPrefsChanged?(handler: (prefs: ButlerPrefs) => void): () => void
  /** Fetch the initial or refreshed Butler HUD snapshot (`home:butler-hud-state`). */
  butlerHudState?(opts?: { forceBriefing?: boolean; peek?: boolean }): Promise<ButlerHudState>
  /** Dispatch a prompt directly from the Butler HUD (`home:butler-submit`). */
  butlerSubmit?(text: string): Promise<ButlerSubmitResult>
  /** Open a briefing item, running task, or settings section from Butler (`home:butler-open`). */
  butlerOpen?(target: ButlerOpenTarget): Promise<void>
  /** Hide the Butler HUD window (`home:butler-hide`). */
  butlerHide?(): void
  /** Resize the Butler HUD window height to match content (`home:butler-resize`). */
  butlerResize?(height: number): void
  /** Subscribe to live Butler task progress updates (`home:butler-task-update`). */
  onButlerTaskUpdate?(handler: (update: ButlerTaskUpdate) => void): () => void
  /** Subscribe to HUD show events so input focus and refresh run on reveal (`home:butler-shown`). */
  onButlerShown?(handler: () => void): () => void
  /** Subscribe to Butler voice announcement requests (`home:butler-speak`). */
  onButlerSpeak?(handler: (req: ButlerSpeakRequest) => void): () => void
  /** Fetch the full Chief Butler desk snapshot (missions, subtasks, decision inbox, feed). */
  butlerDeskState?(): Promise<ButlerDeskSnapshot>
  /** Subscribe to real-time Chief Butler desk snapshot updates (`home:butler-desk-updated`). */
  onButlerDeskUpdated?(handler: (snapshot: ButlerDeskSnapshot) => void): () => void
  /** Delegate a composite user goal to the Chief Butler (`home:butler-delegate`). */
  butlerDelegate?(goal: string): Promise<ButlerDelegateResult>
  /** Resolve one pending human-in-the-loop decision item (`home:butler-resolve-decision`). */
  butlerResolveDecision?(req: ButlerResolveDecisionRequest): Promise<ButlerResolveDecisionResult>
  /** Cancel an entire Butler mission and all queued/active subtasks (`home:butler-cancel-mission`). */
  butlerCancelMission?(missionId: string): Promise<ButlerActionResult>
  /** Permanently delete a finished or cancelled Butler mission from history (`home:butler-delete-mission`). */
  butlerDeleteMission?(missionId: string): Promise<ButlerActionResult>
  /** Cancel a single background worker subtask (`home:butler-cancel-task`). */
  butlerCancelTask?(taskId: string): Promise<ButlerActionResult>
  /** Retry a failed, cancelled, or interrupted worker subtask (`home:butler-retry-task`). */
  butlerRetryTask?(req: ButlerRetryTaskRequest): Promise<ButlerActionResult>
  /** Steer an active or failed worker task with updated instruction (`home:butler-steer-task`). */
  butlerSteerTask?(req: ButlerSteerTaskRequest): Promise<ButlerActionResult>
  /** Approve a proposed Chief Butler mission plan and start background dispatch (`home:butler-approve-plan`). */
  butlerApproveMissionPlan?(req: ButlerApproveMissionPlanRequest): Promise<ButlerActionResult>
  /** Summarize terminal missions and feed into long-term memory and start a clean chat (`home:butler-archive-conversation`). */
  butlerArchiveConversation?(): Promise<ButlerArchiveResult>
  /** Request opening the Chief Butler desktop workbench window (`home:butler-open-desk`). */
  butlerOpenDesk?(payload?: ButlerOpenDeskPayload): Promise<void>
  /** Subscribe to main-process open-desk requests inside the shell window (`home:butler-open-desk`). */
  onButlerOpenDesk?(handler: (payload: ButlerOpenDeskPayload) => void): () => void
  /** Read persisted Butler voice engine, STT/TTS, clone, and wake-word settings (`home:butler-voice-get`). */
  getButlerVoiceConfig?(): Promise<ButlerVoiceConfig>
  /** Persist a partial patch for Butler voice settings (`home:butler-voice-set`). */
  setButlerVoiceConfig?(patch: ButlerVoiceConfigPatch): Promise<ButlerVoiceConfig>
  /** Subscribe to cross-surface Butler voice settings updates (`home:butler-voice-changed`). */
  onButlerVoiceConfigChanged?(handler: (config: ButlerVoiceConfig) => void): () => void
  /** Probe the configured oMLX voice endpoint for STT/TTS models and preset voices (`home:butler-voice-probe`). */
  butlerVoiceProbe?(req?: ButlerVoiceProbeRequest): Promise<ButlerVoiceProbeResult>
  /** Transcribe a recorded WAV audio segment via oMLX STT (`home:butler-voice-transcribe`). */
  butlerVoiceTranscribe?(req: ButlerSttTranscribeRequest): Promise<ButlerSttTranscribeResult>
  /** Start streaming TTS synthesis over oMLX (`home:butler-voice-tts-start`). */
  butlerVoiceTtsStart?(req: ButlerTtsStartRequest): Promise<ButlerTtsStartResult>
  /** Abort an active TTS synthesis stream (`home:butler-voice-tts-stop`). */
  butlerVoiceTtsStop?(requestId?: string): Promise<void>
  /** Subscribe to streaming TTS audio chunks and terminal events (`home:butler-voice-tts-event`). */
  onButlerVoiceTtsEvent?(handler: (event: ButlerTtsStreamEvent) => void): () => void
  /** Inspect the stored reference audio metadata for voice cloning (`home:butler-voice-clone-get`). */
  butlerVoiceCloneGet?(): Promise<ButlerVoiceCloneState>
  /** Persist a validated WAV reference clip for CustomVoice cloning (`home:butler-voice-clone-set`). */
  butlerVoiceCloneSet?(req: ButlerVoiceCloneUploadRequest): Promise<ButlerVoiceConfig>
  /** Remove stored reference cloning audio and disable cloning (`home:butler-voice-clone-clear`). */
  butlerVoiceCloneClear?(): Promise<ButlerVoiceConfig>
  /** Summon HUD or dispatch a wake-word voice command (`home:butler-voice-wake-summon`). */
  butlerVoiceWakeSummon?(req: ButlerWakeSummonRequest): Promise<ButlerWakeSummonResult>
  /** Subscribe to main-process auto-listen prompts in the Butler HUD (`home:butler-voice-wake-prompt`). */
  onButlerVoiceWakePrompt?(handler: (payload: ButlerWakePromptPayload) => void): () => void
  /** Report local desk-mic or TTS speaking transitions for cross-window arbitration (`home:butler-voice-arbitration`). */
  reportButlerVoiceArbitration?(patch: ButlerMicArbitrationPatch): void
  /** Subscribe to synchronized mic/TTS arbitration snapshots (`home:butler-voice-arbitration`). */
  onButlerVoiceArbitration?(handler: (state: ButlerMicArbitrationState) => void): () => void
  /** List, filter, and search persisted Butler long-term memories (`home:butler-memory-list`). */
  butlerMemoryList?(query?: ButlerMemoryListQuery): Promise<ButlerMemoryListResult>
  /** Edit or pin/unpin a persisted Butler memory entry (`home:butler-memory-update`). */
  butlerMemoryUpdate?(req: ButlerMemoryUpdateRequest): Promise<ButlerMemoryMutationResult>
  /** Delete one persisted Butler memory entry by id (`home:butler-memory-delete`). */
  butlerMemoryDelete?(id: string): Promise<ButlerMemoryMutationResult>
  /** Export all persisted Butler memories as a versioned JSON backup (`home:butler-memory-export`). */
  butlerMemoryExport?(): Promise<ButlerMemoryExportResult>
  /** Validate, deduplicate, and import a JSON memory backup (`home:butler-memory-import`). */
  butlerMemoryImport?(req: ButlerMemoryImportRequest): Promise<ButlerMemoryImportResult>
  /** Read Butler Autopilot / Daily Briefing scheduler state and run history (`home:butler-autopilot-state`). */
  butlerAutopilotState?(): Promise<ButlerAutopilotState>
  /** Persist partial Butler Autopilot schedule settings (`home:butler-autopilot-save`). */
  butlerAutopilotSave?(patch: ButlerAutopilotConfigPatch): Promise<ButlerAutopilotState>
  /** Trigger an immediate idempotent Autopilot briefing run (`home:butler-autopilot-run-now`). */
  butlerAutopilotRunNow?(): Promise<ButlerAutopilotRunResult>
  /** Cancel an active in-flight Autopilot run (`home:butler-autopilot-cancel`). */
  butlerAutopilotCancel?(): Promise<{ ok: boolean; cancelled: boolean; state: ButlerAutopilotState }>
  /** Subscribe to live Butler Autopilot state updates (`home:butler-autopilot-updated`). */
  onButlerAutopilotUpdated?(handler: (state: ButlerAutopilotState) => void): () => void
  /** Read opt-in Active Document Context Bridge settings and redacted preview (`home:butler-active-context-get`). */
  butlerActiveContextGet?(): Promise<ButlerActiveContextState>
  /** Persist partial Active Document Context Bridge settings (`home:butler-active-context-set`). */
  butlerActiveContextSet?(patch: ButlerActiveContextConfigPatch): Promise<ButlerActiveContextState>
  butlerPlaybookList?(): Promise<ButlerPlaybookListResult>
  butlerPlaybookSave?(input: ButlerPlaybookInput): Promise<ButlerPlaybookMutationResult>
  butlerPlaybookDelete?(id: string): Promise<ButlerPlaybookMutationResult>
  butlerPlaybookExport?(): Promise<ButlerPlaybookExportResult>
  butlerPlaybookImport?(req: ButlerPlaybookImportRequest): Promise<ButlerPlaybookImportResult>
  butlerPlaybookMatch?(query: ButlerPlaybookMatchQuery): Promise<ButlerPlaybookMatchResult>
  /** Global hotkey, offline SAPI fallback, and opt-in clipboard preview controls. */
  butlerVoiceHud?: ButlerVoiceHudPreloadBridge
  /** Read Workflow Studio Lite recipes, schedules, active run, and history. */
  butlerWorkflowState?(): Promise<ButlerWorkflowStudioSnapshot>
  butlerWorkflowDryRun?(req: ButlerWorkflowRunRequest): Promise<ButlerWorkflowDryRunResult>
  butlerWorkflowRun?(req: ButlerWorkflowRunRequest): Promise<ButlerWorkflowRunResponse>
  butlerWorkflowResume?(req: ButlerWorkflowResumeRequest): Promise<ButlerWorkflowRunResponse>
  butlerWorkflowCancel?(): Promise<ButlerWorkflowCancelResponse>
  butlerWorkflowScheduleSave?(patch: ButlerWorkflowSchedulePatch): Promise<ButlerWorkflowScheduleSaveResponse>
  onButlerWorkflowUpdated?(handler: (snapshot: ButlerWorkflowStudioSnapshot) => void): () => void
  /**
   * Publish one of the Home loop's run events (or a message-list snapshot)
   * over `home:ask-run-event`: main relays it to every OTHER renderer, so a
   * mirror mount sees the same run live. Only Home's loop publishes; the
   * mirror mounts subscribe.
   */
  askRunEvent?(event: AskRunEvent): void
  /**
   * Subscribe to the loop's run events (`home:ask-run-event`). Returns
   * unsubscribe; a mirror mount's event source.
   */
  onAskRunEvent?(handler: (event: AskRunEvent) => void): () => void
  /**
   * A mirror mount's snapshot request (`home:ask-run-snapshot`): the latest
   * cached snapshot for the given sessionKey (or overall latest when omitted),
   * null when Home has not published one yet.
   */
  askRunSnapshot?(sessionKey?: string): Promise<AskRunSnapshot | null>
  /** Read the main-process authoritative active Ask session and currently running session keys. */
  getActiveAskSession?(): Promise<AskActiveSessionState>
  /** Set the main-process authoritative active Ask session and broadcast switch-session. */
  setActiveAskSession?(target: AskActiveSessionTarget | null): Promise<AskActiveSessionState>
  /**
   * A mirror mount's question (`home:ask-run-question`): main routes it to
   * Home's shell renderer ONLY — Home's loop is the single executor, so the
   * mirror never runs its own. The seq consumes each handoff once.
   */
  askRunQuestion?(query: PendingAskQuery): Promise<void>
  /**
   * Home's shell renderer: a mirror mount's question arrived
   * (`home:ask-run-question`) — consumed like a palette submit (askWith).
   */
  onAskRunQuestion?(handler: (query: PendingAskQuery) => void): () => void
  /**
   * The active tab's selection changed (`home:selection-changed`): the
   * composer's selection chip rides it live. Returns unsubscribe.
   */
  onSelectionChanged?(handler: (text: string) => void): () => void
  /**
   * Report the doc-mode dock overlay's hot-edge transitions
   * (`home:dock-hot-edge`): `enter` from the strip summons the dock (and
   * cancels a pending hide), `leave` from the revealed dock arms the grace
   * timer. Fire-and-forget; the overlay identity-checks the sender.
   */
  dockHotEdge?(report: DockHotEdgeReport): void
  /**
   * Run one routed dock action (`home:dock-action`): main validates the
   * intent, delivers it to Home over `home:dock-nav` and activates the Home
   * tab, so the clicked surface is actually visible. The ask item bypasses
   * this entirely (its own prefs write).
   */
  dockAction?(intent: DockNavIntent): Promise<void>
  /**
   * A routed dock action landed (`home:dock-nav`): Home performs the view
   * switch, the settings request or the templates opening — the tab rise
   * follows in the same beat, so the outcome is visible the moment the
   * person's click said it should be.
   */
  onDockNav?(handler: (intent: DockNavIntent) => void): () => void
  /**
   * Pull a dock-nav intent that was routed while this renderer's
   * {@link onDockNav} subscription was not yet armed (the cold-boot race: the
   * push can beat Home's mount): main buffers the intent alongside the push
   * and answers it exactly once — null when nothing is pending. Called right
   * after the subscription attaches, so a click that beat the mount still
   * performs.
   */
  takeDockNavPending?(): Promise<DockNavIntent | null>
  // ---- the dock's own prefs (app-settings.json `dockPrefs`, the Dock
  // settings section) ----
  // Optional like the aiDock pair so partial test stubs and stale preloads
  // keep typing: every consumer clamps what it reads and degrades to the
  // defaults while the channels are absent.
  /** the dock's prefs (magnify, icon size, strength, auto-hide, order) */
  getDockPrefs?(): Promise<DockPrefs>
  /** persist a patch of the dock's prefs; resolves to the effective prefs */
  setDockPrefs?(patch: Partial<DockPrefs>): Promise<DockPrefs>
  /**
   * The dock's prefs changed in the store (any surface's write — the
   * settings pane, a drag on either mount): the broadcast reaches both dock
   * renderers (Home and the doc-mode overlay view), so every pill follows
   * the same settings.
   */
  onDockPrefsChanged?(handler: (prefs: DockPrefs) => void): () => void
  // ---- the AI panel's global permission mode (app-settings.json `aiPermissions`) ----
  // Optional like the dock prefs pair so partial test stubs and stale
  // preloads keep typing: the panel clamps what it reads, and an absent pair
  // leaves the smart posture (the default) with local confirm behavior.
  /** the permission mode (`home:ai-permissions-get`); malformed reads clamp to smart */
  getAiPermissions?(): Promise<AiPermissionMode>
  /** persist the permission mode (`home:ai-permissions-set`); resolves to the effective mode */
  setAiPermissions?(mode: AiPermissionMode): Promise<AiPermissionMode>
  /**
   * The permission mode changed in the store (any panel mount's write): the
   * broadcast reaches both panel mounts — Home's copy and the doc-mode
   * overlay's — so the gate and the chip flip on the same beat, mid-session.
   */
  onAiPermissionsChanged?(handler: (mode: AiPermissionMode) => void): () => void
  /**
   * Does the app-session allow set hold this tool name
   * (`home:ai-session-allow-has`)? The set lives main-side (one set for both
   * panel mounts, surviving thread switches, dying at app restart); the
   * panel consults per gated call — no mirror, so a consult can never run on
   * a stale copy. Absent channel answers nothing (the panel treats that as
   * "not allowed" and shows the card — fail closed).
   */
  aiSessionAllowHas?(tool: string): Promise<boolean>
  /**
   * Record one "this document came from an AI task" fact
   * (`home:ai-lineage-record`): the panel writes it when a create_document
   * run succeeds, so a later doc-bound thread can open with the continuity
   * context. Fire-and-forget; a failure costs the seed, never the
   * conversation.
   */
  aiLineageRecord?(entry: { path: string; task: string; summary?: string }): Promise<void>
  /**
   * The lineage entry for one document path (`home:ai-lineage-get`), or null
   * when the document has no recorded AI origin. The doc-bound panel queries
   * on activation; the answer feeds the continuity seed and the suggestion
   * cards' hasLineage flag.
   */
  aiLineageGet?(path: string): Promise<AiLineageEntry | null>
  /**
   * Record an always-allow into the app-session set
   * (`home:ai-session-allow-add`): the confirm card's Always allow (this session) lands
   * here. Fire-and-forget; the consult reads it on the very next call.
   */
  aiSessionAllowAdd?(tool: string): Promise<void>
  // ---- Embedded Pi Agent & Magic Context runtime ----
  piAgentPrefsGet?(): Promise<PiAgentPrefs>
  piAgentPrefsSet?(patch: PiAgentPrefsPatch): Promise<PiAgentPrefs>
  onPiAgentPrefsChanged?(handler: (prefs: PiAgentPrefs) => void): () => void
  piAgentPrompt?(req: PiAgentPromptRequest): Promise<PiAgentPromptResult>
  piAgentAbort?(sessionKey: string): Promise<boolean>
  piAgentListCommands?(): Promise<PiAgentCommandInfo[]>
  onPiAgentConfirmRequest?(handler: (req: PiAgentConfirmRequest) => void): () => void
  piAgentConfirmReply?(reply: PiAgentConfirmReply): Promise<boolean>
  onPiAgentStatus?(handler: (status: PiAgentStatusPayload) => void): () => void
  onPiAgentNotice?(handler: (notice: PiAgentNoticePayload) => void): () => void
  piAgentEcosystemOverview?(): Promise<PiEcosystemOverview>
  piAgentPackageInstall?(source: string): Promise<PiPackageActionResult>
  piAgentPackageRemove?(source: string): Promise<PiPackageActionResult>
  piAgentPackageUpdate?(source?: string): Promise<PiPackageActionResult>
  piAgentReload?(): Promise<void>
  piAgentMemoriesList?(opts?: {
    limit?: number
    category?: string
    project?: string
  }): Promise<PiMagicMemoryEntry[]>
  piAgentMemoryDelete?(id: number): Promise<{ ok: boolean }>
  piAgentRunDiagnostics?(): Promise<PiDiagnosticReport>
  /**
   * Report which of the dock's targets are open right now (`home:dock-open`,
   * Home → main): the doc-mode overlay's dock renders the running dots and
   * ends its launch bounce from this push. Fire-and-forget on change only —
   * main caches the last report and answers the overlay's mount-time pull
   * from it, so a static state costs nothing.
   */
  reportDockOpen?(state: DockOpenState): void
  /**
   * Open Home's folder view on a directory (`home:open-folder`, main → the
   * shell renderer): the shell:open_folder tool's surface half — the Home
   * tab is active (or rises) and its file rows show the folder.
   */
  onOpenFolder?(handler: (dir: string) => void): () => void
  /**
   * The open-target report landed (`home:dock-open`, main → the overlay's
   * dock renderer): the entry's running dots and bounce-ready both consume
   * it. Subscribe before pulling {@link takeDockOpen} on mount — the same
   * subscribe-then-pull order the dock-nav pull uses.
   */
  onDockOpen?(handler: (state: DockOpenState) => void): () => void
  /** main's cached open-target report (or the all-closed default) for a mount-time pull */
  takeDockOpen?(): Promise<DockOpenState>
  /**
   * The live surface context (`home:surface-tabs`): every open tab with its
   * kind, title, active flag, and — for browser tabs the page's URL, for
   * document tabs the file path. The panels pull this per send (and follow the
   * tabs push where the mount hears it) to feed the agent loop's
   * "current surface" prompt section, so the model knows which tab the person
   * is looking at. Callable from both panel mounts — the shell renderer and
   * the drawer overlay's standalone copy (the shell preload is shared).
   */
  getSurfaceTabs?(): Promise<readonly SurfaceTabInfo[]>
  /**
   * Tell main this surface's panel finished booting and its subscriptions are
   * armed (`home:ask-panel-ready`): the native overlay's standalone mount is
   * the caller today, and only then does main flush the messages it buffered
   * for that view (the ready handshake — a flush at the view's
   * did-finish-load would beat the panel's own listeners and lose the
   * messages silently). Any renderer sharing this preload could send the
   * channel, which is why main checks the sender's identity before the flush
   * has any effect. Optional and guard-checked at the call site: a stale
   * preload without it keeps the pre-handshake behavior instead of crashing
   * the boot.
   */
  askPanelReady?(): void
  /**
   * The content stage's rect in window CSS pixels (measured post-zoom, so
   * already the interface scale's own pixels), reported on mount and on every
   * resize: the exact area a document's WebContentsView fills. The main
   * process treats this as the primary source for embedded document bounds
   * (see shared/desktop-geometry.ts, whose constants are only the fallback).
   */
  homeContentRect?(rect: { x: number; y: number; width: number; height: number }): void
  /** the system-presence prefs: login item, global hotkey and close-to-tray */
  getSystemPresence(): Promise<SystemPresenceSettings>
  /** toggle launch-at-login; resolves to the effective settings */
  setLoginItemEnabled(enabled: boolean): Promise<SystemPresenceSettings>
  /** keep running after the last window closes (tray/hotkey reopen); resolves to the effective settings */
  setCloseToTray(enabled: boolean): Promise<SystemPresenceSettings>
  /** the Ask AI corpus scope (app-settings.json `kbScope`) */
  getKbScope(): Promise<KbScope>
  /** switch the Ask AI corpus scope; resolves to the effective scope */
  setKbScope(scope: KbScope): Promise<KbScope>
  /** the 'folders' scope's roots (app-settings.json `kbScopeFolders`) */
  getKbScopeFolders(): Promise<string[]>
  /** open the OS folder picker and add the picked folder to the scope's list; resolves to the added realpath, or null when cancelled or unusable */
  addKbScopeFolder(): Promise<string | null>
  /** take one folder out of the scope's list; resolves to the remaining list */
  removeKbScopeFolder(path: string): Promise<string[]>
  /** the corpus scope changed in the main process — the panel re-reads its scope and corpus */
  onKbScopeChanged(handler: () => void): () => void
  /** toggle the global hotkey and/or change its accelerator; resolves to the effective settings */
  setGlobalHotkey(patch: {
    enabled?: boolean
    accelerator?: string
  }): Promise<SystemPresenceSettings>
  /** open Settings › Integrations (the skills list) */
  openSkillsSettings(): Promise<void>
  /** full-text search over the corpus (scope `kbScope` in app-settings:
   *  index-wide by default, starred-only, or the folders list). `onlyPaths`
   *  attaches the round scope — an explicit file selection as this
   *  conversation's corpus — and outranks the settings for the call; it also
   *  changes the answer's shape to {@link KbScopedSearchResult}, while
   *  without it the answer stays a bare hit array */
  kbSearch(query: {
    q: string
    limit?: number
    onlyPaths?: readonly string[]
  }): Promise<KbSearchHit[] | KbScopedSearchResult>
  // ---- the Knowledge Base center: the corpus management surface ----
  /** every source's readiness: the folder roots plus the indexed files
   *  outside them, with the pipeline's own state on top */
  kbSources?(): Promise<KbSourcesReport>
  /**
   * The recall test: a full-index search — no scope narrowing,
   * the center tests the whole KB — answering the top hits with their
   * matched excerpt, so the person can verify retrieval quality before
   * trusting the corpus.
   */
  kbRecallTest?(query: { q: string; limit?: number }): Promise<KbRecallHit[]>
  /**
   * Rebuild one source's index: a file drops and re-extracts
   * through the first-sight path; a folder drops every entry under it and
   * the re-walk rebuilds them; omitted path = global (every errored entry
   * drops, then a full re-walk). Answers how many entries dropped.
   */
  kbReindex?(request: { path?: string }): Promise<{ removed: number }>
  /**
   * The add-files verb: the multi-file picker, every picked file starred
   * (the corpus's own file-source onboarding) and brought into the index at
   * once. Answers the picked paths.
   */
  kbPickSourceFiles?(): Promise<string[]>
  /** Export a single knowledge-base conversation as JSON (save dialog in default save dir). */
  kbExportChat?(request: {
    projectId: string
    chatId: string
    title?: string
  }): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>
  /** Export all knowledge-base conversations in a project as a DeepSeek-style ZIP archive. */
  kbExportAllChats?(request: {
    projectId: string
  }): Promise<{ ok: boolean; canceled?: boolean; path?: string; count?: number; error?: string }>
  /** one page of a corpus file's parsed text (path must be in the corpus
   *  scope). `onlyPaths` (the round scope) replaces the settings scope for
   *  the call and widens the gate to a selected file the index missed, when
   *  it exists and is a readable office type */
  kbRead(path: string, offset: number, onlyPaths?: readonly string[]): Promise<KbReadPage>
  /** write the AI's markdown as a new .md / .docx in the save folder; resolves to its path */
  kbCreateDocument(request: {
    title: string
    format: 'md' | 'docx'
    content: string
  }): Promise<{ path: string }>
  /** patch one in-scope text file (exact old-string → new-string replacement);
   *  refused outside the kb scope verdicts, with the reason as the rejection */
  kbEditFile(request: {
    path: string
    old_string: string
    new_string: string
    replace_all?: boolean
  }): Promise<{ path: string; occurrences: number; bytes: number }>
  /**
   * Move one in-scope file to the OS trash. `confirmed` is a renderer-asserted
   * marker set only by the file-ops skill's executor — the code path the loop
   * gates with the always-ask card — and the main side refuses any delete
   * that arrives without it (a wiring guard, not proof against a hostile
   * renderer; see kb:delete-file in main/home-ipc.ts).
   */
  kbDeleteFile(request: { path: string; confirmed: boolean }): Promise<{ path: string }>
  /** the work and output directories the Ask AI CLI tools use for one conversation */
  kbCliContext(sessionId: string): Promise<CliContext>
  /** run the bundled genoffice CLI for one conversation (confined; see main/home-cli.ts);
   *  `sources` are the attached files whose folders the CLI may read */
  kbRunCli(
    sessionId: string,
    request: CliRunRequest & { sources?: string[] },
  ): Promise<CliRunResult>
  // ---- the shell-level desktop loop: read tools over the other apps' open windows ----
  /** which app windows are open and which read tools each app exposes right now (read-only surface) */
  appSkillManifest(): Promise<ProxiedAppManifest>
  /** forward one prefixed read call (e.g. 'docs:read_document') to the open window it targets */
  appSkillExecute(tool: string, input: Record<string, unknown>): Promise<ProxiedAppExecuteResult>
  // ---- the dock's document-agent delegation: hand a task to the active
  // document tab's headless agent (main/document-agent.ts routes it) ----
  /** read-only: which document a delegation would target right now (the card shows its title) */
  documentAgentDescribe(tabId?: string): Promise<DocumentAgentTarget | { error: string }>
  /**
   * Run one delegated task on the target document tab (active by default, or
   * `tabId` which activates it first) — pinned to `expectedTabId` (the
   * card-time describe) so a tab switch re-asks instead of retargeting;
   * rejects with the routing/lifetime errors (no document, wrong kind, busy,
   * timeout, closed, aborted) whose message is the model-facing tool result
   */
  documentAgentRun(task: string, expectedTabId?: string, tabId?: string): Promise<AgentTaskResult>
  /** abort this panel's in-flight delegated task (the run's Stop mid-task) */
  documentAgentCancel(): Promise<boolean>
  /** revert the mutations applied by a delegated task using its checkpointId */
  documentAgentUndo(tabId: string, checkpointId: string): Promise<DocumentAgentUndoResult>
  /** the sub-agent's live progress, relayed while a task runs; returns the unsubscribe */
  onDocumentAgentProgress(
    listener: (event: { taskId: string; kind?: string; status: AgentTaskStatus }) => void,
  ): () => void
  // ---- the dock's browser skill: read/act on the active browser tab's page ----
  /** one browser:* tool call (read_page / screenshot_page / read_annotation_shot /
   *  fill_field / click_element), routed to the active browser tab's page webContents
   *  in the shell main */
  browserSkillExecute(
    tool: string,
    input: Record<string, unknown>,
  ): Promise<BrowserPageRead | BrowserScreenshot | BrowserActionResult | BrowserAnnotationShot>
  /** the browser's "ask AI about this" entry: an annotation the user left on a
   *  page, pushed by W2a's browser side over `browser:ask-about` — an evidence
   *  pack (selector, XPath, note, shot) the panel parks as a draft question
   *  and never auto-sends */
  onBrowserAskAbout(handler: (payload: BrowserAskAboutPayload) => void): () => void
  // ---- agent run records (project-store's runs API over IPC) ----
  /** append one run-lifecycle event to <project>/runs/<runId>.jsonl */
  appendRunEvent(args: AppendRunEventRequest): Promise<void>
  /** every run in a project, folded from its events, newest first */
  listRuns(args: { projectId: string }): Promise<RunSummary[]>
  /** remove one run's records (the background-task list's clear action) */
  deleteRun(args: { projectId: string; runId: string }): Promise<void>
  /** chat attachments: the files:* handlers Docs registers in the shell main process */
  pickAttachments(): Promise<AttachmentAddResult | null>
  addAttachmentPaths(paths: string[]): Promise<AttachmentAddResult>
  addPastedImage(data: ArrayBuffer, ext: string): Promise<AttachmentAddResult>
  readAttachment(path: string, offset: number, maxChars: number): Promise<AttachmentReadResult>
  readAttachmentImage(path: string): Promise<AttachmentImageResult>
  /** the user's AI provider settings (shared with every app's panel) */
  aiGetSettings(): Promise<AiSettings>
  /** one streamed model turn over the shared ai:stream handler */
  aiStream(request: AiStreamRequest): Promise<void>
  aiStreamCancel(requestId: string): Promise<void>
  /** subscribe to stream chunks; returns unsubscribe */
  onAiStream(handler: (chunk: AiStreamChunk) => void): () => void
  /** Genspark login state (the default provider's auth source) */
  aiGskStatus(): Promise<{ loggedIn: boolean; email?: string }>
  /** open Settings › AI Model (deep link for onboarding's "Set up AI" CTA) */
  openAiModelSettings(): Promise<void>
  /** open an existing file, routing to the right module by extension; `text` is the
   * search deep link's target — the main side reveals the first match after the open */
  openPath(path: string, opts?: { text?: string; page?: number }): Promise<void>
  /**
   * Open the in-app manual (issue #56 P0 #2): at `topic` when given (a
   * help-registry topic id), else at the default first topic. When the manual
   * is already open the existing tab is focused and navigated.
   */
  openHelp(topic?: string): Promise<void>
  /**
   * Run one palette editor command (issue #56 P0 #2) in the given family's
   * focused editor view — the same rail the native menus drive. The command
   * set is the shared `EDITOR_COMMAND_IDS` vocabulary; the main process
   * validates and dispatches, no-op on an unknown pair.
   */
  runEditorCommand(
    kind: DocumentTabKind,
    command: EditorCommandId,
    /** the tab the palette row named; absent means the family's most recently used */
    tabId?: string,
  ): Promise<void>
  /** file picker accepting every supported extension, then routes */
  browse(): Promise<void>
  /** open a docs window at its start screen; `dir` = folder the first save should land in */
  newDoc(opts?: NewFileOpts): Promise<void>
  /** open a sheets window */
  newSheet(opts?: NewFileOpts): Promise<void>
  /** open a slides tab at its start screen (open-a-pptx) */
  newSlide(opts?: NewFileOpts): Promise<void>
  /** open a blank markdown editor tab */
  newMarkdown(opts?: NewFileOpts): Promise<void>
  /** open a blank html editor tab */
  newHtml(opts?: NewFileOpts): Promise<void>
  /** open a blank whiteboard editor tab */
  newWhiteboard(opts?: NewFileOpts): Promise<void>
  /** open a browser tab (the desktop's Web tile and the palette's open-browser action) */
  newBrowser(): Promise<void>
  /** open or focus the persistent desktop media player window */
  openMediaPlayer(): Promise<void>
  /** open a playable media file (or standalone player) inside a dedicated tab */
  openMediaInTab?(filePath?: string): Promise<void>
  /** subscribe to desktop media player open requests dispatched from main process */
  onDesktopMediaOpen?(handler: (payload: DesktopMediaOpenPayload) => void): () => void
  /** create a blank single-page PDF in the default save folder and open it */
  newPdf(opts?: NewFileOpts): Promise<void>
  /** drop entries from the recent list (does not touch the files) */
  removeRecent(paths: string[]): Promise<void>
  /** unstar files in bulk (Starred view selection bar); the recents list and the files are untouched */
  unstarPaths(paths: string[]): Promise<void>
  /** reveal the file in Finder / Explorer */
  revealPath(path: string): Promise<void>
  /** rename the file on disk (same directory) and update the recent list */
  renameFile(path: string, newName: string): Promise<RenameResult>
  /** copy the file next to itself (localized "copy" suffix before .ext) and record it as recent */
  duplicateFile(path: string): Promise<void>
  /** move files to the trash and drop them from the recent list */
  deleteFiles(paths: string[]): Promise<void>
  /** open the OS trash, where deleted files can be restored */
  openTrash(): Promise<void>
  /** the tree roots: the default save folder first, then the folders the user added */
  folderRoots(): Promise<FolderRoot[]>
  /** directory picker; the chosen folder joins the tree in place (nothing is copied or moved) */
  addFolderRoot(): Promise<FolderRoot | null>
  /** OS paths dropped on the Folders panel: folders join the tree, documents open */
  dropFolderRoots(paths: string[]): Promise<FolderRoot[]>
  /** take an added folder off the list; the disk is untouched */
  removeFolderRoot(path: string): Promise<void>
  /** absolute path of a File from an OS drag (Electron webUtils) */
  pathForFile(file: File): string
  /** one level of the tree: sub-folders + supported files directly inside `dir`.
   *  `knownMtimeMs` is the mtime the caller saw last: an unchanged directory
   *  answers `{ unchanged: true }` without re-reading it (the focus refresh
   *  probes instead of re-listing) */
  listFolder(dir: string, knownMtimeMs?: number): Promise<FolderListing>
  /** enumerate OS quick-access folders (Desktop/Downloads/Documents/Pictures) and mounted local/network drives */
  systemDrives(forceRefresh?: boolean): Promise<SystemDrivesSnapshot>
  /** read-only single-level lazy directory listing for system drives & quick places without indexing or watching */
  systemListDir(dir: string, opts?: SystemListDirOpts): Promise<SystemDirListing>
  /** read-only recursive directory search under `dir` supporting substrings, globs, and regexes */
  systemSearch(dir: string, opts: SystemSearchOpts): Promise<SystemSearchResult>
  /** cancels an active recursive system search for the current caller */
  systemCancelSearch(searchId?: string): Promise<void>
  /** read-only bounded preview metadata, decoded text excerpt, or transient media URL for a system file */
  systemPreviewFile(filePath: string): Promise<SystemPreviewResult>
  /** create `parent/name`; resolves to the new path */
  createFolder(parent: string, name: string): Promise<RenameResult>
  /** rename a folder in place (files inside keep their recents/stars/chat history) */
  renameFolder(dir: string, newName: string): Promise<RenameResult>
  /** move files and/or folders into `targetDir` */
  movePaths(paths: string[], targetDir: string, onConflict: MoveConflictPolicy): Promise<MoveResult>
  /** move a folder (and everything inside) to the trash */
  deleteFolder(dir: string): Promise<void>
  /** a folder under the root changed on disk (created/renamed/deleted/moved, from anywhere) */
  onFolderChanged(handler: (dirs: string[]) => void): () => void
  /** the recents list changed in the main process (a save or open landed a new
   *  head entry) — broadcast on the docs pushRecent funnel, which every editor
   *  app's shell hooks feed; lets Home re-pull without waiting for focus */
  onRecentsChanged(handler: () => void): () => void
  /** the file index changed in the main process (a scan diff landed or an
   *  extraction finished) — the search re-queries on it instead of polling
   *  while the index is busy */
  onIndexUpdated(handler: () => void): () => void
  /** snapshot injected into the shell renderer's argv to eliminate startup IPC round trips */
  bootSnapshot?: {
    lang: UiLanguage
    onboardingSeen: boolean
    theme: UiTheme
  }
  /** signal to main that the renderer committed its initial paint frames */
  signalFirstPaint?: () => void
  /** current UI language (persisted in userData/app-settings.json) */
  getLanguage(): Promise<UiLanguage>
  /** switch + persist the UI language; main rebuilds its menus to match */
  setLanguage(lang: UiLanguage): Promise<void>
  /** current update channel (persisted in userData/app-settings.json; default 'stable') */
  getUpdateChannel(): Promise<UpdateChannel>
  /** switch + persist the update channel; triggers an immediate update check */
  setUpdateChannel(channel: UpdateChannel): Promise<void>
  /** Genspark account status (gsk login state; to be upgraded to a signup/account system later) */
  accountStatus(): Promise<AccountStatus>
  /** start Genspark login (opens the browser; accountStatus flips to logged-in on completion); returns whether the launch succeeded */
  accountLogin(): Promise<boolean>
  /** progress events for the login started via accountLogin; returns an unsubscribe */
  onAccountLogin(handler: (ev: AccountLoginEvent) => void): () => void
  /** a tab asked for the settings modal (composer model chip → AI Model section) */
  onOpenSettings(handler: (target: { section: string }) => void): () => void
  /**
   * main → renderer: the open manual should navigate to this topic id — the
   * palette's help row lands here when the manual tab already exists (issue
   * #56 P0 #2). Only the help mode's renderer subscribes.
   */
  onHelpTopic(handler: (topic: string) => void): () => void
  /** re-open the pending login auth URL in the default browser (rescue when auto-open failed) */
  openLoginUrl(): Promise<void>
  /** log out (clears the saved API key; the login state is shared globally with the gsk CLI) */
  accountLogout(): Promise<void>
  /** app version (from package.json / electron app.getVersion) */
  getAppVersion(): Promise<string>
  /** live updater state (null until an update was first seen); Settings → About */
  getUpdateState(): Promise<UpdateUiState | null>
  /** re-open the (minimized) update dialog; a not-yet-started download also starts */
  openUpdateDialog(): Promise<boolean>
  onUpdateStateChanged(handler: (state: UpdateUiState) => void): () => void
  /** whether the first-run onboarding has been completed or skipped (persisted in userData/app-settings.json) */
  onboardingSeen(): Promise<boolean>
  /** mark onboarding done; analytics remains enabled unless separately opted out */
  setOnboardingSeen(): Promise<boolean>
  /** current UI theme preference (persisted in userData/app-settings.json) */
  getTheme(): Promise<UiTheme>
  /** switch + persist the UI theme; broadcasts 'app:theme-changed' to all web contents */
  setTheme(theme: UiTheme): Promise<void>
  /** notify main whether the desktop surface currently renders a dark top bar */
  setTitleBarDark?(dark: boolean): void
  /** current document page theme preference (genoffice#1811, persisted in userData/app-settings.json) */
  getDocumentTheme(): Promise<DocTheme>
  /** switch + persist the document page theme; broadcasts 'app:document-theme-changed' to all web contents */
  setDocumentTheme(theme: DocTheme): Promise<void>
  /** AutoSave default applied by every editor window (persisted in userData/app-settings.json) */
  getAutoSaveDefault(): Promise<AutoSaveDefault>
  /** persist the AutoSave default; broadcasts 'app:auto-save-default-changed' to all web contents */
  setAutoSaveDefault(on: boolean): Promise<void>
  /** the ceiling a delimited import (a .csv/.tsv opened as a workbook) may reach, in MB */
  getCsvImportLimit(): Promise<number>
  /** persist that ceiling; the editors take it at once */
  setCsvImportLimit(mb: number): Promise<void>
  /** whether long-idle background tabs release their renderer once many are open (default on) */
  getTabSleepEnabled(): Promise<boolean>
  setTabSleepEnabled(on: boolean): Promise<void>
  /** folders excluded from recents, search and session restore (#2844) */
  getExcludedFolders(): Promise<string[]>
  setExcludedFolders(paths: string[]): Promise<string[]>
  /** a directory picker for the exclusion editor; no side effects */
  pickExcludedFolder(): Promise<string | null>
  /** current local MCP server state (running/enabled/port/url) */
  getMcpStatus(): Promise<McpStatus>
  /** enable/disable the MCP server and/or change its port/background/logging; applies and persists, returns the new state */
  setMcpSettings(patch: {
    enabled?: boolean
    port?: number
    background?: boolean
    logging?: boolean
  }): Promise<McpStatus>
  /** last MCP log lines (empty when logging has never been on) */
  getMcpLogs(): Promise<string[]>
  /** truncate the MCP log file */
  clearMcpLogs(): Promise<void>
  /** reveal the MCP log file in the file manager (created empty when missing) */
  openMcpLogFile(): Promise<void>
  /** live ring-buffered MCP tool audit stream and pending approvals */
  getMcpAuditSnapshot?(): Promise<McpAuditSnapshot>
  /** clear live MCP audit entries */
  clearMcpAudit?(): Promise<McpAuditSnapshot>
  /** toggle optional fail-closed approval gate for high-impact mutating MCP tools */
  setMcpApprovalMode?(mode: McpApprovalMode): Promise<McpAuditSnapshot>
  /** approve or deny a pending MCP tool call */
  resolveMcpApproval?(
    approvalId: string,
    decision: McpApprovalDecision,
  ): Promise<McpApprovalResolveResult>
  /** fail-closed deny all pending MCP approvals (e.g. Escape key) */
  denyAllMcpApprovals?(reason?: 'escape' | 'cancel'): Promise<number>
  /** subscribe to live MCP audit snapshot updates */
  onMcpAuditChanged?(handler: (snapshot: McpAuditSnapshot) => void): () => void
  /** whether anonymous usage statistics are enabled (default true in official builds) */
  getAnalyticsEnabled(): Promise<boolean>
  /** persist an explicit analytics opt-in or opt-out */
  setAnalyticsEnabled(enabled: boolean): Promise<boolean>
  /** name on comments and tracked changes; `value` is the stored override ('' = use `fallback`, the OS account) */
  getAuthorName(): Promise<AuthorNameSetting>
  /** persist; broadcasts 'app:author-name-changed' (the effective name) to all web contents */
  setAuthorName(value: string): Promise<AuthorNameSetting>
  /** AI panel prefs: side, text size, spellcheck, streaming/thinking/tool-call switches (persisted in userData/app-settings.json) */
  getAiPanelPrefs(): Promise<AiPanelPrefs>
  /** merge + persist; broadcasts 'app:ai-panel-prefs-changed' to all web contents */
  setAiPanelPrefs(patch: Partial<AiPanelPrefs>): Promise<AiPanelPrefs>
  /** AI panel prefs switched anywhere (broadcast from the main process) */
  onAiPanelPrefsChanged(handler: (prefs: AiPanelPrefs) => void): () => void
  /** effective default save folder for new/untitled files (configured in userData/app-settings.json, falls back to <Documents>/GenOffice) */
  getDefaultSaveDir(): Promise<string>
  /** directory picker to change the default save folder; resolves to the new folder, or null when canceled or the pick was unusable */
  pickDefaultSaveDir(): Promise<string | null>
  /** who opens .docx/.xlsx/.pptx today (Settings → General "default app" row) */
  getDefaultAppStatus(): Promise<DefaultAppStatus>
  /** claim the Office types (mac/linux) or open the system Default Apps page (win); resolves to the refreshed status */
  setDefaultApp(): Promise<DefaultAppStatus>
  /** theme switched anywhere (broadcast from the main process) */
  onThemeChanged(handler: (theme: UiTheme) => void): () => void
  /** document page theme switched anywhere (broadcast from the main process) */
  onDocumentThemeChanged(handler: (theme: DocTheme) => void): () => void
  /** open the GenTeam community page in the default browser */
  openGenTeam(): Promise<void>
  /** open the Genspark credit-usage page in the default browser */
  openCreditUsage(): Promise<void>
  /** open the public GitHub repository in the default browser */
  openGitHubRepo(): Promise<void>
  /** current stargazer count of the public repo (null while offline / rate-limited) */
  githubStars(): Promise<number | null>
  /** whether the one-time "star us" prompt should show now (show:true also counts as shown);
   * docOpens personalizes the card copy ("you've opened N documents") */
  starPromptShouldShow(): Promise<StarPromptShow>
  /** user reacted to the star prompt; 'starred' resolves it permanently */
  starPromptAction(action: StarPromptAction): Promise<void>
  /** locally stored full cloud project list (instant; null when no store or logged out) */
  cloudProjectsCached(): Promise<CloudProjectsSnapshot | null>
  /** sync the full list from Genspark and return it (1 request when nothing changed); null when the sync failed */
  cloudProjectsSync(): Promise<CloudProjectsSnapshot | null>
  /** open a cloud project (relative '/agents?id=...' URL) in the default browser */
  openCloudProject(projectUrl: string): Promise<void>
  /** AI settings (userData/ai-settings.json, shared by every editor); the genspark key never appears here */
  getAiSettings(): Promise<AiSettings>
  /** persist AI settings; every renderer gets ai:settings-changed and re-reads */
  setAiSettings(settings: AiSettings): Promise<void>
  /** ai-settings.json was rewritten by any renderer (composer model chip, another window) */
  onAiSettingsChanged(handler: () => void): () => void
  /** provider catalog with each fixed endpoint's default base URL (empty for genspark/custom) */
  getAiProviders(): AiCatalogEntry[]
  /** live Codex model catalog discovered through the current or overridden app-server */
  getCodexModels(cliPath?: string): Promise<CodexModelCatalog>
  /** live model list advertised by a user-hosted endpoint, probed on the route its declared protocol speaks; empty when it cannot answer */
  getCustomModels(
    baseUrl: string,
    apiKey?: string,
    api?: AiCustomProtocol,
  ): Promise<CodexModelCatalog>
  /** same probe with the failure classified, so the settings screen can show why no list appeared */
  probeCustomModels(
    baseUrl: string,
    apiKey?: string,
    api?: AiCustomProtocol,
  ): Promise<CodexModelCatalog & { error?: string; detail?: string }>
  /** one-shot round trip against the given (possibly unsaved) settings — the settings-UI connection test */
  testAiSettings(settings: AiSettings): Promise<AiChatResponse>
  /** image generation / media analysis provider catalog */
  getAiMediaProviders(): AiMediaProviderMeta[]
  /** credential check for a (possibly unsaved) media provider; genspark reports the gsk login state */
  testAiMediaSettings(input: {
    provider: AiMediaProviderId
    config: AiMediaProviderConfig
  }): Promise<{ ok: boolean; error?: string }>
  /** web search provider catalog */
  getAiSearchProviders(): AiSearchProviderMeta[]
  /** one minimal query against the given key (genspark reports the gsk login state) */
  testAiSearchSettings(input: {
    provider: AiSearchProviderId
    apiKey: string
  }): Promise<{ ok: boolean; error?: string }>
  /** resolve active media view metadata and token stream URL */
  mediaGetInfo(token: string): Promise<MediaInfo | null>
  /** resolve full player state including directory playlist, persisted folders, subtitles, and resume position */
  mediaGetPlayerState(token?: string): Promise<MediaPlayerStateSnapshot>
  /** switch the active player view to an authorized audio/video path in its directory or library */
  mediaSwitchTrack(filePath: string): Promise<MediaStateMutationResult>
  /** open a folder picker and add the selected directory to the persisted media library */
  mediaAddFolder(): Promise<MediaStateMutationResult>
  /** open a multi-file picker and add audio/video files to the persisted media library */
  mediaAddFiles(): Promise<MediaStateMutationResult>
  /** pin a temporary session directory to the persisted media library */
  mediaPinFolder(dirPath: string): Promise<MediaStateMutationResult>
  /** remove a persisted folder from the media library without touching files on disk */
  mediaRemoveFolder(dirPath: string): Promise<MediaStateMutationResult>
  /** remove a pinned file from the media library without touching files on disk */
  mediaRemovePinnedFile(filePath: string): Promise<MediaStateMutationResult>
  /** import dropped folder or audio/video file paths into the persisted media library */
  mediaImportDropped(paths: readonly string[]): Promise<MediaStateMutationResult>
  /** persist playback preferences, last file path, and resume position */
  mediaSavePrefs(patch: MediaSavePrefsPatch): Promise<{ ok: boolean }>
  /** open the active view's bound media file in the OS default application */
  mediaOpenSystem(): Promise<{ ok: boolean; error?: string }>
  /** subscribe to main-process snapshot/frame requests for AI direct reading */
  onMediaReadSnapshotRequest(handler: (req: MediaSnapshotRequest) => void): () => void
  /** return the rendered image/video/audio snapshot payload back to the main process */
  sendMediaReadSnapshotReply(reply: MediaSnapshotReply): void
  /** open side-by-side split view within the shell window */
  splitOpen(targetTabId?: string, side?: SplitPaneSide): Promise<SplitState | null>
  /** close side-by-side split view and return to single active tab */
  splitClose(): Promise<void>
  /** swap left and right split panes */
  splitSwap(): Promise<SplitState | null>
  /** update split divider ratio (live preview or committed) */
  splitSetRatio(ratio: number, commit?: boolean): void
  /** toggle synchronized scrolling between left and right split panes */
  splitSetSyncScroll(enabled: boolean): Promise<SplitState | null>
  /** switch active focus pane inside split view */
  splitFocusPane(side: SplitPaneSide): Promise<void>
  /** read current split view state */
  splitGetState(): Promise<SplitState | null>
  /** open or focus the document comparison tab */
  compareOpen(opts?: CompareOpenOptions): Promise<string | null>
  /** fetch initial or updated source selection for the active compare view */
  compareGetInit(): Promise<CompareOpenOptions | null>
  /** subscribe to compare target updates pushed from main */
  compareOnInitUpdated(handler: (opts: CompareOpenOptions) => void): () => void
  /** list open tabs available for text comparison */
  compareListSources(): Promise<CompareTabSource[]>
  /** open native file dialog to pick a document for comparison */
  comparePickFile(): Promise<string | null>
  /** extract live/disk text and compute structured diff rows */
  compareRunDiff(req: CompareRunRequest): Promise<CompareResult>
  /** send diff summary markdown to the Ask AI drawer */
  compareAskAiSummary(payload: CompareAskAiPayload): Promise<void>
  /** list available system shells on this platform */
  terminalListShells?(): Promise<TerminalShellOption[]>
  /** list live persistent terminal sessions owned by main */
  terminalListSessions?(): Promise<TerminalSessionSummary[]>
  /** read one full terminal session snapshot including blocks */
  terminalGetSession?(sessionId: string): Promise<TerminalSessionSnapshot | null>
  /** spawn a persistent terminal session */
  terminalCreateSession?(opts?: TerminalCreateOpts): Promise<TerminalSessionSnapshot>
  /** close and terminate a persistent terminal session */
  terminalCloseSession?(sessionId: string): Promise<void>
  /** run one command inside an existing persistent session */
  terminalRunCommand?(sessionId: string, command: string): Promise<TerminalBlock>
  /** write raw terminal input bytes/escape sequences to a PTY session */
  terminalPtyWrite?(sessionId: string, data: string): Promise<void>
  /** resize a PTY session grid dimensions */
  terminalPtyResize?(sessionId: string, cols: number, rows: number): Promise<void>
  /** restart an exited or live PTY session in place */
  terminalPtyRestart?(sessionId: string): Promise<void>
  /** interrupt the running command in a session and recover a clean shell */
  terminalInterrupt?(sessionId: string): Promise<void>
  /** clear recorded blocks for a session */
  terminalClearSession?(sessionId: string): Promise<void>
  /** open directory picker and update session cwd when idle */
  terminalPickCwd?(sessionId: string): Promise<string | null>
  /** open directory picker and update a terminal group's default cwd */
  terminalPickGroupCwd?(groupId: string): Promise<TerminalWorkspaceSnapshot | null>
  /** fetch authoritative workspace groups & split trees */
  terminalWorkspaceGet?(): Promise<TerminalWorkspaceSnapshot>
  /** dispatch an atomic group/layout mutation to the workspace manager */
  terminalWorkspaceAction?(action: TerminalWorkspaceAction): Promise<TerminalWorkspaceSnapshot>
  /** list saved terminal workspace profiles */
  terminalListProfiles?(): Promise<TerminalWorkspaceProfile[]>
  /** save a terminal group as a reusable workspace profile */
  terminalSaveProfile?(input: TerminalSaveProfileInput): Promise<TerminalWorkspaceProfile>
  /** delete a saved workspace profile */
  terminalDeleteProfile?(profileId: string): Promise<void>
  /** create a new terminal group populated from a saved profile */
  terminalLaunchProfile?(profileId: string): Promise<TerminalWorkspaceSnapshot>
  /** list saved command snippets */
  terminalListSnippets?(): Promise<TerminalCommandSnippet[]>
  /** create or update a command snippet */
  terminalSaveSnippet?(input: TerminalSaveSnippetInput): Promise<TerminalCommandSnippet>
  /** remove a command snippet */
  terminalDeleteSnippet?(snippetId: string): Promise<void>
  /** pop out a session into a dedicated workbench terminal tab */
  terminalOpenTab?(opts?: TerminalOpenTabOpts): Promise<string>
  /** dock an independent terminal tab back into Home's bottom drawer */
  terminalDockToDrawer?(sessionId: string): Promise<void>
  /** request Home's bottom terminal drawer to open, close, or toggle */
  terminalRequestDrawer?(req: TerminalDrawerRequest): Promise<void>
  /** forward a failed terminal block to the Ask AI drawer for diagnosis */
  terminalAskAi?(payload: TerminalAskAiPayload): Promise<void>
  /** subscribe to streaming terminal session/block events */
  onTerminalEvent?(handler: (event: TerminalEvent) => void): () => void
  /** subscribe to drawer open/close/toggle requests pushed from main */
  onTerminalDrawerCommand?(handler: (req: TerminalDrawerRequest) => void): () => void
  /** subscribe to active session switches when reusing the standalone terminal tab */
  onTerminalTabSessionUpdated?(handler: (sessionId: string) => void): () => void
}

export interface AiCatalogEntry extends AiProviderMeta {
  /** default endpoint for fixed-endpoint providers ('' = model-dependent or user-supplied) */
  defaultBaseUrl: string
}

/** 'starred' = went to GitHub or said "already starred" (never prompt again);
 * 'later' = dismissed this time (already counted as shown by the query) */
export type StarPromptAction = 'starred' | 'later'

/** answer to starPromptShouldShow */
export interface StarPromptShow {
  show: boolean
  /** lifetime documents opened — drives the personalized card title */
  docOpens: number
}

export type CloudProjectKind = 'docs' | 'sheets' | 'slides'

/** a Genspark web project shown in the home cloud section */
export interface CloudProjectEntry {
  projectId: string
  title: string
  /** module kind derived from the API project type ('docs_agent' → 'docs') */
  kind: CloudProjectKind | 'other'
  /** creation time, ms since epoch (0 when unparsable) */
  ctimeMs: number
  /** relative genspark.ai URL ('/agents?id=...') */
  projectUrl: string
}

/** full local copy of the cloud project list; filtering/paging are client-side */
export interface CloudProjectsSnapshot {
  /** false when gsk is unavailable (CLI missing or not logged in) */
  available: boolean
  /** all projects, newest first */
  projects: CloudProjectEntry[]
  /** ms epoch of the last successful sync (0 when never synced) */
  syncedAt: number
}

export interface AccountStatus {
  /** gsk is installed and logged in */
  loggedIn: boolean
  email?: string
  /** remaining Genspark credits (absent when the balance query failed) */
  creditBalance?: number
}

/** login flow progress pushed from main (gsk login CLI output) */
export interface AccountLoginEvent {
  phase: 'launched' | 'url' | 'success' | 'error'
  url?: string
  expiresInSec?: number
  /** 'network' | 'expired' | raw CLI error text */
  error?: string
}

export interface RenameResult {
  ok: boolean
  /** the new absolute path when ok */
  path?: string
  error?: string
}

export interface NewFileOpts {
  /** folder the new file's first save should land in (defaults to the save folder root) */
  dir?: string
}

// ── Folder tree (home "Folders" panel: the default save folder plus any folder the user added) ──

export interface FolderRoot {
  path: string
  /** folder name shown on the root row */
  name: string
  /** false when the folder does not exist and cannot be created, or is read-only */
  usable: boolean
  /** the folder exists and can be listed (a read-only or unplugged root is still shown) */
  readable: boolean
  /** an added folder: can be taken off the list; the default save folder cannot */
  removable: boolean
}

export interface FolderEntry {
  path: string
  name: string
  mtimeMs: number
  /** whether it contains at least one visible sub-folder (drives the expand chevron) */
  hasSubfolders: boolean
}

/** a document file listed by the tree (same shape as the home recents rows) */
export interface FileEntry {
  path: string
  name: string
  /** lowercased extension without the dot */
  ext: string
  mtimeMs: number
  sizeBytes: number
  starred: boolean
  /** the path failed to stat */
  missing?: boolean
}

export interface FolderListing {
  dir: string
  /** `dir`'s own mtime at read time: the probe argument for the next listFolder call */
  mtimeMs: number
  folders: FolderEntry[]
  /** supported document files directly inside `dir`, newest first */
  files: FileEntry[]
  /** the directory could not be read (deleted or moved outside the app) */
  missing?: boolean
  /** the caller-provided mtime still matched, so `folders`/`files` are empty
   *  placeholders and the cached listing is still current */
  unchanged?: boolean
}

export type SystemPlaceId = 'desktop' | 'downloads' | 'documents' | 'pictures'

export interface SystemPlaceInfo {
  readonly id: SystemPlaceId
  readonly path: string
  readonly name: string
  readonly accessible: boolean
}

export type SystemDriveKind = 'system' | 'fixed' | 'removable' | 'network' | 'optical' | 'unknown'

export interface SystemDriveInfo {
  readonly id: string
  readonly path: string
  readonly name: string
  readonly label: string
  readonly kind: SystemDriveKind
  readonly totalBytes: number
  readonly freeBytes: number
  readonly usedBytes: number
  readonly usedRatio: number
  readonly accessible: boolean
  readonly isSystem: boolean
}

export interface SystemDrivesSnapshot {
  readonly platform: string
  readonly places: readonly SystemPlaceInfo[]
  readonly drives: readonly SystemDriveInfo[]
  readonly fetchedAt: number
}

export interface SystemDirEntry {
  readonly name: string
  readonly path: string
  readonly kind: 'folder' | 'file'
  readonly ext: string
  readonly size: number
  readonly mtimeMs: number
  readonly supported: boolean
  readonly relativeDir?: string
}

export interface SystemDirListing {
  readonly dir: string
  readonly parentDir: string | null
  readonly isDriveRoot: boolean
  readonly folders: readonly SystemDirEntry[]
  readonly files: readonly SystemDirEntry[]
  readonly totalCount: number
  readonly truncated: boolean
  readonly error?: 'missing' | 'denied' | 'not-directory'
}

export interface SystemListDirOpts {
  readonly showAllFiles?: boolean
  readonly showHidden?: boolean
}

export interface SystemSearchOpts {
  readonly query: string
  readonly regex?: boolean
  readonly showAllFiles?: boolean
  readonly showHidden?: boolean
  readonly maxResults?: number
  readonly maxVisitedDirs?: number
  readonly timeoutMs?: number
  readonly searchId?: string
}

export interface SystemSearchResult {
  readonly rootDir: string
  readonly query: string
  readonly folders: readonly SystemDirEntry[]
  readonly files: readonly SystemDirEntry[]
  readonly scannedDirs: number
  readonly scannedEntries: number
  readonly truncated: boolean
  readonly timedOut: boolean
  readonly cancelled: boolean
  readonly error?: 'missing' | 'denied' | 'not-directory' | 'invalid-regex'
}

export type SystemPreviewKind =
  'image' | 'audio' | 'video' | 'pdf' | 'text' | 'markdown' | 'html' | 'office' | 'unsupported'

export interface SystemPreviewResult {
  readonly path: string
  readonly name: string
  readonly ext: string
  readonly size: number
  readonly mtimeMs: number
  readonly kind: SystemPreviewKind
  readonly mime: string
  readonly mediaUrl?: string
  readonly text?: string
  readonly language?: string
  readonly truncated?: boolean
  readonly canOpenInEditor: boolean
  readonly error?: 'missing' | 'denied' | 'not-file' | 'too-large' | 'parse-failed'
}

/** what to do when a moved item's name already exists in the target */
export type MoveConflictPolicy = 'ask' | 'replace' | 'keepBoth' | 'skip'

export interface MoveResult {
  /** old path → new path for everything that moved */
  moved: Array<{ from: string; to: string }>
  /** items skipped because the name exists in the target (policy 'ask'/'skip') */
  conflicts: string[]
  /** items that failed for another reason */
  failed: Array<{ path: string; error: string }>
}

export const HOME_CHANNELS = {
  openHelp: 'home:open-help',
  /** renderer → main: run one palette editor command in the family's focused view */
  runCommand: 'home:run-command',
  /** main → renderer: the open manual navigates to this topic */
  helpTopic: 'home:help-topic',
  recents: 'home:recents',
  searchFiles: 'home:search-files',
  rerankSearch: 'home:rerank-search',
  getFileSearchSettings: 'home:get-file-search-settings',
  setFileSearchSettings: 'home:set-file-search-settings',
  testFileSearchRerank: 'home:test-file-search-rerank',
  starred: 'home:starred',
  statPaths: 'home:stat-paths',
  toggleStar: 'home:toggle-star',
  unstarPaths: 'home:unstar-paths',
  starredGroups: 'home:starred-groups',
  setStarredGroup: 'home:set-starred-group',
  openPath: 'home:open-path',
  browse: 'home:browse',
  newDoc: 'home:new-doc',
  newSheet: 'home:new-sheet',
  newSlide: 'home:new-slide',
  newMarkdown: 'home:new-markdown',
  newHtml: 'home:new-html',
  newWhiteboard: 'home:new-whiteboard',
  newBrowser: 'home:new-browser',
  openMediaPlayer: 'home:open-media-player',
  desktopMediaOpen: 'home:desktop-media-open',
  desktopMediaOpenInTab: 'home:desktop-media-open-in-tab',
  newPdf: 'home:new-pdf',
  templatesList: 'home:templates-list',
  newFromTemplate: 'home:new-from-template',
  todosList: 'home:todos-list',
  todosSave: 'home:todos-save',
  /** main → renderer: the todo list was written outside this renderer (CLI
   *  `desktop todo add`, another window's widget); carries the list as written */
  todosChanged: 'home:todos-changed',
  /** Desktop Widgets 2.0: Drop Shelf & Quick Workflow Tiles */
  dropShelfList: 'home:drop-shelf-list',
  dropShelfAdd: 'home:drop-shelf-add',
  dropShelfRemove: 'home:drop-shelf-remove',
  dropShelfClear: 'home:drop-shelf-clear',
  dropShelfOpen: 'home:drop-shelf-open',
  workflowsList: 'home:workflows-list',
  workflowsRun: 'home:workflows-run',
  workflowsCancel: 'home:workflows-cancel',
  desktopLayout: 'home:desktop-layout',
  desktopLayoutSave: 'home:desktop-layout-save',
  /** the alias list's own add/remove channels: the only writers of the
   *  layout's alias list (the whole-map save ignores the field) */
  desktopAddAlias: 'home:desktop-add-alias',
  desktopRemoveAlias: 'home:desktop-remove-alias',
  desktopOpenExternal: 'home:desktop-open-external',
  desktopPins: 'home:desktop-pins',
  desktopPinsActivate: 'home:desktop-pins-activate',
  desktopPinsSetVisible: 'home:desktop-pins-set-visible',
  /** main → renderer: the pinned desktop widgets changed */
  desktopPinsChanged: 'home:desktop-pins-changed',
  /** main → renderer: the desktop tab strip's tab state changed (a full
   *  HomeTabsState snapshot: shell tabs + detached editors + activeId) */
  tabsChanged: 'home:tabs-changed',
  /** the desktop tab strip asked to activate one tab (shell id or `detached:` id) */
  tabsActivate: 'home:tabs-activate',
  /** the desktop tab strip asked to close one tab (unsaved-changes guards run) */
  tabsClose: 'home:tabs-close',
  /** read the AI dock's prefs (app-settings.json `aiDock`, defaults on absence) */
  aiDockGet: 'home:ai-dock-get',
  /** persist a patch of the AI dock's prefs; answers the effective prefs */
  aiDockSet: 'home:ai-dock-set',
  /** main → renderer: the AI dock's prefs changed in the store (any surface's write) */
  aiDockChanged: 'home:ai-dock-changed',
  /** the renderer's measured content-stage rect (the exact area an embedded
   *  document's WebContentsView fills), reported on mount and on resize */
  contentRect: 'home:content-rect',
  /** main → renderer: a tab was pinned to the desktop, show the surface it lives on */
  showDesktop: 'home:show-desktop',
  desktopPrefs: 'home:desktop-prefs',
  desktopPrefsSave: 'home:desktop-prefs-save',
  /** main → renderer: the desktop prefs were changed outside the renderer (the CLI's desktop domain) */
  desktopPrefsChanged: 'home:desktop-prefs-changed',
  wallpaperImage: 'home:wallpaper-image',
  wallpaperPickCustom: 'home:wallpaper-pick-custom',
  paletteOpen: 'home:palette-open',
  /** main → renderer: a genoffice:// deep link routed to Home (e.g. genoffice://ask?q=…) */
  deepLink: 'home:deep-link',
  /** renderer → main: forward one ask-intent handoff to the drawer's live
   *  surface (P0-2) — the native overlay's panel copy while a document tab is
   *  active, Home's own panel otherwise */
  askForward: 'home:ask-forward',
  /** main → renderer: an ask-intent handoff landed on this surface — the
   *  overlay's standalone mount consumes the forwarded ones, Home consumes the
   *  ones main bounced back (the overlay was not the live host after all) */
  askForwarded: 'home:ask-forwarded',
  /** renderer → main → every OTHER renderer: the Home loop's run events
   *  (text/reasoning/tool/usage/error/done) and message-list snapshots — the
   *  pub/sub backbone: Home's loop publishes, every panel mount subscribes */
  askRunEvent: 'home:ask-run-event',
  /** overlay → main: a mirror mount's snapshot request — main answers with the
   *  latest cached snapshot (messages + live run state), no Home round trip */
  askRunSnapshot: 'home:ask-run-snapshot',
  /** renderer <-> main: read the main-process authoritative active Ask session state */
  askActiveSessionGet: 'home:ask-active-session-get',
  /** renderer <-> main: commit a new authoritative active Ask session target in main */
  askActiveSessionSet: 'home:ask-active-session-set',
  /** overlay → main → Home's shell renderer ONLY: a mirror mount's question,
   *  executed by Home's loop (the single executor) — never routed back into
   *  the mirror itself */
  askRunQuestion: 'home:ask-run-question',
  /** main → renderer: the active tab's selection changed (selection-store) —
   *  the composer chip rides it live, not just the prompt section */
  selectionChanged: 'home:selection-changed',
  /** renderer → main: forward a browser annotation's "ask AI about this" push
   *  to the overlay's panel copy (the shell renderer already received the
   *  original browser:ask-about) */
  browserAskAboutForward: 'home:browser-ask-about-forward',
  /** renderer → main: pull the live surface context (the tabs with their
   *  urls/paths) — both panel mounts call this per send; the prompt section it
   *  feeds is refreshed live with it */
  surfaceTabs: 'home:surface-tabs',
  /** renderer → main: the overlay view's panel copy finished booting — its
   *  subscriptions (home:ask-forwarded, browser:ask-about) are armed, so the
   *  messages main buffered for it may flush (see the ready handshake,
   *  main/ai-drawer-view.ts) */
  askPanelReady: 'home:ask-panel-ready',
  /** renderer → main: the pet-only pet's drag surface transitions — `start`
   *  expands the overlay view to the whole window for the gesture (the
   *  pointer cannot leave it, and its client coordinates are window-true
   *  whatever the input device), `end` re-fits the synced footprint; the
   *  position persists through the ordinary aiDock write */
  aiPetDrag: 'home:ai-pet-drag',
  /** renderer → main: the floating overlay panel's header-drag surface
   *  requests (start: grow the view window-wide for the gesture; end: re-fit
   *  the parked card) — the pet drag's contract for the expanded panel */
  askPanelDrag: 'home:ask-panel-drag',
  /** renderer <-> main: window-wide capture transitions while edge-resizing the overlay panel */
  askPanelResize: 'home:ask-panel-resize',
  /** renderer → main: native context menu for the overlay pet view */
  aiPetMenu: 'home:ai-pet-menu',
  /** renderer <-> main: read / persist the AI pet prefs (app-settings.json `aiPet`) */
  aiPetGet: 'home:ai-pet-get',
  aiPetSet: 'home:ai-pet-set',
  /** main -> renderer: the AI pet prefs changed in app-settings.json */
  aiPetChanged: 'home:ai-pet-changed',
  /** renderer -> main: open the shell Settings modal on the AI Pets section */
  openAiPetSettings: 'home:open-ai-pet-settings',
  /** renderer <-> main: read / persist the AI butler prefs (app-settings.json `butler`) */
  butlerGet: 'home:butler-get',
  butlerSet: 'home:butler-set',
  /** main -> renderer: the AI butler prefs changed in app-settings.json */
  butlerChanged: 'home:butler-changed',
  /** Butler HUD <-> main: fetch state, dispatch instruction, open referenced target */
  butlerHudState: 'home:butler-hud-state',
  butlerSubmit: 'home:butler-submit',
  butlerOpen: 'home:butler-open',
  /** Butler HUD -> main: dismiss or resize the floating HUD window */
  butlerHide: 'home:butler-hide',
  butlerResize: 'home:butler-resize',
  /** main -> Butler HUD: task update, shown signal, and TTS speak trigger */
  butlerTaskUpdate: 'home:butler-task-update',
  butlerShown: 'home:butler-shown',
  butlerSpeak: 'home:butler-speak',
  /** Chief Butler workbench <-> main: full snapshot, updates, mission delegation, HITL decisions */
  butlerDeskState: 'home:butler-desk-state',
  butlerDeskUpdated: 'home:butler-desk-updated',
  butlerDelegate: 'home:butler-delegate',
  butlerResolveDecision: 'home:butler-resolve-decision',
  butlerCancelMission: 'home:butler-cancel-mission',
  butlerDeleteMission: 'home:butler-delete-mission',
  butlerCancelTask: 'home:butler-cancel-task',
  butlerRetryTask: 'home:butler-retry-task',
  butlerSteerTask: 'home:butler-steer-task',
  butlerApprovePlan: 'home:butler-approve-plan',
  butlerArchiveConversation: 'home:butler-archive-conversation',
  butlerOpenDesk: 'home:butler-open-desk',
  /** Butler voice config, oMLX STT/TTS proxy, voice cloning, wake summon, and mic arbitration */
  butlerVoiceGet: 'home:butler-voice-get',
  butlerVoiceSet: 'home:butler-voice-set',
  butlerVoiceChanged: 'home:butler-voice-changed',
  butlerVoiceProbe: 'home:butler-voice-probe',
  butlerVoiceTranscribe: 'home:butler-voice-transcribe',
  butlerVoiceTtsStart: 'home:butler-voice-tts-start',
  butlerVoiceTtsStop: 'home:butler-voice-tts-stop',
  butlerVoiceTtsEvent: 'home:butler-voice-tts-event',
  butlerVoiceCloneGet: 'home:butler-voice-clone-get',
  butlerVoiceCloneSet: 'home:butler-voice-clone-set',
  butlerVoiceCloneClear: 'home:butler-voice-clone-clear',
  butlerVoiceWakeSummon: 'home:butler-voice-wake-summon',
  butlerVoiceWakePrompt: 'home:butler-voice-wake-prompt',
  butlerVoiceArbitration: 'home:butler-voice-arbitration',
  /** Butler 2.0: long-term memory manager, autopilot briefing scheduler, and active context bridge */
  butlerMemoryList: 'home:butler-memory-list',
  butlerMemoryUpdate: 'home:butler-memory-update',
  butlerMemoryDelete: 'home:butler-memory-delete',
  butlerMemoryExport: 'home:butler-memory-export',
  butlerMemoryImport: 'home:butler-memory-import',
  butlerAutopilotState: 'home:butler-autopilot-state',
  butlerAutopilotSave: 'home:butler-autopilot-save',
  butlerAutopilotRunNow: 'home:butler-autopilot-run-now',
  butlerAutopilotCancel: 'home:butler-autopilot-cancel',
  butlerAutopilotUpdated: 'home:butler-autopilot-updated',
  butlerActiveContextGet: 'home:butler-active-context-get',
  butlerActiveContextSet: 'home:butler-active-context-set',
  butlerPlaybookList: 'home:butler-playbook-list',
  butlerPlaybookSave: 'home:butler-playbook-save',
  butlerPlaybookDelete: 'home:butler-playbook-delete',
  butlerPlaybookExport: 'home:butler-playbook-export',
  butlerPlaybookImport: 'home:butler-playbook-import',
  butlerPlaybookMatch: 'home:butler-playbook-match',
  butlerWorkflowState: 'home:butler-workflow-state',
  butlerWorkflowDryRun: 'home:butler-workflow-dry-run',
  butlerWorkflowRun: 'home:butler-workflow-run',
  butlerWorkflowResume: 'home:butler-workflow-resume',
  butlerWorkflowCancel: 'home:butler-workflow-cancel',
  butlerWorkflowScheduleSave: 'home:butler-workflow-schedule-save',
  butlerWorkflowUpdated: 'home:butler-workflow-updated',
  /** renderer → main: the doc-mode dock overlay's hot-edge transitions —
   *  `enter` from the strip summons the dock (or cancels a pending hide),
   *  `leave` from the revealed dock arms the grace timer */
  dockHotEdge: 'home:dock-hot-edge',
  /** main ↔ renderer: shell window chrome auto-hide state & top-bar hot-edge reports */
  windowChromeState: 'home:window-chrome-state',
  windowChromeStateChanged: 'home:window-chrome-state-changed',
  topBarHotEdge: 'home:top-bar-hot-edge',
  /** renderer → main: one routed doc-mode dock action (nav / settings /
   *  templates / close) — main activates the Home tab and delivers the
   *  intent (a close intent is delivered WITHOUT the tab raise) */
  dockAction: 'home:dock-action',
  /** main → renderer: the routed dock action Home performs (the view switch,
   *  the settings request, the templates opening) as the Home tab rises */
  dockNav: 'home:dock-nav',
  /** renderer → main: Home's mount-time pull of a dock-nav intent that landed
   *  before its `home:dock-nav` subscription armed (the cold-boot race) —
   *  answers the buffered intent once and clears it, null when none is
   *  pending */
  dockNavPending: 'home:dock-nav-pending',
  /** renderer ↔ main: read / persist the dock's own prefs (app-settings.json
   *  `dockPrefs` — magnify, icon size, strength, auto-hide, item order) */
  dockPrefsGet: 'home:dock-prefs-get',
  dockPrefsSet: 'home:dock-prefs-set',
  /** main → renderer: the dock's prefs changed in the store (any surface's
   *  write — the settings pane, a drag on either mount) */
  dockPrefsChanged: 'home:dock-prefs-changed',
  /** renderer ↔ main: read / persist the AI panel's global permission mode
   *  (app-settings.json `aiPermissions` — auto / smart / paranoid) */
  aiPermissionsGet: 'home:ai-permissions-get',
  aiPermissionsSet: 'home:ai-permissions-set',
  /** main → renderer: the permission mode changed in the store (any panel
   *  mount's write — every mount's gate and chip follow it) */
  aiPermissionsChanged: 'home:ai-permissions-changed',
  /** main → renderer: open Home's folder view on this directory (the
   *  shell:open_folder tool's surface half — Home rises with the folder) */
  openFolder: 'home:open-folder',
  /** renderer → main: does the app-session allow set hold this tool name? */
  aiSessionAllowHas: 'home:ai-session-allow-has',
  /** renderer → main: record one "this document came from an AI task" fact */
  aiLineageRecord: 'home:ai-lineage-record',
  /** renderer ↔ main: the lineage entry for a document path (null when none) */
  aiLineageGet: 'home:ai-lineage-get',
  /** renderer ↔ main: the KB center's sources report (knowledge base) */
  kbSources: 'kb:sources',
  /** renderer ↔ main: the recall test — a full-index search with excerpts */
  kbRecallTest: 'kb:recall',
  /** renderer ↔ main: rebuild one source's index (or the whole KB) */
  kbReindex: 'kb:reindex',
  /** renderer ↔ main: the add-files picker (star + index at once) */
  kbPickSourceFiles: 'kb:pick-source-files',
  /** renderer ↔ main: export one knowledge-base conversation as JSON */
  kbExportChat: 'kb:export-chat',
  /** renderer ↔ main: export all knowledge-base conversations as ZIP */
  kbExportAllChats: 'kb:export-all-chats',
  /** renderer → main: record an always-allow into the app-session set */
  aiSessionAllowAdd: 'home:ai-session-allow-add',
  /** renderer → main: Home reports which dock targets are open (the overlay
   *  dock's running dots and bounce-ready signal) */
  dockOpenReport: 'home:dock-open-report',
  /** main → renderer: the cached open-target report, pushed to the doc-mode
   *  overlay's dock renderer on every change */
  dockOpen: 'home:dock-open',
  /** renderer → main: the overlay dock's mount-time pull of the cached
   *  open-target report */
  dockOpenGet: 'home:dock-open-get',
  systemPresenceGet: 'home:system-presence-get',
  systemPresenceSetLoginItem: 'home:system-presence-set-login-item',
  systemPresenceSetCloseToTray: 'home:system-presence-set-close-to-tray',
  systemPresenceSetHotkey: 'home:system-presence-set-hotkey',
  kbGetScope: 'kb:get-scope',
  kbSetScope: 'kb:set-scope',
  kbGetScopeFolders: 'kb:get-scope-folders',
  kbAddScopeFolder: 'kb:add-scope-folder',
  kbRemoveScopeFolder: 'kb:remove-scope-folder',
  kbScopeChanged: 'kb:scope-changed',
  removeRecent: 'home:remove-recent',
  revealPath: 'home:reveal-path',
  renameFile: 'home:rename-file',
  duplicateFile: 'home:duplicate-file',
  deleteFiles: 'home:delete-files',
  openTrash: 'home:open-trash',
  folderRoots: 'home:folder-roots',
  addFolderRoot: 'home:folder-root-add',
  dropFolderRoots: 'home:folder-root-drop',
  removeFolderRoot: 'home:folder-root-remove',
  listFolder: 'home:folder-list',
  systemDrives: 'home:system-drives',
  systemListDir: 'home:system-list-dir',
  systemSearch: 'home:system-search',
  systemCancelSearch: 'home:system-cancel-search',
  systemPreviewFile: 'home:system-preview-file',
  createFolder: 'home:folder-create',
  renameFolder: 'home:folder-rename',
  movePaths: 'home:move-paths',
  deleteFolder: 'home:folder-delete',
  folderChanged: 'home:folder-changed',
  recentsChanged: 'home:recents-changed',
  indexUpdated: 'home:index-updated',
  getLanguage: 'home:get-language',
  setLanguage: 'home:set-language',
  getUpdateChannel: 'home:get-update-channel',
  setUpdateChannel: 'home:set-update-channel',
  accountStatus: 'home:account-status',
  accountLogin: 'home:account-login',
  accountLoginEvent: 'home:account-login-event',
  openSettings: 'home:open-settings',
  accountLoginOpenUrl: 'home:account-login-open-url',
  accountLogout: 'home:account-logout',
  getAppVersion: 'home:get-app-version',
  onboardingSeen: 'home:onboarding-seen',
  setOnboardingSeen: 'home:set-onboarding-seen',
  getTheme: 'home:get-theme',
  setTheme: 'home:set-theme',
  titleBarDark: 'home:title-bar-dark',
  getDocumentTheme: 'home:get-document-theme',
  setDocumentTheme: 'home:set-document-theme',
  getAutoSaveDefault: 'home:get-auto-save-default',
  setAutoSaveDefault: 'home:set-auto-save-default',
  getCsvImportLimit: 'home:get-csv-import-limit',
  setCsvImportLimit: 'home:set-csv-import-limit',
  getTabSleepEnabled: 'home:get-tab-sleep-enabled',
  setTabSleepEnabled: 'home:set-tab-sleep-enabled',
  getExcludedFolders: 'home:get-excluded-folders',
  setExcludedFolders: 'home:set-excluded-folders',
  pickExcludedFolder: 'home:pick-excluded-folder',
  getMcpStatus: 'home:get-mcp-status',
  setMcpSettings: 'home:set-mcp-settings',
  getMcpLogs: 'home:get-mcp-logs',
  clearMcpLogs: 'home:clear-mcp-logs',
  openMcpLogFile: 'home:open-mcp-log-file',
  getMcpAuditSnapshot: 'home:get-mcp-audit-snapshot',
  clearMcpAudit: 'home:clear-mcp-audit',
  setMcpApprovalMode: 'home:set-mcp-approval-mode',
  resolveMcpApproval: 'home:resolve-mcp-approval',
  denyAllMcpApprovals: 'home:deny-all-mcp-approvals',
  mcpAuditChanged: 'home:mcp-audit-changed',
  getAnalyticsEnabled: 'home:get-analytics-enabled',
  setAnalyticsEnabled: 'home:set-analytics-enabled',
  getAuthorName: 'home:get-author-name',
  setAuthorName: 'home:set-author-name',
  getAiPanelPrefs: 'home:get-ai-panel-prefs',
  setAiPanelPrefs: 'home:set-ai-panel-prefs',
  getDefaultSaveDir: 'home:get-default-save-dir',
  getDefaultAppStatus: 'home:get-default-app-status',
  setDefaultApp: 'home:set-default-app',
  pickDefaultSaveDir: 'home:pick-default-save-dir',
  openGenTeam: 'home:open-genteam',
  openCreditUsage: 'home:open-credit-usage',
  openGitHubRepo: 'home:open-github-repo',
  githubStars: 'home:github-stars',
  starPromptShouldShow: 'home:star-prompt-should-show',
  starPromptAction: 'home:star-prompt-action',
  cloudProjects: 'home:cloud-projects',
  cloudProjectsCached: 'home:cloud-projects-cached',
  openCloudProject: 'home:open-cloud-project',
  mediaGetInfo: 'media:get-info',
  mediaPlayerState: 'media:player-state',
  mediaSwitchTrack: 'media:switch-track',
  mediaAddFolder: 'media:add-folder',
  mediaAddFiles: 'media:add-files',
  mediaPinFolder: 'media:pin-folder',
  mediaRemoveFolder: 'media:remove-folder',
  mediaRemovePinnedFile: 'media:remove-pinned-file',
  mediaImportDropped: 'media:import-dropped',
  mediaSavePrefs: 'media:save-prefs',
  mediaOpenSystem: 'media:open-system',
  mediaReadSnapshotRequest: 'media:read-snapshot-request',
  mediaReadSnapshotReply: 'media:read-snapshot-reply',
  firstPaintReady: 'home:first-paint-ready',
} as const
