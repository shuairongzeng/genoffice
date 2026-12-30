import { BrowserWindow, ipcMain, Menu, webContents } from 'electron'
import type { MenuItemConstructorOptions, Rectangle, WebContents } from 'electron'

import { HOME_CHANNELS } from '../shared/home-api'
import type {
  AiPanelResizeGeometry,
  AiPanelResizeReport,
  AiPetDragReport,
  AiPetMenuAction,
  AiPetMenuRequest,
  AskActiveSessionTarget,
  AskRunEvent,
  DockHotEdgeReport,
  DockNavIntent,
  DockOpenState,
  HomeTabsState,
  TopBarHotEdgeReport,
  WindowChromeState,
} from '../shared/home-api'
import type { PiAgentConfirmRequest } from '../shared/pi-agent-api'
import {
  createAskRunHub,
  type AskRunHub,
  type PiRunStartInput,
  type StoredChatEntry,
} from './ask-run-hub'
import type { OpenDocumentTab } from '../shared/tabs-api'
import { normalizeAiDock } from '../shared/desktop-geometry'
import { mergeAiPetPrefs } from '../shared/ai-pet-prefs'
import { asDockCustomItem, asDockOpenState, normalizeDockPrefs } from '../shared/dock-prefs'
import { normalizeForwardedAskQuery, type PendingAskQuery } from '../shared/ask-forward'
import { readAiDock, AI_DOCK_KEY } from './ai-dock'
import { AI_PET_KEY, readAiPetPrefs } from './ai-pet-prefs'
import { DOCK_PREFS_KEY, readDockPrefs } from './dock-prefs'
import { AI_PERMISSIONS_KEY, readAiPermissions } from './ai-permissions'
import { asSessionAllowTool, type AiSessionAllows } from './ai-session-allows'
import { asAiPermissionMode, type AiPermissionMode } from '@genoffice/ui/ai-permission-mode'
import type { AiLineageEntry, AiLineageStore } from './ai-lineage'
import { writeAppSetting } from './app-settings'
import {
  notifyRunBegin,
  notifyRunConfirm,
  notifyRunEvent,
  notifyRunFinish,
} from './ask-run-observer'
import type { TabManager } from './tab-manager'

/**
 * The Home workbench's main-process side: the desktop (the Home renderer, the
 * window's persistent base layer) renders the tab strip, the content stage and
 * the docked AI panel itself, so the shell serves its state and actions over
 * IPC instead. The strip's entries include the documents living in their own
 * windows, flagged `detached`, so one list covers everything the person has
 * open.
 */

/** the push interface the shell window installs; `force` re-sends a deduped state */
export interface HomeTabsPush {
  push(force?: boolean): void
}

/**
 * Trigger the installed push — the TabManager's own changes go through its
 * onChanged callback, but detached editor windows open, close and refocus
 * outside it, and their entries ride the same payload.
 */
export function notifyHomeTabsChanged(): void {
  livePush?.push()
}

/** install the push of the live shell window; null tears it down (window closed) */
export function installHomeTabsPush(push: HomeTabsPush | null): void {
  livePush = push
}

let livePush: HomeTabsPush | null = null
let liveAskRunHub: AskRunHub | null = null

export function getLiveAskRunHub(): AskRunHub | null {
  return liveAskRunHub
}

export function broadcastAskRunEventFromMain(payload: AskRunEvent): void {
  liveAskRunHub?.applyPiEvent(payload)
  notifyRunEvent(payload)
}

export function beginPiRunInMain(input: PiRunStartInput): void {
  liveAskRunHub?.beginPiRun(input)
  notifyRunBegin(input)
}

export function markPiUserPersistedInMain(sessionKey: string): void {
  liveAskRunHub?.markPiUserPersisted(sessionKey)
}

export function markPiAssistantPersistedInMain(sessionKey: string): void {
  liveAskRunHub?.markPiAssistantPersisted(sessionKey)
}

export function setPiConfirmInMain(sessionKey: string, req: PiAgentConfirmRequest | null): void {
  liveAskRunHub?.setPiConfirm(sessionKey, req)
  notifyRunConfirm(sessionKey, req)
}

export function finishPiRunInMain(sessionKey: string): void {
  liveAskRunHub?.finishPiRun(sessionKey)
  notifyRunFinish(sessionKey)
}

export function clearAskSessionInMain(sessionKey: string): void {
  liveAskRunHub?.clearSession(sessionKey)
}

/**
 * Collect the pushed state: the shell's tabs with dirtiness resolved (docs
 * needs a renderer round-trip), then the detached editors flagged as their own
 * windows, with the shell's active tab id on top.
 */
export async function collectHomeTabsState(
  manager: TabManager,
  listDetached: () => Promise<OpenDocumentTab[]>,
): Promise<HomeTabsState> {
  const tabs = (await manager.listWithDirty()).map((tab) => ({
    id: tab.id,
    kind: tab.kind,
    title: tab.title,
    ...(tab.faviconUrl ? { faviconUrl: tab.faviconUrl } : {}),
    active: tab.active,
    dirty: tab.dirty ?? false,
    detached: false,
  }))
  const detached = (await listDetached()).map((doc) => ({
    id: doc.id,
    kind: doc.kind,
    title: doc.title,
    active: doc.active,
    dirty: doc.dirty,
    detached: true,
  }))
  const split = typeof manager.getSplitState === 'function' ? manager.getSplitState() : null
  return {
    tabs: [...tabs, ...detached],
    activeId: manager.activeTabId(),
    ...(split ? { split } : {}),
  }
}

