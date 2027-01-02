import { Fragment, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  AGENT_DOCUMENT_KINDS,
  AgentLoop,
  ATTACHMENT_IMAGE_EXTS,
  BROWSER_CLICK_TOOL,
  BROWSER_CLEAR_ANNOTATIONS_TOOL,
  BROWSER_DOWNLOAD_TOOL,
  BROWSER_FILL_FIELD_TOOL,
  BROWSER_GO_BACK_TOOL,
  BROWSER_GO_FORWARD_TOOL,
  BROWSER_LIST_ANNOTATIONS_TOOL,
  BROWSER_PRESS_KEY_TOOL,
  BROWSER_READ_ANNOTATION_SHOT_TOOL,
  BROWSER_READ_PAGE_TOOL,
  BROWSER_RELOAD_TOOL,
  BROWSER_SCREENSHOT_TOOL,
  BROWSER_SCROLL_TOOL,
  BROWSER_WAIT_FOR_TOOL,
  composeSkills,
  createAttachmentsSkill,
  createBrowserSkill,
  createCliSkill,
  createDocumentAgentSkill,
  createDocumentSkill,
  createFileOpsSkill,
  createIpcTransport,
  createKnowledgeBaseSkill,
  createProxiedAppsSkill,
  createShellSkill,
  DOCUMENT_AGENT_TOOL,
  EDIT_FILE_TOOL,
  CREATE_DOCUMENT_TOOL,
  RUN_GENOFFICE_TOOL,
  SHELL_ADD_TODO_TOOL,
  SHELL_NAVIGATE_TOOL,
  SHELL_OPEN_BROWSER_TOOL,
  SHELL_OPEN_FOLDER_TOOL,
  SHELL_OPEN_PATH_TOOL,
  SHELL_STAR_FILE_TOOL,
  SHELL_SWITCH_TAB_TOOL,
  SHELL_UNSTAR_FILE_TOOL,
  skillContextVars,
  withAttachedSkills,
  type AgentImage,
  type AgentTaskStatus,
  type AgentRunHandle,
  type AgentToolCall,
  type AgentTokenUsage,
  type ToolExecution,
  type AttachmentInfo,
  type BrowserActionResult,
  type BrowserAnnotationShot,
  type BrowserClearAnnotationsResult,
  type BrowserDownloadResult,
  type BrowserPageAnnotation,
  type BrowserPageRead,
  type BrowserScreenshot,
  type BrowserTabSnapshot,
  type CliContext,
  type CreateDocumentFormat,
  type KbFileInfo,
  type KbSearchHit,
  type ProxiedAppManifest,
  type SurfaceTab,
} from '@genoffice/agent-core'
import {
  aiSessionConfirmLabels,
  AiComposer,
  AiConfirmCard,
  AiModelPicker,
  type AiModelPickerBridge,
  AiPanelSideButton,
  AiPermissionModePicker,
  type AiPermissionModePickerBridge,
  AiSkillChips,
  AiSkillsMenu,
  AiTypingIndicator,
  AiUsageChip,
  addTokenUsage,
  aiReplyStyleSuffix,
  applyAiPanelPrefs,
  createFileNav,
  registerAiPanelPrefsWriter,
  useDismissablePopover,
  DEFAULT_AI_PERMISSION_MODE,
  Markdown,
  normalizeAiPermissionMode,
  useAiPanelPrefs,
  useAiSlash,
  useToolConfirm,
  type AiPermissionMode,
  type AiTokenUsageView,
  type MarkdownNav,
  type ToolConfirmCard,
} from '@genoffice/ui'
import type { AiSettings } from '@genoffice/ai-provider'
import type { Lang } from '@genoffice/i18n'
import { activeProvider } from '@genoffice/ai-provider/browser'
import type {
  ChatMessage,
  ChatMeta,
  GlobalChatMeta,
  ProjectApi,
  RunSummary,
} from '@genoffice/project-store'
import { useI18n } from './locale'
import { MascotSvg, BubbleDragContext } from './AiDock'
import type { AiPetActivity, AiPetRunSnapshot } from './ai-pet-state'
import { DEFAULT_AI_PET_ID, type AiPetId } from '../../shared/ai-pet-prefs'
import { petMetaFor } from './ai-pet-catalog'
import { FileBadge } from './file-badge'
import type { StringKey } from './strings'
import { useConfirm } from './ConfirmDialog'
import { aiSetupNeeded } from './ai-setup-state'
import type {
  AttachmentAddResult,
  AiLineageEntry,
  AskRunSnapshot,
  BrowserAskAboutPayload,
  KbScopedSearchResult,
  HomeApi,
} from '../../shared/home-api'
import { AskAttachments } from './AskAttachments'
import { planPendingAskQuery, type PendingAskQuery } from './ask-intent'
import {
  deriveActiveTabBinding,
  deriveFocusedSurfaceTab,
  docExtraChatId,
  filterCurrentDocThreads,
  planThreadClaim,
  sameDocPath,
  sessionKeyOf,
  shouldAcceptMirrorEvent,
  unsavedTabChatId,
  type ActiveTabBinding,
  type FocusedSurfaceTab,
  type SessionTarget,
} from './ask-session-binding'
import { SESSIONS_CENTER_STRINGS } from './sessions-center-strings'
import { AI_DOCK_WIDTH_PRESETS } from '../../shared/desktop-geometry'
import { suggestForDocument, type DocSuggestion } from './doc-suggestions'
import {
  browserAskEvidenceSuffix,
  browserAskLabelOf,
  browserAskScaffoldParams,
  browserAskUrlOf,
  normalizeBrowserAskAbout,
} from './ask-browser'
import { artifactFromCall, retryInstruction, settleArtifact, type Artifact } from './ask-artifacts'
import { finishAskToolActivity, startAskToolActivity, type AskToolActivity } from './ask-activity'
import {
  appendReasoningStep,
  appendTextStep,
  deriveCombinedText,
  formatThinkingDuration,
  hydrateTimelineSteps,
  recordToolFinishedStep,
  recordToolStartStep,
  resolveTimelineSteps,
  sealStreamingSteps,
  thinkingPreviewLine,
  type AskTimelineStep,
} from './ask-timeline'
import {
  appendToolNote,
  toolNoteDetail,
  toolNoteKind,
  type ToolNote,
  type ToolNoteKind,
} from './ask-tool-notes'
import { RunRecorder, runsBridgeOf } from './ask-runs'
import { RafFlushQueue } from './ask-stream'
import { useStickToBottom } from './use-stick-to-bottom'
import {
  checkpointsToRollback,
  collectDocCheckpoints,
  type DocCheckpoint,
} from './doc-checkpoints'
export type { DocCheckpoint } from './doc-checkpoints'
import { DEFAULT_PI_AGENT_PREFS, normalizePiAgentPrefs, type PiAgentPrefs } from '../../shared/pi-agent-prefs'
import type {
  PiAgentCommandInfo,
  PiAgentConfirmRequest,
  PiAgentNoticePayload,
  PiAgentStatusPayload,
} from '../../shared/pi-agent-api'
import { getPiEcosystemStrings } from './pi-ecosystem-strings'
import { AiCheckpointBar } from './AiCheckpointBar'

const PI_CONFIRM_ARGS_MAX = 400

function formatPiConfirmCard(req: PiAgentConfirmRequest): ToolConfirmCard {
  let args = '{}'
  try {
    const raw = JSON.stringify(req.call.input ?? {}) ?? '{}'
    args = raw.length > PI_CONFIRM_ARGS_MAX ? `${raw.slice(0, PI_CONFIRM_ARGS_MAX)}…` : raw
  } catch {
    args = '{}'
  }
  const summaryParts: string[] = []
  if (req.sourceLabel) summaryParts.push(`[${req.sourceLabel}]`)
  if (req.argsSummary) summaryParts.push(req.argsSummary)
  return {
    toolName: req.call.name,
    args,
    ...(summaryParts.length > 0 ? { argsSummary: summaryParts.join(' ') } : {}),
    outcome: 'awaiting',
    timedOut: false,
    sessionAllowable: req.sessionAllowable,
  }
}

/**
 * The workbench's knowledge-base ask panel: chat with the reader's corpus
 * without opening a document. It lives in the AI drawer that overlays the
 * content area's right edge (see AiDock.tsx), always mounted — the desktop,
 * the list views and a document's view are all its neighbors, none of them
 * its replacement. First app-side consumer of the shell's kb:* gateway — the
 * loop, streaming and rendering reuse what every editor's AI panel uses
 * (AgentLoop + createIpcTransport + Markdown with a filenav nav), so answers
 * cite the folder and file they came from and clicking a citation opens that
 * file in the app that owns it.
 *
 * The conversation persists through project-store under a chat id the host
 * passes — the one place in the app where a conversation belongs to no file:
 * with no `filePath` the store takes the caller's id verbatim, so a stable id
 * finds its own transcript again on the next launch. The panel is mounted
 * twice (P0-1): Home's copy keeps the original 'kb-ask' thread, and the
 * document-mode overlay's standalone mount (panel-entry.tsx) passes its own
 * id — before that, both AgentLoops cross-read one transcript and their
 * streams interleaved. An empty corpus gets an onboarding hero instead of a
 * bare hint: the only useful move there is going to Recents and starring
 * files, so the panel says so and offers the jump as a button.
 *
 * That constant is also the limit of what exists so far: one transcript, no
 * list, no name, and nothing to start a second conversation. A reader with two
 * questions on two days gets one long thread — a list, per-conversation ids
 * and a name are the next layer, not this one.
 *
 * Round scope: a pending query may carry `scopePaths` (the desktop's
 * multi-select → Ask AI) — an explicit file selection as this conversation's
 * corpus. While the selection is attached (a chip above the composer), every
 * ask searches, reads and cites within it only: the skill carries the scope on
 * its tool calls, the system prompt replaces the whole-index language with
 * the selection, and the main process enforces the intersection (reporting
 * the selected paths the index does not cover, which the chip surfaces as a
 * "not indexed" hint — v1 does not index them on the spot). Clearing the chip
 * drops back to the default kbScope; a new thread leaves the
 * selection behind.
 */

/**
 * The home copy's transcript id — the default every mount falls back to.
 * Stable across launches by design. The overlay's standalone mount passes the
 * SAME id in mirror mode: Home's loop is the single executor and writer, and
 * every mount reads this one transcript (pub/sub, home:ask-run-event).
 */
export const CHAT_ID = 'kb-ask'

/**
 * The browser skill's IPC bridge with a stale-preload guard: a bridge that
 * predates the browser tools answers a clear error the skill surfaces as a
 * tool failure, not a TypeError the model sees as a crashed call.
 */
function browserBridgeCall(tool: string, input: Record<string, unknown>): Promise<unknown> {
  const call = window.aiOffice?.browserSkillExecute
  if (typeof call !== 'function') {
    return Promise.reject(
      new Error('the browser tools are unavailable in this build (stale preload)'),
    )
  }
  return call(tool, input)
}

/**
 * One annotation's pin-time shot, by id — null when it cannot be read (the
 * bridge is stale, the record predates shots, the file is gone). The read is
 * the browser skill's own restricted channel, so only the shots directory is
 * ever reachable; the panel uses it for the parked card's thumbnail and for
 * the question's image attachment.
 */
async function readBrowserNoteShot(id: string): Promise<BrowserAnnotationShot | null> {
  try {
    const shot = (await browserBridgeCall(BROWSER_READ_ANNOTATION_SHOT_TOOL, {
      id,
    })) as BrowserAnnotationShot | null
    return shot ?? null
  } catch {
    return null
  }
}

/** the corpus scopes app-settings `kbScope` may hold (mirrors home-api's KbScope) */
type KbScopeValue = 'indexed' | 'starred' | 'folders'

const TOOL_NOTE_LABEL = {
  search: 'askToolSearch',
  read: 'askToolRead',
  create: 'askToolCreate',
  cli: 'askToolCli',
  browser: 'askToolBrowser',
  shell: 'askToolShell',
  edit: 'askToolEdit',
  delete: 'askToolDelete',
  docagent: 'askToolDocAgent',
} as const

/** the sub-agent status line's label key per active document tab kind */
const DOC_AGENT_KIND_LABEL: Record<string, StringKey> = {
  docs: 'askDocAgentLabel',
  sheets: 'askDocAgentLabelSheets',
  slides: 'askDocAgentLabelSlides',
  pdf: 'askDocAgentLabelPdf',
  markdown: 'askDocAgentLabelMarkdown',
  html: 'askDocAgentLabelHtml',
}

function docAgentLabelKey(kind?: string): StringKey {
  return (kind ? DOC_AGENT_KIND_LABEL[kind] : undefined) ?? 'askDocAgentLabel'
}

/** the sub-agent status line's verb per status kind (the panel localizes the kind) */
const DOC_AGENT_STATUS_LABEL = {
  thinking: 'askDocAgentThinking',
  reading: 'askDocAgentReading',
  inserting: 'askDocAgentInserting',
  replacing: 'askDocAgentReplacing',
  applying: 'askDocAgentApplying',
  writing: 'askDocAgentWriting',
  image: 'askDocAgentImage',
  analyzing: 'askDocAgentAnalyzing',
  other: 'askDocAgentOther',
} as const

/** a suggestion key's chip-label string key */
const SUGGESTION_LABEL_KEYS: Record<string, StringKey> = {
  draft: 'askSugDraft',
  outline: 'askSugOutline',
  'continue-writing': 'askSugContinue',
  expand: 'askSugExpand',
  'fill-data': 'askSugFillData',
  summarize: 'askSugSummarize',
  polish: 'askSugPolish',
  publish: 'askSugPublish',
  translate: 'askSugTranslate',
  'make-presentation': 'askSugPresentation',
  'media-describe': 'askSugMediaDescribe',
  'media-analyze': 'askSugMediaAnalyze',
  'media-to-doc': 'askSugMediaToDoc',
}

/** a suggestion's chip label key ('summarize' → askSugSummarize) */
function suggestionLabelKey(suggestion: DocSuggestion): StringKey {
  return SUGGESTION_LABEL_KEYS[suggestion.key] ?? 'askSugSummarize'
}

/** a suggestion's parked-prompt string key, with the draft's topic variant; null for an unknown key */
function suggestionPromptKey(suggestion: DocSuggestion): StringKey | null {
  switch (suggestion.key) {
    case 'draft':
      return suggestion.params?.topic !== undefined ? 'askSugDraftPrompt' : 'askSugDraftPromptBare'
    case 'outline':
      return 'askSugOutlinePrompt'
    case 'continue-writing':
      return 'askSugContinuePrompt'
    case 'expand':
      return 'askSugExpandPrompt'
    case 'fill-data':
      return 'askSugFillDataPrompt'
    case 'summarize':
      return 'askSugSummarizePrompt'
    case 'polish':
      return 'askSugPolishPrompt'
    case 'publish':
      return 'askSugPublishPrompt'
    case 'translate':
      return 'askSugTranslatePrompt'
    case 'make-presentation':
      return 'askSugPresentationPrompt'
    case 'media-describe':
      return 'askSugMediaDescribePrompt'
    case 'media-analyze':
      return 'askSugMediaAnalyzePrompt'
    case 'media-to-doc':
      return 'askSugMediaToDocPrompt'
    default:
      return null
  }
}

/** Collapsible thinking block for one step: open while the step streams,
 * collapsed automatically once sealed; a manual toggle wins over the live default */
function KbThinkingBlock({
  text,
  live,
  label,
  startedAt,
  endedAt,
}: {
  text: string
  live: boolean
  label: string
  startedAt?: number
  endedAt?: number
}) {
  const [open, setOpen] = useState(live)
  const [scrolledTop, setScrolledTop] = useState(false)
  const userToggledRef = useRef(false)
  const stickyBottomRef = useRef(true)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!userToggledRef.current) setOpen(live)
  }, [live])
  const handleBodyScroll = (): void => {
    const el = bodyRef.current
    if (!el) return
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    stickyBottomRef.current = distance <= 16
    setScrolledTop(live && el.scrollTop > 2)
  }
  useEffect(() => {
    if (!live) {
      stickyBottomRef.current = true
      setScrolledTop(false)
      return
    }
    const el = bodyRef.current
    if (!open || !el) return
    if (stickyBottomRef.current) {
      el.scrollTop = el.scrollHeight
    }
    setScrolledTop(el.scrollTop > 2)
  }, [text, live, open])
  const preview = !open ? thinkingPreviewLine(text) : ''
  const duration = !live ? formatThinkingDuration(startedAt, endedAt) : null
  return (
    <details
      className={`kb-ask-thinking${live ? ' kb-ask-thinking-live' : ''}`}
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary
        onClick={() => {
          userToggledRef.current = true
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            userToggledRef.current = true
          }
        }}
      >
        <span className="kb-ask-thinking-label">{label}</span>
        {preview && <span className="kb-ask-thinking-preview">{preview}</span>}
        {duration && <span className="kb-ask-thinking-duration">{duration}</span>}
      </summary>
      <div
        className="kb-ask-thinking-text"
        ref={bodyRef}
        data-scrolled-top={live && scrolledTop ? 'true' : undefined}
        onScroll={handleBodyScroll}
      >
        {text}
      </div>
    </details>
  )
}

function KbToolKindIcon({ kind }: { kind: ToolNoteKind }): React.JSX.Element {
  if (kind === 'search') return <IconSearch />
  if (kind === 'create' || kind === 'cli') return <IconFilePlus />
  if (kind === 'edit') return <IconEdit />
  if (kind === 'delete') return <IconTrash />
  return <IconFileText />
}

const TOOL_ACTIVITY_STATUS_LABEL: Record<AskToolActivity['status'], StringKey> = {
  running: 'askToolStatusRunning',
  done: 'askToolStatusDone',
  error: 'askToolStatusError',
  denied: 'askToolStatusDenied',
  cancelled: 'askToolStatusCancelled',
}

function KbToolActivityCard({
  activity,
  label,
  detail,
}: {
  activity: AskToolActivity
  label: string
  detail?: string
}): React.JSX.Element {
  const { t } = useI18n()
  return (
    <details className={`kb-ask-activity kb-ask-activity-${activity.status}`}>
      <summary>
        <KbToolKindIcon kind={toolNoteKind(activity.call)} />
        <span className="kb-ask-activity-label">{label}</span>
        {detail && <span className="kb-ask-activity-detail">{detail}</span>}
        <span className="kb-ask-activity-status">
          {t(TOOL_ACTIVITY_STATUS_LABEL[activity.status])}
        </span>
      </summary>
      <div className="kb-ask-activity-body">
        <code className="kb-ask-activity-name">{activity.name}</code>
        <section>
          <h4>{t('askToolInput')}</h4>
          <pre className="g-scroll">{activity.inputPreview}</pre>
        </section>
        {activity.outputPreview !== undefined && (
          <section>
            <h4>{t('askToolOutput')}</h4>
            <pre className="g-scroll">{activity.outputPreview}</pre>
          </section>
        )}
      </div>
    </details>
  )
}

interface AskMessage {
  role: 'user' | 'assistant'
  text: string
  toolNotes: ToolNote[]
  /** chronological execution steps (thinking / tool / text); live & mirror state */
  steps?: AskTimelineStep[]
  /** individual tool calls and their outcomes (live/mirror state; not persisted) */
  activities?: AskToolActivity[]
  /** the files this answer set out to build, with their progress (task card) */
  artifacts: Artifact[]
  streaming?: boolean
  isError?: boolean
  /** error detail captured when a run fails after partial text output */
  error?: string
  /** reasoning captured during this answer's run (thinking block; UI-only, never persisted) */
  reasoning?: string
  /** tokens the provider billed for this answer, summed across its turns (absent when unreported) */
  usage?: AiTokenUsageView
  /** skills the user attached to this question from the composer menu */
  skills?: string[]
  /** files the user attached to this question */
  attachments?: AttachmentInfo[]
  /** the "save as" buttons' outcome for this answer */
  saved?: { path: string; name: string } | { error: string } | 'saving'
  /** the document sub-agent's live status while a document_agent call runs (UI-only) */
  subAgent?: AgentTaskStatus & { docKind?: string }
  /** Git-style rollback checkpoints captured for delegated document mutations in this turn */
  docCheckpoints?: DocCheckpoint[]
}

/** one run of this session, as the background-task list shows it */
interface LiveTask {
  readonly id: string
  readonly instruction: string
  readonly startedAt: string
}

/**
 * This panel's threads, and nothing else. Unsaved editor documents write
 * their AI history into the same default project under `unsaved-` ids, and a
 * list that showed those would offer deleting a document's transcript from a
 * panel that has nothing to do with it. `chatId` is the family root this mount
 * owns: the id itself plus the `id-…` threads its own "new conversation"
 * starts — and the roots must stay prefix-disjoint, because a root inside
 * another root's family (say 'kb-ask-overlay' inside 'kb-ask-…') would list
 * the other surface's threads right back.
 */
export function panelThreads(metas: readonly ChatMeta[], chatId: string = CHAT_ID): ChatMeta[] {
  return metas.filter((meta) => meta.chatId === chatId || meta.chatId.startsWith(`${chatId}-`))
}

/** The first question in a stored conversation, which is how it is labelled. */
export function firstQuestionOf(stored: readonly ChatMessage[]): string | undefined {
  return stored.find((message) => message.role === 'user')?.text
}

// ── the conversation library (the panel's ☰ surface) ──────────────────

/** the fresh family thread's suggestion chips: the same shape the doc-bound
 * cards play (label + parked prompt), the corpus's own first moves */
const FAMILY_SUGGESTIONS: ReadonlyArray<{
  readonly key: string
  readonly labelKey: StringKey
  readonly promptKey: StringKey
}> = [
  { key: 'summarize', labelKey: 'askChipSummarize', promptKey: 'askChipSummarizePrompt' },
  { key: 'draft', labelKey: 'askChipDraft', promptKey: 'askChipDraftPrompt' },
  { key: 'browse', labelKey: 'askChipBrowse', promptKey: 'askChipBrowsePrompt' },
]

/**
 * The merged header's title (pure): the doc's file name when the panel is
 * doc-bound, the current thread's honest label otherwise (the library row's
 * — the rename's title, the doc name, the first question), and New chat for a
 * thread too fresh to have either. Whatever it is, one ellipsized line.
 */
export function askHeaderTitle(
  docPath: string | null | undefined,
  threadLabel: string | null | undefined,
  freshLabel: string,
): string {
  if (docPath) return docPath.split(/[\\/]/).pop() ?? docPath
  if (threadLabel && threadLabel.trim() !== '') return threadLabel
  return freshLabel
}

/** the file or folder name of a path, the way a row labels a doc thread */
const docNameOf = (path: string): string => path.split(/[\\/]/).pop() ?? path

/** one library row: everything the row renders, derived once (pure) */
export interface LibraryThread {
  readonly chatId: string
  readonly projectId?: string
  /**
   * The honest label: the rename's title override first, then — for a
   * doc-bound thread — the document's own name, then the first question,
   * then the id (unique, copyable, the last resort).
   */
  readonly label: string
  readonly updatedAt: string
  readonly approxCount: number
  readonly messageCount?: number
  readonly pinned: boolean
  readonly hasCustomTitle?: boolean
  /** the document this thread follows (the Follow active document section's rows) */
  readonly docPath?: string
  readonly docExists?: boolean
}

/**
 * The library's one list, sectioned and ordered (pure): 📌 the pinned
 * threads first — a pin outranks everything; 📄 the doc-bound threads next,
 * named by their files; 🕘 everything else after, newest first (today's
 * ordering, the ordering every section keeps within itself).
 *
 * Which threads belong at all is the family rule the chips already used
 * (this mount's root and its `-` children — the other mount's family and
 * the unsaved editors' threads are other surfaces' business) plus every
 * doc-bound thread the store maps a file to: those are the panel's own
 * project's document conversations, deletable and renamable from the
 * document's panel — and from here, now that the library names them as
 * what they are.
 */