/**
 * The push pipeline around collect + send. Two guards keep the renderer's
 * subscription cheap:
 *
 * - latest-wins: only the newest push's snapshot may land, so a slow dirty
 *   round-trip cannot overwrite the state a later change already superseded
 *   (they also resolve out of order)
 * - dedup: a snapshot byte-identical to the last sent one is skipped —
 *   activate/deactivate pairs and title churn collapse to what the renderer
 *   already holds. `force` (a load finished: the renderer just lost its copy
 *   while the state did not change) resets the baseline instead of merely
 *   bypassing it, so a concurrent push landing after it still sends
 */
export function createHomeTabsBroadcaster(deps: {
  collect: () => Promise<HomeTabsState>
  send: (state: HomeTabsState) => void
}): HomeTabsPush {
  let seq = 0
  let lastSent: string | null = null
  return {
    push(force = false) {
      const mine = ++seq
      if (force) lastSent = null
      void deps
        .collect()
        .then((state) => {
          if (mine !== seq) return
          const serialized = JSON.stringify(state)
          if (serialized === lastSent) return
          lastSent = serialized
          deps.send(state)
        })
        .catch(() => {
          // a collect torn down mid-round-trip (window closed) has nothing
          // left to send; the next change pushes again
        })
    },
  }
}

/**
 * The tabs-changed push's dual-target send: the shell window's renderer (the
 * Home strip) AND the drawer overlay's panel copy. The overlay is the
 * drawer's live surface while a document is active, and its doc-bound thread
 * claim follows the SAME tab pushes the strip does — without this, a user
 * opening another document while the drawer stays open left the overlay's
 * panel on the previous document's conversation (the meeting-minutes repro).
 * The same pattern index.ts's aiDockChanged broadcast uses: the overlay's
 * webContents through the pass-through, skipped while it does not exist.
 */
export function tabsChangedDualSend(
  sendToShellRenderer: (channel: string, payload?: unknown) => void,
  overlayWebContents: () => WebContents | undefined,
  extraOverlayWebContents?: () => WebContents | undefined,
): (state: HomeTabsState) => void {
  return (state) => {
    sendToShellRenderer(HOME_CHANNELS.tabsChanged, state)
    const wc = overlayWebContents()
    if (wc && !wc.isDestroyed()) wc.send(HOME_CHANNELS.tabsChanged, state)
    const extraWc = extraOverlayWebContents?.()
    if (extraWc && !extraWc.isDestroyed()) extraWc.send(HOME_CHANNELS.tabsChanged, state)
  }
}

export interface HomeTabsIpcDeps {
  getTabManager: () => TabManager | null
  /** detached editor windows in the open-documents shape (ids are `detached:<n>`) */
  listDetached: () => Promise<OpenDocumentTab[]>
  /** whether the id names a live detached editor window */
  isDetachedTab: (id: string) => boolean
  /** bring a detached editor's window forward; false when the id names none */
  activateDetachedTab: (id: string) => boolean
  /** close a detached editor through its window's own close guard; false when the id names none */
  closeDetachedTab: (id: string) => boolean
}

/**
 * The strip's two actions. Ids are validated the way every tab channel is
 * (non-empty string), then routed by where the tab lives: a shell id switches
 * or closes the shell's tab (the close runs the same unsaved-changes guard as
 * every other close), a `detached:` id brings its window forward or closes it
 * the way its own close button would.
 */
export function registerHomeTabsIpc(deps: HomeTabsIpcDeps): void {
  ipcMain.handle(HOME_CHANNELS.tabsActivate, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) return
    if (deps.isDetachedTab(id)) deps.activateDetachedTab(id)
    else deps.getTabManager()?.activateTab(id)
  })
  ipcMain.handle(HOME_CHANNELS.tabsClose, (_event, id: unknown) => {
    if (typeof id !== 'string' || !id) return
    if (deps.isDetachedTab(id)) {
      deps.closeDetachedTab(id)
      return
    }
    return deps.getTabManager()?.closeTab(id)
  })
}

export interface HomeWorkbenchIpcDeps {
  appSettingsPath: () => string
  getTabManager: () => TabManager | null
  /** the shell window's live content area, for clamping a reported stage rect
   *  inside the window; a degenerate answer ({0,0}) skips the clamp */
  contentBounds: () => { width: number; height: number }
  /**
   * The aiDock-get sender gate: true for the webContents that may learn the
   * drawer's state — the shell window's own renderer, its overlay views and
   * its tab views. A DETACHED editor window (its own BrowserWindow) answers
   * false, so its `getAiDockState` reads null and its hosted AI slot never
   * reserves space nothing will fill. Absent (tests, older wirings) keeps
   * today's ungated answer.
   */
  isShellWindowSender?: (sender: WebContents) => boolean
  /**
   * The app-session tool-allow set both panel mounts share (main-side
   * memory, `ai-session-allows.ts`): injected so this module stays testable
   * and the live instance is index.ts's own. Absent keeps the has channel
   * answering false — fail closed, the panel cards.
   */
  sessionAllows?: AiSessionAllows
  /**
   * The AI lineage store (`ai-lineage.ts`): the record channel appends "this
   * document came from an AI task" facts, the get channel answers a path's
   * newest entry for the doc-bound panel's continuity seed. Injected like
   * the session set; absent keeps record failing loudly (a silent no-op
   * would lose lineage without a trace) and get answering null.
   */
  aiLineage?: Pick<AiLineageStore, 'record' | 'lineageFor'>
  /**
   * Route one validated ask-intent handoff to the drawer's live surface
   * (P0-2): the native overlay's panel copy while a document tab is active
   * (main's own truth decides — the renderer's view of the active tab can lag
   * a switch), else back to the shell renderer's own panel. Injected because
   * the routing needs the live window/tab state only index.ts holds.
   */
  forwardAskQuery: (query: PendingAskQuery) => void
  /**
   * Deliver a mirror mount's question to Home's shell renderer ONLY (the
   * single executor's surface): injected because the shell window lives in
   * index.ts.
   */
  sendToShellRenderer: (channel: string, payload?: unknown) => void
  /**
   * The ask-forward sender gate (MED-3): true (now or later) for the
   * webContents the handoff may legitimately come from — the shell window's
   * own renderer and the app-tab renderers whose bridge can summon the
   * drawer. Async because the detached-window enumeration is. Injected
   * because only index.ts holds the live window/tab webContents.
   */
  isTrustedAskSender: (sender: WebContents) => boolean | Promise<boolean>
  /**
   * Route a browser annotation's ask handoff to the overlay's panel copy only
   * (P0-2): the shell renderer already received the original
   * `browser:ask-about` push, so there is nothing to bounce for this one.
   */
  forwardBrowserAskAbout: (note: unknown) => void
  /**
   * Route the panel copy's ready ping (P0-2 delivery) to the overlay:
   * `sender` is the webContents `home:ask-panel-ready` arrived from, and the
   * overlay itself decides by identity whether that is its own live view
   * before flushing anything buffered for it. Injected because only the
   * TabManager (through index.ts) holds the overlay.
   */
  markDrawerOverlayReadyFor: (sender: WebContents) => void
  /**
   * Route a pet-drag surface report (`home:ai-pet-drag`) to the overlay: the
   * sender-identity check and the pet-only mode gate both live there, so a
   * report from any other renderer — or any other state — is a no-op before
   * the view changes. Injected like the ready ping, for the same reason.
   */
  applyDrawerOverlayPetDrag: (sender: WebContents, report: AiPetDragReport) => void
  /** the floating overlay panel's header-drag surface reports (same contract, expanded state) */
  applyDrawerOverlayPanelDrag: (sender: WebContents, report: AiPetDragReport) => void
  /** Handles edge-resize capture surface transitions for the expanded overlay panel. */
  applyDrawerOverlayPanelResize?: (
    sender: WebContents,
    report: AiPanelResizeReport,
  ) => AiPanelResizeGeometry | null
  /**
   * Route the doc-mode dock overlay's hot-edge report to the overlay: the
   * sender identity check and the strip/dock state machine both live there,
   * so a report from any other renderer is a no-op before anything moves.
   */
  reportDockHotEdge: (sender: WebContents, report: DockHotEdgeReport) => void
  /**
   * Route one validated doc-mode dock action: main activates the Home tab and
   * delivers the intent to Home over `home:dock-nav` (the ordering is the
   * wiring's business — the intent first, then the tab rise, the same beat
   * the dock-open write uses). Injected because only index.ts holds the
   * window and the tab manager.
   */
  dockNavAction: (intent: DockNavIntent) => void
  /**
   * Take the dock-nav intent buffered for Home's mount-time pull: answers (and
   * clears) the intent routed while Home's `home:dock-nav` subscription was
   * not yet armed — null when nothing is pending. Injected because the buffer
   * lives where the routing does (index.ts).
   */
  takeDockNavPending: () => DockNavIntent | null
  /**
   * Cache one validated open-target report (Home's `home:dock-open-report`)
   * and push it to the doc-mode overlay's dock renderer: the report feeds
   * the overlay dock's running dots and ends its launch bounce. The
   * sender rides along so the consumer can identity-check it the way
   * reportHotEdge's channel does — only the shell window's own renderer
   * (Home, the surface that owns the targets) may state which are open.
   * Injected because only index.ts holds the overlay view's webContents.
   */
  applyDockOpen: (sender: WebContents, state: DockOpenState) => void
  /**
   * The cached open-target report for the overlay dock's mount-time pull
   * (the all-closed default until Home's first report). Injected with
   * applyDockOpen — the cache lives where the push does.
   */
  takeDockOpen: () => DockOpenState
  /** Read persisted chat turns from the project store for live snapshot catch-up. */
  loadStoredChat?: (projectId: string, chatId: string, limit: number) => readonly StoredChatEntry[]
}

/** longest lineage path/task/summary the record channel accepts (the store caps the task itself) */
const MAX_LINEAGE_PATH_CHARS = 4096
const MAX_LINEAGE_TASK_CHARS = 2000
const MAX_LINEAGE_SUMMARY_CHARS = 1000

/**
 * A lineage record the channel accepts, or null: `{ path, task }` as
 * non-empty bounded strings, `summary` a bounded string when present. The
 * panel's fire-and-forget write means a refusal surfaces as the caught
 * error (the seed is lost, never the conversation); the shape check keeps
 * junk out of the store's JSONL.
 */
function asAiLineageInput(value: unknown): { path: string; task: string; summary?: string } | null {
  if (!value || typeof value !== 'object') return null
  const entry = value as Record<string, unknown>
  if (typeof entry.path !== 'string' || !entry.path.trim()) return null
  if (entry.path.length > MAX_LINEAGE_PATH_CHARS) return null
  if (typeof entry.task !== 'string' || !entry.task.trim()) return null
  if (entry.task.length > MAX_LINEAGE_TASK_CHARS) return null
  if (entry.summary !== undefined && typeof entry.summary !== 'string') return null
  if (typeof entry.summary === 'string' && entry.summary.length > MAX_LINEAGE_SUMMARY_CHARS) {
    return null
  }
  return {
    path: entry.path,
    task: entry.task,
    ...(typeof entry.summary === 'string' && entry.summary ? { summary: entry.summary } : {}),
  }
}