export function libraryThreads(
  metas: readonly ChatMeta[],
  familyRoot: string,
  extraFamilyRoots: readonly string[] = [],
): { pinned: LibraryThread[]; docs: LibraryThread[]; other: LibraryThread[] } {
  const roots = [familyRoot, ...extraFamilyRoots].filter(Boolean)
  const rows: LibraryThread[] = metas
    .filter(
      (meta) =>
        meta.docPath !== undefined ||
        roots.some((root) => meta.chatId === root || meta.chatId.startsWith(`${root}-`)),
    )
    .map((meta) => ({
      chatId: meta.chatId,
      ...(meta.projectId === undefined ? {} : { projectId: meta.projectId }),
      label:
        meta.title ??
        (meta.docPath !== undefined
          ? docNameOf(meta.docPath)
          : meta.firstQuestion?.replace(/\s+/g, ' ').trim().slice(0, 60) || meta.chatId),
      updatedAt: meta.updatedAt,
      approxCount: meta.approxCount,
      ...(meta.messageCount === undefined ? {} : { messageCount: meta.messageCount }),
      pinned: meta.pinned === true,
      ...(meta.title !== undefined && meta.title.trim() !== '' ? { hasCustomTitle: true } : {}),
      ...(meta.docPath === undefined ? {} : { docPath: meta.docPath }),
      ...(meta.docExists === undefined ? {} : { docExists: meta.docExists }),
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return {
    pinned: rows.filter((row) => row.pinned),
    docs: rows.filter((row) => !row.pinned && row.docPath !== undefined),
    other: rows.filter((row) => !row.pinned && row.docPath === undefined),
  }
}

function globalMetasToLibrarySections(
  metas: readonly GlobalChatMeta[],
  familyRoot: string,
): { pinned: LibraryThread[]; docs: LibraryThread[]; other: LibraryThread[] } {
  const rows: LibraryThread[] = metas
    .filter(
      (meta) =>
        meta.docPath !== undefined ||
        meta.chatId === familyRoot ||
        meta.chatId.startsWith(`${familyRoot}-`) ||
        meta.chatId.startsWith('tab-'),
    )
    .map((meta) => ({
      chatId: meta.chatId,
      projectId: meta.projectId,
      label:
        meta.title ??
        (meta.docPath !== undefined
          ? docNameOf(meta.docPath)
          : meta.firstQuestion?.replace(/\s+/g, ' ').trim().slice(0, 60) || meta.chatId),
      updatedAt: meta.updatedAt,
      approxCount: meta.approxCount,
      messageCount: meta.messageCount,
      pinned: meta.pinned === true,
      ...(meta.title !== undefined && meta.title.trim() !== '' ? { hasCustomTitle: true } : {}),
      ...(meta.docPath === undefined ? {} : { docPath: meta.docPath }),
      ...(meta.docExists === undefined ? {} : { docExists: meta.docExists }),
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return {
    pinned: rows.filter((row) => row.pinned),
    docs: rows.filter((row) => !row.pinned && row.docPath !== undefined),
    other: rows.filter((row) => !row.pinned && row.docPath === undefined),
  }
}

/**
 * A thread's relative time, the mockup's ladder (pure): Just now → N min ago →
 * N hr ago → Yesterday → Last week → a short month-day date through the caller's
 * locale. `format` is the panel's translator (the tests' stub); an
 * unparseable or missing timestamp answers ''.
 */
export function threadTimeAgo(
  iso: string,
  now: Date,
  format: (key: StringKey, params?: Record<string, string>) => string,
  dateLocale: string,
): string {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return ''
  const ms = now.getTime() - at
  if (ms < 0) return format('timeAgoNow')
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return format('timeAgoNow')
  if (minutes < 60) return format('timeAgoMinutes', { n: String(minutes) })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return format('timeAgoHours', { n: String(hours) })
  const days = Math.floor(hours / 24)
  if (days === 1) return format('timeAgoYesterday')
  if (days <= 7) return format('timeAgoLastWeek')
  try {
    return new Intl.DateTimeFormat(dateLocale, { month: 'short', day: 'numeric' }).format(
      new Date(at),
    )
  } catch {
    return format('timeAgoLastWeek')
  }
}

/**
 * The thread identity a panel claims: a document's file path (the
 * document-bound case — `resolveChat({filePath})`, the same per-document
 * thread the editors' own panels use, so the docked/overlay panel and the
 * doc's suppressed panel are ONE conversation) or a family root chatId
 * (Home's `kb-ask`, the overlay's `kb-overlay-ask`).
 */
export interface PanelThreadIdentity {
  /** the document's absolute path, or null/undefined for the family root */
  docPath?: string | null
  /** the family-root chatId, used when docPath is absent */
  chatId: string
}

/**
 * Claims the panel's transcript: resolves its ids (by document path, or the
 * file-less family root), reads back what is already stored, then writes
 * whatever turns were asked before the ids landed — the stored thread is
 * older than anything asked meanwhile, so it is shown and written first.
 * `queued` is drained; a turn queued after the drain is the caller's to
 * flush once the ids are in hand.
 *
 * Split out of the effect so the ordering is testable without a DOM.
 */
export async function claimThread(
  api: ProjectApi,
  identity: PanelThreadIdentity,
  queued: Array<{ role: 'user' | 'assistant'; text: string }>,
  show: (messages: AskMessage[]) => void,
  stillCurrent: () => boolean,
): Promise<{ projectId: string; chatId: string }> {
  const ids = identity.docPath
    ? await api.resolveChat({ filePath: identity.docPath })
    : await api.resolveChat({ filePath: null, tempChatId: identity.chatId })
  // the retained window: what comes back feeds both the DOM rows and the
  // loop's restored history (which trims its own context to 40 turns), so a
  // 60-turn read loses the model nothing while capping the remount's parse
  // work — the load-side half of the transcript bound (issue #27 item 3)
  const stored = await api.loadChat({ ...ids, limit: MAX_ASK_ENTRIES })
  if (!stillCurrent()) return ids
  if (stored.length > 0) show(restoreAskMessages(stored))
  for (const entry of queued.splice(0)) {
    await api.appendChat({ ...ids, ...entry })
  }
  return ids
}

/**
 * The stored turns as the panel renders them. Only role and text come back:
 * a turn read from disk has this session's badges, token chip and "save as"
 * outcome long gone, and rendering them as absent is truer than guessing.
 */
export function restoreAskMessages(stored: ChatMessage[]): AskMessage[] {
  return stored
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => ({ role: message.role, text: message.text, toolNotes: [], artifacts: [] }))
}

/**
 * Narrow the `kb:search` answer into the shape the skill's search dep needs.
 * The answer is one of two shapes: a bare hit array (no round scope in the
 * request — or a preload/main that predates onlyPaths) or the scoped
 * `{ hits, notIndexed }` object. An unreadable payload answers empty rather
 * than throwing: a stale bridge must not take an answer down with it.
 */
export function kbSearchResultOf(raw: unknown): { hits: KbSearchHit[]; notIndexed: string[] } {
  if (Array.isArray(raw)) return { hits: raw as KbSearchHit[], notIndexed: [] }
  if (raw && typeof raw === 'object') {
    const result = raw as { hits?: unknown; notIndexed?: unknown }
    const hits = Array.isArray(result.hits) ? (result.hits as KbSearchHit[]) : []
    const notIndexed = Array.isArray(result.notIndexed)
      ? result.notIndexed.filter((p): p is string => typeof p === 'string')
      : []
    return { hits, notIndexed }
  }
  return { hits: [], notIndexed: [] }
}

/**
 * The knowledge-base skill's search dep over the kbSearch bridge: a round
 * scope rides the request as `onlyPaths`, and a scoped answer's `notIndexed`
 * feeds the chip's hint through `onNotIndexed` — but only while the same
 * scope is still attached, so a response that outlives its selection (cleared
 * or replaced mid-run) cannot fake a count onto the next chip. An unscoped
 * call never reports one.
 */
export function createKbSearchDep(
  kbSearch: (query: {
    q: string
    limit?: number
    onlyPaths?: readonly string[]
  }) => Promise<KbSearchHit[] | KbScopedSearchResult>,
  onNotIndexed: (paths: readonly string[]) => void,
  scopeOf: () => readonly string[],
): (
  query: string,
  limit: number,
  opts?: { scopePaths?: readonly string[] },
) => Promise<KbSearchHit[]> {
  return async (query, limit, opts) => {
    const scopePaths = opts?.scopePaths ?? []
    const raw = await kbSearch(
      scopePaths.length > 0 ? { q: query, limit, onlyPaths: scopePaths } : { q: query, limit },
    )
    const result = kbSearchResultOf(raw)
    const current = scopeOf()
    if (
      scopePaths.length > 0 &&
      current.length === scopePaths.length &&
      current.every((p) => scopePaths.includes(p))
    ) {
      onNotIndexed(result.notIndexed)
    }
    return result.hits
  }
}

/**
 * The headbar's corpus count: a round scope replaces the index count while it
 * is attached — the number the reader should trust is the selection's.
 */
export function shownCorpusCount(
  scopePaths: readonly string[],
  corpusCount: number | null,
): number | null {
  return scopePaths.length > 0 ? scopePaths.length : corpusCount
}

/**
 * Entries the panel keeps in its live transcript. The model's context is the
 * loop's own budget (trimHistory caps it at 40 turns) and the JSONL on disk
 * is the store's business; this bounds only the array the DOM renders, which
 * an all-day Ask session would otherwise grow without limit (issue #27 item
 * 3). The docs editor panel caps its own transcript at the same 60
 * (MAX_CHAT_ENTRIES in chat-retention.ts); the other editor panels are still
 * unbounded — extending the bound to them is future work, not a convention
 * this follows.
 */
export const MAX_ASK_ENTRIES = 60

/**
 * Drop the oldest messages past {@link MAX_ASK_ENTRIES}. Returns the input
 * array itself when nothing needed trimming, so a patch on a bounded
 * transcript keeps its reference and the memoized rows keep their props.
 */
export function boundAskTranscript(entries: AskMessage[]): AskMessage[] {
  return entries.length > MAX_ASK_ENTRIES
    ? entries.slice(entries.length - MAX_ASK_ENTRIES)
    : entries
}

/**
 * patchLast's pure half, exported for tests: the patch lands on the last
 * message only when it is an assistant turn — an empty thread or a user tail
 * returns the input array unchanged (same reference, so memoized rows keep
 * their identity).
 */
export function applyAskPatch(
  prev: AskMessage[],
  patch: Partial<AskMessage> | ((last: AskMessage) => Partial<AskMessage>),
): AskMessage[] {
  if (prev.length === 0 || prev[prev.length - 1]!.role !== 'assistant') return prev
  const last = prev[prev.length - 1]!
  const delta = typeof patch === 'function' ? patch(last) : patch
  return [...prev.slice(0, -1), { ...last, ...delta }]
}

/**
 * One thread row, memoized: a streaming token only replaces the last
 * assistant message object, so every history row keeps both its object
 * identity and its props and never re-renders while an answer streams — the
 * bar the streaming animation is judged against. The row calls useI18n
 * itself: t from the parent is not referentially stable, so receiving it as
 * a prop would defeat the memo on every parent render.
 */
const AskMessageRow = memo(function AskMessageRow({
  m,
  index,
  isLast,
  lang,
  showStreaming,
  showToolCalls,
  showThinking,
  busy,
  fileNav,
  confirmCard,
  onAllow,
  onAllowSession,
  onDeny,
  onOpenPath,
  onRetry,
  onSaveAnswer,
  onCopyAnswer,
}: {
  m: AskMessage
  index: number
  isLast: boolean
  lang: Lang
  showStreaming: boolean
  showToolCalls: boolean
  showThinking: boolean
  busy: boolean
  fileNav: MarkdownNav
  /** the open approval card; handed to the last assistant row only, so history rows never see it change */
  confirmCard: ToolConfirmCard | null
  onAllow: () => void
  /** always-allow the tool for the APP session (the main-side set both mounts share); the card shows the button only when the request offers it */
  onAllowSession: () => void
  onDeny: () => void
  /** a cite link's text fragment (matched sentence) or PDF `#page=N` rides along */
  onOpenPath: (path: string, text?: string, page?: number) => void
  onRetry: (instruction: string) => void
  onSaveAnswer: (index: number, format: CreateDocumentFormat) => void
  onCopyAnswer: (text: string) => Promise<boolean>
}): React.JSX.Element {
  const { t } = useI18n()
  /** the copy verb's brief Copied feedback (the honest answer to a click) */
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    },
    [],
  )
  const copyAnswer = (): void => {
    void onCopyAnswer(m.text).then((ok) => {
      if (!ok) return
      setCopied(true)
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null
        setCopied(false)
      }, 1500)
    })
  }
  // one stable navs array for the row's lifetime: Markdown memoizes on it
  const navs = useMemo(() => [fileNav], [fileNav])
  // streaming off: the answer is held until it completes — the typing
  // indicator stays up and the full text appears in one piece
  const held = m.role === 'assistant' && m.streaming && !showStreaming
  const hasText = m.text.trim().length > 0
  const awaitingConfirm = isLast && confirmCard?.outcome === 'awaiting'
  const activityMap = useMemo(
    () => new Map((m.activities ?? []).map((activity) => [activity.id, activity])),
    [m.activities],
  )
  const timelineSteps = m.role === 'assistant' ? resolveTimelineSteps(m) : []
  let lastTextStepIndex = -1
  for (let i = timelineSteps.length - 1; i >= 0; i--) {
    const step = timelineSteps[i]!
    if (step.kind === 'text' && step.text.trim().length > 0) {
      lastTextStepIndex = i
      break
    }
  }
  let subAgentRendered = false
  const subAgentNode =
    m.role === 'assistant' && m.subAgent ? (
      <div className="kb-ask-subagent" role="status">
        <span className="kb-ask-subagent-label">{t(docAgentLabelKey(m.subAgent.docKind))}</span>
        <span className="kb-ask-subagent-status">
          {t(DOC_AGENT_STATUS_LABEL[m.subAgent.kind])}
          <span className="kb-ask-subagent-dots" aria-hidden="true">
            …
          </span>
        </span>
      </div>
    ) : null

  const timelineNodes =
    m.role === 'assistant'
      ? timelineSteps.flatMap((step, i) => {
          if (step.kind === 'thinking') {
            if (!showThinking || !step.text) return []
            return [
              <KbThinkingBlock
                key={step.id}
                text={step.text}
                live={m.streaming === true && step.streaming}
                label={t('setAiShowThinking')}
                startedAt={step.startedAt}
                endedAt={step.endedAt}
              />,
            ]
          }
          if (step.kind === 'tool') {
            if (!showToolCalls) return []
            const activity = activityMap.get(step.activityId)
            if (!activity) return []
            const attachSubAgent =
              subAgentNode !== null &&
              !subAgentRendered &&
              activity.status === 'running' &&
              activity.name === DOCUMENT_AGENT_TOOL
            if (attachSubAgent) subAgentRendered = true
            return [
              <Fragment key={step.id}>
                <KbToolActivityCard
                  activity={activity}
                  label={t(TOOL_NOTE_LABEL[toolNoteKind(activity.call)])}
                  detail={activity.detail ?? toolNoteDetail(activity.call)}
                />
                {attachSubAgent && subAgentNode}
              </Fragment>,
            ]
          }
          if (held || step.text.trim().length === 0) return []
          const isFinalAnswer =
            i === lastTextStepIndex &&
            !timelineSteps.slice(i + 1).some((later) => later.kind !== 'text')
          return [
            <div
              key={step.id}
              className={isFinalAnswer ? 'kb-ask-step-answer' : 'kb-ask-step-note'}
            >
              <Markdown text={step.text} navs={navs} />
            </div>,
          ]
        })
      : []

  const showLegacyToolNotes =
    m.role === 'assistant' &&
    showToolCalls &&
    (m.activities?.length ?? 0) === 0 &&
    m.toolNotes.length > 0
  const hasVisibleContent =
    timelineNodes.length > 0 || showLegacyToolNotes || subAgentNode !== null || m.artifacts.length > 0

  return (
    <div className={`kb-ask-msg kb-ask-${m.role}${m.isError ? ' kb-ask-error' : ''}`}>
      {m.role === 'user' && m.attachments && <AskAttachments items={m.attachments} />}
      {m.role === 'user' && m.skills && <AiSkillChips lang={lang} names={m.skills} />}
      {m.role === 'user' && hasText && m.text}
      {m.role === 'assistant' && timelineNodes.length > 0 && (
        <div className="kb-ask-timeline">{timelineNodes}</div>
      )}
      {showLegacyToolNotes && (
        <div className="kb-ask-tools">
          {m.toolNotes.map((note, j) => (
            <span key={j} className="kb-ask-tool-note">
              <KbToolKindIcon kind={note.kind} />
              {note.label}
              {note.detail && <span className="kb-ask-tool-detail">{note.detail}</span>}
              {note.count > 1 && <span className="kb-ask-tool-count">×{note.count}</span>}
              {m.streaming && j === m.toolNotes.length - 1 ? '…' : ''}
            </span>
          ))}
        </div>
      )}
      {m.role === 'assistant' && subAgentNode !== null && !subAgentRendered && subAgentNode}
      {m.role === 'assistant' && isLast && confirmCard && (
        <AiConfirmCard
          // session-worded: this panel's always-allow lands in the MAIN-side
          // app-session set (both mounts, every thread, the whole app run),
          // and the button's words say exactly that
          labels={aiSessionConfirmLabels(lang)}
          card={confirmCard}
          onAllow={onAllow}
          onAllowSession={onAllowSession}
          onDeny={onDeny}
        />
      )}
      {m.role === 'assistant' && m.artifacts.length > 0 && (
        <div className="kb-ask-card" role="list">
          {m.artifacts.map((a) => (
            <div
              key={a.callId}
              className={`kb-ask-card-row kb-ask-card-${a.status}`}
              role="listitem"
            >
              {a.status === 'done' && a.path ? (
                <button
                  type="button"
                  className="kb-ask-card-name"
                  onClick={() => onOpenPath(a.path!)}
                >
                  <IconFileText />
                  {a.name}
                </button>
              ) : (
                <span className="kb-ask-card-name">
                  <IconFileText />
                  {a.name}
                </span>
              )}
              {a.status === 'building' && (
                <span className="kb-ask-card-status">{t('askArtifactBuilding')}…</span>
              )}
              {a.status === 'failed' && (
                <>
                  <span className="kb-ask-card-status kb-ask-card-error" title={a.error}>
                    {t('askArtifactFailed')}
                  </span>
                  <button
                    type="button"
                    className="kb-ask-action"
                    disabled={busy}
                    onClick={() => onRetry(retryInstruction(a))}
                  >
                    {t('askArtifactRetry')}
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {held ? (
        <AiTypingIndicator label={t('askHintBusy')} />
      ) : m.role === 'assistant' && m.streaming && !awaitingConfirm ? (
        hasVisibleContent ? (
          <div className="kb-ask-live-status">
            <AiTypingIndicator label={t('askHintBusy')} />
          </div>
        ) : (
          <AiTypingIndicator label={t('askHintBusy')} />
        )
      ) : null}
      {m.role === 'assistant' && m.error && (
        <div className="kb-ask-error-banner" role="alert">
          {m.error}
        </div>
      )}
      {m.role === 'assistant' && m.usage && (
        <div className="ai-message-usage">
          <AiUsageChip usage={m.usage} lang={lang} />
        </div>
      )}
      {m.role === 'assistant' && hasText && !m.streaming && !m.isError && !m.error && (
        // the hover toolbar: gone at rest, revealed by the answer's hover
        // and by focus within it (the keyboard's way in — the buttons stay
        // tab-reachable, the reveal is the pointer's luxury)
        <div className="kb-ask-actions">
          {m.saved && typeof m.saved === 'object' && 'path' in m.saved ? (
            <button
              type="button"
              className="kb-ask-action kb-ask-action-saved"
              onClick={() => onOpenPath((m.saved as { path: string }).path)}
            >
              <IconFileText />
              {t('askSavedAs', { name: m.saved.name })}
            </button>
          ) : (
            <>
              <button
                type="button"
                className="kb-ask-action"
                disabled={m.saved === 'saving'}
                onClick={() => onSaveAnswer(index, 'md')}
              >
                <IconFilePlus />
                {t('askSaveMd')}
              </button>
              <button
                type="button"
                className="kb-ask-action"
                disabled={m.saved === 'saving'}
                onClick={() => onSaveAnswer(index, 'docx')}
              >
                <IconFilePlus />
                {t('askSaveDocx')}
              </button>
            </>
          )}
          <button type="button" className="kb-ask-action kb-ask-action-copy" onClick={copyAnswer}>
            {copied ? t('askCopied') : t('askCopy')}
          </button>
          {m.saved && typeof m.saved === 'object' && 'error' in m.saved && (
            <span className="kb-ask-action-error">
              {t('askSaveFailed', { error: m.saved.error })}
            </span>
          )}
        </div>
      )}
    </div>
  )
})

/**
 * Paranoid mode's classification table: the tools whose risk grade leaves
 * them ungated (risk absent = 'low') that still CHANGE something — the shell
 * operator's visible desktop acts, the browser page-movement class, and the
 * reversible state writes (stars, todos, downloads). Everything
 * risk:'high' or 'always-ask' already cards in every mode that asks, and
 * every pure read — search_knowledge_base, read_knowledge_file,
 * read_attachment, shell:list_tabs, browser:read_page / screenshot /
 * read_annotation_shot / wait_for / list_annotations, the proxied apps' read
 * tools — stays cardless even in paranoid (asking about a read is noise that
 * trains the person to click Allow).
 *
 * | tool class                     | members                                                            |
 * |--------------------------------|--------------------------------------------------------------------|
 * | shell surface moves            | open_browser, navigate, switch_tab, open_path, open_folder         |
 * | browser surface moves          | scroll_page, go_back, go_forward, reload, press_key               |
 * | reversible state writes        | star_file, unstar_file, add_todo, download_file                   |
 *
 * A new low-risk tool that acts lands here or it will not card in paranoid —
 * the failure direction is today's behavior (cardless), never a regression
 * of the other modes.
 */
const PARANOID_CARDS_TOOLS = new Set([
  SHELL_OPEN_BROWSER_TOOL,
  SHELL_NAVIGATE_TOOL,
  SHELL_SWITCH_TAB_TOOL,
  SHELL_OPEN_PATH_TOOL,
  SHELL_OPEN_FOLDER_TOOL,
  BROWSER_SCROLL_TOOL,
  BROWSER_GO_BACK_TOOL,
  BROWSER_GO_FORWARD_TOOL,
  BROWSER_RELOAD_TOOL,
  BROWSER_PRESS_KEY_TOOL,
  SHELL_STAR_FILE_TOOL,
  SHELL_UNSTAR_FILE_TOOL,
  SHELL_ADD_TODO_TOOL,
  BROWSER_DOWNLOAD_TOOL,
])

/** does this call change anything, per the mode's honest classification? */
const toolHasSideEffect = (call: { name: string }, tool?: { risk?: string }): boolean =>
  tool?.risk === 'high' || tool?.risk === 'always-ask' || PARANOID_CARDS_TOOLS.has(call.name)

export function KbAskPanel({
  chatId = CHAT_ID,
  onOpenPath,
  onGoToRecents,
  onOpenModelSettings,
  onOpenScopeSettings,
  pendingQuery,
  onPendingQueryConsumed,
  focusSignal,
  onEscapeCollapse,
  onCollapse,
  onOpenKbCenter,
  onOpenSessionsCenter,
  requestedSession,
  onRequestedSessionConsumed,
  onBubbleDragStart,
  surfaceRole = 'home',
  mirror = false,
  onPetActivityChange,
  petId = DEFAULT_AI_PET_ID,
}: {
  /**
   * The transcript this mount owns (P0-1): project-store takes the id
   * verbatim for a file-less chat, so two mounts of this panel (Home's copy
   * and the overlay's standalone one) must pass different ids or their
   * AgentLoops cross-read one transcript. Defaults to the home thread.
   */
  chatId?: string
  onOpenPath: (path: string, text?: string, page?: number) => void
  onGoToRecents: () => void
  /** Settings › AI Model, the model chip's last row */
  onOpenModelSettings: () => void
  /** Settings › General, where the corpus scope and its folder list live */
  onOpenScopeSettings: () => void
  /** a question routed in from the palette fallback or a deep link; a palette
   *  one is submitted as a new message, a deep-link one parks in the composer */
  pendingQuery?: PendingAskQuery | null
  onPendingQueryConsumed?: () => void
  /** bumped by the workbench whenever something outside the panel asks for
   *  the composer's focus (the sidebar's Ask AI item, a deep link, the dock
   *  expanding): each bump focuses the composer once */
  focusSignal?: number
  /**
   * The drawer host's Esc verb (P1-4; panel-entry.tsx, the overlay's mount,
   * passes it): Esc clears a non-empty composer draft first, and only an empty
   * one reaches this callback — the host collapses its drawer with it. Absent
   * in Home's mount, where AiDock owns the Esc key itself.
   */
  onEscapeCollapse?: () => void
  /**
   * The merged header's × (the collapse verb): the host's own retract —
   * Home passes its drawer collapse, the overlay's mount the same
   * `home:ai-dock-set` write its pet and Esc use. Absent (a future host
   * without a retract): the header renders no ×.
   */
  onCollapse?: () => void
  /**
   * The ⋯ menu's knowledge-base center link (Home's surface). Absent (the
   * overlay's mount, which cannot summon Home's center directly): the menu
   * shows the corpus count alone.
   */
  onOpenKbCenter?: () => void
  /** Opens the global AI Sessions center view from the library footer/menu. */
  onOpenSessionsCenter?: () => void
  /** Explicit session jump requested from the AI Sessions center. */
  requestedSession?: (SessionTarget & { readonly seq: number }) | null
  onRequestedSessionConsumed?: () => void
  /**
   * Which mount's copy this panel is (the surface context's visibility line
   * differs): 'home' — the docked drawer beside the Home desktop — or
   * 'overlay' — the floating drawer over the document/browser tab the person
   * is actually looking at (panel-entry.tsx), which passes 'docked' while the
   * drawer is embedded into the document app's own panel slot. The prop is
   * mirrored into a ref the shell skill's prompt getter re-reads, so a
   * docked/floating flip mid-session is visible to the next model request
   * without rebuilding the loop. Defaults to Home's.
   */
  surfaceRole?: 'home' | 'overlay' | 'docked'
  /**
   * The bubble is draggable by its merged header (Home mode): the host's pet
   * drag verb — the bubble hangs off the pet, so dragging the header moves
   * the pet and the bubble follows its anchor. Absent (the overlay mounts):
   * the header is not a grab zone there.
   */
  onBubbleDragStart?: (event: React.PointerEvent<HTMLElement>) => void
  /**
   * Mirror mode (pub/sub): this mount does NOT create an AgentLoop or persist
   * messages. Home's loop is the single executor and writer; this mount reads
   * the same transcript, subscribes to the loop's run events
   * (home:ask-run-event), and forwards its questions to Home
   * (home:ask-run-question). A closed mount never receives an event.
   */
  mirror?: boolean
  /** Emits simplified live AI run activity & completed count for the floating pet */
  onPetActivityChange?: (state: AiPetRunSnapshot) => void
  /** Active AI companion species for empty-thread greetings */
  petId?: AiPetId
}): React.JSX.Element {
  const { t, lang, dateLocale } = useI18n()
  /** the bubble drag: the host's prop wins; the dock's context (the pet's own
   *  gesture, shared) is the same thing when the host didn't pass one */
  const contextBubbleDrag = useContext(BubbleDragContext)
  const bubbleDragStart = onBubbleDragStart ?? contextBubbleDrag ?? undefined
  // the in-app replacement for the native confirm on thread delete (and any
  // future ask-side confirmation); rendered at the panel root
  const { confirm: confirmBox, dialog: confirmDialog } = useConfirm(t('ok'))
  const aiPrefs = useAiPanelPrefs()
  const [messages, setMessages] = useState<AskMessage[]>([])
  const [draft, setDraft] = useState('')
  /**
   * The parked "ask AI about this" annotation (W2a's browser:ask-about push):
   * shown as a card above the composer with the question scaffold parked in
   * the draft, and never sent on its own — the person's Enter is what sends.
   */
  const [browserNote, setBrowserNote] = useState<BrowserAskAboutPayload | null>(null)
  /**
   * The parked annotation's pin-time shot: the card's thumbnail and the
   * question's image attachment, read once by annotation id through the
   * browser skill's restricted channel (the shots directory is the only thing
   * it can read). Keyed by the note's id so a second push landing before the
   * first read resolves cannot show the wrong element's picture.
   */
  const [browserNoteShot, setBrowserNoteShot] = useState<{
    id: string
    shot: BrowserAnnotationShot
  } | null>(null)
  /** the scaffold this panel last parked, so dismissing the card un-parks exactly it */
  const browserScaffoldRef = useRef('')
  const [attachedSkills, setAttachedSkills] = useState<string[]>([])
  const [attachments, setAttachments] = useState<AttachmentInfo[]>([])
  /** rejection / image-read messages, cleared after a few seconds */
  const [attachNotice, setAttachNotice] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const updateBusy = useCallback((next: boolean) => {
    busyRef.current = next
    setBusy(next)
  }, [])
  const [corpusCount, setCorpusCount] = useState<number | null>(null)
  const [gskEmail, setGskEmail] = useState<string | null>(null)
  const [provider, setProvider] = useState<string | null>(null)
  const hasPiBridge =
    typeof window !== 'undefined' &&
    typeof window.aiOffice?.piAgentPrompt === 'function' &&
    typeof window.aiOffice?.piAgentPrefsGet === 'function'
  const [piPrefs, setPiPrefs] = useState<PiAgentPrefs>(() =>
    hasPiBridge ? DEFAULT_PI_AGENT_PREFS : { ...DEFAULT_PI_AGENT_PREFS, engine: 'legacy' },
  )
  const piPrefsRef = useRef<PiAgentPrefs>(piPrefs)
  piPrefsRef.current = piPrefs
  const isPiEngine = hasPiBridge && piPrefs.engine === 'pi'
  const isPiEngineRef = useRef(isPiEngine)
  isPiEngineRef.current = isPiEngine
  const piCommandsRef = useRef<PiAgentCommandInfo[]>([])
  const piCommandNamesRef = useRef(new Set<string>())
  const [piConfirm, setPiConfirm] = useState<{ requestId: string; card: ToolConfirmCard } | null>(
    null,
  )
  const piConfirmRef = useRef(piConfirm)
  piConfirmRef.current = piConfirm
  const [piStatus, setPiStatus] = useState<PiAgentStatusPayload | null>(null)
  const [piNotice, setPiNotice] = useState<PiAgentNoticePayload | null>(null)
  const piNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /**
   * The global permission mode as THIS panel sees it: pulled once, then
   * followed through the store watcher's broadcast (`onAiPermissionsChanged`)
   * so both mounts flip on the same beat — the confirm gate below reads the
   * ref per call (mid-session flips take effect on the very next tool), and
   * the loop's confirmAllTools getter reads it too. Absent channels (a stale
   * preload, a test stub) keep the default smart posture: the panel cards
   * exactly as before.
   */
  const [permissionMode, setPermissionMode] = useState<AiPermissionMode>(DEFAULT_AI_PERMISSION_MODE)
  const permissionModeRef = useRef(permissionMode)
  permissionModeRef.current = permissionMode
  useEffect(() => {
    const api = window.aiOffice
    if (typeof api?.getAiPermissions !== 'function') return
    void api
      .getAiPermissions()
      .then((mode) => setPermissionMode(normalizeAiPermissionMode(mode)))
      .catch(() => {})
    // the broadcast (any mount's dropdown write): the store is the one truth,
    // so this mount's gate follows it rather than its own last write
    return api.onAiPermissionsChanged?.((mode) => setPermissionMode(mode))
  }, [])
  /**
   * The app-session tool-allow set (the card's Always allow (this session)) lives
   * MAIN-SIDE now — one set shared with the overlay's panel copy (a
   * different conversation, the same person's trust), surviving thread
   * switches and dying at app restart. The consult runs per gated call
   * (`aiSessionAllowHas`), never against a cached mirror: a mirror could let
   * a tool run cardless on a stale grant; one IPC round trip per rare gated
   * call is the honest price. A stale preload without the channel consults
   * nothing — every call cards — fail closed.
   */
  const sessionAllows = (tool: string): Promise<boolean> => {
    const api = window.aiOffice
    if (typeof api?.aiSessionAllowHas !== 'function') return Promise.resolve(false)
    return api.aiSessionAllowHas(tool).catch(() => false)
  }
  /**
   * The document a document_agent delegation targets, resolved at card time
   * (the describe call) and pinned into the run: a tab switch between the
   * card and the allow refuses with a re-ask instead of quietly retargeting.
   */
  const agentTargetRef = useRef<{ tabId: string; kind: string; title: string } | null>(null)
  /**
   * The edit_file card's size line: what the patch removes and adds, with the
   * file's current size when the read answers. The raw arguments preview
   * truncates at 400 characters, so the SIZE of a removal must not ride it.
   */
  const editFileArgsSummary = async (input: Record<string, unknown>): Promise<string> => {
    const oldLen = typeof input.old_string === 'string' ? input.old_string.length : 0
    const newLen = typeof input.new_string === 'string' ? input.new_string.length : 0
    const path = typeof input.path === 'string' ? input.path : ''
    let total: number | undefined
    if (path) {
      total = await window.aiOffice
        .kbRead(path, 0)
        .then((page) => page.totalChars)
        .catch(() => undefined)
    }
    const removed = Math.max(0, oldLen - newLen)
    const added = Math.max(0, newLen - oldLen)
    return (
      `removes ${removed} characters, adds ${added} characters` +
      (total !== undefined ? `, file: ${total} characters` : '')
    )
  }
  /**
   * The document_agent card's target line: the active document's title (and
   * the pin the run carries). A routing error shows as the line, so the
   * person knows before allowing that there is nothing to delegate to.
   */
  const describeAgentTarget = async (tabId?: string): Promise<string> => {
    try {
      const described = await window.aiOffice.documentAgentDescribe(tabId)
      if ('tabId' in described) {
        agentTargetRef.current = {
          tabId: described.tabId,
          kind: described.kind ?? 'docs',
          title: described.title,
        }
        return `works in "${described.title}"`
      }
    } catch {
      // the bridge being unavailable (a stale preload) leaves the card as-is;
      // the run's own routing error is the model-facing truth
    }
    agentTargetRef.current = null
    return 'no document is targeted — the run will refuse until one is active'
  }
  /** the approval gate for gated tools (run_genoffice, create_document, edit_file…, delete_file) */
  const confirm = useToolConfirm({
    // the card's Always allow (this session) records into the MAIN-side app-session set:
    // the other panel mount's next call of the same tool consults it, and a
    // thread switch keeps it — the set dies only with the app
    onSessionAllow: (toolName) => {
      void window.aiOffice.aiSessionAllowAdd?.(toolName)?.catch(() => {})
    },
  })
  const confirmRef = useRef(confirm)
  confirmRef.current = confirm
  const confirmCardRef = useRef<ToolConfirmCard | null>(null)
  confirmCardRef.current = confirm.card
  const [remoteConfirmCard, setRemoteConfirmCard] = useState<ToolConfirmCard | null>(null)
  const [remoteConfirmPending, setRemoteConfirmPending] = useState(false)
  useEffect(() => {
    if (mirror) return
    const key = currentSessionKeyRef.current ?? undefined
    window.aiOffice?.askRunEvent?.({
      type: 'confirm-state',
      ...(key ? { sessionKey: key } : {}),
      payload: {
        pending: confirm.card?.outcome === 'awaiting',
        card: confirm.card,
      },
    })
  }, [mirror, confirm.card])
  /** runs this session started: the live half of the background-task list */
  const [liveTasks, setLiveTasks] = useState<LiveTask[]>([])
  /** runs a previous session left unfinished: the stored half, read once on mount */
  const [interruptedRuns, setInterruptedRuns] = useState<RunSummary[]>([])
  /** run handles by id, for the task rows' Stop buttons */
  const liveHandlesRef = useRef(new Map<string, AgentRunHandle>())
  /**
   * The lineage record queued for this run: the path a successful
   * create_document saved, plus the person's raw question (the task). Held
   * until finishLast — the outcome is the answer's first line, which only
   * exists when the run completes.
   */
  const pendingLineageRef = useRef<{ path: string; task: string } | null>(null)
  /** the current run's instruction (the lineage record's task text) */
  const runInstructionRef = useRef('')
  /**
   * The docPath the CURRENT claim ran under (null for a family claim): set
   * when the claim resolves, after its history has already been restored —
   * so an ask that passes this guard is provably writing into the doc's
   * thread, not a stale identity mid-switch. The lineage seed's authority.
   */
  const claimedDocPathRef = useRef<string | null>(null)
  /** doc paths whose first question already carried the lineage seed (once, ever) */
  const seededDocPathsRef = useRef(new Set<string>())
  const corpusRef = useRef<KbFileInfo[]>([])
  /**
   * The desktop loop's view of the other apps: which of their windows are open
   * and which read tools they expose. Refreshed once on mount, on every tab
   * change, and before each send — the loop reads the skill's tools before
   * every model request, so a snapshot in a ref is live exactly when it
   * matters. Read-only surface: writes to open documents stay in their own
   * app's AI panel (see createProxiedAppsSkill).
   */
  const appManifestRef = useRef<ProxiedAppManifest | null>(null)
  const refreshAppManifest = (): void => {
    // a bridge without the manifest channel (defensive: the shell always
    // exposes it, a stale preload may not) leaves the desktop loop with no
    // cross-app read tools
    if (typeof window.aiOffice?.appSkillManifest !== 'function') return
    void window.aiOffice
      .appSkillManifest()
      .then((manifest) => {
        appManifestRef.current = manifest
      })
      .catch(() => {
        // without the manifest the panel just has no cross-app read tools
      })
  }
  /**
   * The browser skill's live gate: the open browser tabs, straight from the
   * tab strip's own bridge. Refreshed wherever the app manifest is (mount,
   * tab change, each send) because the loop re-reads the composed tools
   * before every model request — a browser tab opening or closing mid-chat
   * flips the browser tools in and out without rebuilding the loop.
   */
  const browserTabsRef = useRef<BrowserTabSnapshot[]>([])
  /**
   * The surface context the agent loop's "current surface" prompt section is
   * built from: every open tab with its url/filePath, pulled over
   * `home:surface-tabs` (main composes the strip, the detached windows and
   * the browser pages' URLs — one truth the shell operator tools read too).
   * Refreshed on mount, on every tab change, and awaited before every send —
   * the loop re-reads the composed prompt before each model request, so the
   * section follows the surface without rebuilding anything.
   */
  const surfaceTabsRef = useRef<readonly SurfaceTab[] | null>(null)
  /**
   * The surface role's live mirror: the shell skill's prompt section reads it
   * through a getter (the loop re-composes the prompt before every model
   * request), so the visibility line follows the drawer's docked/floating
   * shape without the skill — built once at the loop's mount — going stale.
   */
  const surfaceRoleRef = useRef(surfaceRole)
  surfaceRoleRef.current = surfaceRole
  /**
   * The document this panel is bound to: the active docs tab's file path, or
   * null (Home, a browser tab, an untitled document, a non-docs kind). The
   * panel's conversation then IS that document's thread — resolved by file
   * path (the same per-document chat the editors' own suppressed panels
   * use), so history loads on open, switches on tab change, and persists
   * across restarts. Derived from the surface snapshot, so it follows every
   * tab change the shell pushes.
   */
  const [docIdentity, setDocIdentity] = useState<{
    path: string
    kind: string
    title: string
  } | null>(null)
  const [activeTabKind, setActiveTabKind] = useState<string | null>(null)
  const docIdentityRef = useRef(docIdentity)
  docIdentityRef.current = docIdentity
  /** Live active non-Home surface tab displayed in the composer focus bar. */
  const [focusedSurfaceTab, setFocusedSurfaceTab] = useState<FocusedSurfaceTab | null>(null)
  const focusedSurfaceTabRef = useRef<FocusedSurfaceTab | null>(null)
  focusedSurfaceTabRef.current = focusedSurfaceTab
  /** True when the user dismissed active-tab context attachment for the upcoming prompt. */
  const [focusContextDismissed, setFocusContextDismissed] = useState(false)
  const focusContextDismissedRef = useRef(false)
  focusContextDismissedRef.current = focusContextDismissed
  const turnIgnoreActiveTabContextRef = useRef(false)
  const prevFocusedTabIdRef = useRef<string | null>(null)
  /** Active session keys currently executing in main or Home across tabs. */
  const [runningSessionKeys, setRunningSessionKeys] = useState<string[]>([])
  /** Session path pinned once on initial cold boot before explicit targets take over. */
  const [boundDocPath, setBoundDocPath] = useState<string | null>(null)
  const boundDocPathRef = useRef<string | null>(null)
  boundDocPathRef.current = boundDocPath
  /** Active bindable tab identity (used for focus bar switchers and first-save rebinding). */
  const [activeTabBinding, setActiveTabBinding] = useState<ActiveTabBinding | null>(null)
  const activeTabBindingRef = useRef<ActiveTabBinding | null>(null)
  const [boundUnsavedTabId, setBoundUnsavedTabId] = useState<string | null>(null)
  const boundUnsavedTabIdRef = useRef<string | null>(null)
  boundUnsavedTabIdRef.current = boundUnsavedTabId
  const boundUnsavedTitleRef = useRef<string | undefined>(undefined)
  /** Explicit session selection (thread switch, new thread, or main-hub synchronization). */
  const [explicitTarget, setExplicitTarget] = useState<SessionTarget | null>(null)
  const explicitTargetRef = useRef<SessionTarget | null>(null)
  explicitTargetRef.current = explicitTarget
  const requestedDocLockRef = useRef<SessionTarget | null>(null)
  const tabLastPathRef = useRef(new Map<string, string | null>())
  const pendingRebindPromiseRef = useRef<Promise<unknown> | null>(null)
  const preserveMessagesForRebindRef = useRef<{ fromChatId: string; toDocPath: string } | null>(
    null,
  )
  const currentSessionKeyRef = useRef<string | null>(null)
  const [currentSessionKey, setCurrentSessionKey] = useState<string | null>(null)
  const lastAppliedEventSeqRef = useRef(0)
  const bootClaimedRef = useRef(false)
  const registeredInitialSessionRef = useRef(false)
  const activeRunRef = useRef<{
    sessionKey: string
    ids: { projectId: string; chatId: string }
    docPath: string | null
    accText: string
  } | null>(null)
  /** Tracks the last claimed identity key to trigger teardown cleanly on switch. */
  const prevThreadKeyRef = useRef<string | null>(null)
  /** whether the claim effect has run once: the first claim has no thread to leave */
  const hasClaimedRef = useRef(false)
  /**
   * The lineage entry for the bound document (null when the store has none
   * or the query has not landed): the continuity seed's source — the panel
   * greets a document its own task created with what that task was, and the
   * suggestion cards rank the continuation verbs first.
   */
  const [docLineage, setDocLineage] = useState<AiLineageEntry | null>(null)
  const docLineageRef = useRef(docLineage)
  docLineageRef.current = docLineage
  /** the lineage presence the suggestion engine ranks on (a plain boolean dep) */
  const docHasLineage = docLineage !== null

  const effectiveDocPath =
    explicitTarget !== null ? (explicitTarget.docPath ?? null) : boundDocPath
  const threadDocMeta = useMemo(() => {
    if (effectiveDocPath === null) return null
    if (docIdentity && sameDocPath(docIdentity.path, effectiveDocPath)) return docIdentity
    const ext = effectiveDocPath.split('.').pop()?.toLowerCase() ?? ''
    const guessedKind =
      ext === 'xlsx' || ext === 'xls' || ext === 'csv'
        ? 'sheets'
        : ext === 'pptx' || ext === 'ppt'
          ? 'slides'
          : ext === 'pdf'
            ? 'pdf'
            : ext === 'md' || ext === 'markdown'
              ? 'markdown'
              : ext === 'html' || ext === 'htm'
                ? 'html'
                : 'docs'
    return {
      path: effectiveDocPath,
      kind: guessedKind,
      title: docNameOf(effectiveDocPath),
    }
  }, [effectiveDocPath, docIdentity])

  /**
   * The doc-bound empty state's suggestion cards: rendered when the active
   * conversation thread itself is bound to a document.
   */
  const docSuggestions = useMemo<readonly DocSuggestion[]>(() => {
    if (threadDocMeta === null) return []
    return suggestForDocument({
      kind: threadDocMeta.kind,
      fileName: threadDocMeta.path.split(/[\\/]/).pop() ?? threadDocMeta.path,
      ...(threadDocMeta.title ? { title: threadDocMeta.title } : {}),
      isEmpty: false,
      hasLineage: docLineage !== null,
    })
  }, [threadDocMeta, docHasLineage])
  /**
   * A suggestion click parks its localized prompt in the composer — never
   * auto-sends (the person's Enter is what sends, the same contract every
   * parked draft keeps).
   */
  const parkSuggestion = (suggestion: DocSuggestion): void => {
    const key = suggestionPromptKey(suggestion)
    const prompt =
      key !== null && suggestion.params?.topic !== undefined
        ? t(key, { topic: suggestion.params.topic })
        : key !== null
          ? t(key)
          : ''
    if (!prompt) return
    setDraft(prompt)
    composerRef.current?.focus()
  }
  /**
   * Whether the first surface pull has landed: the claim effect waits for it
   * so a panel opened over a docs tab claims the document's thread from the
   * start, instead of claiming the family root and re-claiming a tick later
   * (a flash of the wrong thread's history). A bridge without the channel
   * resolves at once — the panel claims its family root exactly as before.
   */
  const [surfaceSettled, setSurfaceSettled] = useState(false)
  const deriveDocIdentity = (): void => {
    const tabs = surfaceTabsRef.current
    const activeKind = tabs?.find((t) => t.active)?.kind ?? null
    setActiveTabKind((prev) => (prev === activeKind ? prev : activeKind))

    const nextFocused = deriveFocusedSurfaceTab(tabs)
    if ((nextFocused?.id ?? null) !== prevFocusedTabIdRef.current) {
      prevFocusedTabIdRef.current = nextFocused?.id ?? null
      setFocusContextDismissed(false)
    }
    setFocusedSurfaceTab((prev) =>
      prev?.id === nextFocused?.id &&
      prev?.kind === nextFocused?.kind &&
      prev?.title === nextFocused?.title &&
      prev?.filePath === nextFocused?.filePath &&
      prev?.url === nextFocused?.url
        ? prev
        : nextFocused,
    )

    const nextBinding = deriveActiveTabBinding(tabs)
    const nextSaved =
      nextBinding && nextBinding.filePath !== null
        ? { path: nextBinding.filePath, kind: nextBinding.kind, title: nextBinding.title }
        : null
    setDocIdentity((prev) =>
      prev?.path === nextSaved?.path &&
      prev?.kind === nextSaved?.kind &&
      prev?.title === nextSaved?.title
        ? prev
        : nextSaved,
    )

    if (nextBinding && boundUnsavedTabIdRef.current === nextBinding.tabId) {
      boundUnsavedTitleRef.current = nextBinding.title
    }

    // Detect an unsaved draft tab acquiring a file path for the first time and rebind
    // ONLY when the active conversation is currently bound to that unsaved tab.
    if (nextBinding && nextBinding.filePath !== null) {
      const prevTabPath = tabLastPathRef.current.get(nextBinding.tabId)
      if (prevTabPath === null) {
        const tempChatId = unsavedTabChatId(nextBinding.tabId)
        const currentIds = chatIdsRef.current
        if (currentIds && currentIds.chatId === tempChatId) {
          preserveMessagesForRebindRef.current = {
            fromChatId: tempChatId,
            toDocPath: nextBinding.filePath,
          }
          const savedFilePath = nextBinding.filePath
          const rebindCall = window.projectApi?.rebindChat?.({
            projectId: currentIds.projectId,
            tempChatId,
            newFilePath: savedFilePath,
          })
          if (rebindCall) {
            pendingRebindPromiseRef.current = rebindCall
              .then((rebound) => {
                if (rebound && explicitTargetRef.current?.chatId === tempChatId) {
                  const upgraded: SessionTarget = {
                    projectId: rebound.projectId,
                    chatId: rebound.chatId,
                    docPath: savedFilePath,
                  }
                  explicitTargetRef.current = upgraded
                  setExplicitTarget(upgraded)
                  void window.aiOffice?.setActiveAskSession?.(upgraded).catch(() => undefined)
                }
              })
              .catch(() => undefined)
          }
          if (boundUnsavedTabIdRef.current === nextBinding.tabId && !explicitTargetRef.current) {
            setBoundDocPath(savedFilePath)
            setBoundUnsavedTabId(null)
          }
        }
      }
    }
    if (nextBinding) {
      tabLastPathRef.current.set(nextBinding.tabId, nextBinding.filePath)
    }

    activeTabBindingRef.current = nextBinding
    setActiveTabBinding(nextBinding)

    // Unified workbench policy: adopt the active document tab at initial cold boot when
    // main has no active session yet, then keep the active thread stable across tab flips.
    if (!bootClaimedRef.current) {
      bootClaimedRef.current = true
      const nextPath = nextBinding?.filePath ?? null
      setBoundDocPath((prev) => (prev === nextPath ? prev : nextPath))
      const nextUnsavedId =
        nextBinding && nextBinding.filePath === null ? nextBinding.tabId : null
      if (nextUnsavedId && nextBinding) {
        boundUnsavedTitleRef.current = nextBinding.title
      }
      setBoundUnsavedTabId((prev) => (prev === nextUnsavedId ? prev : nextUnsavedId))
    }
  }
  // Query AI lineage for the conversation's bound document.
  useEffect(() => {
    if (effectiveDocPath === null) {
      setDocLineage(null)
      return
    }
    const api = window.aiOffice
    if (typeof api?.aiLineageGet !== 'function') {
      setDocLineage(null)
      return
    }
    let current = true
    void api
      .aiLineageGet(effectiveDocPath)
      .then((entry) => {
        if (current) setDocLineage(entry)
      })
      .catch(() => {
        if (current) setDocLineage(null)
      })
    return () => {
      current = false
    }
  }, [effectiveDocPath])
  const refreshSurfaceTabs = (includeActiveSession = false): Promise<void> => {
    const pull = window.aiOffice.getSurfaceTabs?.()
    const activePull =
      includeActiveSession && typeof window.aiOffice.getActiveAskSession === 'function'
        ? window.aiOffice.getActiveAskSession().catch(() => null)
        : Promise.resolve(null)
    if (!pull) {
      return activePull
        .then((activeState) => {
          if (activeState?.runningSessionKeys) {
            setRunningSessionKeys(activeState.runningSessionKeys)
          }
          if (activeState?.session && !bootClaimedRef.current) {
            const seeded: SessionTarget = {
              projectId: activeState.session.projectId,
              chatId: activeState.session.chatId,
              docPath: activeState.session.docPath ?? null,
            }
            explicitTargetRef.current = seeded
            setExplicitTarget(seeded)
            registeredInitialSessionRef.current = true
          }
        })
        .finally(() => {
          setSurfaceSettled(true)
        })
    }
    return Promise.all([pull, activePull])
      .then(([tabs, activeState]) => {
        if (activeState?.runningSessionKeys) {
          setRunningSessionKeys(activeState.runningSessionKeys)
        }
        if (activeState?.session && !bootClaimedRef.current) {
          const seeded: SessionTarget = {
            projectId: activeState.session.projectId,
            chatId: activeState.session.chatId,
            docPath: activeState.session.docPath ?? null,
          }
          explicitTargetRef.current = seeded
          setExplicitTarget(seeded)
          registeredInitialSessionRef.current = true
        }
        surfaceTabsRef.current = tabs as readonly SurfaceTab[]
        deriveDocIdentity()
      })
      .catch(() => {
        // Keep the last snapshot when the pull fails.
      })
      .finally(() => {
        setSurfaceSettled(true)
      })
  }
  const refreshBrowserTabs = (): void => {
    if (typeof window.aiOfficeTabs?.list !== 'function') return
    void window.aiOfficeTabs
      .list()
      .then((tabs) => {
        browserTabsRef.current = tabs
          .filter((tab) => tab.kind === 'browser')
          .map((tab) => ({ id: tab.id, title: tab.title, active: tab.active }))
      })
      .catch(() => {
        // a failed listing keeps the last snapshot: the tools degrade to the
        // guiding error if the tab is actually gone
      })
  }
  const settingsRef = useRef<AiSettings | null>(null)
  const loopRef = useRef<AgentLoop<unknown> | null>(null)
  /** bumped by Stop: an ask still refreshing the corpus must not start its run */
  const askSeqRef = useRef(0)
  /** tokens billed so far in the in-flight answer (summed across turns) */
  const runUsageRef = useRef<AiTokenUsageView | undefined>(undefined)
  const runReasoningRef = useRef('')
  /** separate reasoning across consecutive tool turns with a paragraph break */
  const reasoningNeedsBreakRef = useRef(false)
  /** tokens billed across the panel's session (the composer chip) */
  const [sessionUsage, setSessionUsage] = useState<AiTokenUsageView | undefined>(undefined)
  /**
   * The thread's single source of truth: every mutation writes the ref first
   * and the state second (mutateMessages), so the ref is always at least as
   * fresh as the render — persistence and finish logic can read the final
   * stream text before React has painted it (see patchLast).
   */
  const messagesRef = useRef<AskMessage[]>([])

  /**
   * The one writer of the thread: ref first, then state, in that order — and
   * the transcript's single growth valve: every append and the restore both
   * pass through here, so the bound holds no matter which path grew the
   * array (issue #27 item 3).
   */
  const mutateMessages = useCallback((next: (prev: AskMessage[]) => AskMessage[]): void => {
    messagesRef.current = boundAskTranscript(next(messagesRef.current))
    setMessages(messagesRef.current)
  }, [])

  /**
   * Stream patches land on the ref synchronously; the React flush is what is
   * deferred. onText and onReasoning fire per token, and one render per frame
   * (instead of one per token) is what keeps the streaming animation off the
   * O(history × tokens) path. Every other patch — tool notes, artifacts,
   * usage, the finish — flushes synchronously: they are rare, and finishLast
   * must see the final text before React has painted it (onText and onDone
   * can arrive in one tick). A deferred flush landing after a synchronous one
   * sets the same array reference, which React's Object.is bailout turns into
   * a no-op.
   */
  const streamFlush = useMemo(
    () => new RafFlushQueue(() => setMessages(messagesRef.current)),
    // setMessages and messagesRef are stable for the component's life
    [],
  )

  const patchLast = useCallback(
    (
      patch: Partial<AskMessage> | ((last: AskMessage) => Partial<AskMessage>),
      opts: { sync?: boolean } = {},
    ): void => {
      messagesRef.current = applyAskPatch(messagesRef.current, patch)
      if (opts.sync) setMessages(messagesRef.current)
      else streamFlush.request()
    },
    [streamFlush],
  )

  /** publish the current state to every mirror mount (the snapshot a
   *  mid-run mount pulls instead of starting blank) */
  function publishSnapshot(): void {
    if (mirror) return
    const key = currentSessionKeyRef.current ?? undefined
    const ids = chatIdsRef.current
    const last = messagesRef.current[messagesRef.current.length - 1]
    const isBusy = busyRef.current || Boolean(loopRef.current?.busy)
    const liveRun =
      isBusy && last?.role === 'assistant' && last.streaming
        ? { text: last.text, reasoning: runReasoningRef.current, busy: true }
        : null
    window.aiOffice?.askRunEvent?.({
      type: 'snapshot',
      ...(key ? { sessionKey: key } : {}),
      payload: {
        ...(key ? { sessionKey: key } : {}),
        ...(ids ? { projectId: ids.projectId, chatId: ids.chatId } : {}),
        docPath: claimedDocPathRef.current,
        messages: messagesRef.current,
        liveRun,
        confirmCard: confirmCardRef.current,
      },
    })
  }

  const isActiveRunDetached = (): boolean =>
    Boolean(
      !mirror &&
        activeRunRef.current &&
        activeRunRef.current.sessionKey !== currentSessionKeyRef.current,
    )

  /* ── the run-event handlers, shared by this mount's own loop AND by the
   * mirror mounts' relay (pub/sub): Home's loop publishes each event over
   * home:ask-run-event, a mirror mount applies the relayed event through
   * the SAME handlers, so both mounts render one identical run. */
  const runEventHandlers = {
    onText: (text: string) => {
      if (isActiveRunDetached()) {
        if (activeRunRef.current && text.trim().length > 0) {
          activeRunRef.current.accText = text
        }
        return
      }
      if (text.trim().length === 0) return
      patchLast((last) => {
        const steps = appendTextStep(hydrateTimelineSteps(last), text, Date.now())
        const combined = deriveCombinedText(steps, text)
        if (activeRunRef.current) activeRunRef.current.accText = combined
        return { steps, text: combined }
      })
    },
    onReasoning: (text: string) => {
      if (isActiveRunDetached()) return
      if (!text) return
      if (
        reasoningNeedsBreakRef.current &&
        runReasoningRef.current.length > 0 &&
        !runReasoningRef.current.endsWith('\n\n') &&
        !text.startsWith('\n\n')
      ) {
        runReasoningRef.current += runReasoningRef.current.endsWith('\n') ? '\n' : '\n\n'
      }
      reasoningNeedsBreakRef.current = false
      runReasoningRef.current += text
      patchLast((last) => ({
        reasoning: runReasoningRef.current,
        steps: appendReasoningStep(hydrateTimelineSteps(last), text, Date.now()),
      }))
    },
    onToolExecuted: ({ call, execution }: { call: AgentToolCall; execution: ToolExecution }) => {
      if (isActiveRunDetached()) return
      reasoningNeedsBreakRef.current = true
      // a successful create_document names the file it saved: the lineage
      // record's path half (the settled artifact parse's own regex)
      if (call.name === CREATE_DOCUMENT_TOOL && !execution.isError) {
        const path = /^\s*path: (.+)$/m.exec(execution.output)?.[1]?.trim()
        if (path) {
          pendingLineageRef.current = {
            path,
            task: runInstructionRef.current,
          }
        }
      }
      patchLast(
        (last) => ({
          activities: finishAskToolActivity(last.activities ?? [], call, execution),
          artifacts: settleArtifact(last.artifacts, call, execution),
          steps: recordToolFinishedStep(hydrateTimelineSteps(last), call.id, Date.now()),
          // the sub-agent's live line ends with the call that carried it
          ...(call.name === DOCUMENT_AGENT_TOOL ? { subAgent: undefined } : {}),
        }),
        { sync: true },
      )
      setPiConfirm((prev) =>
        prev && prev.card.outcome === 'awaiting' && prev.card.toolName === call.name
          ? {
              ...prev,
              card: {
                ...prev.card,
                outcome: execution.denied ? 'denied' : 'allowed',
              },
            }
          : prev,
      )
    },
    onToolStart: (call: AgentToolCall) => {
      if (isActiveRunDetached()) return
      // a delegated task begins its rolling status line immediately — sync
      if (call.name === DOCUMENT_AGENT_TOOL) {
        const docKind = docIdentityRef.current?.kind
        patchLast(
          (last) => ({
            ...last,
            subAgent: { kind: 'other', ...(docKind ? { docKind } : {}) },
          }),
          { sync: true },
        )
      }
      const detail = toolNoteDetail(
        call,
        (index) => corpusRef.current[index]?.name,
        (index) => availableAttachments()[index]?.name,
      )
      patchLast(
        (last) => ({
          activities: startAskToolActivity(last.activities ?? [], call).map((activity) =>
            activity.id === call.id ? { ...activity, detail: detail ?? activity.detail } : activity,
          ),
          artifacts: (() => {
            const started = artifactFromCall(call, cliContextRef.current?.outDir)
            return started ? [...last.artifacts, started] : last.artifacts
          })(),
          toolNotes: appendToolNote(last.toolNotes, {
            kind: toolNoteKind(call),
            label: t(TOOL_NOTE_LABEL[toolNoteKind(call)]),
            detail,
            count: 1,
          }),
          steps: recordToolStartStep(hydrateTimelineSteps(last), call.id, Date.now()),
        }),
        { sync: true },
      )
    },
    onDone: () => {
      reasoningNeedsBreakRef.current = false
      finishLast()
    },
    onUsage: (usage: AgentTokenUsage) => {
      if (isActiveRunDetached()) return
      runUsageRef.current = addTokenUsage(runUsageRef.current, usage)
      setSessionUsage((prev) => addTokenUsage(prev, usage))
      patchLast({ usage: runUsageRef.current }, { sync: true })
    },
    onError: (error: string) => {
      if (isActiveRunDetached()) {
        activeRunRef.current = null
        return
      }
      reasoningNeedsBreakRef.current = false
      const errorText = error || tRef.current('askUnknownError')
      patchLast(
        (last) => {
          const hasText = last.text.trim().length > 0
          const sealed = sealStreamingSteps(hydrateTimelineSteps(last), Date.now())
          const nextSteps = hasText
            ? sealed
            : sealStreamingSteps(appendTextStep(sealed, errorText, Date.now()), Date.now())
          return {
            text: hasText ? last.text : errorText,
            steps: nextSteps,
            streaming: false,
            isError: !hasText,
            error: hasText ? errorText : undefined,
            subAgent: undefined,
          }
        },
        { sync: true },
      )
    },
  }
  /** Ensure a streaming assistant bubble exists before applying incoming Pi events. */
  const ensureStreamingAssistantBubble = (): void => {
    const last = messagesRef.current[messagesRef.current.length - 1]
    if (last?.role === 'assistant' && last.streaming) return
    mutateMessages((prev) => {
      const tail = prev[prev.length - 1]
      if (tail?.role === 'assistant' && tail.streaming) return prev
      return [
        ...prev,
        {
          role: 'assistant',
          text: '',
          toolNotes: [],
          steps: [],
          activities: [],
          artifacts: [],
          streaming: true,
        },
      ]
    })
  }

  /** Settle an active Pi permission card from main over IPC. */
  const replyPiConfirm = (allowed: boolean, alwaysAllowSession: boolean): void => {
    const active = piConfirmRef.current
    if (!active || active.card.outcome !== 'awaiting') return
    const nextOutcome = allowed ? 'allowed' : 'denied'
    setPiConfirm({
      requestId: active.requestId,
      card: {
        ...active.card,
        outcome: nextOutcome,
        ...(allowed && alwaysAllowSession ? { viaSession: true } : {}),
      },
    })
    void window.aiOffice
      ?.piAgentConfirmReply?.({
        requestId: active.requestId,
        allowed,
        ...(allowed && alwaysAllowSession ? { alwaysAllowSession: true } : {}),
      })
      .catch(() => undefined)
  }

  /** apply one relayed run event through the same handlers the loop uses */
  const applyRunEvent = (type: string, payload: unknown): void => {
    switch (type) {
      case 'text':
        if (isPiEngineRef.current) ensureStreamingAssistantBubble()
        if (mirror || isPiEngineRef.current) updateBusy(true)
        runEventHandlers.onText(payload as string)
        break
      case 'reasoning':
        if (isPiEngineRef.current) ensureStreamingAssistantBubble()
        if (mirror || isPiEngineRef.current) updateBusy(true)
        runEventHandlers.onReasoning(payload as string)
        break
      case 'tool-start':
        if (isPiEngineRef.current) ensureStreamingAssistantBubble()
        if (mirror || isPiEngineRef.current) updateBusy(true)
        runEventHandlers.onToolStart(payload as AgentToolCall)
        break
      case 'tool-executed':
        if (isPiEngineRef.current) ensureStreamingAssistantBubble()
        if (mirror || isPiEngineRef.current) updateBusy(true)
        runEventHandlers.onToolExecuted(
          payload as { call: AgentToolCall; execution: ToolExecution },
        )
        break
      case 'subagent-progress': {
        const subAgent = payload as (AgentTaskStatus & { docKind?: string }) | undefined
        if (isPiEngineRef.current) ensureStreamingAssistantBubble()
        if (mirror || isPiEngineRef.current) updateBusy(true)
        patchLast((last) => ({ ...last, subAgent }), { sync: true })
        break
      }
      case 'done':
        runEventHandlers.onDone()
        if (mirror || isPiEngineRef.current) {
          runReasoningRef.current = ''
          reasoningNeedsBreakRef.current = false
          updateBusy(false)
          if (mirror) {
            setRemoteConfirmCard((prev) => (prev?.outcome === 'awaiting' ? null : prev))
            setRemoteConfirmPending(false)
          }
          setPiConfirm((prev) => (prev && prev.card.outcome === 'awaiting' ? null : prev))
        }
        break
      case 'usage':
        runEventHandlers.onUsage(payload as AgentTokenUsage)
        break
      case 'error':
        runEventHandlers.onError(payload as string)
        if (mirror || isPiEngineRef.current) {
          runReasoningRef.current = ''
          reasoningNeedsBreakRef.current = false
          updateBusy(false)
          if (mirror) {
            setRemoteConfirmCard(null)
            setRemoteConfirmPending(false)
          }
          setPiConfirm(null)
        }
        break
      case 'checkpoint-added': {
        const cp = payload as DocCheckpoint
        if (isPiEngineRef.current) ensureStreamingAssistantBubble()
        patchLast(
          (last) => ({
            docCheckpoints: [...(last.docCheckpoints ?? []), cp],
          }),
          { sync: true },
        )
        break
      }
      case 'checkpoint-updated': {
        const update = payload as Partial<DocCheckpoint> & { checkpointId?: string }
        if (!update?.checkpointId) break
        mutateMessages((prev) =>
          prev.map((msg) =>
            msg.docCheckpoints?.some((cp) => cp.checkpointId === update.checkpointId)
              ? {
                  ...msg,
                  docCheckpoints: msg.docCheckpoints.map((cp) =>
                    cp.checkpointId === update.checkpointId ? { ...cp, ...update } : cp,
                  ),
                }
              : msg,
          ),
        )
        break
      }
      default:
        break
    }
  }
  /** one relayed user-message event: append it like a local send would */
  const appendUserMessage = (entry: { role: 'user'; text: string }): void => {
    mutateMessages((prev) => [
      ...prev,
      { role: 'user', text: entry.text, toolNotes: [], artifacts: [] },
    ])
  }
  const stopLocalRunRef = useRef<() => void>(() => {})
  const syncExplicitTargetFromRelayRef = useRef<(target: SessionTarget) => void>(() => {})

  /** Hydrate transcript, live status, and confirmation cards from an AskRunSnapshot. */
  const applySnapshotState = (snap: AskRunSnapshot): void => {
    if (typeof snap.eventSeq === 'number' && Number.isFinite(snap.eventSeq)) {
      lastAppliedEventSeqRef.current = Math.max(lastAppliedEventSeqRef.current, snap.eventSeq)
    }
    const msgs = (snap.messages ?? []) as AskMessage[]
    const last = msgs[msgs.length - 1]
    runReasoningRef.current =
      last?.role === 'assistant' && last.streaming
        ? (last.reasoning ?? snap.liveRun?.reasoning ?? '')
        : ''
    reasoningNeedsBreakRef.current = false
    mutateMessages(() => msgs)
    updateBusy(snap.liveRun?.busy ?? false)
    if (mirror) {
      const snapCard = (snap.confirmCard as ToolConfirmCard | null | undefined) ?? null
      setRemoteConfirmCard(snapCard)
      setRemoteConfirmPending(snapCard?.outcome === 'awaiting')
    }
    if (snap.piConfirm && isPiEngineRef.current) {
      setPiConfirm({
        requestId: snap.piConfirm.requestId,
        card: formatPiConfirmCard(snap.piConfirm),
      })
    } else if (isPiEngineRef.current) {
      setPiConfirm(null)
    }
  }

  // sync checkpoint rollback, confirmation clicks, session switch, and stop actions across Home and mirror mounts
  useEffect(() => {
    if (mirror) return
    const api = window.aiOffice as Partial<HomeApi>
    const off = api.onAskRunEvent?.((evt) => {
      if (evt.type === 'running-sessions') {
        if (Array.isArray(evt.payload)) {
          setRunningSessionKeys(evt.payload.filter((k): k is string => typeof k === 'string'))
        }
        return
      }
      if (evt.type === 'switch-session') {
        const target = evt.payload as Partial<SessionTarget> | null | undefined
        if (
          target &&
          typeof target.projectId === 'string' &&
          target.projectId !== '' &&
          typeof target.chatId === 'string' &&
          target.chatId !== ''
        ) {
          syncExplicitTargetFromRelayRef.current({
            projectId: target.projectId,
            chatId: target.chatId,
            docPath: target.docPath ?? null,
          })
        }
        return
      }
      if (!shouldAcceptMirrorEvent(evt.sessionKey, currentSessionKeyRef.current)) return
      if (
        typeof evt.seq === 'number' &&
        Number.isFinite(evt.seq) &&
        evt.seq <= lastAppliedEventSeqRef.current
      ) {
        return
      }
      if (typeof evt.seq === 'number' && Number.isFinite(evt.seq)) {
        lastAppliedEventSeqRef.current = evt.seq
      }
      if (evt.type === 'checkpoint-updated') {
        applyRunEvent(evt.type, evt.payload)
      } else if (evt.type === 'confirm-action') {
        const action = (evt.payload as { action?: string } | null | undefined)?.action
        if (action === 'allow') confirmRef.current.allow()
        else if (action === 'allow-session') confirmRef.current.allowSession()
        else if (action === 'deny') confirmRef.current.deny()
      } else if (evt.type === 'stop') {
        stopLocalRunRef.current()
      } else if (isPiEngineRef.current) {
        if (evt.type === 'user-message') {
          runReasoningRef.current = ''
          reasoningNeedsBreakRef.current = false
          appendUserMessage(evt.payload as { role: 'user'; text: string })
          ensureStreamingAssistantBubble()
          updateBusy(true)
        } else if (
          evt.type === 'text' ||
          evt.type === 'reasoning' ||
          evt.type === 'tool-start' ||
          evt.type === 'tool-executed' ||
          evt.type === 'subagent-progress' ||
          evt.type === 'checkpoint-added' ||
          evt.type === 'usage' ||
          evt.type === 'error' ||
          evt.type === 'done'
        ) {
          applyRunEvent(evt.type, evt.payload)
        }
      }
    })
    return () => {
      off?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- syncs mirror interactions and checkpoints into Home
  }, [mirror])
  // the mirror mount's subscriptions: the snapshot + every later run event filtered by sessionKey
  useEffect(() => {
    if (!mirror) return
    const api = window.aiOffice as Partial<HomeApi>
    let mounted = true
    if (!window.projectApi) {
      void api.askRunSnapshot?.().then((snap) => {
        if (!mounted || !snap) return
        applySnapshotState(snap)
      })
    }
    const off = api.onAskRunEvent?.((evt) => {
      if (evt.type === 'running-sessions') {
        if (Array.isArray(evt.payload)) {
          setRunningSessionKeys(evt.payload.filter((k): k is string => typeof k === 'string'))
        }
        return
      }
      if (evt.type === 'switch-session') {
        const target = evt.payload as Partial<SessionTarget> | null | undefined
        if (
          target &&
          typeof target.projectId === 'string' &&
          target.projectId !== '' &&
          typeof target.chatId === 'string' &&
          target.chatId !== ''
        ) {
          const nextKey = sessionKeyOf(target.projectId, target.chatId)
          if (nextKey !== currentSessionKeyRef.current) {
            syncExplicitTargetFromRelayRef.current({
              projectId: target.projectId,
              chatId: target.chatId,
              docPath: target.docPath ?? null,
            })
          }
        }
        return
      }
      const eventKey =
        evt.sessionKey ??
        (evt.type === 'snapshot' && evt.payload && typeof evt.payload === 'object'
          ? (evt.payload as { sessionKey?: string }).sessionKey
          : undefined)
      if (!shouldAcceptMirrorEvent(eventKey, currentSessionKeyRef.current)) return
      if (
        typeof evt.seq === 'number' &&
        Number.isFinite(evt.seq) &&
        evt.seq <= lastAppliedEventSeqRef.current
      ) {
        return
      }
      if (typeof evt.seq === 'number' && Number.isFinite(evt.seq)) {
        lastAppliedEventSeqRef.current = evt.seq
      }
      if (evt.type === 'snapshot') {
        applySnapshotState(evt.payload as AskRunSnapshot)
        return
      }
      if (evt.type === 'confirm-state') {
        const p = evt.payload as
          | { pending?: unknown; card?: ToolConfirmCard | null }
          | null
          | undefined
        const card = p && 'card' in p ? (p.card ?? null) : null
        if (p && 'card' in p) {
          setRemoteConfirmCard(card)
        } else if (p?.pending === false) {
          setRemoteConfirmCard(null)
        }
        setRemoteConfirmPending(p?.pending === true || card?.outcome === 'awaiting')
        return
      }
      if (evt.type === 'user-message') {
        runReasoningRef.current = ''
        reasoningNeedsBreakRef.current = false
        appendUserMessage(evt.payload as { role: 'user'; text: string })
        if (isPiEngineRef.current) {
          ensureStreamingAssistantBubble()
          updateBusy(true)
        }
        return
      }
      applyRunEvent(evt.type, evt.payload)
    })
    return () => {
      mounted = false
      off?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the mirror's subscription is a mount-time contract
  }, [mirror])

  // Share the shell's AI panel prefs (including reply style) with the editors.
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    if (!api) return
    if (typeof api.setAiPanelPrefs === 'function') {
      registerAiPanelPrefsWriter((patch) => api.setAiPanelPrefs(patch))
    }
    void api
      .getAiPanelPrefs?.()
      .then(applyAiPanelPrefs)
      .catch(() => {})
    return api.onAiPanelPrefsChanged?.(applyAiPanelPrefs)
  }, [])

  // Subscribe to Pi Agent runtime preferences, commands, confirm prompts, status, and notices.
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    if (
      !api ||
      typeof api.piAgentPrompt !== 'function' ||
      typeof api.piAgentPrefsGet !== 'function'
    ) {
      return
    }
    let alive = true
    const refreshPiCommands = (): void => {
      void api
        .piAgentListCommands?.()
        .then((cmds) => {
          if (!alive || !Array.isArray(cmds)) return
          piCommandsRef.current = cmds
          piCommandNamesRef.current = new Set(cmds.map((c) => c.name))
        })
        .catch(() => undefined)
    }
    void api
      .piAgentPrefsGet?.()
      .then((loaded) => {
        if (!alive) return
        const next = normalizePiAgentPrefs(loaded)
        piPrefsRef.current = next
        setPiPrefs(next)
        if (next.engine === 'pi') refreshPiCommands()
      })
      .catch(() => undefined)
    const offPrefs = api.onPiAgentPrefsChanged?.((incoming) => {
      if (!alive) return
      const next = normalizePiAgentPrefs(incoming)
      piPrefsRef.current = next
      setPiPrefs(next)
      if (next.engine === 'pi') refreshPiCommands()
    })
    const offConfirm = api.onPiAgentConfirmRequest?.((req) => {
      if (!alive) return
      if (!shouldAcceptMirrorEvent(req.sessionKey, currentSessionKeyRef.current)) return
      setPiConfirm({ requestId: req.requestId, card: formatPiConfirmCard(req) })
    })
    const offStatus = api.onPiAgentStatus?.((status) => {
      if (!alive) return
      if (!shouldAcceptMirrorEvent(status.sessionKey, currentSessionKeyRef.current)) return
      setPiStatus(status)
    })
    const offNotice = api.onPiAgentNotice?.((payload) => {
      if (!alive) return
      if (
        payload.sessionKey &&
        !shouldAcceptMirrorEvent(payload.sessionKey, currentSessionKeyRef.current)
      ) {
        return
      }
      setPiNotice(payload)
      if (piNoticeTimerRef.current) clearTimeout(piNoticeTimerRef.current)
      if (payload.level !== 'error') {
        piNoticeTimerRef.current = setTimeout(() => {
          piNoticeTimerRef.current = null
          setPiNotice(null)
        }, 6000)
      }
    })
    return () => {
      alive = false
      offPrefs?.()
      offConfirm?.()
      offStatus?.()
      offNotice?.()
      if (piNoticeTimerRef.current) {
        clearTimeout(piNoticeTimerRef.current)
        piNoticeTimerRef.current = null
      }
    }
  }, [])

  const onPetActivityChangeRef = useRef(onPetActivityChange)
  onPetActivityChangeRef.current = onPetActivityChange
  const prevStreamingRef = useRef(false)
  const completedSeqRef = useRef(0)
  const lastEmittedPetRef = useRef<AiPetRunSnapshot | null>(null)

  const lastAskMsg = messages[messages.length - 1]
  const petStreaming = busy || (lastAskMsg?.role === 'assistant' && lastAskMsg.streaming === true)
  const petConfirmPending = isPiEngine
    ? piConfirm?.card.outcome === 'awaiting'
    : mirror
      ? remoteConfirmPending || remoteConfirmCard?.outcome === 'awaiting'
      : confirm.card?.outcome === 'awaiting'
  const petHasRunningTool =
    lastAskMsg?.role === 'assistant' &&
    ((lastAskMsg.activities?.some((a) => a.status === 'running') ?? false) ||
      lastAskMsg.subAgent !== undefined)
  const petLastError =
    !petStreaming && lastAskMsg?.role === 'assistant' && lastAskMsg.isError === true

  const petActivity: AiPetActivity = petConfirmPending
    ? 'attention'
    : petStreaming
      ? petHasRunningTool
        ? 'working'
        : 'thinking'
      : petLastError
        ? 'error'
        : 'idle'

  useEffect(() => {
    const wasStreaming = prevStreamingRef.current
    prevStreamingRef.current = petStreaming
    if (
      wasStreaming &&
      !petStreaming &&
      lastAskMsg?.role === 'assistant' &&
      !lastAskMsg.isError &&
      lastAskMsg.text.trim().length > 0
    ) {
      completedSeqRef.current += 1
    }
    const nextSnapshot: AiPetRunSnapshot = {
      activity: petActivity,
      completedSeq: completedSeqRef.current,
    }
    const prev = lastEmittedPetRef.current
    if (
      prev &&
      prev.activity === nextSnapshot.activity &&
      prev.completedSeq === nextSnapshot.completedSeq
    ) {
      return
    }
    lastEmittedPetRef.current = nextSnapshot
    onPetActivityChangeRef.current?.(nextSnapshot)
  }, [petActivity, petStreaming, lastAskMsg])

  /** where this panel's transcript lives, once project-store has answered */
  const [activeChat, setActiveChat] = useState<string>(chatId)
  /**
   * The library's rows, sectioned and ordered (libraryThreads' pure work):
   * the ☰ surface renders these; the delete verb's label lookup walks all
   * three sections. The chips row this used to feed is the library now.
   */
  const [threads, setThreads] = useState<{
    pinned: LibraryThread[]
    docs: LibraryThread[]
    other: LibraryThread[]
  }>({ pinned: [], docs: [], other: [] })
  /**
   * The chatId the current claim resolved: the library row's active marker.
   * While doc-bound this is the document's own id (not the family-root
   * state), so the thread row the person is actually in shows as the active
   * one.
   */
  const [claimedChatId, setClaimedChatId] = useState<string | null>(null)

  // ── the conversation library (the ☰ surface, shared by both mounts) ──
  /** the library slides over the chat area; closed is the chat itself */
  const [libraryOpen, setLibraryOpen] = useState(false)
  /** the ⋯ overflow menu (the corpus count + the KB-center link) */
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false)
  const headerMenuRef = useRef<HTMLDivElement | null>(null)
  useDismissablePopover(headerMenuOpen, () => setHeaderMenuOpen(false), {
    inside: () => [headerMenuRef.current],
  })
  /** the Git-style edit-history popover in the header */
  const [historyOpen, setHistoryOpen] = useState(false)
  const historyRef = useRef<HTMLDivElement | null>(null)
  useDismissablePopover(historyOpen, () => setHistoryOpen(false), {
    inside: () => [historyRef.current],
  })
  useEffect(() => {
    if (!headerMenuOpen && !historyOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setHeaderMenuOpen(false)
        setHistoryOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [headerMenuOpen, historyOpen])
  /** the search box's live text (round-tripped to the store, debounced) */
  const [libraryQuery, setLibraryQuery] = useState('')
  /** the query's mirror: event-time refreshes (delete, rename, pin) keep it */
  const libraryQueryRef = useRef('')
  libraryQueryRef.current = libraryQuery
  /** the row being renamed: the input's draft, Enter-commit / Esc-cancel */
  const [libraryRenaming, setLibraryRenaming] = useState<{ chatId: string; draft: string } | null>(
    null,
  )
  /** the library root element: the outside-click guard's boundary */
  const libraryRootRef = useRef<HTMLDivElement | null>(null)
  /**
   * The project the library lists in (the family claim's resolution —
   * written by every refresh, read by the rename/pin/delete verbs so they
   * address the same project the rows came from).
   */
  const libraryProjectIdRef = useRef<string>('default')
  /** the debounce between a keystroke and the filtered round trip */
  const librarySearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /**
   * The corpus scope the panel's guidance teaches (app-settings `kbScope`):
   * 'indexed' is the default and its empty state is about the index, 'starred'
   * keeps the original star-your-files teaching, and 'folders' teaches the
   * chosen-roots corpus. Read on mount and on every scope push; the settings
   * center owns changes. A round scope (the desktop's selection → Ask AI)
   * outranks all of them for the conversation it is attached to.
   */
  const [kbScope, setKbScope] = useState<KbScopeValue>('indexed')
  /**
   * Whether the 'folders' scope has any root chosen: the empty-state copy
   * names a different empty when no folder is picked yet than when the picked
   * folders simply hold nothing answerable.
   */
  const [kbFoldersChosen, setKbFoldersChosen] = useState(false)

  /**
   * The round scope: an explicit file selection (desktop multi-select → Ask
   * AI) handed over by a pending query, as this conversation's corpus. The ref
   * is written first and the state second (like the thread), so an ask
   * submitted in the same tick as the scope already searches within it; the
   * skill reads it live, so attaching and clearing need no loop rebuild.
   */
  const [scopePaths, setScopePaths] = useState<readonly string[]>([])
  const scopeRef = useRef<readonly string[]>([])
  /** scope paths the index does not cover, as the latest scoped search reported (the chip's hint) */
  const [scopeNotIndexed, setScopeNotIndexed] = useState<readonly string[] | null>(null)
  const applyScope = (paths: readonly string[]): void => {
    scopeRef.current = paths
    setScopePaths(paths)
    setScopeNotIndexed(null)
  }
  /** the chip's ×: back to the default kbScope corpus for every later ask */
  const clearScope = (): void => {
    scopeRef.current = []
    setScopePaths([])
    setScopeNotIndexed(null)
  }

  /* ── the selection chip above the composer: the active tab's current text
   *  selection, live from main (home:selection-changed). The same selection
   *  the prompt section sees — the person sees what the model will read. */
  const [editorSelection, setEditorSelection] = useState('')
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    return api.onSelectionChanged?.((text) => setEditorSelection(text))
  }, [])

  /**
   * The scope-keyed copy: every guidance/hero surface names the corpus the
   * scope actually means, in the scope's own words.
   */
  const scopeKey = <K extends string>(starred: K, folders: K, indexed: K): K =>
    kbScope === 'starred' ? starred : kbScope === 'folders' ? folders : indexed

  /**
   * One corpus snapshot; sends and scope changes refresh it (see ask() and
   * the scope subscription). A bridge without the kb channel (defensive: the
   * shell always exposes it) leaves the corpus empty, which keeps the panel
   * on its guidance.
   */
  const refreshCorpus = useCallback(() => {
    if (typeof window.aiOffice?.kbList !== 'function') {
      setCorpusCount(0)
      return
    }
    void window.aiOffice
      .kbList()
      .then((files) => {
        corpusRef.current = files
        setCorpusCount(files.length)
      })
      .catch(() => setCorpusCount(0))
  }, [])
  const chatIdsRef = useRef<{ projectId: string; chatId: string } | null>(null)
  /** the thread id the CLI tools key their work directory on */
  const activeChatRef = useRef<string>(chatId)
  activeChatRef.current = activeChat
  const cliContextRef = useRef<CliContext | null>(null)
  const attachmentsRef = useRef<AttachmentInfo[]>([])
  attachmentsRef.current = attachments
  /** attachments of earlier questions in this thread: a follow-up may still read them */
  const sentAttachmentsRef = useRef<AttachmentInfo[]>([])
  /** composer attachments plus everything already sent this thread (deduped by path) */
  const availableAttachments = (): AttachmentInfo[] => {
    const seen = new Set<string>()
    return [...sentAttachmentsRef.current, ...attachmentsRef.current].filter((a) =>
      seen.has(a.path) ? false : (seen.add(a.path), true),
    )
  }
  /** turns asked before the ids came back, written once they do */
  const pendingRef = useRef<Array<{ role: 'user' | 'assistant'; text: string }>>([])

  /**
   * The panel's run-record writer over the first-class runs IPC
   * (project:appendRunEvent / listRuns / deleteRun). The loop lives in this
   * renderer, so "background" means it survives the composer's next send —
   * not the window; closing the window leaves the start event without a
   * terminal, which is what reads back as interrupted after a restart.
   */
  const runsRef = useRef<RunRecorder | null>(null)

  /**
   * A run started: keep it in the task list, persist its start event, and settle
   * both when it ends.
   */
  const trackRun = (handle: AgentRunHandle, instruction: string): void => {
    liveHandlesRef.current.set(handle.id, handle)
    setLiveTasks((prev) => [
      ...prev,
      { id: handle.id, instruction, startedAt: new Date().toISOString() },
    ])
    runsRef.current?.start(handle.id, instruction, activeChatRef.current)
    const retire = (): void => {
      liveHandlesRef.current.delete(handle.id)
      setLiveTasks((prev) => prev.filter((task) => task.id !== handle.id))
    }
    handle.on('finished', (result) => {
      retire()
      runsRef.current?.finish(handle.id, result.cancelled ? 'cancelled' : 'done')
    })
    handle.on('error', (message) => {
      retire()
      runsRef.current?.error(handle.id, message)
    })
  }

  // Claim the runs bridge and read back what earlier sessions left: runs whose
  // records have no terminal event were interrupted by a closed window or a
  // crash, and belong in the task list until cleared. A build without the runs
  // bridge (stale preload) keeps the list purely live.
  useEffect(() => {
    const bridge = runsBridgeOf(window.aiOffice, window.projectApi)
    if (!bridge) return
    const recorder = new RunRecorder(bridge)
    runsRef.current = recorder
    let current = true
    void recorder
      .init()
      .then((runs) => {
        if (current) setInterruptedRuns(runs)
      })
      .catch(() => undefined)
    return () => {
      current = false
    }
  }, [])

  const threadIdentityKey = explicitTarget
    ? `target:${explicitTarget.projectId}:${explicitTarget.chatId}:${explicitTarget.docPath ?? ''}`
    : boundDocPath
      ? `doc:${boundDocPath}`
      : boundUnsavedTabId
        ? `unsaved:${boundUnsavedTabId}:${activeChat}`
        : `home:${activeChat}`

  /** Keeps live messages intact during a first-save temp-to-doc rebind. */
  const skipRestoreForRebindRef = useRef(false)

  const persist = (entry: { role: 'user' | 'assistant'; text: string }): void => {
    const runKey = currentSessionKeyRef.current ?? undefined
    // mirror mode: no store writes (Home is the single writer) — but the
    // event still goes out so every other mount sees the new turn
    if (mirror) {
      if (entry.role === 'user') {
        window.aiOffice?.askRunEvent?.({
          type: 'user-message',
          ...(runKey ? { sessionKey: runKey } : {}),
          payload: entry,
        })
      }
      publishSnapshot()
      return
    }
    const ids = chatIdsRef.current
    if (!ids) {
      pendingRef.current.push(entry)
      if (entry.role === 'user') publishSnapshot()
      return
    }
    void window.projectApi?.appendChat({ ...ids, ...entry }).catch(() => undefined)
    // a new turn is also the snapshot every mirror mount aligns to
    if (entry.role === 'user' && !isActiveRunDetached()) publishSnapshot()
  }

  useEffect(() => {
    if (prevThreadKeyRef.current === threadIdentityKey) return
    const hadThread = hasClaimedRef.current
    prevThreadKeyRef.current = threadIdentityKey
    const preserve = preserveMessagesForRebindRef.current
    if (preserve && effectiveDocPath && sameDocPath(preserve.toDocPath, effectiveDocPath)) {
      preserveMessagesForRebindRef.current = null
      skipRestoreForRebindRef.current = true
      return
    }
    if (hadThread) leaveThread()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- leaveThread is the panel's stable teardown verb
  }, [threadIdentityKey, effectiveDocPath])

  useEffect(() => {
    if (!surfaceSettled) return
    const api = window.projectApi
    if (!api) return
    let current = true
    hasClaimedRef.current = true
    const keepForRebind = skipRestoreForRebindRef.current
    skipRestoreForRebindRef.current = false
    const show = (restored: AskMessage[]): void => {
      if (keepForRebind) return
      mutateMessages((prev) => [...restored, ...prev])
      loopRef.current?.restore(restored.map((m) => ({ role: m.role, text: m.text })))
    }
    cliContextRef.current = null
    if (!keepForRebind) sentAttachmentsRef.current = []
    const coldBootBinding: ActiveTabBinding | null =
      explicitTarget === null
        ? boundDocPath !== null
          ? {
              tabId: activeTabBindingRef.current?.tabId ?? 'doc',
              kind: docIdentityRef.current?.kind ?? 'docs',
              title: docIdentityRef.current?.title ?? docNameOf(boundDocPath),
              filePath: boundDocPath,
            }
          : boundUnsavedTabId !== null
            ? {
                tabId: boundUnsavedTabId,
                kind: activeTabBindingRef.current?.kind ?? 'docs',
                title: boundUnsavedTitleRef.current ?? '',
                filePath: null,
              }
            : null
        : activeTabBindingRef.current
    const plan = planThreadClaim({
      activeTab: coldBootBinding,
      explicitTarget,
      fallbackChatId: activeChat,
      followActiveTab: explicitTarget === null,
    })
    const cliKey =
      plan.mode === 'explicit'
        ? plan.chatId
        : plan.mode === 'unsaved-tab'
          ? plan.tempChatId
          : activeChat
    void window.aiOffice
      .kbCliContext?.(cliKey)
      .then((ctx) => {
        if (current) cliContextRef.current = ctx
      })
      .catch(() => undefined)
    const runClaim = async (): Promise<void> => {
      if (pendingRebindPromiseRef.current) {
        await pendingRebindPromiseRef.current.catch(() => undefined)
        if (!current) return
      }
      let ids: { projectId: string; chatId: string }
      if (plan.mode === 'explicit') {
        ids = { projectId: plan.projectId, chatId: plan.chatId }
        const stored = await api.loadChat({ ...ids, limit: MAX_ASK_ENTRIES })
        if (!current) return
        if (stored.length > 0) show(restoreAskMessages(stored))
        for (const entry of pendingRef.current.splice(0)) {
          await api.appendChat({ ...ids, ...entry })
        }
      } else {
        const identity: PanelThreadIdentity =
          plan.mode === 'doc' ? { docPath: plan.docPath, chatId: activeChat } : { chatId: plan.tempChatId }
        ids = await claimThread(api, identity, pendingRef.current, show, () => current)
      }
      if (!current) return
      chatIdsRef.current = ids
      const nextKey = sessionKeyOf(ids.projectId, ids.chatId)
      currentSessionKeyRef.current = nextKey
      setCurrentSessionKey(nextKey)
      setClaimedChatId(ids.chatId)
      claimedDocPathRef.current =
        plan.mode === 'explicit' ? plan.docPath : plan.mode === 'doc' ? plan.docPath : null
      if (keepForRebind && activeRunRef.current) {
        activeRunRef.current = {
          ...activeRunRef.current,
          sessionKey: nextKey,
          ids,
          docPath: claimedDocPathRef.current,
        }
      }
      if (!registeredInitialSessionRef.current) {
        registeredInitialSessionRef.current = true
        if (!explicitTargetRef.current) {
          void window.aiOffice
            ?.setActiveAskSession?.({
              projectId: ids.projectId,
              chatId: ids.chatId,
              docPath: claimedDocPathRef.current,
            })
            .catch(() => undefined)
        }
      }
      if (mirror || isPiEngineRef.current) {
        const snap = await window.aiOffice?.askRunSnapshot?.(nextKey).catch(() => null)
        if (!current) return
        if (snap) {
          const snapKey =
            snap.sessionKey ??
            (snap.projectId && snap.chatId ? sessionKeyOf(snap.projectId, snap.chatId) : undefined)
          if (
            (!snapKey || snapKey === nextKey) &&
            (snap.liveRun?.busy ||
              snap.confirmCard ||
              snap.piConfirm ||
              (Array.isArray(snap.messages) && snap.messages.length > 0))
          ) {
            applySnapshotState(snap)
          }
        }
      }
      if (!mirror && !isPiEngineRef.current) {
        for (const entry of pendingRef.current.splice(0)) persist(entry)
        publishSnapshot()
      } else if (!mirror) {
        for (const entry of pendingRef.current.splice(0)) persist(entry)
      }
    }
    void runClaim().catch(() => undefined)
    void refreshThreads(api)
    return () => {
      current = false
    }
    // refreshThreads reads live refs by design; deps track resolved thread identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    threadIdentityKey,
    boundDocPath,
    boundUnsavedTabId,
    activeChat,
    explicitTarget,
    surfaceSettled,
    mutateMessages,
  ])

  const refreshThreads = async (api: ProjectApi, queryArg?: string): Promise<void> => {
    try {
      const currentDocPath = explicitTargetRef.current
        ? (explicitTargetRef.current.docPath ?? null)
        : boundDocPathRef.current
      const unsavedId =
        explicitTargetRef.current === null && boundUnsavedTabIdRef.current !== null
          ? unsavedTabChatId(boundUnsavedTabIdRef.current)
          : null
      const ids = currentDocPath
        ? await api.resolveChat({ filePath: currentDocPath })
        : await api.resolveChat({ filePath: null, tempChatId: unsavedId ?? chatId })
      libraryProjectIdRef.current = ids.projectId
      const query = queryArg === undefined ? '' : queryArg
      if (typeof api.listAllChats === 'function') {
        const allMetas = await api.listAllChats(query === '' ? undefined : { query })
        setThreads(globalMetasToLibrarySections(allMetas, chatId))
        return
      }
      const metas = await api.listChats({
        projectId: ids.projectId,
        ...(query === '' ? {} : { query }),
      })
      setThreads(libraryThreads(metas, ids.chatId, ids.chatId === chatId ? [] : [chatId]))
    } catch {
      setThreads({ pinned: [], docs: [], other: [] })
    }
  }

  // Keep the thread index fresh across tab switches and explicit session jumps so
  // both header titles and focused-context doc actions stay accurate on every surface.
  useEffect(() => {
    if (!surfaceSettled) return
    const api = window.projectApi
    if (!api) return
    void refreshThreads(api, libraryOpen ? libraryQueryRef.current : undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    surfaceSettled,
    activeTabBinding?.tabId,
    activeTabBinding?.filePath,
    explicitTarget?.projectId,
    explicitTarget?.chatId,
    explicitTarget?.docPath,
  ])

  // The model's history and the stored ids belong to the thread being left;
  // clear session identity refs before loop reset so any cancel/done callback
  // cannot write back into the upcoming thread.
  const leaveThread = (): void => {
    lastAppliedEventSeqRef.current = 0
    currentSessionKeyRef.current = null
    setCurrentSessionKey(null)
    chatIdsRef.current = null
    claimedDocPathRef.current = null
    loopRef.current?.reset()
    confirm.clear()
    setRemoteConfirmCard(null)
    setRemoteConfirmPending(false)
    setPiConfirm(null)
    setPiStatus(null)
    setPiNotice(null)
    updateBusy(false)
    pendingRef.current = []
    mutateMessages(() => [])
    setAttachedSkills([])
    clearScope()
    setAttachments([])
    sentAttachmentsRef.current = []
  }

  const commitActiveSession = (
    target: SessionTarget,
    opts: { broadcast?: boolean } = {},
  ): void => {
    const normalized: SessionTarget = {
      projectId: target.projectId,
      chatId: target.chatId,
      docPath: target.docPath ?? null,
    }
    requestedDocLockRef.current = null
    lastAppliedEventSeqRef.current = 0
    explicitTargetRef.current = normalized
    setExplicitTarget(normalized)
    if (opts.broadcast !== false) {
      if (typeof window.aiOffice?.setActiveAskSession === 'function') {
        void window.aiOffice.setActiveAskSession(normalized).catch(() => undefined)
      } else {
        window.aiOffice?.askRunEvent?.({
          type: 'switch-session',
          sessionKey: sessionKeyOf(normalized.projectId, normalized.chatId),
          payload: normalized,
        })
      }
    }
  }

  const switchToFocusedDocChat = async (binding: ActiveTabBinding): Promise<void> => {
    if (binding.filePath) {
      const api = window.projectApi
      if (api) {
        const resolved = await api.resolveChat({ filePath: binding.filePath }).catch(() => null)
        if (resolved) {
          commitActiveSession({
            projectId: resolved.projectId,
            chatId: resolved.chatId,
            docPath: binding.filePath,
          })
          return
        }
      }
      commitActiveSession({
        projectId: libraryProjectIdRef.current || 'default',
        chatId,
        docPath: binding.filePath,
      })
      return
    }
    commitActiveSession({
      projectId: 'default',
      chatId: unsavedTabChatId(binding.tabId),
      docPath: null,
    })
  }

  /** Switching is a state change: updates target and syncs peer panels. */
  const openThread = (
    target:
      | string
      | { chatId: string; projectId?: string; docPath?: string | null },
  ): void => {
    const targetChatId = typeof target === 'string' ? target : target.chatId
    const row = [...threads.pinned, ...threads.docs, ...threads.other].find(
      (entry) => entry.chatId === targetChatId,
    )
    const projectId =
      (typeof target === 'object' ? target.projectId : undefined) ??
      row?.projectId ??
      libraryProjectIdRef.current
    const targetDocPath =
      typeof target === 'object' && 'docPath' in target
        ? (target.docPath ?? null)
        : (row?.docPath ?? null)
    const nextTarget: SessionTarget = {
      projectId,
      chatId: targetChatId,
      docPath: targetDocPath,
    }
    commitActiveSession(nextTarget)
    if (
      targetDocPath &&
      !sameDocPath(docIdentityRef.current?.path ?? null, targetDocPath) &&
      typeof window.aiOffice?.openPath === 'function'
    ) {
      void window.aiOffice.openPath(targetDocPath).catch(() => undefined)
    }
  }

  /** Starts a fresh thread scoped to the currently bound document or workbench root. */
  const startThread = async (): Promise<void> => {
    const api = window.projectApi
    const activeDoc = effectiveDocPath
    if (activeDoc) {
      const baseIds = api
        ? await api.resolveChat({ filePath: activeDoc }).catch(() => null)
        : null
      const projectId = baseIds?.projectId ?? chatIdsRef.current?.projectId ?? libraryProjectIdRef.current
      const baseChat = baseIds?.chatId ?? chatIdsRef.current?.chatId ?? activeChat
      const nextChatId = docExtraChatId(baseChat, Date.now())
      if (api?.setChatMeta) {
        await api.setChatMeta({ projectId, chatId: nextChatId, docPath: activeDoc }).catch(() => undefined)
      }
      commitActiveSession({ projectId, chatId: nextChatId, docPath: activeDoc })
      return
    }
    if (explicitTargetRef.current === null && boundUnsavedTabId) {
      const nextChatId = docExtraChatId(unsavedTabChatId(boundUnsavedTabId), Date.now())
      commitActiveSession({ projectId: 'default', chatId: nextChatId, docPath: null })
      return
    }
    const nextChatId = `${chatId}-${Date.now()}`
    setActiveChat(nextChatId)
    commitActiveSession({
      projectId: libraryProjectIdRef.current || 'default',
      chatId: nextChatId,
      docPath: null,
    })
  }

  syncExplicitTargetFromRelayRef.current = (target: SessionTarget) => {
    commitActiveSession(target, { broadcast: false })
  }

  const removeThread = async (chatIdToDelete: string, label: string): Promise<void> => {
    const row = [...threads.pinned, ...threads.docs, ...threads.other].find(
      (entry) => entry.chatId === chatIdToDelete,
    )
    const confirmed = await confirmBox({
      body: <p>{t('askThreadDeleteConfirm', { label: row?.label ?? label })}</p>,
      confirmLabel: t('delete'),
      cancelLabel: t('cancel'),
      danger: true,
    })
    if (!confirmed) {
      return
    }
    const api = window.projectApi
    if (!api) return
    try {
      const projectId = row?.projectId ?? libraryProjectIdRef.current
      await api.deleteChat({ projectId, chatId: chatIdToDelete })
      if (chatIdToDelete === (claimedChatId ?? activeChat)) {
        await startThread()
      }
      await refreshThreads(api, libraryQueryRef.current)
    } catch {
      // Leave list intact on failure.
    }
  }

  /** Commits rename/pin metadata to sidecar store using the row's owning projectId. */
  const commitLibraryMeta = async (
    chatIdToUpdate: string,
    patch: { title?: string | null; pinned?: boolean },
  ): Promise<void> => {
    const api = window.projectApi
    if (!api?.setChatMeta) return
    const row = [...threads.pinned, ...threads.docs, ...threads.other].find(
      (entry) => entry.chatId === chatIdToUpdate,
    )
    try {
      await api.setChatMeta({
        projectId: row?.projectId ?? libraryProjectIdRef.current,
        chatId: chatIdToUpdate,
        ...patch,
      })
      await refreshThreads(api, libraryQueryRef.current)
    } catch {
      // Leave rows intact on failed write.
    }
  }

  /** Enter in the rename input: the draft becomes the row's label */
  const commitRename = (chatId: string, draft: string): void => {
    setLibraryRenaming(null)
    void commitLibraryMeta(chatId, { title: draft })
  }

  /** the row's ✎: the input starts from the row's honest label */
  const beginRename = (thread: LibraryThread): void => {
    setLibraryRenaming({ chatId: thread.chatId, draft: thread.label })
  }

  /** the row's 📌: the pin toggles, the row moves sections on refresh */
  const togglePin = (thread: LibraryThread): void => {
    void commitLibraryMeta(thread.chatId, { pinned: !thread.pinned })
  }

  /** the ☰: the freshest list lands with the opening slide */
  const openLibrary = (): void => {
    setLibraryRenaming(null)
    setLibraryOpen(true)
    const api = window.projectApi
    if (api) void refreshThreads(api, libraryQueryRef.current)
  }

  /** every close path: the search text resets so the next open starts whole */
  const closeLibrary = useCallback((): void => {
    setLibraryOpen(false)
    setLibraryRenaming(null)
    setLibraryQuery('')
  }, [])

  // the search box: a debounce between the keystroke and the filtered round
  // trip, the live-search cadence the file search already uses
  useEffect(() => {
    if (!libraryOpen) return
    if (librarySearchTimer.current) clearTimeout(librarySearchTimer.current)
    librarySearchTimer.current = setTimeout(() => {
      librarySearchTimer.current = null
      const api = window.projectApi
      if (api) void refreshThreads(api, libraryQuery)
    }, 180)
    return () => {
      if (librarySearchTimer.current) {
        clearTimeout(librarySearchTimer.current)
        librarySearchTimer.current = null
      }
    }
    // refreshThreads reads live refs by design; the query is the only
    // reactive input here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryQuery, libraryOpen])

  // Esc closes the library (unless the rename input owns the key), and a
  // press outside it does the same — the dismissable-popover contract the
  // dock's menus use
  useEffect(() => {
    if (!libraryOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeLibrary()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [libraryOpen, closeLibrary])
  useDismissablePopover(libraryOpen, closeLibrary, { inside: () => [libraryRootRef.current] })

  /** the Stop button on a live task row: the loop's abort path settles it */
  const stopTask = (id: string): void => {
    liveHandlesRef.current.get(id)?.cancel()
  }

  /** the × on an interrupted row: settle the record as discarded, keep the rest */
  const dismissInterrupted = (runId: string): void => {
    runsRef.current?.discard(runId)
    setInterruptedRuns((prev) => prev.filter((run) => run.runId !== runId))
  }

  /** clear the whole stored list: every run record of this panel's project, the same wipe the reserved chat got */
  const clearInterrupted = async (): Promise<void> => {
    try {
      await runsRef.current?.clear()
      setInterruptedRuns([])
    } catch {
      // a failed clear leaves the rows; they are dismissed one at a time then
    }
  }

  const refreshSettings = (): void => {
    void window.aiOffice
      .aiGetSettings()
      .then((settings) => {
        settingsRef.current = settings
        setProvider(activeProvider(settings))
      })
      .catch(() => undefined)
  }

  useEffect(() => window.aiOffice.onAiSettingsChanged?.(refreshSettings), [])

  // Composer gate, the same rule Home's setup entry uses: no usable provider
  // and no Genspark login. Re-checked after any renderer saves ai-settings.
  const [aiSetup, setAiSetup] = useState<'needed' | 'ready'>('ready')
  useEffect(() => {
    let alive = true
    const refresh = () => {
      void window.aiOffice
        .aiGetSettings()
        .then((settings) =>
          window.aiOffice.aiGskStatus().then((gsk) => {
            if (alive) setAiSetup(aiSetupNeeded(settings, gsk.loggedIn) ? 'needed' : 'ready')
          }),
        )
        .catch(() => undefined)
    }
    refresh()
    const off = window.aiOffice.onAiSettingsChanged?.(refresh)
    return () => {
      alive = false
      off?.()
    }
  }, [])

  const modelBridge = useMemo<AiModelPickerBridge>(
    () => ({
      getSettings: () => window.aiOffice.aiGetSettings(),
      setSettings: (settings) => window.aiOffice.setAiSettings(settings),
      onSettingsChanged: (handler) => window.aiOffice.onAiSettingsChanged(handler),
      gskLoggedIn: () => window.aiOffice.aiGskStatus().then((s) => !!s.loggedIn),
      openModelSettings: onOpenModelSettings,
    }),
    [onOpenModelSettings],
  )

  // the permission picker's bridge: the same store the confirm gate consults
  // (pulled once, then broadcast-followed), so the chip the person reads and
  // the gate that decides can never disagree for longer than a round trip
  const permissionBridge = useMemo<AiPermissionModePickerBridge>(
    () => ({
      getMode: () =>
        window.aiOffice.getAiPermissions?.().catch(() => DEFAULT_AI_PERMISSION_MODE) ??
        Promise.resolve(DEFAULT_AI_PERMISSION_MODE),
      setMode: (mode) =>
        window.aiOffice.setAiPermissions?.(mode).then(() => undefined) ?? Promise.resolve(),
      onModeChanged: (handler) =>
        window.aiOffice.onAiPermissionsChanged?.((mode) => {
          handler(normalizeAiPermissionMode(mode))
        }) ?? (() => {}),
    }),
    [],
  )

  // the corpus scope behind the guidance: read only when the bridge carries
  // the channel, so a preload that predates it keeps the default guidance
  useEffect(() => {
    const bridge = window.aiOffice as unknown as {
      getKbScope?: () => Promise<KbScopeValue>
      getKbScopeFolders?: () => Promise<string[]>
      onKbScopeChanged?: (handler: () => void) => () => void
    }
    if (typeof bridge.getKbScope !== 'function') return
    const readScope = (): void => {
      void bridge.getKbScope?.().then(setKbScope, () => undefined)
      // the folders list decides which 'folders' empty the guidance shows
      if (typeof bridge.getKbScopeFolders === 'function') {
        void bridge.getKbScopeFolders().then(
          (folders) => setKbFoldersChosen(folders.length > 0),
          () => undefined,
        )
      }
    }
    readScope()
    // the settings page can switch the scope (or its folder list) while the
    // panel is open: follow the push instead of showing the mounted scope
    const offScopeChanged = bridge.onKbScopeChanged?.(() => {
      readScope()
      refreshCorpus()
    })
    return () => offScopeChanged?.()
  }, [refreshCorpus])

  useEffect(() => {
    // one corpus snapshot per mount; sends and scope changes refresh it again
    refreshCorpus()
    // ...and the snapshot follows the index from there: the mount's can land
    // in the cold-boot window where the store does not exist yet and kbList
    // answers the starred half alone — 0 — while the first scan is still
    // seconds out; without a re-pull that stale 0 would hide the count badge
    // and greet a fresh thread with the empty-KB hero on a healthy corpus.
    // The main process pushes index-updated the moment a scan diff or an
    // extraction lands (coalesced), so each push re-snapshots — the same
    // push Home's search follows. Optional-chained: component tests stub a
    // partial aiOffice, and a preload without the channel keeps the mount
    // snapshot alone (sends and scope changes still refresh it).
    const offIndexUpdated = window.aiOffice.onIndexUpdated?.(() => refreshCorpus())
    // the desktop loop's first manifest snapshot; tab changes re-pull so the
    // read tools follow what is actually open (sends refresh it again too)
    refreshAppManifest()
    // the browser skill's gate starts from the same tab list snapshot; the
    // surface context starts from its own pull (the loop's prompt reads it)
    refreshBrowserTabs()
    void refreshSurfaceTabs(true)
    const offTabsChanged = window.aiOfficeTabs?.onChanged(() => {
      refreshAppManifest()
      refreshBrowserTabs()
      void refreshSurfaceTabs(false)
    })
    refreshSettings()
    void window.aiOffice
      .aiGskStatus()
      .then((status) => setGskEmail(status.loggedIn ? (status.email ?? '') : null))
      .catch(() => undefined)
    const cliSkill = createCliSkill({
      context: () => cliContextRef.current,
      run: (request) =>
        window.aiOffice.kbRunCli(activeChatRef.current, {
          ...request,
          sources: availableAttachments().map((a) => a.path),
        }),
    })
    const filesSkill = createAttachmentsSkill({
      list: availableAttachments,
      read: async (path, offset, maxChars) => {
        const result = await window.aiOffice.readAttachment(path, offset, maxChars)
        if (!result.ok) throw new Error(result.error ?? 'read failed')
        return {
          text: result.text ?? '',
          totalChars: result.totalChars ?? 0,
          offset: result.offset ?? 0,
        }
      },
      pathsInContext: true,
    })
    const docSkill = createDocumentSkill({
      create: (request) => window.aiOffice.kbCreateDocument(request),
      alsoSaves: [RUN_GENOFFICE_TOOL],
    })
    // the file write powers (read/write/search/delete): edit_file patches an in-scope text
    // file (risk:'high' — the card, session-allowable), delete_file moves one
    // to the OS trash (risk:'always-ask' — the card every single time). The
    // deleteFile dep's `confirmed` flag is a RENDERER-ASSERTED marker: it says
    // the call left the loop's gated executor (the code path the card
    // allowed) — an honest code-path guard, not proof against a compromised
    // renderer (the one-confirm policy the user chose; see kb:delete-file)
    const fileOpsSkill = createFileOpsSkill({
      // the skill's camelCase request maps onto the channel's snake_case
      // shape (the same field names the model's tool input uses)
      editFile: (request) =>
        window.aiOffice.kbEditFile({
          path: request.path,
          old_string: request.oldString,
          new_string: request.newString,
          ...(request.replaceAll ? { replace_all: true } : {}),
        }),
      deleteFile: (path) => window.aiOffice.kbDeleteFile({ path, confirmed: true }),
    })
    // the document-agent delegation (W2): one delegated task = one confirm
    // card here; the main side routes it to the active docs tab's headless
    // agent and streams its live status back over document-agent:progress.
    // The run carries the card-time target pin (a tab switch re-asks)
    const documentAgentSkill = createDocumentAgentSkill({
      runAgentTask: (task, options) => {
        const expectedTabId = agentTargetRef.current?.tabId
        agentTargetRef.current = null
        return options?.tabId !== undefined
          ? window.aiOffice.documentAgentRun(task, expectedTabId, options.tabId)
          : window.aiOffice.documentAgentRun(task, expectedTabId)
      },
      // the run's abort signal (Stop mid-task) reaches the sub-agent through
      // the skill's executor calling this
      cancelAgentTask: () => void window.aiOffice.documentAgentCancel(),
      onTaskResult: (result) => {
        if (!result.ok || !result.checkpointId || !result.tabId) return
        const editCount = result.edits?.length ?? 0
        if (editCount === 0) return
        let lastUserText = ''
        for (let i = messagesRef.current.length - 1; i >= 0; i -= 1) {
          const m = messagesRef.current[i]
          if (m?.role === 'user' && m.text.trim()) {
            lastUserText = m.text.trim().replace(/\s+/g, ' ').slice(0, 60)
            break
          }
        }
        const checkpoint: DocCheckpoint = {
          tabId: result.tabId,
          kind: result.kind ?? 'docs',
          title: result.title ?? '',
          checkpointId: result.checkpointId,
          editCount,
          createdAt: Date.now(),
          ...(lastUserText ? { summary: lastUserText } : {}),
        }
        patchLast(
          (last) => ({
            docCheckpoints: [...(last.docCheckpoints ?? []), checkpoint],
          }),
          { sync: true },
        )
        const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
        window.aiOffice?.askRunEvent?.({
          type: 'checkpoint-added',
          ...(runKey ? { sessionKey: runKey } : {}),
          payload: checkpoint,
        })
      },
    })
    // the desktop loop: read-only tools over the other apps' open windows,
    // forwarded to the shell main's app-skill proxy over IPC
    const appSkill = createProxiedAppsSkill({
      manifest: () => appManifestRef.current,
      execute: (tool, input) => window.aiOffice.appSkillExecute(tool, input),
    })
    // the browser skill (W2b): reads and gated actions on the active browser
    // tab's page, forwarded to the shell main's browser-agent over IPC. The
    // fill/click tools declare risk:'high', so they stop at the same
    // confirmTool card as run_genoffice and create_document above — and
    // their executor calls carry the `confirmed` marker (below), so the
    // main-side native dialog never asks a second time behind an answered
    // card
    const browserSkill = createBrowserSkill({
      openTabs: () => browserTabsRef.current,
      readPage: () => browserBridgeCall(BROWSER_READ_PAGE_TOOL, {}) as Promise<BrowserPageRead>,
      screenshotPage: () =>
        browserBridgeCall(BROWSER_SCREENSHOT_TOOL, {}) as Promise<BrowserScreenshot>,
      readAnnotationShot: (id) =>
        browserBridgeCall(BROWSER_READ_ANNOTATION_SHOT_TOOL, {
          id,
        }) as Promise<BrowserAnnotationShot | null>,
      fillField: (selector, value) =>
        // `confirmed` rides the call as the renderer gate's marker (the
        // delete_file precedent): this executor only runs after the loop's
        // confirmTool said yes — the dock's card answered, or the mode /
        // app-session verdict stood behind it — so the main-side native
        // dialog knows the person was already asked exactly once and does
        // not ask again. RENDERER-ASSERTED (a wiring guard, not proof
        // against a compromised renderer); the main-side sender gate and
        // input validation apply regardless
        browserBridgeCall(BROWSER_FILL_FIELD_TOOL, {
          selector,
          value,
          confirmed: true,
        }) as Promise<BrowserActionResult>,
      clickElement: (selector) =>
        browserBridgeCall(BROWSER_CLICK_TOOL, {
          selector,
          confirmed: true,
        }) as Promise<BrowserActionResult>,
      // the new page powers, same bridge, same active-tab routing: the
      // movement/download/history/wait/key/annotation tools forward
      // verbatim (the bridge carries the tool name; main validates and
      // routes), and the fill/click marker above stays exactly where it was
      scrollPage: (direction, amount, selector) =>
        browserBridgeCall(BROWSER_SCROLL_TOOL, {
          ...(direction !== undefined ? { direction } : {}),
          ...(amount !== undefined ? { amount } : {}),
          ...(selector !== undefined ? { selector } : {}),
        }) as Promise<BrowserActionResult>,
      downloadFile: (url, selector) =>
        browserBridgeCall(BROWSER_DOWNLOAD_TOOL, {
          ...(url !== undefined ? { url } : {}),
          ...(selector !== undefined ? { selector } : {}),
        }) as Promise<BrowserDownloadResult>,
      navigateHistory: (action) =>
        browserBridgeCall(
          action === 'back'
            ? BROWSER_GO_BACK_TOOL
            : action === 'forward'
              ? BROWSER_GO_FORWARD_TOOL
              : BROWSER_RELOAD_TOOL,
          {},
        ) as Promise<BrowserActionResult>,
      waitFor: (selector, timeoutMs) =>
        browserBridgeCall(BROWSER_WAIT_FOR_TOOL, {
          ...(selector !== undefined ? { selector } : {}),
          timeoutMs,
        }) as Promise<BrowserActionResult>,
      pressKey: (key) =>
        browserBridgeCall(BROWSER_PRESS_KEY_TOOL, { key }) as Promise<BrowserActionResult>,
      listAnnotations: () =>
        browserBridgeCall(BROWSER_LIST_ANNOTATIONS_TOOL, {}) as Promise<BrowserPageAnnotation[]>,
      clearAnnotations: (url) =>
        browserBridgeCall(BROWSER_CLEAR_ANNOTATIONS_TOOL, {
          ...(url !== undefined ? { url } : {}),
        }) as Promise<BrowserClearAnnotationsResult>,
    })
    // the shell operator skill: the surface context (live, per send) plus the
    // desktop's own actions — open a browser tab, navigate the active one,
    // list/switch tabs, open a local file. UNGATED by design (the reasoning
    // lives in the skill's prompt); the executor rides the same agent channel
    // the browser skill uses, so the main-side sender gate covers it. The
    // open_browser callback seeds the browser skill's live gate the moment a
    // tab exists — the model's next call is usually a read of the page it
    // just opened, and that read must not degrade to "no browser tab"
    const shellSkill = createShellSkill({
      surfaceTabs: () => surfaceTabsRef.current,
      viewer: () => surfaceRoleRef.current,
      execute: (tool, input) => browserBridgeCall(tool, input),
      onBrowserTabOpened: (tabId) => {
        if (!browserTabsRef.current.some((tab) => tab.id === tabId)) {
          browserTabsRef.current = [
            ...browserTabsRef.current,
            { id: tabId, title: '', active: true },
          ]
        }
        refreshBrowserTabs()
        // the surface section re-reads the ref per model request: pull now so
        // the very next turn already describes the tab this one opened
        void refreshSurfaceTabs()
      },
    })

    if (!mirror)
      loopRef.current = new AgentLoop({
        transport: createIpcTransport<AiSettings>({
          onStream: (listener) => window.aiOffice.onAiStream(listener),
          start: (request) => window.aiOffice.aiStream(request),
          cancel: (requestId) => void window.aiOffice?.aiStreamCancel?.(requestId),
          getSettings: () => settingsRef.current as AiSettings,
          unknownErrorText: () => t('askUnknownError'),
        }),
        systemSuffix: () => {
          const custom = piPrefsRef.current.systemPrompt.trim()
          const focusOverride = turnIgnoreActiveTabContextRef.current
            ? '## Active tab focus\nThe user explicitly detached the currently active tab from this turn. Do not assume this request targets that tab unless explicitly named.'
            : ''
          const base = [custom, focusOverride]
            .filter(Boolean)
            .map((part) => `\n\n${part}`)
            .join('')
          return aiReplyStyleSuffix(() => base)
        },
        // the paranoid posture's gate: while the mode answers here, EVERY tool
        // call reaches confirmTool (the gate itself classifies reads and
        // resolves them without a card). A getter read per call, so a mid-
        // session mode flip changes the gate without rebuilding the loop
        confirmAllTools: () => permissionModeRef.current === 'paranoid',
        // The approval gate consults the PERMISSION MODE first, then the
        // app-session allow set, then cards:
        //
        // - auto (full auto): every tool runs — deletion included, whose honest
        //   safety net is the OS trash (delete_file moves files there, so
        //   "fully automatic" is recoverable, not irreversible; the activity
        //   cards still record each run). The card's decision-relevant
        //   summaries (edit sizes, the delegation's target pin) are skipped
        //   with it — there is nothing to decide.
        // - smart (ask when needed, the default): today's matrix — risk:'high' tools
        //   card once per app session (the set is MAIN-side now, so the other
        //   panel mount and the next thread both honor an always-allow),
        //   'always-ask' tools (delete_file) card every single time, reads
        //   never card.
        // - paranoid (always ask): every call with a side effect cards (the risk-
        //   graded ones plus the shell operator's visible acts — see
        //   PARANOID_CARDS_TOOLS); pure reads stay cardless, and the card
        //   offers no always-allow button: the posture says ask every time, so
        //   a button whose grant this mode never consults would be a lie.
        //
        // Before the card parks, the decision-relevant facts the truncated
        // arguments preview cannot be trusted to show get their own line:
        // edit_file's removed/added sizes (the preview caps at 400 chars) and
        // document_agent's target document (pinned for the run).
        confirmTool: async (call, tool) => {
          const mode = permissionModeRef.current
          if (mode === 'auto') {
            if (call.name === DOCUMENT_AGENT_TOOL) agentTargetRef.current = null
            return true
          }
          if (mode === 'paranoid') {
            if (!toolHasSideEffect(call, tool)) return true
            let argsSummary: string | undefined
            if (call.name === EDIT_FILE_TOOL) argsSummary = await editFileArgsSummary(call.input)
            else if (call.name === DOCUMENT_AGENT_TOOL) {
              const requestedTabId =
                typeof call.input.tabId === 'string' && call.input.tabId.trim()
                  ? call.input.tabId.trim()
                  : undefined
              argsSummary = await describeAgentTarget(requestedTabId)
            }
            return confirm.confirm(argsSummary === undefined ? call : { ...call, argsSummary }, {
              sessionAllowable: false,
            })
          }
          // smart: the app-session consult (an absent channel answers false —
          // the card shows, fail closed), never for the destructive grade
          if (tool?.risk !== 'always-ask' && (await sessionAllows(call.name)) === true) {
            if (call.name === DOCUMENT_AGENT_TOOL) agentTargetRef.current = null
            return true
          }
          let argsSummary: string | undefined
          if (call.name === EDIT_FILE_TOOL) {
            argsSummary = await editFileArgsSummary(call.input)
          } else if (call.name === DOCUMENT_AGENT_TOOL) {
            const requestedTabId =
              typeof call.input.tabId === 'string' && call.input.tabId.trim()
                ? call.input.tabId.trim()
                : undefined
            argsSummary = await describeAgentTarget(requestedTabId)
          }
          return confirm.confirm(argsSummary === undefined ? call : { ...call, argsSummary }, {
            sessionAllowable: tool?.risk !== 'always-ask',
          })
        },
        skill: composeSkills('home-ask', '', [
          createKnowledgeBaseSkill({
            listFiles: () => corpusRef.current,
            // the search dep adapts the kb:search answer (bare array or the
            // scoped {hits, notIndexed} object) and feeds the chip's hint; the
            // round scope rides each call the skill attaches
            search: createKbSearchDep(
              (query) => window.aiOffice.kbSearch(query),
              (paths) => setScopeNotIndexed(paths),
              () => scopeRef.current,
            ),
            read: (path, offset, opts) => window.aiOffice.kbRead(path, offset, opts?.scopePaths),
            // the round scope, live: the loop re-reads the prompt and tools
            // before every model request, so the chip governs without a rebuild
            scopePaths: () => scopeRef.current,
            alsoCitable: () => [
              ...docSkill.createdPaths(),
              ...cliSkill.createdPaths(),
              ...availableAttachments().map((a) => a.path),
            ],
          }),
          filesSkill,
          docSkill,
          fileOpsSkill,
          documentAgentSkill,
          cliSkill,
          appSkill,
          browserSkill,
          shellSkill,
        ]),
        events: {
          onText: (text) => {
            const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
            runEventHandlers.onText(text)
            if (!mirror)
              window.aiOffice?.askRunEvent?.({
                type: 'text',
                ...(runKey ? { sessionKey: runKey } : {}),
                payload: text,
              })
          },
          onReasoning: (text) => {
            const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
            runEventHandlers.onReasoning(text)
            if (!mirror)
              window.aiOffice?.askRunEvent?.({
                type: 'reasoning',
                ...(runKey ? { sessionKey: runKey } : {}),
                payload: text,
              })
          },
          onToolExecuted: ({ call, execution }) => {
            const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
            runEventHandlers.onToolExecuted({ call, execution })
            if (!mirror)
              window.aiOffice?.askRunEvent?.({
                type: 'tool-executed',
                ...(runKey ? { sessionKey: runKey } : {}),
                payload: { call, execution },
              })
          },
          onToolStart: (call) => {
            const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
            runEventHandlers.onToolStart(call)
            if (!mirror)
              window.aiOffice?.askRunEvent?.({
                type: 'tool-start',
                ...(runKey ? { sessionKey: runKey } : {}),
                payload: call,
              })
          },
          onDone: () => {
            const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
            runEventHandlers.onDone()
            if (!mirror)
              window.aiOffice?.askRunEvent?.({
                type: 'done',
                ...(runKey ? { sessionKey: runKey } : {}),
                payload: null,
              })
          },
          onUsage: (usage) => {
            const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
            runEventHandlers.onUsage(usage)
            if (!mirror)
              window.aiOffice?.askRunEvent?.({
                type: 'usage',
                ...(runKey ? { sessionKey: runKey } : {}),
                payload: usage,
              })
          },
          onError: (error) => {
            const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
            runEventHandlers.onError(error)
            confirmRef.current.settleAll(false)
            updateBusy(false)
            if (!mirror) {
              window.aiOffice?.askRunEvent?.({
                type: 'error',
                ...(runKey ? { sessionKey: runKey } : {}),
                payload: error,
              })
              publishSnapshot()
            }
          },
        },
      })
    // The document sub-agent's live status: while a document_agent call runs,
    // the main side relays its progress here and the answer's rolling
    // line follows the sub-agent's work (the loop serializes tool calls).
    const offAgentProgress = window.aiOffice.onDocumentAgentProgress?.((event) => {
      if (isActiveRunDetached()) return
      let nextSubAgent: (AgentTaskStatus & { docKind?: string }) | undefined
      patchLast(
        (last) => {
          nextSubAgent = {
            ...event.status,
            ...(event.kind
              ? { docKind: event.kind }
              : last.subAgent?.docKind
                ? { docKind: last.subAgent.docKind }
                : {}),
          }
          return { ...last, subAgent: nextSubAgent }
        },
        { sync: true },
      )
      if (!mirror && nextSubAgent) {
        const runKey = activeRunRef.current?.sessionKey ?? currentSessionKeyRef.current ?? undefined
        window.aiOffice?.askRunEvent?.({
          type: 'subagent-progress',
          ...(runKey ? { sessionKey: runKey } : {}),
          payload: nextSubAgent,
        })
      }
    })
    return () => {
      offTabsChanged?.()
      offIndexUpdated?.()
      offAgentProgress?.()
      streamFlush.dispose()
      loopRef.current?.cancel()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only; the loop reads live refs
  }, [])

  // Chat-standard stick-to-bottom (the previous guard recomputed "at bottom"
  // from the absolute position on every scroll event, so the effect's own
  // programmatic scroll racing a growth spurt silently turned the follow OFF
  // and the list grew with the view parked — see use-stick-to-bottom.ts)
  const stick = useStickToBottom()
  // the React-shaped growth twin: the hook's ResizeObserver catches DOM
  // growth, this catches the transcript model's (and carries the follow in
  // environments without the observer); both funnel into one coalesced scroll
  useEffect(() => {
    stick.notifyGrowth()
  }, [messages]) // eslint-disable-line react-hooks/exhaustive-deps -- the growth signal, not the jump
  // a thread switch / a fresh conversation lands on the latest message: the
  // person opening a thread starts reading at its end, wherever they were in
  // the one they left
  useEffect(() => {
    stick.scrollToLatest()
  }, [threadIdentityKey]) // eslint-disable-line react-hooks/exhaustive-deps -- the thread identity, not the jump

  const finishLast = (): void => {
    if (isActiveRunDetached() && activeRunRef.current) {
      const detached = activeRunRef.current
      activeRunRef.current = null
      if (detached.accText.trim().length > 0) {
        void window.projectApi
          ?.appendChat({ ...detached.ids, role: 'assistant', text: detached.accText })
          .catch(() => undefined)
      }
      window.aiOffice?.askRunEvent?.({
        type: 'done',
        sessionKey: detached.sessionKey,
        payload: null,
      })
      window.aiOffice?.askRunEvent?.({
        type: 'snapshot',
        sessionKey: detached.sessionKey,
        payload: {
          sessionKey: detached.sessionKey,
          projectId: detached.ids.projectId,
          chatId: detached.ids.chatId,
          docPath: detached.docPath,
          messages: [],
          liveRun: null,
          confirmCard: null,
        },
      })
      updateBusy(false)
      return
    }
    activeRunRef.current = null
    // The answer is whole for the first time here; streaming it as it grows
    // would store every intermediate state. The `streaming` guard is what
    // keeps a second finish (Stop, then the loop's own onDone) from storing
    // the same turn twice.
    const last = messagesRef.current[messagesRef.current.length - 1]
    if (!isPiEngineRef.current) {
      if (last?.role === 'assistant' && last.streaming && last.text) {
        persist({ role: 'assistant', text: last.text })
      }
      // the lineage record: a create_document run that succeeded in THIS turn
      // writes "this document came from that task" (the task text + the
      // answer's first line as the outcome), so the doc-bound panel that
      // opens the file later can seed its conversation with it. Fire and
      // forget — a failed record costs the seed, never the conversation.
      const created = pendingLineageRef.current
      if (created) {
        pendingLineageRef.current = null
        const summary =
          last?.role === 'assistant' && last.text
            ? (last.text.split('\n')[0]?.slice(0, 200) ?? '')
            : ''
        void window.aiOffice
          .aiLineageRecord?.({
            path: created.path,
            task: created.task,
            ...(summary ? { summary } : {}),
          })
          .catch(() => undefined)
      }
    } else {
      pendingLineageRef.current = null
    }
    // sync: the finish must repaint now, not on the next frame — Stop and
    // onDone land in the same tick, and busy turns false in the same breath
    patchLast(
      (last) => ({
        streaming: false,
        ...(last.steps ? { steps: sealStreamingSteps(last.steps, Date.now()) } : {}),
      }),
      { sync: true },
    )
    updateBusy(false)
    // Legacy renderer loops publish a settled snapshot; Pi runs own their hub snapshot in main.
    if (!mirror && !isPiEngineRef.current) publishSnapshot()
  }

  stopLocalRunRef.current = () => {
    askSeqRef.current++
    if (isPiEngineRef.current) {
      const activeConfirm = piConfirmRef.current
      if (activeConfirm && activeConfirm.card.outcome === 'awaiting') {
        void window.aiOffice
          ?.piAgentConfirmReply?.({ requestId: activeConfirm.requestId, allowed: false })
          .catch(() => undefined)
      }
      setPiConfirm(null)
      const key = currentSessionKeyRef.current ?? undefined
      if (key) void window.aiOffice?.piAgentAbort?.(key).catch(() => undefined)
      finishLast()
      return
    }
    // a confirmation left open when Stop is pressed counts as denied
    confirmRef.current.settleAll(false)
    loopRef.current?.cancel()
    finishLast()
  }

  const ask = (): Promise<void> => {
    const instruction = draft.trim()
    if (!instruction || busy) return Promise.resolve()
    setDraft('')
    // the person's own send lands the newest message in view at once
    stick.scrollToLatest()
    // skills and files ride with this one question only: the chips clear like the draft does
    const skills = attachedSkills
    setAttachedSkills([])
    const files = attachments
    setAttachments([])
    return askWith(instruction, skills, files)
  }

  /**
   * The lineage seed's context line: the model-facing half of the continuity
   * ("What did you just do?" must answer). English by the scaffold precedent (the
   * browser note's evidence line rides the question in the model's language;
   * the VISIBLE marker is the localized one). The task and outcome are the
   * store's own clamped text.
   */
  const lineageContextLine = (entry: AiLineageEntry): string => {
    const task = entry.task.slice(0, 200)
    const outcome = entry.summary ? ` Outcome: ${entry.summary.slice(0, 200)}` : ''
    return `Document lineage — this document came from the task: "${task}".${outcome}`
  }

  const notice = (text: string): void => {
    setAttachNotice(text)
    window.setTimeout(() => setAttachNotice((cur) => (cur === text ? null : cur)), 5000)
  }

  const mergeAttachments = (result: AttachmentAddResult | null): void => {
    if (!result) return
    if (result.rejected.length > 0) notice(result.rejected.join('; '))
    if (result.accepted.length === 0) return
    setAttachments((prev) => {
      const seen = new Set(prev.map((a) => a.path))
      return [...prev, ...result.accepted.filter((a) => !seen.has(a.path))]
    })
  }

  const addDroppedFiles = async (files: File[]): Promise<void> => {
    const paths: string[] = []
    for (const f of files) {
      const p = window.aiOffice.pathForFile(f)
      if (p) {
        paths.push(p)
        continue
      }
      // a pasted screenshot has no path: the main process saves it to a temp file first
      const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') ?? ''
      mergeAttachments(await window.aiOffice.addPastedImage(await f.arrayBuffer(), ext))
    }
    if (paths.length > 0) mergeAttachments(await window.aiOffice.addAttachmentPaths(paths))
  }

  const removeAttachment = (path: string): void =>
    setAttachments((prev) => prev.filter((a) => a.path !== path))

  /** image attachments go multimodal with the question; a failed read is reported, not fatal */
  const collectImages = async (atts: readonly AttachmentInfo[]): Promise<AgentImage[]> => {
    const images: AgentImage[] = []
    const failures: string[] = []
    for (const att of atts.filter((a) => ATTACHMENT_IMAGE_EXTS.has(a.ext))) {
      try {
        const result = await window.aiOffice.readAttachmentImage(att.path)
        if (result.ok && result.base64 && result.mime) {
          images.push({ base64: result.base64, mime: result.mime })
          continue
        }
        failures.push(result.error ?? t('askImageReadFail', { name: att.name }))
      } catch {
        failures.push(t('askImageReadFail', { name: att.name }))
      }
    }
    if (failures.length > 0) notice(failures.join('; '))
    return images
  }

  /** the attached skills' full text in front of the question; a skill that vanished is skipped.
   * The bodies expand against this panel's own context: APP carries the sidebar's
   * localized label for this surface, LANGUAGE and TODAY follow the UI language,
   * and FILE_NAME/SELECTION are left out — the corpus chat has no document, so
   * those placeholders stay literal in the body. */
  const withSkillBodies = async (instruction: string, names: readonly string[]) => {
    if (names.length === 0) return instruction
    const bodies = await Promise.all(
      names.map(async (name) => {
        try {
          return { name, body: await window.aiOffice.skillText(name) }
        } catch {
          return null
        }
      }),
    )
    return withAttachedSkills(
      instruction,
      bodies.filter((b): b is { name: string; body: string } => b !== null),
      skillContextVars({ lang, app: t('navAsk') }),
    )
  }

  const listSkillsForMenu = async () => {
    const base = (await window.aiOffice.skillsList()).map(({ name, description }) => ({
      name,
      description,
    }))
    if (!isPiEngineRef.current) return base
    const cmds = await window.aiOffice.piAgentListCommands?.().catch(() => piCommandsRef.current)
    if (Array.isArray(cmds)) {
      piCommandsRef.current = cmds
      piCommandNamesRef.current = new Set(cmds.map((c) => c.name))
    }
    const seen = new Set(base.map((item) => item.name))
    const merged = [...base]
    for (const cmd of piCommandsRef.current) {
      if (!seen.has(cmd.name)) {
        seen.add(cmd.name)
        merged.push({
          name: cmd.name,
          description: cmd.description || `/${cmd.name} (${cmd.source})`,
        })
      }
    }
    return merged
  }
  const toggleSkill = (name: string) => {
    if (isPiEngineRef.current && piCommandNamesRef.current.has(name)) {
      setDraft((prev) => (prev.trim() ? `/${name} ${prev}` : `/${name} `))
      requestAnimationFrame(() => composerRef.current?.focus())
      return
    }
    setAttachedSkills((prev) =>
      prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name],
    )
  }

  // Slash palette on the composer: typing `/skill` opens the picker above the
  // textarea; picking one strikes the token from the draft, puts the caret
  // where it stood, and attaches the skill — an attached skill stays attached.
  // For Pi slash commands, insert `/command ` directly instead of adding a chip.
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const slash = useAiSlash({
    lang,
    listSkills: listSkillsForMenu,
    inputRef: composerRef,
    value: draft,
    onAttachSkill: (name, { start, end }) => {
      if (isPiEngineRef.current && piCommandNamesRef.current.has(name)) {
        const inserted = `/${name} `
        setDraft(draft.slice(0, start) + inserted + draft.slice(end))
        requestAnimationFrame(() => {
          const ta = composerRef.current
          if (!ta) return
          const caretPos = start + inserted.length
          ta.focus()
          ta.setSelectionRange(caretPos, caretPos)
        })
        return
      }
      setDraft(draft.slice(0, start) + draft.slice(end))
      setAttachedSkills((prev) => (prev.includes(name) ? prev : [...prev, name]))
      requestAnimationFrame(() => {
        const ta = composerRef.current
        if (!ta) return
        ta.focus()
        ta.setSelectionRange(start, start)
      })
    },
  })

  // The browser's "ask AI about this" entry (W2a): an annotation push parks
  // here as a draft question. Park semantics — nothing sends itself; the card
  // above the composer shows what was marked (with the element's XPath and,
  // when the capture succeeded, its pin-time screenshot), the draft carries
  // the scaffolded question plus the evidence line, and the composer takes the
  // focus so the next keystroke finishes it. t reaches a mount-only listener
  // through a ref (t is not referentially stable, and a language switch
  // mid-session must still localize the next scaffold).
  const tRef = useRef(t)
  tRef.current = t

  useEffect(() => {
    const off = window.aiOffice?.onBrowserAskAbout?.((raw) => {
      const note = normalizeBrowserAskAbout(raw)
      if (!note) return
      setBrowserNote(note)
      setBrowserNoteShot(null)
      const id = note.id
      if (id && note.shotPath) {
        void readBrowserNoteShot(id).then((shot) => {
          if (shot) setBrowserNoteShot({ id, shot })
        })
      }
      const scaffold = [
        tRef.current('askBrowserNoteDraft', browserAskScaffoldParams(note)),
        browserAskEvidenceSuffix(note),
      ]
        .filter(Boolean)
        .join('\n')
      browserScaffoldRef.current = scaffold
      setDraft(scaffold)
      composerRef.current?.focus()
    })
    return off
  }, [])

  /** the card's ×: drop the parked annotation, the scaffold and the shot with it */
  const dismissBrowserNote = (): void => {
    setBrowserNote(null)
    setBrowserNoteShot(null)
    if (browserScaffoldRef.current && draft === browserScaffoldRef.current) setDraft('')
    browserScaffoldRef.current = ''
  }

  // Esc's ladder (P1-4), the mirrors it reads at event time so the window
  // listener is not re-armed on every keystroke: the live draft, the parked
  // note it may belong to, and the host's collapse verb.
  const draftRef = useRef(draft)
  draftRef.current = draft
  const browserNoteRef = useRef(browserNote)
  browserNoteRef.current = browserNote
  const onEscapeCollapseRef = useRef(onEscapeCollapse)
  onEscapeCollapseRef.current = onEscapeCollapse
  /** Esc handling is armed only when a host passed the collapse verb */
  const escapeCollapseArmed = onEscapeCollapse !== undefined
  useEffect(() => {
    if (!escapeCollapseArmed) return
    const onKeyDown = (event: KeyboardEvent): void => {
      // anything that already consumed the key owns it — the composer's
      // Esc-stop while a run streams calls preventDefault, and the slash
      // palette stops propagation before the key ever bubbles this far
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      if (draftRef.current.trim() !== '') {
        // the parked annotation follows its scaffold out — the card's own ×
        // keeps the card and its draft in step, and so does this
        if (browserNoteRef.current !== null && draftRef.current === browserScaffoldRef.current) {
          setBrowserNote(null)
          setBrowserNoteShot(null)
        }
        browserScaffoldRef.current = ''
        setDraft('')
        return
      }
      onEscapeCollapseRef.current?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [escapeCollapseArmed])

  // Retry and other programmatic turns: the composer draft is not theirs to clear
  const askWith = async (
    instruction: string,
    skills: readonly string[] = [],
    files: readonly AttachmentInfo[] = [],
    ignoreActiveTabContextArg?: boolean,
  ): Promise<void> => {
    // loop.busy closes the same-tick race the React state leaves open: a second
    // Enter before busy re-renders would otherwise queue a second run whose
    // streaming bubble the first run's patches would land on
    if (!instruction || busy || loopRef.current?.busy) return
    const ignoreActiveTabContext =
      ignoreActiveTabContextArg ?? focusContextDismissedRef.current
    turnIgnoreActiveTabContextRef.current = ignoreActiveTabContext
    if (!mirror) updateBusy(true)
    refreshSettings()
    // the lineage record's task half: the person's raw question this run answers
    runInstructionRef.current = instruction
    const claimedDocPath = claimedDocPathRef.current
    const lineageSeed =
      claimedDocPath !== null &&
      docLineageRef.current &&
      messagesRef.current.length === 0 &&
      !seededDocPathsRef.current.has(claimedDocPath)
        ? (seededDocPathsRef.current.add(claimedDocPath), lineageContextLine(docLineageRef.current))
        : null
    const question = lineageSeed ? `${lineageSeed}\n${instruction}` : instruction
    if (isPiEngineRef.current) {
      if (files.length > 0) {
        const seen = new Set(sentAttachmentsRef.current.map((a) => a.path))
        sentAttachmentsRef.current = [
          ...sentAttachmentsRef.current,
          ...files.filter((a) => !seen.has(a.path)),
        ]
      }
      const seq = ++askSeqRef.current
      runUsageRef.current = undefined
      runReasoningRef.current = ''
      reasoningNeedsBreakRef.current = false
      setPiConfirm(null)
      setPiNotice(null)
      updateBusy(true)

      const note = browserNote
      const noteId = note?.id
      const noteHasShot = !!(note?.shotPath && noteId)
      const cachedShot =
        noteHasShot && browserNoteShot?.id === noteId ? browserNoteShot.shot : null
      setBrowserNote(null)
      setBrowserNoteShot(null)
      browserScaffoldRef.current = ''

      const ids = chatIdsRef.current ?? { projectId: 'default', chatId: activeChatRef.current }
      const sessionKey = currentSessionKeyRef.current ?? sessionKeyOf(ids.projectId, ids.chatId)
      const isSlashCmd = instruction.trim().startsWith('/')

      mutateMessages((prev) => [
        ...prev,
        {
          role: 'user',
          text: instruction,
          toolNotes: [],
          artifacts: [],
          ...(skills.length > 0 ? { skills: [...skills] } : {}),
          ...(files.length > 0 ? { attachments: [...files] } : {}),
        },
        {
          role: 'assistant',
          text: '',
          toolNotes: [],
          steps: [],
          activities: [],
          artifacts: [],
          streaming: true,
        },
      ])
      window.aiOffice?.askRunEvent?.({
        type: 'user-message',
        sessionKey,
        payload: { role: 'user', text: instruction },
      })

      try {
        const readNoteImage = async (): Promise<AgentImage | null> => {
          if (!noteHasShot) return null
          const shot = cachedShot ?? (noteId ? await readBrowserNoteShot(noteId) : null)
          if (shot === null) {
            notice(t('askImageReadFail', { name: browserAskLabelOf(note!) }))
            return null
          }
          return { base64: shot.base64, mime: shot.mime }
        }
        const [images, noteImage] = await Promise.all([collectImages(files), readNoteImage()])
        if (askSeqRef.current !== seq) return
        const allImages = noteImage ? [...images, noteImage] : images
        const result = await window.aiOffice?.piAgentPrompt?.({
          sessionKey,
          projectId: ids.projectId,
          chatId: ids.chatId,
          docPath: claimedDocPathRef.current,
          instruction,
          ...(skills.length > 0 ? { skills: [...skills] } : {}),
          ...(files.length > 0 ? { attachments: [...files] } : {}),
          ...(allImages.length > 0 ? { images: allImages } : {}),
          ...(scopeRef.current.length > 0 ? { scopePaths: [...scopeRef.current] } : {}),
          ...(lineageSeed ? { lineageSeed } : {}),
          lang,
          ignoreActiveTabContext,
          focusedTabId: focusedSurfaceTabRef.current?.id ?? null,
        })
        if (askSeqRef.current !== seq) return
        if (!result) {
          runEventHandlers.onError('Pi Agent IPC bridge is unavailable')
          updateBusy(false)
          return
        }
        if (!result.ok) {
          const tail = messagesRef.current[messagesRef.current.length - 1]
          if (tail?.role === 'assistant' && !tail.isError && !tail.error) {
            runEventHandlers.onError(result.error ?? tRef.current('askUnknownError'))
          }
          updateBusy(false)
          return
        }
        if (result.commandHandled && result.commandOutput) {
          const tail = messagesRef.current[messagesRef.current.length - 1]
          if (tail?.role === 'assistant' && tail.text.trim().length === 0) {
            patchLast(
              (last) => {
                const steps = sealStreamingSteps(
                  appendTextStep(hydrateTimelineSteps(last), result.commandOutput!, Date.now()),
                  Date.now(),
                )
                return {
                  steps,
                  text: deriveCombinedText(steps, result.commandOutput!),
                  streaming: false,
                }
              },
              { sync: true },
            )
          }
        }
        const settled = messagesRef.current[messagesRef.current.length - 1]
        if (settled?.role === 'assistant' && settled.streaming) {
          finishLast()
        } else {
          updateBusy(false)
        }
        if (!isSlashCmd && window.projectApi) {
          void refreshThreads(window.projectApi)
        }
      } catch (err) {
        if (askSeqRef.current === seq) {
          runEventHandlers.onError(err instanceof Error ? err.message : String(err))
          updateBusy(false)
        }
      }
      return
    }
    if (mirror) {
      updateBusy(true)
      setRemoteConfirmCard(null)
      setRemoteConfirmPending(false)
      const currentIds = chatIdsRef.current
      const targetSession = currentIds
        ? {
            projectId: currentIds.projectId,
            chatId: currentIds.chatId,
            docPath: claimedDocPathRef.current,
          }
        : undefined
      // the single executor is Home's loop: forward the question there — the
      // mirror never runs its own. The turn lands back through the pub/sub
      // events (user-message + the run's stream).
      void window.aiOffice.askRunQuestion?.({
        text: question,
        seq: ++askSeqRef.current,
        origin: 'palette',
        ...(targetSession ? { targetSession } : {}),
        ...(ignoreActiveTabContext ? { ignoreActiveTabContext: true } : {}),
      })
      return
    }
    if (files.length > 0) {
      const seen = new Set(sentAttachmentsRef.current.map((a) => a.path))
      sentAttachmentsRef.current = [
        ...sentAttachmentsRef.current,
        ...files.filter((a) => !seen.has(a.path)),
      ]
    }
    const seq = ++askSeqRef.current
    runUsageRef.current = undefined
    runReasoningRef.current = ''
    reasoningNeedsBreakRef.current = false
    // a new run owns the stream: the previous answer's confirm card is history
    confirm.clear()
    // freshly starred files are answerable this very turn; so are documents
    // opened while the panel sat idle (the desktop loop's read tools)
    refreshAppManifest()
    // a browser tab opened mid-conversation flips the browser tools in on the
    // next model request: the snapshot must be as fresh as the manifest's
    refreshBrowserTabs()
    // the surface context rides this send: the pull is awaited below (with
    // the corpus and the images) so the loop's very first model request
    // already reads the surface as it is now, not as the last send saw it
    const surfaceFresh = refreshSurfaceTabs()
    // the parked annotation question is answered by this send: the card goes,
    // with it the scaffold (the question text itself already carries the
    // content and the evidence line). The note's pin-time shot survives the
    // clear — it becomes this question's image, read below.
    const note = browserNote
    const noteId = note?.id
    const noteHasShot = !!(note?.shotPath && noteId)
    const cachedShot = noteHasShot && browserNoteShot?.id === noteId ? browserNoteShot.shot : null
    setBrowserNote(null)
    setBrowserNoteShot(null)
    browserScaffoldRef.current = ''
    try {
      const files = await window.aiOffice.kbList()
      corpusRef.current = files
      setCorpusCount(files.length)
    } catch {
      // keep the mount snapshot
    }
    if (askSeqRef.current !== seq) return
    // a question about an attached file needs no starred corpus; a scoped ask
    // runs even against an empty listing — the selection is the corpus, and
    // the model's own search (plus the chip's not-indexed hint) is what tells
    // the reader which of the selected files the index actually covers. An
    // open browser tab answers too: the browser skill is a corpus of its own
    // (read_page, screenshot_page), so a web question must reach the loop
    // even with nothing indexed
    if (
      corpusRef.current.length === 0 &&
      availableAttachments().length === 0 &&
      scopeRef.current.length === 0 &&
      browserTabsRef.current.length === 0 &&
      docIdentityRef.current === null
    ) {
      // the scope says which empty this is: nothing starred yet, an empty
      // folders list, folders chosen whose files are not answerable yet, or
      // an index that has not scanned anything yet
      const guidance = t(
        scopeKey(
          'askEmptyCorpus',
          kbFoldersChosen ? 'askEmptyCorpusFoldersEmpty' : 'askEmptyCorpusFolders',
          'askEmptyCorpusHint',
        ),
      )
      mutateMessages((prev) => [
        ...prev,
        { role: 'user', text: question, toolNotes: [], artifacts: [] },
        { role: 'assistant', text: guidance, toolNotes: [], artifacts: [] },
      ])
      persist({ role: 'user', text: question })
      persist({ role: 'assistant', text: guidance })
      updateBusy(false)
      return
    }
    mutateMessages((prev) => [
      ...prev,
      {
        role: 'user',
        text: question,
        toolNotes: [],
        artifacts: [],
        ...(skills.length > 0 ? { skills: [...skills] } : {}),
        ...(files.length > 0 ? { attachments: [...files] } : {}),
      },
      {
        role: 'assistant',
        text: '',
        toolNotes: [],
        steps: [],
        activities: [],
        artifacts: [],
        streaming: true,
      },
    ])
    persist({ role: 'user', text: question })
    try {
      // the evidence pack's image half: the annotation's pin-time shot rides
      // the question as visual input (the same images channel file
      // attachments use). The card's cached read is reused when it is still
      // current; otherwise the restricted id-keyed channel reads it now —
      // the user may have hit Enter before the park's read resolved.
      const readNoteImage = async (): Promise<AgentImage | null> => {
        if (!noteHasShot) return null
        const shot = cachedShot ?? (noteId ? await readBrowserNoteShot(noteId) : null)
        if (shot === null) {
          notice(t('askImageReadFail', { name: browserAskLabelOf(note!) }))
          return null
        }
        return { base64: shot.base64, mime: shot.mime }
      }
      const [text, images, noteImage] = await Promise.all([
        withSkillBodies(question, skills),
        collectImages(files),
        readNoteImage(),
        // the surface pull lands before the run starts: the loop re-reads the
        // composed prompt per model request, and the first one follows this
        surfaceFresh,
      ])
      if (askSeqRef.current !== seq) return
      if (!mirror) {
        const runIds = chatIdsRef.current
        const runKey =
          currentSessionKeyRef.current ??
          (runIds ? sessionKeyOf(runIds.projectId, runIds.chatId) : activeChatRef.current)
        activeRunRef.current = runIds
          ? {
              sessionKey: runKey,
              ids: runIds,
              docPath: claimedDocPathRef.current,
              accText: '',
            }
          : null
      }
      const handle = loopRef.current!.run(text, noteImage ? [...images, noteImage] : images)
      trackRun(handle, instruction)
    } catch {
      finishLast()
    }
  }

  // Stable identities for the memoized rows' props: the rows must not see a
  // new callback each time the parent re-renders (per token, per settings
  // change), so anything that varies per render reaches them through refs.
  const onOpenPathRef = useRef(onOpenPath)
  onOpenPathRef.current = onOpenPath
  const openPath = useCallback(
    (path: string, text?: string, page?: number) => onOpenPathRef.current(path, text, page),
    [],
  )
  const askWithRef = useRef(askWith)
  askWithRef.current = askWith
  /** a failed artifact's retry re-enters askWith with the rebuilt instruction */
  const retryAsk = useCallback((instruction: string) => void askWithRef.current(instruction), [])
  const fileNav = useMemo(() => createFileNav(openPath), [openPath])

  // the workbench's focus request: each bump (a number larger than the last)
  // lands the caret in the composer — the sidebar's Ask AI item and the dock's
  // own expansion both route through it, so "focus the AI" is one behavior
  const lastFocusSignalRef = useRef(focusSignal ?? 0)
  useEffect(() => {
    const signal = focusSignal ?? 0
    if (signal === lastFocusSignalRef.current) return
    lastFocusSignalRef.current = signal
    composerRef.current?.focus()
  }, [focusSignal])

  // A question routed in from the palette's Ask AI fallback or a deep link: a
  // palette question (the user's own just-typed text) is submitted through the
  // same path as a typed one, while a deep-link question (web-supplied text)
  // parks in the composer draft and waits for an explicit Enter — either way
  // the seq ref consumes each handoff once even though this effect re-runs on
  // every render, and while an answer streams a palette question parks in the
  // composer instead of being dropped (see planPendingAskQuery).
  //
  // A handoff carrying scopePaths (the desktop's multi-select) attaches the
  // round scope before anything else: a submit in the same tick then already
  // asks within the selection, and blank text + a selection parks the chip
  // alone — the panel opens, nothing sends itself, and a draft the user is
  // mid-typing survives the parking (the composer gets the focus).
  const consumedRequestedSeqRef = useRef(0)
  useEffect(() => {
    if (!requestedSession || requestedSession.seq === consumedRequestedSeqRef.current) return
    consumedRequestedSeqRef.current = requestedSession.seq
    onRequestedSessionConsumed?.()
    commitActiveSession(
      {
        projectId: requestedSession.projectId,
        chatId: requestedSession.chatId,
        docPath: requestedSession.docPath ?? null,
      },
      { broadcast: false },
    )
  }, [requestedSession, onRequestedSessionConsumed])

  const consumedQuerySeqRef = useRef(0)
  useEffect(() => {
    const targetSession = pendingQuery?.targetSession
    if (targetSession) {
      const targetKey = sessionKeyOf(targetSession.projectId, targetSession.chatId)
      if (currentSessionKeyRef.current !== targetKey) {
        if (
          !explicitTargetRef.current ||
          sessionKeyOf(explicitTargetRef.current.projectId, explicitTargetRef.current.chatId) !==
            targetKey
        ) {
          commitActiveSession(targetSession)
        }
        return
      }
    }
    const plan = planPendingAskQuery(pendingQuery ?? null, consumedQuerySeqRef.current, busy)
    if (!plan.consume) return
    consumedQuerySeqRef.current = plan.seq
    onPendingQueryConsumed?.()
    if (plan.scopePaths) applyScope(plan.scopePaths)
    if (plan.action === 'submit') {
      void askWith(plan.text, [], [], pendingQuery?.ignoreActiveTabContext)
    } else if (plan.action === 'park') {
      // a scope parking never clobbers a draft the user is already typing:
      // the selection parks as the chip, the half-written question stays
      // theirs, and the composer takes the focus so the next keystroke
      // continues it (an empty draft still takes the parked text itself)
      if (plan.scopePaths && draft.trim() !== '') composerRef.current?.focus()
      else {
        setDraft(plan.text)
        composerRef.current?.focus()
      }
    }
  })

  // the deterministic half of "keep this answer": the question becomes the
  // file name, the answer's markdown the body, same write path as the tool.
  // useCallback + ref reads: the memoized rows receive this as a prop, so its
  // identity must not change per render.
  /** the hover toolbar's copy verb: the raw markdown text onto the clipboard
   *  — true when it landed, false when the clipboard refused (a jsdom, an
   *  http origin): the button's feedback only answers a real copy */
  const copyAnswer = useCallback(async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }, [])

  const saveAnswer = useCallback(
    async (index: number, format: CreateDocumentFormat): Promise<void> => {
      const answer = messagesRef.current[index]
      if (!answer || answer.saved === 'saving') return
      const question = [...messagesRef.current.slice(0, index)]
        .reverse()
        .find((m) => m.role === 'user')
      const title = (question?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
      // patch by identity, not by the captured index: the transcript bound
      // can trim the array while the create-document IPC is in flight (the
      // user may ask a new question during the save — busy is not held), and
      // a stale index would stamp the saved badge onto whichever message
      // slid into that slot while the clicked row stayed stuck on 'saving'
      const patchAt = (saved: AskMessage['saved']): void =>
        mutateMessages((prev) => prev.map((m) => (m === answer ? { ...m, saved } : m)))
      patchAt('saving')
      try {
        const { path } = await window.aiOffice.kbCreateDocument({
          title,
          format,
          content: answer.text,
        })
        patchAt({ path, name: path.split(/[\\/]/).pop() ?? path })
      } catch (error) {
        patchAt({ error: error instanceof Error ? error.message : String(error) })
      }
    },
    [mutateMessages],
  )

  const rollbackToCheckpoint = useCallback(
    async (checkpointId: string): Promise<void> => {
      const plan = checkpointsToRollback(messagesRef.current, checkpointId)
      if (plan.length === 0) return
      const updateCheckpoint = (id: string, patch: Partial<DocCheckpoint>): void => {
        mutateMessages((prev) =>
          prev.map((m) =>
            m.docCheckpoints?.some((cp) => cp.checkpointId === id)
              ? {
                  ...m,
                  docCheckpoints: m.docCheckpoints.map((cp) =>
                    cp.checkpointId === id ? { ...cp, ...patch } : cp,
                  ),
                }
              : m,
          ),
        )
        const runKey = currentSessionKeyRef.current ?? undefined
        window.aiOffice?.askRunEvent?.({
          type: 'checkpoint-updated',
          ...(runKey ? { sessionKey: runKey } : {}),
          payload: { checkpointId: id, ...patch },
        })
      }
      for (const cp of plan) {
        updateCheckpoint(cp.checkpointId, { reverting: true, error: undefined })
        try {
          const res = await window.aiOffice.documentAgentUndo(cp.tabId, cp.checkpointId)
          if (res.ok) {
            updateCheckpoint(cp.checkpointId, { reverting: false, reverted: true, error: undefined })
          } else {
            updateCheckpoint(cp.checkpointId, { reverting: false, error: res.error ?? 'failed' })
            break
          }
        } catch (error) {
          updateCheckpoint(cp.checkpointId, {
            reverting: false,
            error: error instanceof Error ? error.message : String(error),
          })
          break
        }
      }
    },
    [mutateMessages],
  )

  const checkpointTimeline = collectDocCheckpoints(messages)
  const activeCheckpointCount = checkpointTimeline.filter((e) => !e.checkpoint.reverted).length
  const anyReverting = checkpointTimeline.some((e) => e.checkpoint.reverting)

  const hasFiles = (e: React.DragEvent): boolean => e.dataTransfer.types.includes('Files')
  // files dropped on the panel attach to the question; stopPropagation keeps
  // them from Home's drop-to-open bridge and its full-window overlay
  const dropProps = {
    onDragEnter: (e: React.DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      setDragOver(true)
    },
    onDragOver: (e: React.DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!hasFiles(e)) return
      e.stopPropagation()
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
      setDragOver(false)
    },
    onDrop: (e: React.DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      setDragOver(false)
      void addDroppedFiles(Array.from(e.dataTransfer.files))
    },
  }

  return (
    <div
      className={`kb-ask${dragOver ? ' kb-ask-dragover' : ''}`}
      {...dropProps}
      onKeyDownCapture={(e: React.KeyboardEvent) => {
        // AiComposer owns the textarea's onKeyDown, so the palette eats its
        // keys here in the capture phase instead: a consumed Enter must not
        // send the half-typed token. Only the composer's textarea is gated.
        if (e.target !== composerRef.current) return
        // the cast only widens currentTarget, which the palette never reads
        if (slash.onKeyDown(e as React.KeyboardEvent<HTMLTextAreaElement>)) e.stopPropagation()
      }}
    >
      {dragOver && (
        <div className="kb-ask-drop" aria-hidden="true">
          {t('askDropFiles')}
        </div>
      )}
      {(() => {
        // the merged header: ☰ (the library) + the current thread's title +
        // ⋯ (the overflow: the corpus count + the KB-center link) + × (the
        // collapse). The drawer's own head is gone — this one row is the
        // bubble's whole chrome; the new-thread ＋ lives in the library's own
        // header, where the whole thread list already lives, so the verb and
        // its context stay together.
        const scStrings = SESSIONS_CENTER_STRINGS[lang] ?? SESSIONS_CENTER_STRINGS.en
        const count = shownCorpusCount(scopePaths, corpusCount)
        const activeId = claimedChatId ?? activeChat
        const allRows = [...threads.pinned, ...threads.docs, ...threads.other]
        const activeRow = allRows.find((row) => row.chatId === activeId)
        const title = askHeaderTitle(
          activeRow?.hasCustomTitle ? null : effectiveDocPath,
          activeRow?.label ??
            (explicitTarget === null && boundUnsavedTabId
              ? boundUnsavedTitleRef.current
              : undefined),
          t('askThreadNew'),
        )
        const canSwitchSide =
          surfaceRole === 'docked' &&
          activeTabKind !== 'browser' &&
          typeof window.aiOffice?.setAiPanelPrefs === 'function'
        const collapseLeft =
          surfaceRole === 'docked' && activeTabKind !== 'browser' && aiPrefs.side === 'left'
        const handleQuickNewChat = (): void => {
          setHeaderMenuOpen(false)
          setHistoryOpen(false)
          setLibraryOpen(false)
          if (!busyRef.current && messagesRef.current.length === 0) {
            composerRef.current?.focus()
            return
          }
          void startThread().finally(() => {
            composerRef.current?.focus()
          })
        }
        const canResizePresets = typeof window.aiOffice?.setAiDock === 'function'
        const newChatLabel =
          effectiveDocPath || (explicitTarget === null && boundUnsavedTabId)
            ? scStrings.headerNewDocChat
            : scStrings.headerNewChat
        return (
          <div
            className="kb-ask-header"
            onPointerDown={(event) => {
              // the bubble's grab zone: the header's own chrome (never the
              // buttons inside it — their clicks stay clicks). Dragging it
              // carries the pet and the bubble follows its anchor.
              if (!bubbleDragStart || event.button !== 0) return
              const target = event.target as HTMLElement
              if (target.closest('button, input, textarea, a, [role=menu], [role=dialog]')) return
              bubbleDragStart(event)
            }}
          >
            <button
              type="button"
              className="kb-ask-library-button"
              aria-label={t('askLibraryButton')}
              title={t('askLibraryButton')}
              aria-expanded={libraryOpen}
              onClick={libraryOpen ? closeLibrary : openLibrary}
            >
              ☰
            </button>
            <div className="kb-ask-header-title" title={title}>
              {title}
            </div>
            <button
              type="button"
              className="kb-ask-new-button"
              data-testid="kb-ask-new-chat-btn"
              aria-label={newChatLabel}
              title={newChatLabel}
              onClick={handleQuickNewChat}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M8 3.2v9.6M3.2 8h9.6"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            {checkpointTimeline.length > 0 && (
              <div className="kb-ask-history-wrap" ref={historyRef}>
                <button
                  type="button"
                  className="kb-ask-history-button"
                  data-testid="kb-ask-history-btn"
                  aria-label={t('askDocHistoryButton')}
                  title={t('askDocHistoryButton')}
                  aria-expanded={historyOpen}
                  onClick={() => {
                    setHeaderMenuOpen(false)
                    setHistoryOpen((was) => !was)
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M3 4v3.2h3.2M3.3 7.1A5 5 0 1 1 4.1 11"
                      stroke="currentColor"
                      strokeWidth="1.45"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <path
                      d="M8 5.4v2.8l2 1.2"
                      stroke="currentColor"
                      strokeWidth="1.45"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  {activeCheckpointCount > 0 && (
                    <span className="kb-ask-history-badge">{activeCheckpointCount}</span>
                  )}
                </button>
                {historyOpen && (
                  <div
                    className="kb-ask-history-pop"
                    data-testid="kb-ask-history-pop"
                    role="dialog"
                    aria-label={t('askDocHistoryTitle')}
                  >
                    <div className="kb-ask-history-head">{t('askDocHistoryTitle')}</div>
                    <div className="kb-ask-history-list" role="list">
                      {checkpointTimeline.map((entry) => {
                        const cp = entry.checkpoint
                        const timeLabel = cp.createdAt
                          ? new Date(cp.createdAt).toLocaleTimeString(dateLocale, {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : ''
                        return (
                          <div
                            key={cp.checkpointId}
                            className={`kb-ask-history-item${cp.reverted ? ' reverted' : ''}`}
                            data-testid="kb-ask-history-item"
                            role="listitem"
                          >
                            <div className="kb-ask-history-meta">
                              <span className="kb-ask-history-step">
                                {t('askDocHistoryStep', { n: String(entry.stepNumber) })}
                              </span>
                              <span className="kb-ask-history-doc" title={cp.title}>
                                {t('askDocUndoSummary', {
                                  title: cp.title,
                                  n: String(cp.editCount),
                                })}
                              </span>
                              {timeLabel && <span className="kb-ask-history-time">{timeLabel}</span>}
                            </div>
                            {cp.summary && (
                              <div className="kb-ask-history-summary" title={cp.summary}>
                                {cp.summary}
                              </div>
                            )}
                            <div className="kb-ask-history-actions">
                              {cp.reverted ? (
                                <span className="kb-ask-checkpoint-done">
                                  {t('askDocUndoDone')}
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="kb-ask-checkpoint-undo"
                                  data-testid="kb-ask-history-rollback"
                                  disabled={cp.reverting || anyReverting || busy}
                                  onClick={() => void rollbackToCheckpoint(cp.checkpointId)}
                                >
                                  {cp.reverting
                                    ? t('askDocUndoPending')
                                    : entry.laterActiveCount > 0
                                      ? t('askDocHistoryRollbackMulti', {
                                          n: String(entry.laterActiveCount),
                                        })
                                      : t('askDocHistoryRollback')}
                                </button>
                              )}
                              {cp.error && (
                                <span className="kb-ask-checkpoint-error" title={cp.error}>
                                  {t('askDocUndoFailed', { error: cp.error })}
                                </span>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className="kb-ask-header-menu" ref={headerMenuRef}>
              <button
                type="button"
                className="kb-ask-menu-button"
                aria-label={t('askHeaderMenu')}
                title={t('askHeaderMenu')}
                aria-expanded={headerMenuOpen}
                onClick={() => {
                  setHistoryOpen(false)
                  setHeaderMenuOpen((was) => !was)
                }}
              >
                ⋯
              </button>
              {headerMenuOpen && (
                <div className="kb-ask-header-menu-pop" role="menu">
                  {count !== null && count > 0 && (
                    <span className="kb-ask-header-menu-count" role="menuitem">
                      {scopePaths.length > 0
                        ? t('askScopeChip', { n: String(count) })
                        : t('askCorpusCount', { n: String(count) })}
                    </span>
                  )}
                  {onOpenKbCenter && (
                    <button
                      type="button"
                      role="menuitem"
                      className="kb-ask-header-menu-link"
                      onClick={() => {
                        setHeaderMenuOpen(false)
                        onOpenKbCenter()
                      }}
                    >
                      {t('askMenuKbCenter')}
                    </button>
                  )}
                  {onOpenSessionsCenter && (
                    <button
                      type="button"
                      role="menuitem"
                      className="kb-ask-header-menu-link"
                      onClick={() => {
                        setHeaderMenuOpen(false)
                        onOpenSessionsCenter()
                      }}
                    >
                      {(SESSIONS_CENTER_STRINGS[lang] ?? SESSIONS_CENTER_STRINGS.en).libraryManageAll}
                    </button>
                  )}
                  {canResizePresets && (
                    <div className="kb-ask-width-section">
                      <span className="kb-ask-width-label">{scStrings.menuWidthSection}</span>
                      <div className="kb-ask-width-presets">
                        {(
                          [
                            [AI_DOCK_WIDTH_PRESETS.compact, scStrings.widthCompact],
                            [AI_DOCK_WIDTH_PRESETS.standard, scStrings.widthStandard],
                            [AI_DOCK_WIDTH_PRESETS.wide, scStrings.widthWide],
                          ] as const
                        ).map(([presetWidth, label]) => (
                          <button
                            key={presetWidth}
                            type="button"
                            role="menuitem"
                            className="kb-ask-width-preset-btn"
                            onClick={() => {
                              setHeaderMenuOpen(false)
                              void window.aiOffice?.setAiDock?.({ width: presetWidth }).catch(() => undefined)
                            }}
                          >
                            {label} {presetWidth}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
            {canSwitchSide && (
              <AiPanelSideButton
                lang={lang}
                onMove={(side) => window.aiOffice.setAiPanelPrefs({ side })}
              />
            )}
            {onCollapse && (
              <button
                type="button"
                className="kb-ask-collapse-button"
                aria-label={t('dockCollapse')}
                title={t('dockCollapse')}
                onClick={onCollapse}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                  style={collapseLeft ? { transform: 'scaleX(-1)' } : undefined}
                >
                  <path
                    d="M6.2 3.4 10.8 8l-4.6 4.6"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            )}
          </div>
        )
      })()}
      {libraryOpen && (
        <div
          className="kb-ask-library"
          ref={libraryRootRef}
          role="dialog"
          aria-label={t('askThreadsTitle')}
        >
          <div className="kb-ask-library-head">
            <div className="kb-ask-library-title-row">
              {/* the way back: the library covers the whole conversation, so an
                  always-visible affordance beats expecting Esc (which still
                  works) — the mockup's header gains the back chevron on the left */}
              <button
                type="button"
                className="kb-ask-library-back"
                aria-label={t('askLibraryBack')}
                title={t('askLibraryBack')}
                onClick={closeLibrary}
              >
                ‹
              </button>
              <div className="kb-ask-library-title">{t('askThreadsTitle')}</div>
              <button
                type="button"
                className="kb-ask-library-new"
                onClick={() => {
                  startThread()
                  closeLibrary()
                }}
              >
                ＋ {t('askThreadNew')}
              </button>
            </div>
            <input
              type="text"
              className="kb-ask-library-search"
              placeholder={t('askLibrarySearch')}
              value={libraryQuery}
              onChange={(event) => setLibraryQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                // the input's Esc is the search's own: clear it, not the library
                if (event.key === 'Escape' && libraryQuery !== '') {
                  event.stopPropagation()
                  setLibraryQuery('')
                }
              }}
            />
          </div>
          <div className="kb-ask-library-list">
            {(() => {
              const scStrings = SESSIONS_CENTER_STRINGS[lang] ?? SESSIONS_CENTER_STRINGS.en
              const pinnedSplit = filterCurrentDocThreads(threads.pinned, effectiveDocPath)
              const docsSplit = filterCurrentDocThreads(threads.docs, effectiveDocPath)
              const currentDocRows = [...pinnedSplit.currentDoc, ...docsSplit.currentDoc]
              const librarySections: Array<readonly [string, string, readonly LibraryThread[]]> = [
                ...(effectiveDocPath && currentDocRows.length > 0
                  ? [['current-doc', `📄 ${scStrings.libraryCurrentDocSection}`, currentDocRows] as const]
                  : []),
                ['pinned', `📌 ${t('askLibrarySectionPinned')}`, pinnedSplit.otherDocs] as const,
                ['docs', `📄 ${t('askLibrarySectionDocs')}`, docsSplit.otherDocs] as const,
                ['other', `🕘 ${t('askLibrarySectionOther')}`, threads.other] as const,
              ]
              return librarySections.map(([section, heading, sectionRows]) =>
                sectionRows.length > 0 ? (
                  <div key={section} className="kb-ask-library-section">
                    <div className="kb-ask-library-section-head">{heading}</div>
                    {sectionRows.map((thread) =>
                      libraryRenaming?.chatId === thread.chatId ? (
                        <div key={thread.chatId} className="kb-ask-library-row renaming">
                          <span className="kb-ask-library-glyph">
                            {thread.docPath !== undefined ? (
                              <FileBadge
                                ext={thread.docPath
                                  .slice(thread.docPath.lastIndexOf('.') + 1)
                                  .toLowerCase()}
                                size={20}
                              />
                            ) : (
                              '💬'
                            )}
                          </span>
                          <div className="kb-ask-library-rename">
                            <input
                              type="text"
                              autoFocus
                              value={libraryRenaming.draft}
                              onChange={(event) =>
                                setLibraryRenaming({
                                  chatId: thread.chatId,
                                  draft: event.currentTarget.value,
                                })
                              }
                              onKeyDown={(event) => {
                                // the rename's Esc cancels the edit; the
                                // library's close must wait its turn, so the
                                // key stops here
                                event.stopPropagation()
                                if (event.key === 'Enter') {
                                  commitRename(thread.chatId, libraryRenaming.draft)
                                } else if (event.key === 'Escape') {
                                  setLibraryRenaming(null)
                                }
                              }}
                              aria-label={t('askLibraryRename')}
                            />
                            <span className="kb-ask-library-rename-hint">
                              {t('askLibraryRenameHint')}
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div
                          key={thread.chatId}
                          data-chat={thread.chatId}
                          className={`kb-ask-library-row${thread.chatId === (claimedChatId ?? activeChat) ? ' active' : ''}`}
                        >
                          <button
                            type="button"
                            className="kb-ask-library-open"
                            onClick={() => {
                              openThread({
                                chatId: thread.chatId,
                                ...(thread.projectId !== undefined ? { projectId: thread.projectId } : {}),
                                docPath: thread.docPath ?? null,
                              })
                              closeLibrary()
                            }}
                            title={thread.label}
                          >
                            <span className="kb-ask-library-glyph">
                              {thread.docPath !== undefined ? (
                                <FileBadge
                                  ext={thread.docPath
                                    .slice(thread.docPath.lastIndexOf('.') + 1)
                                    .toLowerCase()}
                                  size={20}
                                />
                              ) : (
                                '💬'
                              )}
                            </span>
                            <span className="kb-ask-library-main">
                              <span className="kb-ask-library-row-title">
                                {thread.label}
                                {thread.pinned && (
                                  <span className="kb-ask-library-pin-mark">
                                    {t('askLibraryPinnedMark')}
                                  </span>
                                )}
                              </span>
                              <span className="kb-ask-library-row-meta">
                                {t('askLibraryMessages', { n: String(thread.approxCount) })} ·{' '}
                                {threadTimeAgo(thread.updatedAt, new Date(), t, dateLocale)}
                              </span>
                            </span>
                          </button>
                          <span className="kb-ask-library-actions">
                            <button
                              type="button"
                              aria-label={t('askLibraryRename')}
                              title={t('askLibraryRename')}
                              onClick={() => beginRename(thread)}
                            >
                              ✎
                            </button>
                            <button
                              type="button"
                              aria-label={thread.pinned ? t('askLibraryUnpin') : t('askLibraryPin')}
                              title={thread.pinned ? t('askLibraryUnpin') : t('askLibraryPin')}
                              onClick={() => togglePin(thread)}
                            >
                              📌
                            </button>
                            <button
                              type="button"
                              className="danger"
                              aria-label={t('askThreadDelete', { label: thread.label })}
                              title={t('askThreadDelete', { label: thread.label })}
                              onClick={() => void removeThread(thread.chatId, thread.label)}
                            >
                              🗑
                            </button>
                          </span>
                        </div>
                      ),
                    )}
                  </div>
                ) : null,
              )
            })()}
          </div>
          {onOpenSessionsCenter ? (
            <div className="kb-ask-library-foot-row">
              <div className="kb-ask-library-footnote">{t('askLibraryFootnote')}</div>
              <button
                type="button"
                className="kb-ask-library-manage"
                onClick={() => {
                  closeLibrary()
                  onOpenSessionsCenter()
                }}
              >
                {(SESSIONS_CENTER_STRINGS[lang] ?? SESSIONS_CENTER_STRINGS.en).libraryManageAll}
              </button>
            </div>
          ) : (
            <div className="kb-ask-library-footnote">{t('askLibraryFootnote')}</div>
          )}
        </div>
      )}
      {(liveTasks.length > 0 || interruptedRuns.length > 0) && (
        <div className="kb-ask-tasks" role="region" aria-label={t('askTasksTitle')}>
          <div className="kb-ask-tasks-head">
            <b>{t('askTasksTitle')}</b>
            {interruptedRuns.length > 0 && (
              <button
                type="button"
                className="kb-ask-task-clear"
                onClick={() => void clearInterrupted()}
              >
                {t('askTaskClearAll')}
              </button>
            )}
          </div>
          {liveTasks.map((task) => (
            <div key={task.id} className="kb-ask-task" data-status="running">
              <span className="kb-ask-task-status">{t('askTaskRunning')}</span>
              <span className="kb-ask-task-text" title={task.instruction}>
                {task.instruction}
              </span>
              <button type="button" className="kb-ask-task-stop" onClick={() => stopTask(task.id)}>
                {t('askTaskStop')}
              </button>
            </div>
          ))}
          {interruptedRuns.map((run) => (
            <div key={run.runId} className="kb-ask-task" data-status="interrupted">
              <span className="kb-ask-task-status">{t('askTaskInterrupted')}</span>
              <span className="kb-ask-task-text" title={run.instruction}>
                {run.instruction}
              </span>
              <button
                type="button"
                className="kb-ask-task-stop"
                onClick={() => dismissInterrupted(run.runId)}
              >
                {t('askTaskDismiss')}
              </button>
            </div>
          ))}
          <p className="kb-ask-tasks-note">{t('askTasksNote')}</p>
        </div>
      )}
      <div
        className="kb-ask-thread-wrap"
        onKeyDown={(e) => {
          // End jumps to the latest when the focus is not inside text the
          // key would edit (the composer owns its own keys)
          const target = e.target as HTMLElement
          const editable =
            target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable
          if (e.key === 'End' && !editable) {
            e.preventDefault()
            stick.scrollToLatest()
          }
        }}
      >
        <div className="kb-ask-thread" ref={stick.scrollerRef}>
          <div className="kb-ask-thread-inner" ref={stick.contentRef}>
            {/* the doc-bound empty state: the conversation IS this
                document's thread, so the corpus onboarding gives way to the
                document's own first moves — the suggestion cards (the
                engine's keys, localized labels) and, when the lineage store
                knows the document's AI origin, the visible continuity
                marker (the model-facing half rides the first question as
                the seed) */}
            {messages.length === 0 && effectiveDocPath !== null && (
              <div className="kb-ask-doc-empty">
                {docLineage !== null && (
                  <p className="kb-ask-doc-lineage" data-testid="kb-ask-doc-lineage">
                    {t('askDocLineage', { task: docLineage.task.slice(0, 120) })}
                  </p>
                )}
                <div
                  className="kb-ask-suggestions"
                  role="group"
                  aria-label={t('askDocSuggestTitle')}
                >
                  {docSuggestions.map((suggestion) => (
                    <button
                      key={suggestion.key}
                      type="button"
                      className="kb-ask-suggestion"
                      data-key={suggestion.key}
                      onClick={() => parkSuggestion(suggestion)}
                    >
                      {t(suggestionLabelKey(suggestion))}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.length === 0 && effectiveDocPath === null && corpusCount === 0 && (
              // the never-indexed onboarding: only for a corpus the store
              // itself says is empty — a fresh thread on a healthy corpus
              // takes the neutral welcome below instead
              <div className="kb-ask-hero">
                <div className="kb-ask-hero-icon" aria-hidden="true">
                  <IconBookOpen />
                </div>
                <h3>{t('askTitle')}</h3>
                <p>
                  {t(scopeKey('askHeroTagline', 'askHeroFoldersTagline', 'askHeroIndexedTagline'))}
                </p>
                <div className="kb-ask-steps">
                  <div className="kb-ask-step">
                    <span className="kb-ask-step-num">1</span>
                    <div>
                      <b>
                        {t(
                          scopeKey('askStep1Title', 'askFoldersStep1Title', 'askIndexedStep1Title'),
                        )}
                      </b>
                      <span>
                        {t(scopeKey('askStep1Desc', 'askFoldersStep1Desc', 'askIndexedStep1Desc'))}
                      </span>
                    </div>
                  </div>
                  <div className="kb-ask-step">
                    <span className="kb-ask-step-num">2</span>
                    <div>
                      <b>{t('askStep2Title')}</b>
                      <span>{t('askStep2Desc')}</span>
                    </div>
                  </div>
                  <div className="kb-ask-step">
                    <span className="kb-ask-step-num">3</span>
                    <div>
                      <b>{t('askStep3Title')}</b>
                      <span>{t('askStep3Desc')}</span>
                    </div>
                  </div>
                </div>
                <button
                  className="kb-ask-cta"
                  type="button"
                  onClick={kbScope === 'folders' ? onOpenScopeSettings : onGoToRecents}
                >
                  {kbScope === 'starred' ? <IconStar /> : <IconFolder />}
                  {t(scopeKey('askCtaRecents', 'askCtaScopeSettings', 'askCtaBrowseRecents'))}
                </button>
              </div>
            )}
            {messages.length === 0 && effectiveDocPath === null && corpusCount !== 0 && (
              // a fresh family thread's empty state: the mascot's hello and
              // the suggestion chips — the same park-in-the-composer
              // contract the doc-bound cards play, with the corpus's own
              // first moves instead of a document's. Unknown counts as
              // not-empty (the snapshot may simply not have landed); the
              // never-indexed onboarding above keeps the genuinely-empty
              // corpus for itself
              <div className="kb-ask-hello">
                <div className="kb-ask-hello-bird" aria-hidden="true">
                  <MascotSvg decorative mood="hover" petId={petId} />
                </div>
                <h3>{t('askHelloTitle')}</h3>
                <p>{t(petMetaFor(petId).helloKey)}</p>
                <div className="kb-ask-suggestions" role="group" aria-label={t('askHelloTitle')}>
                  {FAMILY_SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion.key}
                      type="button"
                      className="kb-ask-suggestion"
                      data-key={suggestion.key}
                      onClick={() => setDraft(t(suggestion.promptKey))}
                    >
                      {t(suggestion.labelKey)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <AskMessageRow
                key={i}
                m={m}
                index={i}
                isLast={i === messages.length - 1}
                lang={lang}
                showStreaming={aiPrefs.showStreaming}
                showToolCalls={aiPrefs.showToolCalls}
                showThinking={aiPrefs.showThinking}
                busy={busy}
                fileNav={fileNav}
                // the card is the last row's alone: handing it to history rows
                // would churn their props while a decision is in flight
                confirmCard={
                  i === messages.length - 1 && m.role === 'assistant'
                    ? isPiEngine
                      ? (piConfirm?.card ?? null)
                      : mirror
                        ? remoteConfirmCard
                        : confirm.card
                    : null
                }
                onAllow={
                  isPiEngine
                    ? () => replyPiConfirm(true, false)
                    : mirror
                      ? () =>
                          window.aiOffice?.askRunEvent?.({
                            type: 'confirm-action',
                            ...(currentSessionKeyRef.current
                              ? { sessionKey: currentSessionKeyRef.current }
                              : {}),
                            payload: { action: 'allow' },
                          })
                      : confirm.allow
                }
                onAllowSession={
                  isPiEngine
                    ? () => replyPiConfirm(true, true)
                    : mirror
                      ? () =>
                          window.aiOffice?.askRunEvent?.({
                            type: 'confirm-action',
                            ...(currentSessionKeyRef.current
                              ? { sessionKey: currentSessionKeyRef.current }
                              : {}),
                            payload: { action: 'allow-session' },
                          })
                      : confirm.allowSession
                }
                onDeny={
                  isPiEngine
                    ? () => replyPiConfirm(false, false)
                    : mirror
                      ? () =>
                          window.aiOffice?.askRunEvent?.({
                            type: 'confirm-action',
                            ...(currentSessionKeyRef.current
                              ? { sessionKey: currentSessionKeyRef.current }
                              : {}),
                            payload: { action: 'deny' },
                          })
                      : confirm.deny
                }
                onOpenPath={openPath}
                onRetry={retryAsk}
                onSaveAnswer={saveAnswer}
                onCopyAnswer={copyAnswer}
              />
            ))}
          </div>
        </div>
        {/* the unfollowed reader's way back: only while the view left the
          bottom, the dot says something new landed below, and the click (or
          End) returns to the latest and resumes the follow */}
        {!stick.following && (
          <button
            type="button"
            className={`kb-ask-scroll-latest${stick.hasNew ? ' has-new' : ''}`}
            aria-label={t('askScrollLatest')}
            title={t('askScrollLatest')}
            onClick={stick.scrollToLatest}
          >
            <IconChevronDown />
            {stick.hasNew && <span className="kb-ask-scroll-dot" aria-hidden="true" />}
          </button>
        )}
      </div>
      <AiCheckpointBar lang={lang} />
      {checkpointTimeline.length > 0 && (
        <div
          className="kb-ask-checkpoints"
          data-testid="kb-ask-composer-checkpoints"
          role="list"
        >
          {checkpointTimeline.map((entry) => {
            const cp = entry.checkpoint
            return (
              <div key={cp.checkpointId} className="kb-ask-checkpoint-row" role="listitem">
                <span className="kb-ask-checkpoint-info" title={cp.title}>
                  {t('askDocUndoSummary', { title: cp.title, n: String(cp.editCount) })}
                </span>
                {cp.reverted ? (
                  <span className="kb-ask-checkpoint-done">{t('askDocUndoDone')}</span>
                ) : (
                  <button
                    type="button"
                    className="kb-ask-checkpoint-undo"
                    disabled={cp.reverting || anyReverting || busy}
                    onClick={() => void rollbackToCheckpoint(cp.checkpointId)}
                  >
                    {cp.reverting ? t('askDocUndoPending') : t('askDocUndoBtn')}
                  </button>
                )}
                {cp.error && (
                  <span className="kb-ask-checkpoint-error" title={cp.error}>
                    {t('askDocUndoFailed', { error: cp.error })}
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}
      {gskEmail === null && provider === 'genspark' && (
        <p className="kb-ask-login">{t('askNeedsLogin')}</p>
      )}
      {attachNotice && (
        <p className="kb-ask-notice" role="status">
          {attachNotice}
        </p>
      )}
      {piNotice && (
        <div className="kb-pi-notice" data-level={piNotice.level} role="status">
          <span className="kb-pi-notice-text">{piNotice.message}</span>
          <button
            type="button"
            className="kb-pi-notice-close"
            aria-label={getPiEcosystemStrings(lang).noticeCloseLabel}
            onClick={() => setPiNotice(null)}
          >
            ×
          </button>
        </div>
      )}
      {slash.element}
      <AiComposer
        replyStyleLang={lang}
        value={draft}
        busy={busy}
        placeholder={t('askPlaceholder')}
        hintIdle={t('askHintIdle')}
        hintBusy={t('askHintBusy')}
        setupRequired={aiSetup === 'needed'}
        setupHint={t('askNeedsLogin')}
        sendLabel={t('askSend')}
        stopLabel={t('askStop')}
        ariaLabel={t('askPlaceholder')}
        iconOnly
        textareaRef={composerRef}
        header={
          <>
            {(() => {
              const otherRunningKeys = runningSessionKeys.filter((k) => k !== currentSessionKey)
              if (otherRunningKeys.length === 0) return null
              const sc = SESSIONS_CENTER_STRINGS[lang] ?? SESSIONS_CENTER_STRINGS.en
              const bgKey = otherRunningKeys[0]!
              const colon = bgKey.indexOf(':')
              const bgProjectId = colon > 0 ? bgKey.slice(0, colon) : 'default'
              const bgChatId = colon > 0 ? bgKey.slice(colon + 1) : bgKey
              const allRows = [...threads.pinned, ...threads.docs, ...threads.other]
              const bgRow = allRows.find((r) => r.chatId === bgChatId)
              return (
                <div className="kb-bg-run-banner" data-testid="kb-bg-run-banner" role="status">
                  <span className="kb-bg-run-banner-dot" aria-hidden="true" />
                  <span className="kb-bg-run-banner-text">
                    {sc.backgroundRunBanner}
                    {bgRow?.label ? ` · ${bgRow.label}` : ''}
                  </span>
                  <button
                    type="button"
                    className="kb-bg-run-banner-btn"
                    data-testid="kb-bg-run-jump-btn"
                    onClick={() =>
                      commitActiveSession({
                        projectId: bgRow?.projectId ?? bgProjectId,
                        chatId: bgChatId,
                        docPath: bgRow?.docPath ?? null,
                      })
                    }
                  >
                    {sc.backgroundRunJump}
                  </button>
                </div>
              )
            })()}
            {focusedSurfaceTab !== null && (() => {
              const sc = SESSIONS_CENTER_STRINGS[lang] ?? SESSIONS_CENTER_STRINGS.en
              const allRows = [...threads.pinned, ...threads.docs, ...threads.other]
              const isBrowserFocus = focusedSurfaceTab.kind === 'browser'
              const focusBadgeLabel = isBrowserFocus
                ? sc.focusedContextBrowser
                : activeTabBinding
                  ? sc.focusedContextDoc
                  : sc.focusedContextTab
              const focusTitle =
                focusedSurfaceTab.title?.trim() ||
                (focusedSurfaceTab.filePath
                  ? docNameOf(focusedSurfaceTab.filePath)
                  : focusedSurfaceTab.url || focusBadgeLabel)
              let isSessionBoundToFocused = false
              let docThreadsForFocused: LibraryThread[] = []
              if (activeTabBinding) {
                if (activeTabBinding.filePath) {
                  isSessionBoundToFocused = sameDocPath(effectiveDocPath, activeTabBinding.filePath)
                  docThreadsForFocused = filterCurrentDocThreads(
                    allRows,
                    activeTabBinding.filePath,
                  ).currentDoc
                } else {
                  const tempId = unsavedTabChatId(activeTabBinding.tabId)
                  const curId = claimedChatId ?? activeChat
                  isSessionBoundToFocused = curId === tempId || curId.startsWith(`${tempId}-`)
                  docThreadsForFocused = allRows.filter(
                    (r) => r.chatId === tempId || r.chatId.startsWith(`${tempId}-`),
                  )
                }
              }
              return (
                <div className="kb-focused-context-bar" data-testid="kb-focused-context-bar">
                  {focusContextDismissed ? (
                    <div className="kb-focused-context-detached">
                      <span className="kb-focused-context-detached-text">
                        {sc.focusedContextDetachedHint.replace('{title}', focusTitle)}
                      </span>
                      <button
                        type="button"
                        className="kb-focused-context-restore"
                        data-testid="kb-focused-context-restore-btn"
                        onClick={() => setFocusContextDismissed(false)}
                      >
                        {sc.focusedContextRestore}
                      </button>
                    </div>
                  ) : (
                    <div
                      className="kb-focused-context-chip"
                      data-testid="kb-focused-context-chip"
                      title={focusedSurfaceTab.filePath ?? focusedSurfaceTab.url ?? focusTitle}
                    >
                      <span className="kb-focused-context-kind">{focusBadgeLabel}</span>
                      <span className="kb-focused-context-title">{focusTitle}</span>
                      <button
                        type="button"
                        className="kb-focused-context-dismiss"
                        data-testid="kb-focused-context-dismiss-btn"
                        aria-label={sc.focusedContextDismissTitle}
                        title={sc.focusedContextDismissTitle}
                        onClick={() => setFocusContextDismissed(true)}
                      >
                        ×
                      </button>
                    </div>
                  )}
                  {activeTabBinding && (
                    <div className="kb-focused-context-actions">
                      {isSessionBoundToFocused ? (
                        <span
                          className="kb-focused-context-bound"
                          data-testid="kb-focused-context-bound"
                        >
                          {sc.focusedContextBoundBadge}
                        </span>
                      ) : docThreadsForFocused.length > 0 ? (
                        <button
                          type="button"
                          className="kb-focused-context-action"
                          data-testid="kb-switch-doc-chat-btn"
                          onClick={() => {
                            const target = docThreadsForFocused[0]!
                            commitActiveSession({
                              projectId: target.projectId ?? libraryProjectIdRef.current ?? 'default',
                              chatId: target.chatId,
                              docPath: target.docPath ?? activeTabBinding.filePath,
                            })
                          }}
                        >
                          {docThreadsForFocused.length > 1
                            ? sc.switchToDocChatCount.replace(
                                '{n}',
                                String(docThreadsForFocused.length),
                              )
                            : sc.switchToDocChat}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="kb-focused-context-action"
                          data-testid="kb-new-doc-chat-btn"
                          onClick={() => void switchToFocusedDocChat(activeTabBinding)}
                        >
                          {sc.newDocChat}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })()}
            {/* the parked "ask AI about this" annotation (W2a): a card-style
                pending draft above the composer; × drops it with its scaffold.
                The evidence pack shows as the element's XPath line and, when
                the capture succeeded, the pin-time screenshot thumbnail. */}
            {browserNote && (
              <div className="kb-ask-browser-note" role="status">
                {browserNoteShot !== null && browserNoteShot.id === browserNote.id && (
                  <img
                    className="kb-ask-browser-note-shot"
                    src={`data:${browserNoteShot.shot.mime};base64,${browserNoteShot.shot.base64}`}
                    alt={browserAskLabelOf(browserNote)}
                    width={browserNoteShot.shot.width}
                    height={browserNoteShot.shot.height}
                  />
                )}
                <span className="kb-ask-browser-note-label">{t('askBrowserNote')}</span>
                <span className="kb-ask-browser-note-text" title={browserAskLabelOf(browserNote)}>
                  {browserAskLabelOf(browserNote)}
                </span>
                <span className="kb-ask-browser-note-url" title={browserNote.url ?? ''}>
                  {browserAskUrlOf(browserNote)}
                </span>
                <button
                  type="button"
                  className="kb-ask-browser-note-clear"
                  aria-label={t('askBrowserNoteClear')}
                  title={t('askBrowserNoteClear')}
                  onClick={dismissBrowserNote}
                >
                  ×
                </button>
                {browserNote.xpath && (
                  <span className="kb-ask-browser-note-xpath" title={browserNote.xpath}>
                    {browserNote.xpath}
                  </span>
                )}
              </div>
            )}
            {/* the round scope: while attached, every ask searches, reads and
                cites within the selection; × drops back to the default corpus */}
            {scopePaths.length > 0 && (
              <div className="kb-ask-scope" role="status">
                <span className="kb-ask-scope-label">
                  {t('askScopeChip', { n: String(scopePaths.length) })}
                </span>
                {scopeNotIndexed && scopeNotIndexed.length > 0 && (
                  <span className="kb-ask-scope-miss" title={scopeNotIndexed.join('\n')}>
                    {t('askScopeNotIndexed', { n: String(scopeNotIndexed.length) })}
                  </span>
                )}
                <button
                  type="button"
                  className="kb-ask-scope-clear"
                  aria-label={t('askScopeClear')}
                  title={t('askScopeClear')}
                  onClick={clearScope}
                >
                  ×
                </button>
              </div>
            )}
            {editorSelection && (
              <div className="kb-selection-chip" role="status">
                <span className="kb-selection-chip-dot" aria-hidden />
                <span className="kb-selection-chip-text">
                  {editorSelection.length > 120
                    ? `${editorSelection.slice(0, 120)}…`
                    : editorSelection}
                </span>
                <button
                  type="button"
                  className="kb-selection-chip-clear"
                  aria-label={t('askScopeClear')}
                  title={t('askScopeClear')}
                  onClick={() => setEditorSelection('')}
                >
                  ×
                </button>
              </div>
            )}
            <AskAttachments
              items={attachments}
              onRemove={removeAttachment}
              removeLabel={t('askRemoveAttachment')}
            />
            <AiSkillChips lang={lang} names={attachedSkills} onRemove={toggleSkill} />
          </>
        }
        footerStart={
          <>
            <AiModelPicker bridge={modelBridge} lang={lang} />
            {/* the global permission mode (auto / smart / paranoid): rendered
                only when the prefs channels exist — a stale preload without
                them would show a chip whose picks persist nowhere. Both
                mounts render this from the same store, so the one posture
                reads the same everywhere */}
            {typeof window.aiOffice.getAiPermissions === 'function' && (
              <AiPermissionModePicker bridge={permissionBridge} lang={lang} />
            )}
            {sessionUsage && <AiUsageChip usage={sessionUsage} session lang={lang} />}
            {isPiEngine && piStatus?.magicContextActive && (
              <span
                className="kb-pi-status-chip"
                data-testid="kb-pi-status-chip"
                title={piStatus.statusText ?? getPiEcosystemStrings(lang).mcStatusChipTitle}
              >
                {getPiEcosystemStrings(lang).mcStatusLabel} · {piStatus.memoryCount ?? 0}
                {piStatus.contextPercent !== null ? ` · ${Math.round(piStatus.contextPercent)}%` : ''}
              </span>
            )}
            <AiSkillsMenu
              lang={lang}
              listSkills={listSkillsForMenu}
              selected={attachedSkills}
              onToggle={toggleSkill}
              onAddFile={() =>
                void window.aiOffice
                  .pickAttachments()
                  .then(mergeAttachments)
                  .catch(() => {})
              }
              onManage={() => void window.aiOffice.openSkillsSettings?.().catch(() => {})}
            />
          </>
        }
        onChange={setDraft}
        onPasteFiles={(files) => void addDroppedFiles(files)}
        onSend={() => void ask()}
        onStop={() => {
          if (isPiEngineRef.current) {
            stopLocalRunRef.current()
            return
          }
          if (mirror) {
            window.aiOffice?.askRunEvent?.({
              type: 'stop',
              ...(currentSessionKeyRef.current ? { sessionKey: currentSessionKeyRef.current } : {}),
              payload: null,
            })
            updateBusy(false)
            return
          }
          stopLocalRunRef.current()
        }}
      />
      {confirmDialog}
    </div>
  )
}

/** open book for the empty-corpus hero (inline, like every Home icon) */
function IconBookOpen(): React.JSX.Element {
  return (
    <svg
      width="26"
      height="26"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 6.8C10.2 5.4 7.9 4.7 5.5 4.7c-.4 0-.8 0-1.2.1v12.9c.4-.1.8-.1 1.2-.1 2.4 0 4.7.7 6.5 2.1 1.8-1.4 4.1-2.1 6.5-2.1.4 0 .8 0 1.2.1V4.8c-.4-.1-.8-.1-1.2-.1-2.4 0-4.7.7-6.5 2.1z" />
      <path d="M12 6.8v12.9" />
    </svg>
  )
}

function IconStar(): React.JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3.6l2.6 5.2 5.8.9-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.6 9.7l5.8-.9z" />
    </svg>
  )
}

/** folder for the indexed-scope empty-corpus CTA (inline, like every Home icon) */
function IconFolder(): React.JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.5 6.8A1.8 1.8 0 0 1 5.3 5h3.4l2 2.4h6A1.8 1.8 0 0 1 18.5 9.2v8A1.8 1.8 0 0 1 16.7 19H5.3a1.8 1.8 0 0 1-1.8-1.8z" />
    </svg>
  )
}

function IconSearch(): React.JSX.Element {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.8-3.8" />
    </svg>
  )
}

function IconFilePlus(): React.JSX.Element {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="12" y1="18" x2="12" y2="12" />
      <line x1="9" y1="15" x2="15" y2="15" />
    </svg>
  )
}

function IconFileText(): React.JSX.Element {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h6" />
    </svg>
  )
}

function IconEdit(): React.JSX.Element {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  )
}

function IconTrash(): React.JSX.Element {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 6h18" />
      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  )
}

/** the scroll-to-latest affordance's glyph: a chevron down in the button's circle */
function IconChevronDown(): React.JSX.Element {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}