/** a reported content-stage rect, whole-pixel and inside the window; null on anything malformed */
function asStageRect(value: unknown): Rectangle | null {
  if (!value || typeof value !== 'object') return null
  const r = value as Partial<Rectangle>
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const n = r[key]
    if (typeof n !== 'number' || !Number.isFinite(n)) return null
  }
  const rect = {
    x: Math.round(r.x!),
    y: Math.round(r.y!),
    width: Math.round(r.width!),
    height: Math.round(r.height!),
  }
  if (rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0) return null
  return rect
}

/**
 * A pet-drag surface report, whole: an object carrying at least one of the
 * `start`/`end` flags, each a boolean when present. Null on anything else —
 * a dropped report costs the gesture nothing (the surface stays as the last
 * good one), and a report that says nothing is not routed at all. The report
 * carries no coordinates: the drag's math is entirely renderer-side, on the
 * window-wide surface `start` hosts.
 */
function asPetDragReport(value: unknown): AiPetDragReport | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<{ start: unknown; end: unknown }>
  if (raw.start !== undefined && typeof raw.start !== 'boolean') return null
  if (raw.end !== undefined && typeof raw.end !== 'boolean') return null
  const start = raw.start === true
  const end = raw.end === true
  if (!start && !end) return null
  return { ...(start ? { start: true } : {}), ...(end ? { end: true } : {}) }
}

function optionalMenuLabel(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function asAiPetMenuRequest(value: unknown): AiPetMenuRequest | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<AiPetMenuRequest>
  const labels = raw.labels
  if (!labels || typeof labels !== 'object') return null
  const parsed = labels as Partial<AiPetMenuRequest['labels']>
  const toggle = optionalMenuLabel(parsed.toggle)
  const sleep = optionalMenuLabel(parsed.sleep)
  const reset = optionalMenuLabel(parsed.reset)
  if (!toggle || !sleep || !reset) return null
  const feed = optionalMenuLabel(parsed.feed)
  const play = optionalMenuLabel(parsed.play)
  const nextPet = optionalMenuLabel(parsed.nextPet)
  const settings = optionalMenuLabel(parsed.settings)
  return {
    collapsed: raw.collapsed === true,
    sleeping: raw.sleeping === true,
    labels: {
      toggle,
      sleep,
      reset,
      ...(feed ? { feed } : {}),
      ...(play ? { play } : {}),
      ...(nextPet ? { nextPet } : {}),
      ...(settings ? { settings } : {}),
    },
  }
}

/**
 * A hot-edge report, whole: an object carrying at least one of the
 * `enter`/`leave` flags, each a boolean when present. Null on anything else
 * — the state machine must never move on a half-parsed report.
 */
function asDockHotEdgeReport(value: unknown): DockHotEdgeReport | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<{ enter: unknown; leave: unknown }>
  if (raw.enter !== undefined && typeof raw.enter !== 'boolean') return null
  if (raw.leave !== undefined && typeof raw.leave !== 'boolean') return null
  const enter = raw.enter === true
  const leave = raw.leave === true
  if (!enter && !leave) return null
  return { ...(enter ? { enter: true } : {}), ...(leave ? { leave: true } : {}) }
}

function asTopBarHotEdgeReport(value: unknown): TopBarHotEdgeReport | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<{ enter: unknown; leave: unknown; pin: unknown }>
  if (raw.enter !== undefined && typeof raw.enter !== 'boolean') return null
  if (raw.leave !== undefined && typeof raw.leave !== 'boolean') return null
  if (raw.pin !== undefined && typeof raw.pin !== 'boolean') return null
  if (raw.enter === undefined && raw.leave === undefined && raw.pin === undefined) return null
  return {
    ...(typeof raw.enter === 'boolean' ? { enter: raw.enter } : {}),
    ...(typeof raw.leave === 'boolean' ? { leave: raw.leave } : {}),
    ...(typeof raw.pin === 'boolean' ? { pin: raw.pin } : {}),
  }
}

const DEFAULT_WINDOW_CHROME_STATE: WindowChromeState = {
  maximized: false,
  fullScreen: false,
  autoHideEnabled: true,
  autoHideActive: false,
  revealed: false,
}

/** the nav views a dock action may name */
const DOCK_NAV_VIEWS = ['desktop', 'recent', 'starred', 'cloud', 'sessions'] as const
/** the settings sections a dock action may open */
const DOCK_SETTINGS_SECTIONS = ['general', 'plugins'] as const
/** the open targets a dock close action may name (the context menu's Close Tab) */
const DOCK_CLOSE_TARGETS = ['settings', 'templates', 'plugins'] as const
/** the desktop media player actions routed from the doc-mode dock */
const DOCK_PLAYER_ACTIONS = ['show', 'toggle-play', 'next', 'prev', 'mini', 'close'] as const

/**
 * A dock action, whole: the discriminated intent the doc-mode dock's items
 * send. Null on anything else — the routing must never guess a kind from a
 * malformed payload.
 */
function asDockNavIntent(value: unknown): DockNavIntent | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<{
    kind: unknown
    view: unknown
    section: unknown
    target: unknown
    custom: unknown
    action: unknown
  }>
  if (raw.kind === 'nav') {
    if (typeof raw.view !== 'string') return null
    if (!(DOCK_NAV_VIEWS as readonly string[]).includes(raw.view)) return null
    return { kind: 'nav', view: raw.view as (typeof DOCK_NAV_VIEWS)[number] }
  }
  if (raw.kind === 'settings') {
    if (typeof raw.section !== 'string') return null
    if (!(DOCK_SETTINGS_SECTIONS as readonly string[]).includes(raw.section)) return null
    return { kind: 'settings', section: raw.section as (typeof DOCK_SETTINGS_SECTIONS)[number] }
  }
  if (raw.kind === 'templates') return { kind: 'templates' }
  if (raw.kind === 'close') {
    if (typeof raw.target !== 'string') return null
    if (!(DOCK_CLOSE_TARGETS as readonly string[]).includes(raw.target)) return null
    return { kind: 'close', target: raw.target as (typeof DOCK_CLOSE_TARGETS)[number] }
  }
  if (raw.kind === 'custom') {
    // the whole item rides the intent: Home acts on it without waiting for
    // its own prefs pull, so a cold-boot click is never lost
    const custom = asDockCustomItem(raw.custom)
    if (!custom) return null
    return { kind: 'custom', custom }
  }
  if (raw.kind === 'player') {
    if (typeof raw.action !== 'string') return null
    if (!(DOCK_PLAYER_ACTIONS as readonly string[]).includes(raw.action)) return null
    return { kind: 'player', action: raw.action as (typeof DOCK_PLAYER_ACTIONS)[number] }
  }
  return null
}

/**
 * Keep a stage rect inside the window's content area: a report that lands
 * mid-resize (or a renderer racing a fullscreen transition) can describe a
 * rect wider or lower than the window actually is, and the tab manager would
 * bound the document view partly outside it. Over-sized dimensions shrink to
 * the window, then the origin clamps so the rect hugs the edge it overshot
 * rather than dangling past it.
 */
function clampStageRect(rect: Rectangle, window: { width: number; height: number }): Rectangle {
  const width = Math.min(rect.width, window.width)
  const height = Math.min(rect.height, window.height)
  if (width <= 0 || height <= 0) return rect
  return {
    x: Math.min(Math.max(rect.x, 0), window.width - width),
    y: Math.min(Math.max(rect.y, 0), window.height - height),
    width,
    height,
  }
}

/**
 * The drawer, stage and ask-forward channels of the workbench contract:
 *
 * - `home:ai-dock-get`/`home:ai-dock-set`: the prefs the renderer's AI
 *   surface persists (app-settings.json `aiDock`: the overlay drawer's width
 *   and open state, the floating pet's position). The set merges the patch
 *   onto the current prefs, normalizes, persists and answers the effective
 *   value; the write also trips the ai-dock watcher, so a layout still on the
 *   fallback geometry re-fits immediately.
 * - `home:content-rect`: the renderer's measured content-stage rect — the
 *   exact area an embedded document's WebContentsView fills (the embedded
 *   strip's height lives in the renderer's layout, so measuring beats
 *   deriving). Malformed reports are dropped whole; a rect
 *   that overruns the window's current content area is clamped inside it
 *   rather than bounding a document view partly past the window edge.
 * - `home:ask-forward`/`home:browser-ask-about-forward` (P0-2): the
 *   ask-intent handoffs Home forwards while a document tab is active — the
 *   overlay view's panel copy is the only drawer the person can see then.
 *   The handoff is re-validated here (the renderer owns the write path, the
 *   channel is only as trustworthy as any other); the annotation stays raw
 *   because the consuming panel normalizes a page-supplied shape itself, the
 *   same contract the `browser:ask-about` push already carries.
 * - `home:ask-panel-ready` (P0-2 delivery): the overlay view's panel copy
 *   finished booting — its subscriptions (the forwarded asks, the browser
 *   annotations) are armed — so the messages main buffered for that view may
 *   flush. Fire-and-forget like `home:content-rect`; any renderer sharing
 *   the shell preload can send the channel, and the sender's identity,
 *   checked inside the overlay, is what limits the effect to the overlay's
 *   own renderer (another renderer's ping must not arm its flush).
 * - `home:ai-pet-drag`: the overlay's pet-only view reporting its pet drag's
 *   surface transitions — `start` when the gesture begins (main expands the
 *   view to the whole window for its duration: static and window-wide, the
 *   pointer cannot leave it and its client coordinates are its window
 *   position whatever the input device, so the renderer's drag math is exact
 *   for real pointers and synthetic or assistive trajectories alike) and
 *   `end` when it finishes (main re-fits the synced footprint). The report
 *   is validated whole and carries no coordinates; the overlay checks the
 *   sender's identity and, for `start`, the pet-only state before anything
 *   changes. The dragged position persists through the ordinary
 *   `home:ai-dock-set` write, whose watcher re-syncs every copy.
 * - `home:dock-hot-edge`: the doc-mode dock overlay's renderer reporting the
 *   pointer's transitions over its surface — `enter` (from the 3px strip
 *   that is the summon, or from the revealed dock that is the re-enter
 *   cancelling a pending hide) and `leave` (arming the ~250ms grace before
 *   the dock hides back to the strip). Validated whole; the overlay checks
 *   the sender's identity before its state machine moves.
 * - `home:dock-action`: one routed doc-mode dock click (nav view, settings,
 *   templates, a dragged-in custom launcher) — validated whole, then
 *   activated-and-delivered by the injected dep: Home performs the intent
 *   over `home:dock-nav` as the Home tab rises, so the clicked surface is
 *   visible. The ask item never rides this channel; its prefs write is the
 *   drawer overlay's own contract.
 * - `home:dock-nav-pending`: Home's mount-time pull of a routed intent that
 *   beat its `home:dock-nav` subscription (the cold-boot race — main routed
 *   the click while the renderer was still loading, and a push nobody is
 *   listening for is lost). The dep answers the buffered intent once and
 *   clears it; null when nothing is pending.
 * - `home:dock-prefs-get`/`home:dock-prefs-set`: the dock's own settings
 *   (app-settings.json `dockPrefs`: magnify, icon size, strength, auto-hide,
 *   the drag-arranged order, the dragged-in custom launchers). The aiDock
 *   pair's exact shape — the set merges and normalizes the patch, persists,
 *   and answers the effective value; the write trips watchDockPrefs, whose
 *   broadcast re-fits both dock mounts (and re-cuts the overlay's rect for
 *   the new item count).
 * - `home:ai-permissions-get`/`home:ai-permissions-set` and
 *   `home:ai-session-allow-*`: the AI panel's global trust posture. The mode
 *   (auto / smart / paranoid) is one setting for the whole app — persisted
 *   in app-settings.json `aiPermissions`, broadcast to both panel mounts by
 *   the store watcher, and consulted by the panel's confirm gate before any
 *   card. The session-allow pair backs the card's Always allow (this session): the set
 *   lives main-side (one set for both mounts, surviving thread switches,
 *   dying at app restart), the consult runs per gated call (no mirror to go
 *   stale), and a malformed write keeps the stored mode — the trust posture
 *   never flips on noise.
 * - `home:dock-open-report`/`home:dock-open-get`: Home's report of which dock
 *   targets are open (the settings modal, the template gallery, the drawer)
 *   and the doc-mode overlay's mount-time pull of it. The report feeds the
 *   overlay dock's running dots and ends its launch bounce; it is validated
 *   whole and routed to the injected dep WITH ITS SENDER — the consumer
 *   identity-checks it against the shell window's own webContents the way
 *   reportHotEdge's channel does, then caches the state and pushes it to
 *   the overlay view's renderer.
 *
 * Known limitation (accepted): dirtiness is resolved per push, and a
 * document turning dirty or clean all by itself (an edit, an autosave) is not
 * what pushes. The strip's dirty dot therefore lags until the next state
 * change (open/close/activate/title/detach) — real-time re-push was
 * deliberately skipped as not worth the per-keystroke round-trips.
 */
export function registerHomeWorkbenchIpc(deps: HomeWorkbenchIpcDeps): void {
  ipcMain.handle(HOME_CHANNELS.aiDockGet, (event) => {
    // per-sender: the drawer's state is the SHELL window's business — its
    // own renderer, the overlay panel, the tab views it hosts. A detached
    // editor window shares the channel through the docs preload but must not
    // learn the state: its hosted AI slot would reserve space no overlay ever
    // fills (the overlay exists only while a shell tab is active)
    if (deps.isShellWindowSender && !deps.isShellWindowSender(event.sender)) {
      return null
    }
    return readAiDock(deps.appSettingsPath())
  })
  ipcMain.handle(HOME_CHANNELS.aiDockSet, (_event, patch: unknown) => {
    const path = deps.appSettingsPath()
    const current = readAiDock(path)
    const p = (patch ?? {}) as Partial<{
      width: unknown
      collapsed: unknown
      petPos: unknown
      panelPos: unknown
    }>
    const next = normalizeAiDock({
      width: typeof p.width === 'number' && Number.isFinite(p.width) ? p.width : current.width,
      collapsed: typeof p.collapsed === 'boolean' ? p.collapsed : current.collapsed,
      // the field's presence adopts the patch — a petPos of null is "back to
      // the corner", not "keep the stored one"; the normalizer discards a
      // malformed value either way. panelPos follows the same contract.
      petPos: Object.hasOwn(p, 'petPos') ? p.petPos : current.petPos,
      panelPos: Object.hasOwn(p, 'panelPos') ? p.panelPos : current.panelPos,
    })
    writeAppSetting(path, AI_DOCK_KEY, next)
    return next
  })
  ipcMain.on(HOME_CHANNELS.contentRect, (_event, rect: unknown) => {
    const stage = asStageRect(rect)
    if (stage) deps.getTabManager()?.setStageRect(clampStageRect(stage, deps.contentBounds()))
  })
  ipcMain.handle(HOME_CHANNELS.askForward, async (event, raw: unknown) => {
    // sender gate: only the shell's own renderers and the app tabs whose
    // bridge may summon the drawer (openGlobalAi forwards through here) —
    // the channel carries text into the composer, so anything else (a page
    // view) is dropped before the payload is even parsed
    if (!(await deps.isTrustedAskSender(event.sender))) return
    const query = normalizeForwardedAskQuery(raw)
    if (query) deps.forwardAskQuery(query)
  })
  ipcMain.handle(HOME_CHANNELS.browserAskAboutForward, (_event, raw: unknown) => {
    if (typeof raw === 'object' && raw !== null) deps.forwardBrowserAskAbout(raw)
  })
  ipcMain.on(HOME_CHANNELS.askPanelReady, (event) => {
    deps.markDrawerOverlayReadyFor(event.sender)
  })
  ipcMain.on(HOME_CHANNELS.aiPetDrag, (event, raw: unknown) => {
    const report = asPetDragReport(raw)
    if (report) deps.applyDrawerOverlayPetDrag(event.sender, report)
  })
  ipcMain.on(HOME_CHANNELS.askPanelDrag, (event, raw: unknown) => {
    // the same {start,end} shape as the pet drag's reports — only the state
    // gate differs (the expanded floating panel, not the pet-only view)
    const report = asPetDragReport(raw)
    if (report) deps.applyDrawerOverlayPanelDrag(event.sender, report)
  })
  ipcMain.handle(HOME_CHANNELS.askPanelResize, (event, raw: unknown) => {
    const report = asPetDragReport(raw)
    if (!report) return null
    return deps.applyDrawerOverlayPanelResize?.(event.sender, report) ?? null
  })
  ipcMain.handle(HOME_CHANNELS.aiPetMenu, (event, raw: unknown) => {
    const req = asAiPetMenuRequest(raw)
    if (!req) return Promise.resolve<AiPetMenuAction | null>(null)
    return new Promise<AiPetMenuAction | null>((resolve) => {
      let settled = false
      const done = (action: AiPetMenuAction | null): void => {
        if (settled) return
        settled = true
        resolve(action)
      }
      const template: MenuItemConstructorOptions[] = [
        { label: req.labels.toggle, click: () => done('toggle') },
      ]
      const hasInteract = Boolean(req.labels.feed || req.labels.play)
      const hasExtras = hasInteract || Boolean(req.labels.nextPet || req.labels.settings)
      if (hasInteract) {
        template.push({ type: 'separator' })
        if (req.labels.feed) template.push({ label: req.labels.feed, click: () => done('feed') })
        if (req.labels.play) template.push({ label: req.labels.play, click: () => done('play') })
      }
      if (hasExtras) {
        template.push({ type: 'separator' })
      }
      template.push({ label: req.labels.sleep, click: () => done('sleep') })
      if (req.labels.nextPet) {
        template.push({ label: req.labels.nextPet, click: () => done('next-pet') })
      }
      if (req.labels.settings) {
        template.push({ label: req.labels.settings, click: () => done('settings') })
      }
      template.push({ type: 'separator' }, { label: req.labels.reset, click: () => done('reset') })
      const menu = Menu.buildFromTemplate(template)
      const win =
        BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow() ?? undefined
      menu.popup({
        ...(win ? { window: win } : {}),
        // Defer dismissal so a menu item click handler wins when both fire on close
        callback: () => setImmediate(() => done(null)),
      })
    })
  })
  // AI pet preferences (`app-settings.json` under `aiPet`): read normalized,
  // merge partial patches with atomic increment support, and persist so the
  // main-process store watcher broadcasts updates to every surface.
  ipcMain.handle(HOME_CHANNELS.aiPetGet, () => readAiPetPrefs(deps.appSettingsPath()))
  ipcMain.handle(HOME_CHANNELS.aiPetSet, (_event, patch: unknown) => {
    const path = deps.appSettingsPath()
    const current = readAiPetPrefs(path)
    const next = mergeAiPetPrefs(current, patch)
    writeAppSetting(path, AI_PET_KEY, next)
    return next
  })

  /* ── the loop's pub/sub backbone and authoritative session coordinator:
   * Home and Overlay panels synchronize through AskRunHub, while Pi runs
   * maintain live timeline snapshots and monotonic event sequences in main. */
  const askRunHub = createAskRunHub({
    loadStoredChat: deps.loadStoredChat,
    emitToAll: (payload, excludeSender) => {
      for (const wc of webContents.getAllWebContents()) {
        if ((excludeSender && wc === excludeSender) || wc.isDestroyed()) continue
        wc.send(HOME_CHANNELS.askRunEvent, payload)
      }
    },
  })
  liveAskRunHub = askRunHub

  ipcMain.on(HOME_CHANNELS.askRunEvent, (event, payload) => {
    askRunHub.publishEvent(payload as AskRunEvent, event.sender)
  })
  ipcMain.handle(HOME_CHANNELS.askRunSnapshot, (_event, sessionKey?: unknown) => {
    return askRunHub.getSnapshot(typeof sessionKey === 'string' ? sessionKey : undefined)
  })
  ipcMain.handle(HOME_CHANNELS.askActiveSessionGet, () => askRunHub.getActiveState())
  ipcMain.handle(HOME_CHANNELS.askActiveSessionSet, (event, rawTarget: unknown) => {
    const target =
      rawTarget && typeof rawTarget === 'object' ? (rawTarget as AskActiveSessionTarget) : null
    return askRunHub.setActiveSession(target, event.sender)
  })
  // a mirror mount's question: Home's loop is the single executor, so this
  // goes to the shell renderer ONLY — never back into the mirror itself
  ipcMain.handle(HOME_CHANNELS.askRunQuestion, (_event, query) => {
    deps.sendToShellRenderer(HOME_CHANNELS.askRunQuestion, query)
  })
  ipcMain.on(HOME_CHANNELS.dockHotEdge, (event, raw: unknown) => {
    const report = asDockHotEdgeReport(raw)
    if (report) deps.reportDockHotEdge(event.sender, report)
  })
  ipcMain.handle(HOME_CHANNELS.windowChromeState, (): WindowChromeState => {
    return deps.getTabManager()?.getWindowChromeState() ?? DEFAULT_WINDOW_CHROME_STATE
  })
  ipcMain.on(HOME_CHANNELS.topBarHotEdge, (event, raw: unknown) => {
    if (deps.isShellWindowSender && !deps.isShellWindowSender(event.sender)) return
    const report = asTopBarHotEdgeReport(raw)
    if (report) deps.getTabManager()?.reportTopBarHotEdge(report)
  })
  ipcMain.handle(HOME_CHANNELS.dockAction, (_event, raw: unknown) => {
    const intent = asDockNavIntent(raw)
    if (intent) deps.dockNavAction(intent)
  })
  ipcMain.handle(HOME_CHANNELS.dockNavPending, () => deps.takeDockNavPending())
  // the dock's own prefs (Settings > Dock): the aiDock pair's shape — read
  // normalized, set merged-and-clamped, the write tripping the store watcher
  // whose broadcast re-fits both dock mounts
  ipcMain.handle(HOME_CHANNELS.dockPrefsGet, () => readDockPrefs(deps.appSettingsPath()))
  ipcMain.handle(HOME_CHANNELS.dockPrefsSet, (_event, patch: unknown) => {
    const path = deps.appSettingsPath()
    const current = readDockPrefs(path)
    const p = (patch ?? {}) as Partial<{
      magnify: unknown
      baseSize: unknown
      maxScale: unknown
      autoHide: unknown
      order: unknown
      customItems: unknown
    }>
    const next = normalizeDockPrefs({
      magnify: typeof p.magnify === 'boolean' ? p.magnify : current.magnify,
      baseSize: typeof p.baseSize === 'number' ? p.baseSize : current.baseSize,
      maxScale: typeof p.maxScale === 'number' ? p.maxScale : current.maxScale,
      autoHide: typeof p.autoHide === 'boolean' ? p.autoHide : current.autoHide,
      // the field's presence adopts the patch — an explicit empty order is
      // "back to the default arrangement", not "keep the stored one"
      order: Object.hasOwn(p, 'order') ? p.order : current.order,
      // the customs' presence adopts the patch the same way: a remove verb
      // or a reset writes the list it means, a one-field patch (a slider)
      // keeps the stored launchers
      customItems: Object.hasOwn(p, 'customItems') ? p.customItems : current.customItems,
    })
    writeAppSetting(path, DOCK_PREFS_KEY, next)
    return next
  })
  // the AI panel's global permission mode: one posture for the app, persisted
  // in app-settings.json (`aiPermissions`) and broadcast by the store watcher
  // (index.ts) to both panel mounts. The set is a whole-value replace — a
  // mode is a posture, not a mergeable field — and a malformed value keeps
  // the stored mode rather than silently flipping the trust posture
  ipcMain.handle(HOME_CHANNELS.aiPermissionsGet, () => readAiPermissions(deps.appSettingsPath()))
  ipcMain.handle(HOME_CHANNELS.aiPermissionsSet, (_event, raw: unknown): AiPermissionMode => {
    const path = deps.appSettingsPath()
    const current = readAiPermissions(path)
    const effective = asAiPermissionMode(raw) ?? current
    if (effective !== current) writeAppSetting(path, AI_PERMISSIONS_KEY, { mode: effective })
    return effective
  })
  // the app-session tool-allow set: the consult (per gated call — no mirror to
  // go stale) and the record (the confirm card's Always allow (this session)). The set
  // itself is main-side memory (injectable; absent answers false — fail
  // closed, the panel cards)
  ipcMain.handle(HOME_CHANNELS.aiSessionAllowHas, (_event, raw: unknown): boolean => {
    const tool = asSessionAllowTool(raw)
    if (tool === null) return false
    return deps.sessionAllows?.has(tool) ?? false
  })
  ipcMain.handle(HOME_CHANNELS.aiSessionAllowAdd, (_event, raw: unknown): boolean => {
    const tool = asSessionAllowTool(raw)
    if (tool === null) return false
    deps.sessionAllows?.add(tool)
    return true
  })
  // the AI lineage pair: the panel records "this document came from an AI
  // task" when a create_document run succeeds, and the doc-bound panel asks
  // for a path's entry on activation (the continuity seed's source). Input is
  // validated whole — a malformed record is refused, never half-applied; the
  // store's own caps (task length, the `at` stamp) apply past this gate
  ipcMain.handle(HOME_CHANNELS.aiLineageRecord, async (_event, raw: unknown): Promise<void> => {
    const entry = asAiLineageInput(raw)
    if (entry === null) {
      throw new Error(
        'ai-lineage record needs { path, task } as non-empty strings (summary optional)',
      )
    }
    if (!deps.aiLineage) throw new Error('the lineage store is not available')
    await deps.aiLineage.record(entry)
  })
  ipcMain.handle(HOME_CHANNELS.aiLineageGet, (_event, raw: unknown): AiLineageEntry | null => {
    if (typeof raw !== 'string' || !raw.trim()) return null
    return deps.aiLineage?.lineageFor(raw) ?? null
  })
  // Home's open-target report: validated whole (the state machine's
  // consumers — running dots, bounce-ready — must never see a half-parsed
  // report), the sender handed to the injected dep for the identity gate
  // (any renderer sharing the preload could send the channel; only Home's
  // own webContents may speak for the targets)
  ipcMain.on(HOME_CHANNELS.dockOpenReport, (event, raw: unknown) => {
    const state = asDockOpenState(raw)
    if (state) deps.applyDockOpen(event.sender, state)
  })
  ipcMain.handle(HOME_CHANNELS.dockOpenGet, () => deps.takeDockOpen())
}
