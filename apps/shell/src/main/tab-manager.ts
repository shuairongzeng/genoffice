import { basename, extname, join } from 'node:path'
import { realpathSync } from 'node:fs'
import { app, BrowserWindow, shell, WebContentsView } from 'electron'
import type { Rectangle, WebContents } from 'electron'

import {
  appForKind,
  appIsDirty,
  documentApps,
  isPlayableMediaExt,
  mediaFilePathForWebContents,
  type AppCloseGuard,
} from './app-registry'
import type { AiDrawerOverlay } from './ai-drawer-view'
import { createAiSlotTracker, type SlotRectReport } from './ai-slot-tracker'
import type { DockOverlay } from './dock-overlay-view'
import type { TopBarAutoHideController, TopBarOverlay } from './top-bar-overlay-view'
import type { AiDocContent } from '../../../docs/src/shared/ipc'
import { rendererUrl, safeExternalUrl } from '@genoffice/electron-utils'
import { HOME_CHANNELS } from '../shared/home-api'
import type {
  AiPanelResizeGeometry,
  AiPanelResizeReport,
  AiPetDragReport,
  DockHotEdgeReport,
  TopBarHotEdgeReport,
  WindowChromeState,
} from '../shared/home-api'
import {
  aiDockWidth,
  desktopHeaderHeight,
  documentContentBounds,
  normalizeAiDock,
  type AiDockPrefs,
} from '../shared/desktop-geometry'
import { normalizeDockPrefs, type DockPrefs } from '../shared/dock-prefs'
import type { DocumentTabKind, OpenDocumentTab, TabKind, TabSummary } from '../shared/tabs-api'
import { SPLIT_DEFAULT_RATIO, type SplitPaneSide, type SplitState } from '../shared/split-api'
import { COMPARE_CHANNELS, type CompareOpenOptions } from '../shared/compare-api'
import { TERMINAL_CHANNELS, type TerminalOpenTabOpts } from '../shared/terminal-api'
import { isSplitEligibleKind, pickSplitPair } from './split-geometry'
import { clampSplitViewRatio, computeSplitViewLayout, isNarrowSplitViewport, SPLIT_DIVIDER_WIDTH, swapSplitViewPanes } from '../shared/split-view-layout'
import { intersectRect, isSettledRect } from '../shared/tab-drag-geometry'
import { DOCK_ITEM_COUNT, DOCK_SEPARATOR_COUNT } from '../shared/desktop-geometry'
import {
  DEFAULT_IDLE_MS,
  defaultMaxLiveTabs,
  MEMORY_BUDGET_SHARE,
  pickTabsToSleep,
  SLEEP_SWEEP_INTERVAL_MS,
  type SleepPolicy,
} from './tab-hibernation'

/** Editor tabs whose hosted renderer reserves an AI sidebar slot and reports its rect. */
const HOSTED_AI_SLOT_KINDS: ReadonlySet<TabKind> = new Set([
  'docs',
  'sheets',
  'slides',
  'pdf',
  'markdown',
  'html',
  'whiteboard',
])

/** a tab lifted out of the strip with its live view: what "Open in New Window",
 *  tear-off and dock hand back and forth between the shell and a detached window */
export interface DetachedTab {
  view: WebContentsView
  kind: TabKind
  title: string
  filePath?: string
}

interface TabRecord {
  id: string
  kind: TabKind
  /** null for the Home tab — it's rendered by the shell window's own webContents */
  view: WebContentsView | null
  title: string
  filePath?: string
  /** the page's favicon (browser tabs), pushed to the strip entries */
  favicon?: string
  /** chrome-free Present tab: no file, no editor menu or save/export targets */
  present?: boolean
  /** when the tab last became or stopped being the active one */
  lastActiveAt: number
  /** when a sleeping tab was last woken in the background (agents, CLI,
   *  menus): a liveness lease for the sleep clock, not user attention — the
   *  palette's MRU ranks by visits, so a background wake must not stamp
   *  lastActiveAt and steal the "editor the user was last in" answer */
  lastWokenAt?: number
  /** never put to sleep (tab context menu) */
  pinned?: boolean
  /** renderer destroyed to free memory; `view` is null until the tab is shown again */
  dormant?: boolean
  /** true while a dropped Docs tab waits for first load before replacing the previous view */
  loading?: boolean
}

const HOME_ID = 'home'

/**
 * The palette's Ctrl/Cmd+K summon, shared by the shell's tab views and the
 * detached editor windows so the same app behaves the same in both. The
 * chord is only claimed plain: shift/alt variants always belong to the app
 * beneath (Word-style dialog shortcuts), and the plain-⌘K treaty lets an app
 * that ships its own plain binding declare it on its descriptor
 * (`ownsPlainCtrlK` — docs: Word's hyperlink dialog, slides: the AI
 * annotation popover) and keep it — the palette stays reachable through the
 * global hotkey, the tray and Home either way. Control combos arrive as
 * rawKeyDown on Windows, keyDown elsewhere. Returns the listener's disposer.
 */
export function installPaletteSummon(
  wc: WebContents,
  ownsPlainCtrlK: () => boolean,
  summon: () => void,
): () => void {
  const listener = (event: Electron.Event, input: Electron.Input): void => {
    if (input.type !== 'keyDown' && input.type !== 'rawKeyDown') return
    if (!input.control && !input.meta) return
    if (input.shift || input.alt) return
    if (input.key?.toLowerCase() !== 'k') return
    if (ownsPlainCtrlK()) return
    event.preventDefault()
    summon()
  }
  wc.on('before-input-event', listener)
  return () => {
    if (!wc.isDestroyed()) wc.removeListener('before-input-event', listener)
  }
}

/** the live shell tab manager. main/index.ts owns its instance but hands it to
 *  no one; feature IPC modules registered without injected deps (the template
 *  center) reach the tab strip through this instead of a closure there. */
let liveTabManager: { manager: TabManager; window: BrowserWindow } | null = null

/** the shell's current tab manager, or null while the shell window is gone */
export function shellTabManager(): TabManager | null {
  const live = liveTabManager
  return live && !live.window.isDestroyed() ? live.manager : null
}

/**
 * Owns every open tab (Home + docs + sheets) inside the shell's single
 * BrowserWindow. The shell window's own webContents — the Home desktop — is
 * the persistent base layer: it is never replaced or hidden. Document tabs
 * are WebContentsView children laid out inside the desktop's content area
 * (below its header band), so the desktop's header and anything else it
 * renders stay visible around the active document; only the active view is
 * visible at a time. The AI surface no longer docks beside a document: the
 * floating pet overlays the renderer (reserving nothing), and while a
 * document is active the drawer shows through the native overlay view this
 * manager drives (setDrawerOverlay — ai-drawer-view.ts). Home has no view of
 * its own.
 *
 * The browser tab carries a second view (its page) as a sibling of the chrome
 * in this window's contentView — see AppDescriptor.syncView; every parent,
 * bounds or visibility change applied here is followed by syncBrowserPages,
 * which re-anchors and re-fits those pages.
 */
export class TabManager {
  private readonly tabs: TabRecord[] = [
    { id: HOME_ID, kind: 'home', view: null, title: 'GenOffice', lastActiveAt: Date.now() },
  ]
  private activeId: string = HOME_ID
  private nextId = 1
  /** tab whose page entered HTML fullscreen (e.g. slides slideshow) — its view covers the tab strip */
  private htmlFullScreenId: string | null = null
  /** webContents ids whose view must cover the tab strip without HTML fullscreen
   *  (slides show: the window snaps via simpleFullScreen and asks for the bleed
   *  over IPC, since requestFullscreen would animate the native transition) */
  private readonly bleedWcIds = new Set<number>()
  /** the content stage's rect as the Home renderer reported it (home:content-rect);
   *  null until the first report — the computed geometry stands in until then,
   *  and document views are held hidden: the fallback's x/y approximation would
   *  cover the desktop's own chrome for the first frames of a file-argument
   *  launch (see activateTab) */
  private stageRect: Rectangle | null = null
  /** tabs mid unsaved-changes prompt, so a second close click doesn't stack dialogs */
  private readonly closingIds = new Set<string>()
  private closedListener: ((tab: { kind: TabKind; filePath: string }) => void) | null = null
  /** views whose HTML-fullscreen listeners are installed: a view that leaves
   *  for a detached window and docks back must not get a second pair */
  private readonly fullScreenTracked = new WeakSet<WebContentsView>()
  /** pre-warmed view of the app that opens slowest (the sheets renderer: parsing
   *  its bundle and booting Univer is the bulk of a workbook's open time, and the
   *  shell hands the path over after mount anyway) */
  private spareView: WebContentsView | null = null
  private spareViewKind: TabKind | null = null
  private spareViewAttached = false
  private spareViewTimer: ReturnType<typeof setTimeout> | null = null
  /** delayed reveal for dropped Docs tabs so the previous painted tab stays visible until first load */
  private pendingDocsReveal: {
    tabId: string
    visibleTabId: string
    view: WebContentsView
    timer: ReturnType<typeof setTimeout>
    cleanup: () => void
  } | null = null
  /** views that already summon the command palette on Ctrl/Cmd+K */
  private readonly paletteHooked = new WeakSet<WebContents>()
  private split: SplitState | null = null
  private splitChangeListener: ((state: SplitState | null) => void) | null = null
  private readonly compareInits = new Map<number, CompareOpenOptions>()
  private readonly splitFocusHooked = new WeakSet<WebContents>()
  /**
   * The AI drawer's native overlay view host (W2). Injected by the shell
   * window's wiring rather than constructed here so the manager stays free of
   * the view's loading and lifetime concerns (and testable with a plain spy).
   * Null in tests and any host that does not want the overlay.
   */
  private drawerOverlay: AiDrawerOverlay | null = null
  /**
   * The docs app's reserved AI-slot rect (window px), keyed to the
   * webContents that measured it — the drawer fits exactly it while a docs
   * tab is active and the report is fresh (see ai-slot-tracker.ts).
   */
  private readonly aiSlot = createAiSlotTracker()
  /**
   * The doc-mode dock's native overlay host (the hot strip / fisheye dock
   * above the covering document), injected like the drawer's. Null in tests
   * and any host that does not want it.
   */
  private dockOverlay: DockOverlay | null = null
  private topBarOverlay: TopBarOverlay | null = null
  private topBarController: TopBarAutoHideController | null = null
  private windowChromeState: WindowChromeState = {
    maximized: false,
    fullScreen: false,
    autoHideEnabled: true,
    autoHideActive: false,
    revealed: false,
  }

  /**
   * The command palette's global summon: Ctrl/Cmd+K in any of the shell
   * window's surfaces (the home chrome or a document view) lands you on Home
   * with the palette open. Attached per webContents — `web-contents-created`
   * does not fire for this app's tab views, so activation is the hook point.
   * The lookup is live: a view torn into a detached window has no tab record
   * here and this listener stands down (the detached window's own hook is the
   * one alive); docked back, the record exists again and this one answers.
   */
  private installPaletteShortcut(wc: WebContents): void {
    if (this.paletteHooked.has(wc) || wc.isDestroyed()) return
    this.paletteHooked.add(wc)
    // the shell window's own webContents is Home's chrome: the palette host,
    // never an app that could own the chord
    const isShellChrome = wc === this.shellWindow.webContents
    const tabOf = (): TabRecord | undefined => this.tabs.find((t) => t.view?.webContents === wc)
    installPaletteSummon(
      wc,
      () => {
        if (isShellChrome) return false
        const tab = tabOf()
        return tab ? appForKind(tab.kind)?.ownsPlainCtrlK === true : false
      },
      () => {
        // a detached view is the detached window's to summon
        if (isShellChrome || tabOf()) this.summonPalette()
      },
    )
  }

  private notifySplitChange(): void {
    this.splitChangeListener?.(this.getSplitState())
  }

  /**
   * Track focus and pointer-down events inside a tab's WebContents so clicking
   * or focusing the inactive pane in split view promotes it without stealing
   * focus back in a loop.
   */
  private attachSplitFocusListener(view: WebContentsView): void {
    const wc = view.webContents
    if (!wc || this.splitFocusHooked.has(wc) || wc.isDestroyed()) return
    this.splitFocusHooked.add(wc)
    const focusInactivePane = (): void => {
      if (!this.split || this.split.suspended) return
      const tab = this.tabs.find((t) => t.view === view)
      if (!tab) return
      const side: SplitPaneSide | null =
        tab.id === this.split.leftTabId ? 'left' : tab.id === this.split.rightTabId ? 'right' : null
      if (side && side !== this.split.activePane) {
        this.focusSplitPane(side, { skipFocusView: true })
      }
    }
    wc.on('focus', focusInactivePane)
    wc.on('before-input-event', (_event, input) => {
      if (input.type === 'mouseDown') focusInactivePane()
    })
  }

  /** bring the shell window forward on Home and open the command palette —
   *  the shared Ctrl/Cmd+K answer, also used by the detached windows */
  summonPalette(): void {
    const win = this.shellWindow
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    this.openHomeTab()
    win.webContents.send(HOME_CHANNELS.paletteOpen)
  }

  constructor(
    private readonly shellWindow: BrowserWindow,
    private readonly onChanged: () => void,
    private readonly applyMenuFor: (kind: TabKind) => void,
    /** localized placeholder title for a tab that has no file yet */
    private readonly untitledTitleFor?: (kind: TabKind) => string,
    /**
     * The live interface scale (genoffice#1913). A getter rather than a value so a change
     * made from the View menu reaches the next layout without rebuilding this.
     */
    private readonly uiScale: () => number = () => 1,
    /**
     * The desktop's AI drawer state (app-settings.json `aiDock`). A getter so a
     * renderer write reaches the next layout without rebuilding this — the
     * reads go through the stat-validated settings cache, so a settled file
     * costs one stat per layout.
     */
    private readonly aiDock: () => AiDockPrefs = () => normalizeAiDock(undefined),
    /**
     * The dock's own prefs (app-settings.json `dockPrefs`): the live base
     * size and magnification strength feed both dock mounts' geometry —
     * the overlay's rect is cut from them every sync, so a settings write
     * re-fits the view on the next layout the same way an `aiDock` write
     * re-fits the drawer.
     */
    private readonly dockPrefs: () => DockPrefs = () => normalizeDockPrefs(undefined),
    /**
     * The dock's live item count: the pill's composition decides the
     * overlay's rect width. A getter rather than a constant because the
     * composition is state the shell holds (today: the logged-in cloud
     * launcher joining the seven always-there items, plus the dragged-in
     * custom launchers the dock prefs carry — the store watcher re-lays the
     * tab manager out when either changes); the default stands for hosts
     * (tests) that do not model the gates.
     */
    private readonly dockItemCount: () => number = () => DOCK_ITEM_COUNT,
  ) {
    // Layout once synchronously for macOS/Windows (bounds are already correct),
    // then once more on the next tick. On Linux/X11, `resize` fires before the
    // window manager applies the new size, so getContentBounds() is still the
    // pre-maximize size inside the handler and a follow-up layout is required.
    // See https://github.com/genspark-ai/genoffice/issues/15
    shellWindow.on('resize', () => {
      this.layout()
      setImmediate(() => this.layout())
    })
    // Windows fires `restore` when a minimized window comes back from the taskbar,
    // sometimes before the client bounds have settled — the same stale-geometry
    // race as Linux/X11 maximize (issue #15). Reconcile synchronously (the bounds
    // are usually already right) and once more on the next tick. Bounded: exactly
    // two layout passes per restore, no polling, no recurring timers.
    shellWindow.on('restore', () => {
      this.reconcileAfterWindowRestore()
      setImmediate(() => this.reconcileAfterWindowRestore())
    })
    shellWindow.on('closed', () => {
      // Electron leaves child WebContentsView renderers alive after the window closes.
      this.cancelPendingDocsReveal()
      this.discardSpareView()
      for (const tab of this.tabs) {
        const view = tab.view
        tab.view = null
        if (view) destroyView(tab.kind, view)
      }
    })
    liveTabManager = { manager: this, window: shellWindow }
    this.installPaletteShortcut(shellWindow.webContents)
  }

  private scheduleSpareView(delayMs: number): void {
    if (process.env.GENOFFICE_NO_SPARE_VIEW || this.spareViewTimer || this.spareView) return
    if (!appForKind(this.tabs.find((t) => t.id === this.activeId)?.kind ?? 'home')?.open?.spare)
      return
    this.spareViewTimer = setTimeout(() => {
      this.spareViewTimer = null
      if (this.spareView || this.shellWindow.isDestroyed()) return
      const active = this.tabs.find((t) => t.id === this.activeId)
      const descriptor = active ? appForKind(active.kind) : undefined
      if (!active || !descriptor?.open?.spare) return
      const view = descriptor.createView()
      // registering the session made the spare the menu-action target
      descriptor.claimActiveTarget?.(() => active.view?.webContents ?? null)
      this.spareView = view
      this.spareViewKind = active.kind
      this.spareViewAttached = false
      // captured at registration, never re-read at event time: a view's
      // webContents getter can already read undefined inside an event handler
      // (the destroyed-time crash class), the captured object stays valid
      const spareWc = view.webContents
      // Attach the spare only after it finishes loading so Electron does not
      // hand keyboard focus to the hidden view mid-navigation (breaks IME).
      spareWc.once('did-finish-load', () => {
        if (this.spareView !== view || this.spareViewAttached || this.shellWindow.isDestroyed()) {
          return
        }
        this.shellWindow.contentView.addChildView(view)
        view.setVisible(false)
        const bounds = this.contentBounds()
        if (isSettledRect(bounds)) view.setBounds(bounds)
        this.spareViewAttached = true
      })
      spareWc.once('render-process-gone', () => {
        if (this.spareView !== view) return
        this.discardSpareView()
      })
    }, delayMs)
  }

  private takeSpareView(): { view: WebContentsView; attached: boolean } | null {
    const view = this.spareView
    const attached = this.spareViewAttached
    this.spareView = null
    this.spareViewKind = null
    this.spareViewAttached = false
    return view && !view.webContents.isDestroyed() ? { view, attached } : null
  }

  private discardSpareView(): void {
    if (this.spareViewTimer) clearTimeout(this.spareViewTimer)
    this.spareViewTimer = null
    const kind = this.spareViewKind ?? 'sheets'
    const spare = this.takeSpareView()
    if (!spare) return
    if (spare.attached && !this.shellWindow.isDestroyed()) {
      this.shellWindow.contentView.removeChildView(spare.view)
    }
    destroyView(kind, spare.view)
  }

  private cancelPendingDocsReveal(): void {
    const pending = this.pendingDocsReveal
    if (!pending) return
    this.pendingDocsReveal = null
    clearTimeout(pending.timer)
    pending.cleanup()
    const tab = this.tabs.find((t) => t.id === pending.tabId)
    if (tab && tab.loading) {
      delete tab.loading
      this.onChanged()
    }
  }

  private finishPendingDocsReveal(tabId: string): void {
    const pending = this.pendingDocsReveal
    if (!pending || pending.tabId !== tabId) return
    this.pendingDocsReveal = null
    clearTimeout(pending.timer)
    pending.cleanup()
    const tab = this.tabs.find((t) => t.id === tabId)
    if (tab?.loading) delete tab.loading
    if (this.activeId !== tabId || this.shellWindow.isDestroyed()) {
      this.onChanged()
      return
    }
    const bounds = this.contentBounds()
    for (const t of this.tabs) t.view?.setVisible(t.id === tabId)
    if (tab?.view && isSettledRect(bounds)) tab.view.setBounds(bounds)
    this.focusActiveView()
    this.onChanged()
  }

  private untitled(kind: TabKind, fallback: string): string {
    return this.untitledTitleFor?.(kind) ?? fallback
  }

  private contentBounds(): Rectangle {
    const { width, height } = this.shellWindow.getContentBounds()
    if (this.htmlFullScreenId !== null && this.htmlFullScreenId === this.activeId) {
      return { x: 0, y: 0, width, height }
    }
    const active = this.tabs.find((t) => t.id === this.activeId)
    if (active?.view && this.bleedWcIds.has(active.view.webContents.id)) {
      return { x: 0, y: 0, width, height }
    }
    // While top-bar auto-hide is engaged on maximize/fullscreen, let document views fill
    // vertically from `y: 0`, while still reserving any open bottom terminal drawer height.
    if (this.windowChromeState.autoHideActive) {
      const bottomInset = this.terminalDrawerBottomInset(height)
      return { x: 0, y: 0, width, height: Math.max(80, height - bottomInset) }
    }
    // The renderer's measured stage rect wins: the desktop's own layout (the
    // embedded strip, the sidebar, the docked panel) is the truth of where a
    // document belongs, and it reports the exact numbers. A degenerate report
    // (a mid-transition rect) is still stored — it shares no area with the
    // window, so the intersection below rejects it and the computed geometry
    // stands in until a good one lands.
    if (this.stageRect) {
      // A resize fires (twice, on X11) before the renderer's ResizeObserver
      // reports the new stage rect, so the stored rect can still describe the
      // pre-resize window: a shrunk window would leave the view spilling past
      // its edges. Intersect the report with the live content bounds — a
      // document view never paints outside the window — and fall back to the
      // computed geometry when the two no longer overlap at all.
      const clipped = intersectRect(this.stageRect, { x: 0, y: 0, width, height })
      if (clipped) return clipped
    }
    // Fallback until a report arrives: below the desktop header, left of the
    // drawer's footprint (both scaled by the interface scale, like the chrome
    // they stand in for) — an approximation the next report replaces. The
    // closed drawer reserves nothing (the pet floats), and the open drawer
    // overlays content rather than docking beside it, so at runtime the
    // stage report's full-width answer is the truth; only the boot-time
    // approximation still subtracts an open drawer.
    return documentContentBounds({ width, height }, { scale: this.uiScale(), dock: this.aiDock() })
  }

  /** Grow/restore a tab view over the tab strip on request (slides show fullscreen) */
  setContentBleed(wc: WebContents, on: boolean): void {
    if (on) this.bleedWcIds.add(wc.id)
    else this.bleedWcIds.delete(wc.id)
    this.layout()
  }

  /**
   * Install (or drop) the AI drawer's native overlay view host. The overlay
   * is up whenever a non-Home tab is active — drawer open (the drawer's
   * footprint) or collapsed (the pet-only one) — so every layout pass and
   * activation re-decides it here: the same triggers that fit the active
   * document (resize, restore, the renderer's stage-rect report, an
   * interface-scale change, an `aiDock` write through watchAiDock) also
   * re-fit the drawer or pet floating over it.
   */
  setDrawerOverlay(overlay: AiDrawerOverlay | null): void {
    this.drawerOverlay = overlay
    this.syncDrawerOverlay()
  }

  /** Preload the AI drawer overlay view silently while Home is still active. */
  prewarmDrawerOverlay(): void {
    if (this.shellWindow.isDestroyed()) return
    this.drawerOverlay?.prewarm(this.uiScale())
  }

  /**
   * Install (or drop) the doc-mode dock's native overlay host — the hot
   * strip at the bottom edge that grows into the fisheye dock. Synced in
   * every layout pass and every activation, AFTER the drawer overlay's
   * sync (see layout and activateTab): the dock ends each pass topmost,
   * so a revealed dock stays clickable over an open drawer panel — the
   * doc-mode mirror of the HTML dock's stacking.
   */
  setDockOverlay(overlay: DockOverlay | null): void {
    this.dockOverlay = overlay
    this.syncDockOverlay()
  }

  /** Install the doc-mode top-bar auto-hide controller driving window chrome state. */
  setTopBarController(controller: TopBarAutoHideController | null): void {
    this.topBarController = controller
    if (controller) {
      this.windowChromeState = controller.getState()
    }
  }

  /** Install the doc-mode top-bar native overlay host above covering document views. */
  setTopBarOverlay(overlay: TopBarOverlay | null): void {
    this.topBarOverlay = overlay
    this.syncTopBarOverlay()
  }

  topBarOverlayWebContents(): WebContents | undefined {
    return this.topBarOverlay?.webContents()
  }

  getWindowChromeState(): WindowChromeState {
    return this.windowChromeState
  }

  setWindowChromeState(state: WindowChromeState): void {
    const wasAutoHide = this.windowChromeState.autoHideActive
    const wasRevealed = this.windowChromeState.revealed
    this.windowChromeState = state
    if (wasAutoHide !== state.autoHideActive) {
      this.layout()
    } else if (wasRevealed !== state.revealed) {
      this.syncTopBarOverlay()
    }
  }

  shouldHideTitleBarOverlay(): boolean {
    return this.windowChromeState.autoHideActive && !this.windowChromeState.revealed
  }

  reportTopBarHotEdge(report: TopBarHotEdgeReport): void {
    this.topBarController?.reportHotEdge(report)
  }

  setTopBarAutoHideEnabled(enabled: boolean): void {
    this.topBarController?.setAutoHideEnabled(enabled)
  }

  /**
   * Whether the AI drawer's native overlay is the drawer's live host right
   * now (P0-2): a non-Home tab is active and its view is not presenting over
   * the whole window — the same predicate sync() shows the view on. The
   * drawer's prefs no longer take part: the overlay is the drawer's whole
   * document-mode presence (collapsed included, when it shrinks to the
   * floating pet), so a handoff routed "to the drawer" while any document
   * shows belongs to the overlay's panel copy even mid-collapse — its panel
   * stays mounted behind the pet, and the handoffs' senders open the dock
   * first anyway (Home's openAskDock write precedes every forward), so the
   * question lands expanded. Home's own copy keeps the routing only while
   * Home is the active tab — the genuine bounce moments.
   */
  drawerOverlayLive(): boolean {
    if (this.shellWindow.isDestroyed() || !this.drawerOverlay) return false
    const active = this.tabs.find((t) => t.id === this.activeId)
    if (!active || active.kind === 'home') return false
    return !this.drawerOverlaySuppressed()
  }

  /**
   * The width the browser pages' right edge gives up to the AI drawer while
   * it floats over the shell window — the Chrome-side-panel model (the page
   * view narrows and reflows; the drawer fills the freed strip). The
   * expanded drawer's window-px width (`aiDockWidth` at the live interface
   * scale) while the overlay is the drawer's live host — a non-Home tab
   * active and nothing presenting over the window; 0 otherwise: Home carries
   * the HTML drawer, a presentation suppresses the overlay, collapsed is the
   * pet's small footprint. Only the browser asks for it (the shell hook
   * wires this into the browser's page layout); the docs app hosts the
   * drawer in its own reserved slot and needs no inset, and a detached
   * window's pages never reach this answer (the hook gates on the host).
   */
  browserDrawerInset(): number {
    if (!this.drawerOverlayLive()) return 0
    const dock = this.aiDock()
    if (dock.collapsed) return 0
    return aiDockWidth(dock, this.uiScale())
  }

  /**
   * The active browser tab's AI slot: the right strip the page layout already
   * narrows for (browserDrawerInset — the page reflows, the drawer fills the
   * freed strip, Chrome's side-panel idiom). Measured off the WINDOW, not the
   * tab's view bounds: the view's own width is the boot-time approximation
   * until the renderer's stage report lands (full-width — the drawer
   * overlays, never docks), so a view-relative strip could double-subtract
   * the drawer. Synthesized per sync, so nothing goes stale; a zero inset
   * (the overlay not live) answers no slot, and the floating card is the
   * shape then.
   */
  private browserAiSlotRect(): Rectangle | null {
    const inset = this.browserDrawerInset()
    if (inset <= 0) return null
    const { width, height } = this.shellWindow.getContentBounds()
    const top = this.windowChromeState.autoHideActive ? 0 : desktopHeaderHeight(this.uiScale())
    return {
      x: Math.max(0, width - inset),
      y: top,
      width: Math.min(inset, width),
      height: Math.max(0, height - top),
    }
  }

  /**
   * Deliver one message to the overlay view's panel copy (P0-2 — the
   * ask-intent forward). The overlay buffers it until the panel copy
   * signaled itself ready, so a forward that beats the view's own mounting
   * or boot still lands.
   */
  deliverToDrawerOverlay(channel: string, payload: unknown): void {
    this.drawerOverlay?.deliverToPanel(channel, payload)
  }

  /**
   * The panel copy's ready signal arrived over `home:ask-panel-ready` with
   * this webContents as its sender: hand it to the overlay, which decides by
   * identity whether that sender is its own live view before arming the
   * buffered flush (the channel is open to any renderer sharing the shell
   * preload, so another renderer's ping is not the overlay's).
   */
  markDrawerOverlayReadyFor(wc: WebContents): void {
    this.drawerOverlay?.markPanelReadyFor(wc)
  }

  /**
   * A pet-drag surface report arrived over `home:ai-pet-drag` from this
   * webContents: hand it to the overlay, which decides by identity whether
   * the sender is its own live view (and, for `start`, whether it is
   * actually pet-only) before the view becomes a window-wide drag surface.
   */
  applyDrawerOverlayPetDrag(wc: WebContents, report: AiPetDragReport): void {
    this.drawerOverlay?.applyPetDragReport(wc, report)
  }

  /**
   * A panel-drag surface report arrived over `home:ask-panel-drag`: the
   * overlay identity-checks the sender and honors `start` only in the
   * floating expanded state (a slotted panel is the app's own layout).
   */
  applyDrawerOverlayPanelDrag(wc: WebContents, report: AiPetDragReport): void {
    this.drawerOverlay?.applyPanelDragReport(wc, report)
  }

  /** Forwards overlay panel edge-resize surface requests and returns current snapshot geometry. */
  applyDrawerOverlayPanelResize(
    wc: WebContents,
    report: AiPanelResizeReport,
  ): AiPanelResizeGeometry | null {
    return this.drawerOverlay?.applyPanelResizeReport(wc, report) ?? null
  }

  /**
   * The overlay view's live webContents, or undefined while it is not
   * mounted. The IPC gates that must accept the drawer's panel copy (the
   * browser skill's sender gate among them) read it.
   */
  drawerOverlayWebContents(): WebContents | undefined {
    return this.drawerOverlay?.panelWebContents()
  }

  /**
   * Feed the overlay one state snapshot: the drawer prefs, the interface
   * scale, whether a non-Home tab is active, whether that tab's view covers
   * the whole window (HTML fullscreen / content bleed — the overlay stands
   * down for a presentation), the window's content size, and — while the
   * active tab is a docs tab with a fresh slot report — the app's reserved
   * AI-slot rect the drawer fits exactly instead of the window's right edge.
   */
  private syncDrawerOverlay(): void {
    const overlay = this.drawerOverlay
    if (!overlay || this.shellWindow.isDestroyed()) return
    const { width, height } = this.shellWindow.getContentBounds()
    const active = this.tabs.find((t) => t.id === this.activeId)
    overlay.sync({
      dock: this.aiDock(),
      scale: this.uiScale(),
      // non-Home means a native view covers the renderer — the manual counts
      // like a document: its view hides this renderer's drawer the same way
      docActive: active !== undefined && active.kind !== 'home',
      suppressed: this.drawerOverlaySuppressed(),
      window: { width, height },
      ...(active !== undefined &&
      HOSTED_AI_SLOT_KINDS.has(active.kind) &&
      this.aiDock().collapsed === false
        ? {
            // undefined (the key dropped) when no fresh report: the window's
            // right edge is the geometry then, exactly as before the slot
            slot: this.aiSlot.slotFor(active.view?.webContents, this.uiScale()) ?? undefined,
          }
        : {}),
      // the browser's slot needs no renderer report: the page layout already
      // narrows by exactly this strip (browserDrawerInset — the page reflows,
      // the drawer fills it, Chrome's side-panel idiom), so the strip's rect
      // is synthesized per sync and can never go stale
      ...(active?.kind === 'browser' && this.aiDock().collapsed === false
        ? { slot: this.browserAiSlotRect() ?? undefined }
        : {}),
    })
  }

  /**
   * A hosted AI-slot report arrived over `docs:ai-slot-rect` from this
   * webContents: the rect is view-local (the renderer's viewport), so the
   * tab's view bounds — the geometry this manager itself set — convert it
   * into window px. Only the ACTIVE hosted app's report counts: a background
   * tab's layout is not the surface the drawer docks into (and a detached
   * editor, its view no longer a tab here, is dropped by the find itself —
   * the overlay exists only while a shell tab is active). A fresh report
   * always wins (the renderer's layout is the authority on where its slot
   * sits), and the drawer refits immediately.
   */
  reportAiSlotRect(wc: WebContents, rect: SlotRectReport): void {
    if (this.shellWindow.isDestroyed() || wc.isDestroyed()) return
    const tab = this.tabs.find((t) => t.view && t.view.webContents.id === wc.id)
    if (!tab?.view) return
    if (tab.id !== this.activeId || !HOSTED_AI_SLOT_KINDS.has(tab.kind)) return
    this.aiSlot.report(wc.id, tab.view.getBounds(), rect, this.uiScale())
    this.syncDrawerOverlay()
  }

  /**
   * Ask the active hosted editor tab's renderer for a fresh slot report
   * (`docs:ai-slot-rect-request`): activation and an interface-scale change
   * both invalidate what was measured before, and the request is what heals
   * the stale moment — the renderer re-measures and the report lands within
   * a round trip. Public because the shell's scale watcher calls it after
   * the layout it triggers.
   */
  requestAiSlotRect(): void {
    if (this.shellWindow.isDestroyed()) return
    const active = this.tabs.find((t) => t.id === this.activeId)
    if (!active || !HOSTED_AI_SLOT_KINDS.has(active.kind) || !active.view) return
    const wc = active.view.webContents
    // guarded: a renderer without the channel (a stale app build) simply
    // gets no request — the tracker stays stale and the overlay falls back
    // to the window-edge geometry, which is the safe shape
    if (!wc.isDestroyed() && typeof wc.send === 'function') {
      wc.send('docs:ai-slot-rect-request')
    }
  }

  /**
   * The doc-mode dock overlay's hot-edge report arrived over
   * `home:dock-hot-edge` from this webContents: hand it to the overlay, which
   * decides by identity whether the sender is its own live view before the
   * strip grows into the dock (or the delayed hide arms).
   */
  reportDockHotEdge(wc: WebContents, report: DockHotEdgeReport): void {
    this.dockOverlay?.reportHotEdge(wc, report)
  }

  /**
   * The dock overlay view's live webContents, or undefined while it is not
   * mounted. The prefs and open-target pushes ride it — the overlay dock's
   * renderer learns the settings and the running-dot state through this
   * view, exactly the way the drawer overlay's panel copy learns the prefs.
   */
  dockOverlayWebContents(): WebContents | undefined {
    return this.dockOverlay?.webContents()
  }

  /**
   * Feed the dock overlay one state snapshot: whether a non-Home tab is
   * active (the strip exists only then — over Home the HTML dock is the
   * dock), whether that tab's view covers the whole window (the strip stands
   * down for a presentation, like the drawer), the interface scale, the
   * window's content size, and the dock's composition (the shared geometry's
   * pill math sizes the view).
   */
  private syncDockOverlay(): void {
    const overlay = this.dockOverlay
    if (!overlay || this.shellWindow.isDestroyed()) return
    const { width, height } = this.shellWindow.getContentBounds()
    const active = this.tabs.find((t) => t.id === this.activeId)
    const prefs = this.dockPrefs()
    overlay.sync({
      docActive: active !== undefined && active.kind !== 'home',
      suppressed: this.drawerOverlaySuppressed() || this.terminalDrawerBottomInset(height) > 0,
      scale: this.uiScale(),
      window: { width, height },
      itemCount: this.dockItemCount(),
      separatorCount: DOCK_SEPARATOR_COUNT,
      // the pill's live shape: the icon-size and strength sliders (Settings >
      // Dock) size both the pill the entry renders and the rect cut here
      baseSize: prefs.baseSize,
      maxScale: prefs.maxScale,
    })
  }

  /** Bottom inset reserved for Home's open terminal drawer, ignoring tiny subpixel deltas. */
  private terminalDrawerBottomInset(windowHeight: number): number {
    if (!this.stageRect) return 0
    const inset = Math.max(0, windowHeight - Math.round(this.stageRect.y + this.stageRect.height))
    return inset >= 40 ? inset : 0
  }

  private syncTopBarOverlay(): void {
    const overlay = this.topBarOverlay
    if (!overlay || this.shellWindow.isDestroyed()) return
    const { width, height } = this.shellWindow.getContentBounds()
    const active = this.tabs.find((t) => t.id === this.activeId)
    overlay.sync({
      docActive: active !== undefined && active.kind !== 'home',
      autoHideActive: this.windowChromeState.autoHideActive,
      revealed: this.windowChromeState.revealed,
      suppressed: this.drawerOverlaySuppressed(),
      scale: this.uiScale(),
      window: { width, height },
    })
  }

  /** the active tab's view is covering the whole window (a presentation) */
  private drawerOverlaySuppressed(): boolean {
    if (this.htmlFullScreenId !== null && this.htmlFullScreenId === this.activeId) return true
    const active = this.tabs.find((t) => t.id === this.activeId)
    return !!active?.view && this.bleedWcIds.has(active.view.webContents.id)
  }

  /**
   * The content stage's rect as the Home renderer measured it (window px,
   * reported over `home:content-rect` on mount and on every resize): the exact
   * area an embedded document view fills, overriding the computed fallback
   * until the window (and its manager) goes away. A new report always wins —
   * the renderer's layout is the authority on where the stage sits. The first
   * report also ends the pre-report hold: the active document view, kept
   * hidden since its activation because only the fallback geometry was known,
   * shows here with its true bounds.
   */
  setStageRect(rect: Rectangle): void {
    this.stageRect = { ...rect }
    this.layout()
  }

  /**
   * When a tab's page enters HTML fullscreen (the slides slideshow calls requestFullscreen),
   * grow its view over the tab strip so nothing of the shell chrome shows;
   * restore the normal bounds on leave.
   */
  private trackHtmlFullScreen(view: WebContentsView): void {
    if (this.fullScreenTracked.has(view)) return
    this.fullScreenTracked.add(view)
    // resolved at event time: the same view gets a fresh id every time it docks
    const currentId = () => this.tabs.find((t) => t.view === view)?.id
    view.webContents.on('enter-html-full-screen', () => {
      const id = currentId()
      if (id === undefined) return
      this.htmlFullScreenId = id
      this.layout()
    })
    view.webContents.on('leave-html-full-screen', () => {
      const id = currentId()
      if (id !== undefined && this.htmlFullScreenId === id) this.htmlFullScreenId = null
      this.layout()
    })
  }

  /** re-fit the active tab's view after a window resize */
  layout(): void {
    // Deferred resize layouts can land after the shell window was closed.
    if (this.shellWindow.isDestroyed()) return
    const bounds = this.contentBounds()
    // A minimized or mid-restore window can report a degenerate client rect;
    // applying it would shrink the active view to nothing — the white screen
    // after a Windows taskbar restore. Keep the last good layout instead.
    if (!isSettledRect(bounds)) return
    const active = this.tabs.find((t) => t.id === this.activeId)
    const isPresenting =
      (this.htmlFullScreenId !== null && this.htmlFullScreenId === this.activeId) ||
      !!(active?.view && this.bleedWcIds.has(active.view.webContents.id))
    if (this.split && !this.split.suspended && !isPresenting) {
      const leftTab = this.tabs.find((t) => t.id === this.split!.leftTabId)
      const rightTab = this.tabs.find((t) => t.id === this.split!.rightTabId)
      if (!leftTab || !rightTab || (!leftTab.dormant && leftTab.view?.webContents?.isDestroyed?.()) || (!rightTab.dormant && rightTab.view?.webContents?.isDestroyed?.()) || leftTab.id === rightTab.id || !isSplitEligibleKind(leftTab.kind) || !isSplitEligibleKind(rightTab.kind)) {
        this.split = null
        this.notifySplitChange()
      } else {
        if (leftTab.dormant) this.reviveTab(leftTab)
        if (rightTab.dormant) this.reviveTab(rightTab)
        const splitLayout = computeSplitViewLayout(bounds, this.split.ratio)
        const ratioChanged = !splitLayout.collapsed && Math.abs(splitLayout.effectiveRatio - this.split.ratio) > 1e-6
        if (!splitLayout.collapsed) this.split.ratio = splitLayout.effectiveRatio
        const ready = this.stageRect !== null
        const focusedTab = this.split.activePane === 'right' ? rightTab : leftTab
        for (const t of this.tabs) {
          t.view?.setVisible(ready && (splitLayout.collapsed ? t.id === focusedTab.id : t.id === leftTab.id || t.id === rightTab.id))
        }
        if (splitLayout.collapsed) focusedTab.view?.setBounds(splitLayout.single)
        else { leftTab.view?.setBounds(splitLayout.left); rightTab.view?.setBounds(splitLayout.right) }
        if (leftTab.view) this.installPaletteShortcut(leftTab.view.webContents)
        if (rightTab.view) this.installPaletteShortcut(rightTab.view.webContents)
        if (ratioChanged) this.notifySplitChange()
        this.syncBrowserPages()
        this.syncDrawerOverlay()
        this.syncDockOverlay()
        this.syncTopBarOverlay()
        return
      }
    }
    if (!active?.view) return
    if (isPresenting) {
      for (const t of this.tabs) {
        if (t.id !== active.id) t.view?.setVisible(false)
      }
    }
    active.view.setBounds(bounds)
    // A view held invisible while no stage report had arrived (activateTab)
    // shows once a settled rect applies — never before, so the fallback's
    // approximation is never what the person sees.
    if (this.stageRect !== null) active.view.setVisible(true)
    this.syncBrowserPages()
    // the drawer's overlay rides the same pass: a resize, a stage report, a
    // scale change or an aiDock write all landed here, and the drawer over
    // the document must follow each of them
    this.syncDrawerOverlay()
    // the dock's overlay rides the same pass, AFTER the drawer's: both
    // re-assert their view topmost on a shown sync, and the dock must end
    // the pass on top — a revealed dock stays clickable over an open drawer
    // panel, matching the HTML dock's stacking over the drawer's scrim (the
    // reveal re-asserts topmost between passes for the same reason). The
    // cost is the 3px strip riding above the drawer overlay's own bottom
    // edge — chrome nobody clicks
    this.syncDockOverlay()
    this.syncTopBarOverlay()
  }

  /**
   * Mirror this window's latest parenting/bounds/visibility pass onto every
   * browser tab's page view (a chrome sibling in this contentView). Other
   * apps' tabs are one self-contained view and answer nothing.
   */
  private syncBrowserPages(): void {
    const sync = appForKind('browser')?.syncView
    if (!sync) return
    for (const t of this.tabs) {
      if (t.kind !== 'browser' || !t.view) continue
      sync(t.view.webContents, this.shellWindow)
    }
  }

  /**
   * Re-fit the active view after the native window returns from the taskbar.
   * Deliberately narrower than activateTab: no visibility toggles, no focus,
   * no menu, no onChanged — the active tab, its WebContentsView and every
   * other document stay exactly as they were.
   */
  reconcileAfterWindowRestore(): void {
    if (this.shellWindow.isDestroyed() || this.shellWindow.isMinimized()) return
    this.layout()
  }

  /** files open in any tab, for the open-documents registry */
  openFilePaths(): string[] {
    return this.tabs.flatMap((t) => (t.filePath ? [t.filePath] : []))
  }

  list(): TabSummary[] {
    return this.tabs.map((t) => this.summaryOf(t))
  }

  /** the active tab's id — the tab whose document fills the desktop's content area */
  activeTabId(): string {
    return this.activeId
  }

  /**
   * The tab list with each tab's unsaved-changes state resolved — the async
   * face of list() for state-reporting consumers (the agent's window list):
   * docs dirtiness lives in its renderer and needs a round-trip, so the sync
   * face the tab menus use stays dirtiness-free. A dormant tab reports false
   * by construction — only a clean tab was ever put to sleep.
   */
  async listWithDirty(): Promise<TabSummary[]> {
    return Promise.all(
      this.tabs.map(async (t) => ({ ...this.summaryOf(t), dirty: await this.tabIsDirty(t) })),
    )
  }

  private summaryOf(tab: TabRecord): TabSummary {
    return {
      id: tab.id,
      kind: tab.kind,
      title: tab.title,
      closable: tab.id !== HOME_ID,
      active: tab.id === this.activeId,
      ...(tab.filePath ? { filePath: tab.filePath } : {}),
      ...(tab.favicon ? { faviconUrl: tab.favicon } : {}),
      ...(tab.dormant ? { dormant: true } : {}),
      ...(tab.loading ? { loading: true } : {}),
      ...(tab.pinned ? { pinned: true } : {}),
      ...(tab.present ? { present: true } : {}),
      lastActiveAt: tab.lastActiveAt,
    }
  }

  /**
   * Documents an MCP agent may act on: every editor tab except Home (no file)
   * and chrome-free Present tabs (a live preview of another tab's document, so
   * acting on it would double-count that document). Apps that host no
   * agent-editable documents (browser: web pages) are skipped by their
   * descriptor's `agentDocument: false`.
   *
   * Dirtiness is resolved here per family because it is not uniform — five
   * families answer synchronously in the main process, docs has to ask its
   * renderer. Hence the async signature.
   */
  async openDocuments(): Promise<OpenDocumentTab[]> {
    const tabs = this.tabs.filter(
      (tab) =>
        tab.kind !== 'home' &&
        !tab.present &&
        (tab.view || tab.dormant) &&
        appForKind(tab.kind)?.agentDocument !== false,
    )
    return Promise.all(
      tabs.map(async (tab) => ({
        id: tab.id,
        kind: tab.kind as DocumentTabKind,
        title: tab.title,
        ...(tab.filePath ? { filePath: tab.filePath } : {}),
        active: tab.id === this.activeId,
        dirty: await this.tabIsDirty(tab),
      })),
    )
  }

  /** unsaved-changes state of one tab, whichever family owns it (docs asks its renderer) */
  private async tabIsDirty(tab: TabRecord): Promise<boolean> {
    const wc = tab.view?.webContents
    if (!wc || wc.isDestroyed()) return false
    return appIsDirty(tab.kind, wc)
  }

  openHomeTab(): void {
    this.activateTab(HOME_ID)
  }

  /** The in-app user manual (issue #1520): a closable tab showing the shell
      renderer's help mode — the same bundle, branched on ?mode=help, so no
      second renderer build is needed. A topic (issue #56 P0 #2) deep-links
      the manual to that article: it rides the URL on first open, or the
      home:help-topic event when the manual is already open. */
  openHelpTab(topic?: string): string {
    // F1 again, or the Help menu while the manual is already open, focuses it
    // instead of stacking a second copy: the tab is closable (only Home is
    // not), so "press F1 again" is an ordinary thing to do
    const existing = this.tabs.find((t) => t.kind === 'help')
    if (existing) {
      this.activateTab(existing.id)
      if (topic) existing.view?.webContents.send(HOME_CHANNELS.helpTopic, topic)
      return existing.id
    }
    const view = createHelpView(topic)
    const id = `t${this.nextId++}`
    this.shellWindow.contentView.addChildView(view)
    view.setVisible(false)
    this.attachSplitFocusListener(view)
    this.tabs.push({
      id,
      kind: 'help',
      view,
      title: this.untitled('help', 'GenOffice Help'),
      lastActiveAt: Date.now(),
    })
    this.activateTab(id)
    return id
  }

  /** Open or focus the single Document Compare tab, updating its initial sources. */
  openCompareTab(opts?: CompareOpenOptions): string {
    if (this.split) {
      this.split = null
      this.notifySplitChange()
    }
    const nextOpts: CompareOpenOptions = opts && typeof opts === 'object' ? opts : {}
    const existing = this.tabs.find((t) => t.kind === 'compare')
    if (existing) {
      if (existing.view && !existing.view.webContents.isDestroyed()) {
        this.compareInits.set(existing.view.webContents.id, nextOpts)
        existing.view.webContents.send(COMPARE_CHANNELS.initUpdated, nextOpts)
        this.activateTab(existing.id)
        return existing.id
      }
      this.removeTab(existing.id)
    }
    const view = createCompareView()
    const id = `t${this.nextId++}`
    this.compareInits.set(view.webContents.id, nextOpts)
    this.shellWindow.contentView.addChildView(view)
    view.setVisible(false)
    this.attachSplitFocusListener(view)
    this.tabs.push({
      id,
      kind: 'compare',
      view,
      title: this.untitled('compare', 'Document Compare'),
      lastActiveAt: Date.now(),
    })
    this.activateTab(id)
    return id
  }

  /** Read the stored CompareOpenOptions for a compare WebContentsView. */
  getCompareInitForWebContents(wcId: number): CompareOpenOptions | undefined {
    return this.compareInits.get(wcId)
  }

  /** Open or focus the dedicated terminal workbench tab, optionally binding a live session. */
  openTerminalTab(opts?: TerminalOpenTabOpts): string {
    const sessionId =
      opts &&
      typeof opts === 'object' &&
      typeof opts.sessionId === 'string' &&
      opts.sessionId.trim()
        ? opts.sessionId.trim()
        : undefined
    const existing = this.tabs.find((t) => t.kind === 'terminal')
    if (existing) {
      if (existing.view && !existing.view.webContents.isDestroyed()) {
        if (sessionId) {
          existing.view.webContents.send(TERMINAL_CHANNELS.tabSessionUpdated, sessionId)
        }
        this.activateTab(existing.id)
        return existing.id
      }
      this.removeTab(existing.id)
    }
    const view = createTerminalView(sessionId)
    const id = `t${this.nextId++}`
    this.shellWindow.contentView.addChildView(view)
    view.setVisible(false)
    this.attachSplitFocusListener(view)
    this.tabs.push({
      id,
      kind: 'terminal',
      view,
      title: this.untitled('terminal', 'Terminal'),
      lastActiveAt: Date.now(),
    })
    this.activateTab(id)
    return id
  }

  /** Close standalone terminal tabs while leaving underlying persistent shell sessions alive. */
  closeTerminalTabs(): void {
    const ids = this.tabs.filter((t) => t.kind === 'terminal').map((t) => t.id)
    for (const id of ids) {
      this.closeTabWithoutPrompt(id)
    }
  }

  /**
   * Open a tab of any registered app. The descriptor supplies the view factory
   * and the app's own open steps; everything else — child view, fullscreen
   * tracking, the strip record, activation — is app-agnostic. The per-kind
   * `open*Tab` methods below are the app-flavored entry points callers use.
   */
  openDocumentTab(
    kind: DocumentTabKind,
    openPath?: string,
    options?: { newBlank?: boolean; aiContent?: AiDocContent; deferReveal?: boolean },
  ): string {
    const descriptor = appForKind(kind)
    if (!descriptor) throw new Error(`no registered app for "${kind}" tabs`)
    if (options?.newBlank) descriptor.open?.prepare?.(options)
    const spare = descriptor.open?.spare ? this.takeSpareView() : null
    const view = spare?.view ?? descriptor.createView(openPath)
    if (spare && openPath) descriptor.open?.spare?.adopt?.(view, openPath)
    if (options) descriptor.open?.afterCreate?.(view.webContents.id, options)
    const id = `t${this.nextId++}`
    if (!spare || !spare.attached) {
      this.shellWindow.contentView.addChildView(view)
      view.setVisible(false)
    }
    this.trackHtmlFullScreen(view)
    this.attachSplitFocusListener(view)
    const deferDocs = Boolean(
      options?.deferReveal &&
        kind === 'docs' &&
        !this.split &&
        this.activeId !== HOME_ID &&
        !this.shellWindow.isDestroyed(),
    )
    this.tabs.push({
      id,
      lastActiveAt: Date.now(),
      kind,
      view,
      title: openPath ? basename(openPath) : this.untitled(kind, descriptor.untitledTitle),
      filePath: openPath,
      ...(deferDocs ? { loading: true } : {}),
    })
    if (deferDocs) {
      // Preserve whichever tab was actually painted before cancelling any prior
      // deferred reveal, so back-to-back drops never hide it behind an unloaded tab.
      const previousVisibleId = this.pendingDocsReveal?.visibleTabId ?? this.activeId
      this.cancelPendingDocsReveal()
      const wc = view.webContents
      const onLoaded = (): void => this.finishPendingDocsReveal(id)
      const onGone = (): void => this.finishPendingDocsReveal(id)
      const timer = setTimeout(() => this.finishPendingDocsReveal(id), 8_000)
      timer.unref?.()
      wc.once('did-finish-load', onLoaded)
      wc.once('render-process-gone', onGone)
      this.pendingDocsReveal = {
        tabId: id,
        visibleTabId: previousVisibleId,
        view,
        timer,
        cleanup: () => {
          wc.removeListener?.('did-finish-load', onLoaded)
          wc.removeListener?.('render-process-gone', onGone)
        },
      }
      this.activeId = id
      // Keep the previously visible painted tab on screen while the newly dropped Docs bundle loads.
      for (const t of this.tabs) {
        t.view?.setVisible(t.id === previousVisibleId)
      }
      const bounds = this.contentBounds()
      if (isSettledRect(bounds)) view.setBounds(bounds)
      this.installPaletteShortcut(wc)
      this.refreshActiveTargets()
      this.syncDrawerOverlay()
      this.syncDockOverlay()
      this.syncTopBarOverlay()
      this.onChanged()
      return id
    }
    this.activateTab(id)
    return id
  }

  openDocsTab(
    openPath?: string,
    options?: { newBlank?: boolean; aiContent?: AiDocContent; deferReveal?: boolean },
  ): string {
    return this.openDocumentTab('docs', openPath, options)
  }

  openSheetsTab(openPath?: string, options?: { newBlank?: boolean }): string {
    return this.openDocumentTab('sheets', openPath, options)
  }

  openSlidesTab(openPath?: string): string {
    return this.openDocumentTab('slides', openPath)
  }

  openPdfTab(openPath: string): string {
    return this.openDocumentTab('pdf', openPath)
  }

  /** Remount the tab's renderer so it re-reads its file from disk (View > Reload). */
  reloadTab(id: string): void {
    const tab = this.tabs.find((t) => t.id === id)
    const wc = tab?.view?.webContents
    if (!wc || wc.isDestroyed()) return
    appForKind(tab.kind)?.clearDirty?.(wc)
    wc.reload()
  }

  openMarkdownTab(openPath?: string): string {
    return this.openDocumentTab('markdown', openPath)
  }

  openHtmlTab(openPath?: string): string {
    return this.openDocumentTab('html', openPath)
  }

  openWhiteboardTab(openPath?: string): string {
    return this.openDocumentTab('whiteboard', openPath)
  }

  /** open a browser tab (the chrome view loads; its page view starts hidden
   *  until the shell's activation sync anchors it beside the chrome) */
  openBrowserTab(): string {
    return this.openDocumentTab('browser')
  }

  /** Open or focus the persistent desktop media player tab (reusing any open audio/video or standalone player tab). */
  openMediaPlayerTab(): string {
    const existing = this.tabs.find(
      (t) => t.kind === 'media' && (!t.filePath || isPlayableMediaExt(extname(t.filePath))),
    )
    if (existing) {
      this.activateTab(existing.id)
      return existing.id
    }
    const id = this.openDocumentTab('media')
    const wc = this.webContentsForTab(id)
    if (wc && !wc.isDestroyed()) {
      const initialPath = mediaFilePathForWebContents(wc.id)
      if (initialPath) {
        this.setTabFileFor(wc.id, initialPath)
      }
    }
    return id
  }

  /** Present → New tab: a chrome-free html tab showing the owner tab's live preview */
  openHtmlPresentTab(owner: WebContents, title: string): string {
    const descriptor = appForKind('html')!
    const view = descriptor.createPresentView!(owner, title)
    const id = `t${this.nextId++}`
    this.shellWindow.contentView.addChildView(view)
    view.setVisible(false)
    this.trackHtmlFullScreen(view)
    this.attachSplitFocusListener(view)
    this.tabs.push({
      id,
      lastActiveAt: Date.now(),
      kind: 'html',
      view,
      title: title || this.untitled('html', descriptor.untitledTitle),
      present: true,
    })
    this.activateTab(id)
    return id
  }

  getSplitState(): SplitState | null {
    return this.split ? { ...this.split } : null
  }

  setSplitChangeListener(listener: ((state: SplitState | null) => void) | null): void {
    this.splitChangeListener = listener
  }

  openSplit(targetTabId?: string, side?: SplitPaneSide): SplitState | null {
    const pair = pickSplitPair(this.tabs, this.activeId, this.split, targetTabId, side)
    if (!pair) return null
    const nextActiveId = pair.activePane === 'left' ? pair.leftTabId : pair.rightTabId
    if (this.split && !this.split.suspended && this.split.leftTabId === pair.leftTabId && this.split.rightTabId === pair.rightTabId && this.split.activePane === pair.activePane && this.activeId === nextActiveId) return this.getSplitState()
    this.split = {
      leftTabId: pair.leftTabId,
      rightTabId: pair.rightTabId,
      activePane: pair.activePane,
      ratio: clampSplitViewRatio(this.split?.ratio ?? SPLIT_DEFAULT_RATIO),
      syncScroll: this.split?.syncScroll ?? false,
      suspended: false,
    }
    this.activateTab(nextActiveId)
    return this.getSplitState()
  }

  closeSplit(): void {
    if (!this.split) return
    this.split = null
    for (const t of this.tabs) {
      if (t.id !== this.activeId) t.view?.setVisible(false)
    }
    this.layout()
    this.notifySplitChange()
    this.onChanged()
  }

  swapSplit(): SplitState | null {
    if (!this.split) return null
    this.split = swapSplitViewPanes(this.split)
    if (!this.split.suspended) this.layout()
    this.notifySplitChange()
    this.onChanged()
    return this.getSplitState()
  }

  setSplitRatio(ratio: number, commit = false): void {
    if (!this.split) return
    const bounds = this.contentBounds()
    const available = isSettledRect(bounds) && !isNarrowSplitViewport(bounds.width) ? Math.max(0, bounds.width - SPLIT_DIVIDER_WIDTH) : undefined
    this.split.ratio = clampSplitViewRatio(ratio, available)
    if (!this.split.suspended) this.layout()
    if (commit) {
      this.notifySplitChange()
      this.onChanged()
    }
  }

  setSplitSyncScroll(enabled: boolean): SplitState | null {
    if (!this.split) return null
    this.split.syncScroll = Boolean(enabled)
    this.notifySplitChange()
    this.onChanged()
    return this.getSplitState()
  }

  focusSplitPane(side: SplitPaneSide, opts?: { skipFocusView?: boolean }): boolean {
    if (!this.split) return false
    const targetId = side === 'left' ? this.split.leftTabId : this.split.rightTabId
    const target = this.tabs.find((t) => t.id === targetId)
    if (!target) return false
    if (!this.split.suspended && this.split.activePane === side && this.activeId === targetId) {
      if (!opts?.skipFocusView) this.focusActiveView()
      return true
    }
    const wasSuspended = this.split.suspended
    if (target.dormant) this.reviveTab(target)
    const now = Date.now()
    const previous = this.tabs.find((t) => t.id === this.activeId)
    if (previous) previous.lastActiveAt = now
    target.lastActiveAt = now

    this.split.suspended = false
    this.split.activePane = side
    this.activeId = targetId

    if (wasSuspended) {
      this.layout()
    }
    if (target.view) this.installPaletteShortcut(target.view.webContents)
    const previousWc = previous?.view?.webContents
    if (previousWc && previous.id !== targetId) this.aiSlot.markStale(previousWc.id)
    if (HOSTED_AI_SLOT_KINDS.has(target.kind)) this.requestAiSlotRect()
    if (appForKind(target.kind)?.open?.spare) this.scheduleSpareView(3000)
    else this.discardSpareView()
    this.refreshActiveTargets()
    if (!opts?.skipFocusView) this.focusActiveView()
    if (!wasSuspended) {
      this.syncDrawerOverlay()
      this.syncDockOverlay()
      this.syncTopBarOverlay()
    }
    this.notifySplitChange()
    this.onChanged()
    return true
  }

  getSplitTabs(): {
    left: { id: string; kind: TabKind; webContents: WebContents } | null
    right: { id: string; kind: TabKind; webContents: WebContents } | null
    syncScroll: boolean
  } | null {
    if (!this.split) return null
    const resolveSide = (id: string) => {
      const tab = this.tabs.find((t) => t.id === id)
      const wc = tab?.view?.webContents
      if (!tab || !wc || wc.isDestroyed()) return null
      return { id: tab.id, kind: tab.kind, webContents: wc }
    }
    return {
      left: resolveSide(this.split.leftTabId),
      right: resolveSide(this.split.rightTabId),
      syncScroll: this.split.syncScroll,
    }
  }

  activateTab(id: string): boolean {
    const target = this.tabs.find((t) => t.id === id)
    if (!target) return false
    if (target.dormant) this.reviveTab(target)
    const now = Date.now()
    const previous = this.tabs.find((t) => t.id === this.activeId)
    if (previous) previous.lastActiveAt = now
    target.lastActiveAt = now
    if (this.split) {
      if (id === HOME_ID) {
        this.split.suspended = true
      } else if (id === this.split.leftTabId || id === this.split.rightTabId) {
        this.split.suspended = false
        this.split.activePane = id === this.split.leftTabId ? 'left' : 'right'
      } else if (!this.split.suspended) {
        if (this.split.activePane === 'left') this.split.leftTabId = id
        else this.split.rightTabId = id
      } else {
        this.split = null
      }
    }
    this.activeId = id
    // A document opened before Home's first content-rect report (a launch
    // with file arguments) is held hidden: the only geometry known is the
    // computed fallback, whose x/y would cover the desktop's sidebar and
    // strip for the first frames. Home's own layer shows meanwhile, and the
    // first report reveals the view at its true bounds (layout()).
    const ready = this.stageRect !== null
    const bounds = this.contentBounds()
    const isPresenting =
      (this.htmlFullScreenId !== null && this.htmlFullScreenId === id) ||
      !!(target.view && this.bleedWcIds.has(target.view.webContents.id))
    let laidOutSplit = false
    if (this.split && !this.split.suspended && !isPresenting) {
      const leftTab = this.tabs.find((t) => t.id === this.split!.leftTabId)
      const rightTab = this.tabs.find((t) => t.id === this.split!.rightTabId)
      if (leftTab && rightTab && (leftTab.dormant || !leftTab.view?.webContents?.isDestroyed?.()) && (rightTab.dormant || !rightTab.view?.webContents?.isDestroyed?.()) && leftTab.id !== rightTab.id && isSplitEligibleKind(leftTab.kind) && isSplitEligibleKind(rightTab.kind)) {
        if (leftTab.dormant) this.reviveTab(leftTab)
        if (rightTab.dormant) this.reviveTab(rightTab)
        const splitLayout = isSettledRect(bounds) ? computeSplitViewLayout(bounds, this.split.ratio) : null
        const focusedTab = this.split.activePane === 'right' ? rightTab : leftTab
        for (const t of this.tabs) {
          t.view?.setVisible(ready && (splitLayout?.collapsed ? t.id === focusedTab.id : t.id === leftTab.id || t.id === rightTab.id))
        }
        if (splitLayout) {
          if (splitLayout.collapsed) focusedTab.view?.setBounds(splitLayout.single)
          else { this.split.ratio = splitLayout.effectiveRatio; leftTab.view?.setBounds(splitLayout.left); rightTab.view?.setBounds(splitLayout.right) }
        }
        if (leftTab.view) this.installPaletteShortcut(leftTab.view.webContents)
        if (rightTab.view) this.installPaletteShortcut(rightTab.view.webContents)
        laidOutSplit = true
      } else {
        this.split = null
      }
    }
    if (this.pendingDocsReveal && this.pendingDocsReveal.tabId !== id) {
      this.cancelPendingDocsReveal()
    }
    if (!laidOutSplit) {
      for (const t of this.tabs) t.view?.setVisible(ready && t.id === id)
      // a bring-forward while the window is minimized or mid-restore must not
      // zero-size the view being activated (same guard as layout())
      if (target.view && isSettledRect(bounds)) target.view.setBounds(bounds)
      if (target.view) this.installPaletteShortcut(target.view.webContents)
    }
    // the visibility sweep above may have hidden another browser tab's chrome
    // and shown this one: their page views (chrome siblings in this window's
    // contentView) follow here
    this.syncBrowserPages()
    // the AI slot's report belongs to the tab that measured it: the tab
    // being left may drift while hidden, so its rect is stale until it
    // re-reports — and a docs tab being activated is asked for a fresh one
    // right away, so the drawer's window-edge fallback lasts one round trip
    const previousWc = previous?.view?.webContents
    if (previousWc && previous.id !== id) this.aiSlot.markStale(previousWc.id)
    if (HOSTED_AI_SLOT_KINDS.has(target.kind)) this.requestAiSlotRect()
    if (appForKind(target.kind)?.open?.spare) this.scheduleSpareView(3000)
    else this.discardSpareView()
    this.refreshActiveTargets()
    this.focusActiveView()
    // the overlay's host changed with the active tab: a document activates it
    // (if the drawer is open), Home stands it down — and any view this
    // activation added or revealed must end up below the overlay, which the
    // sync's topmost re-add guarantees
    this.syncDrawerOverlay()
    // the dock's strip follows the same activation (mounted for a document,
    // stood down over Home) in the same order layout() uses — after the
    // drawer's sync, so the dock ends the pass topmost. Without this a plain
    // activation with no layout trigger (openBrowser, a tab click) mounts no
    // hot edge until something resizes
    this.syncDockOverlay()
    this.syncTopBarOverlay()
    this.notifySplitChange()
    this.onChanged()
    return true
  }

  /** Hand keyboard focus to the active tab's view. The click that opened or
   *  switched a tab lands on the chrome webContents (tab strip, Home list),
   *  and a WebContentsView made visible does not take focus on its own — so
   *  without this, typing after every open/switch keeps going to a hidden
   *  view. Home has no view of its own; the shell window's webContents is
   *  the focus target there. Skipped while the window is unfocused
   *  (background opens must not steal OS focus); the window's `focus`
   *  handler re-runs it. */
  focusActiveView(): void {
    if (this.shellWindow.isDestroyed() || !this.shellWindow.isFocused()) return
    const target = this.tabs.find((t) => t.id === this.activeId)
    if (!target) return
    if (target.view) target.view.webContents.focus()
    else this.shellWindow.webContents.focus()
  }

  /** Re-point the process-global active-editor targets and the app menu at this
   *  window's active tab. Called on every activation and on shell-window focus:
   *  a detached editor window ("Open in New Window") claims the same globals
   *  while it is focused. */
  refreshActiveTargets(): void {
    const target = this.tabs.find((t) => t.id === this.activeId)
    if (!target) return
    for (const descriptor of documentApps) {
      descriptor.claimActiveTarget?.(
        descriptor.id === target.kind && target.view ? () => target.view!.webContents : () => null,
      )
    }
    this.applyMenuFor(target.present ? 'home' : target.kind)
  }

  /** move a tab to a new index in the strip; Home is pinned at index 0 */
  reorderTab(id: string, toIndex: number): void {
    if (id === HOME_ID) return
    const fromIndex = this.tabs.findIndex((t) => t.id === id)
    if (fromIndex < 0) return
    const clamped = Math.min(Math.max(Math.trunc(toIndex), 1), this.tabs.length - 1)
    if (clamped === fromIndex) return
    const [moved] = this.tabs.splice(fromIndex, 1)
    this.tabs.splice(clamped, 0, moved)
    this.onChanged()
  }

  /** kind, title and file of the document tab rendered by `webContentsId` (Home has no view) */
  describeWebContents(
    webContentsId: number,
  ): { kind: TabKind; title: string; filePath?: string } | null {
    const tab = this.tabs.find((t) => t.view?.webContents.id === webContentsId)
    if (!tab) return null
    return { kind: tab.kind, title: tab.title, ...(tab.filePath ? { filePath: tab.filePath } : {}) }
  }

  tabIdForWebContents(webContentsId: number): string | undefined {
    return this.tabs.find((t) => t.view?.webContents.id === webContentsId)?.id
  }

  /** a module opened a file inside an existing tab (⌘O / queued path) — sync title + dedupe path */
  setTabFileFor(webContentsId: number, filePath: string): void {
    const tab = this.tabs.find((t) => t.view?.webContents.id === webContentsId)
    if (!tab) return
    tab.filePath = filePath
    tab.title = basename(filePath)
    this.onChanged()
  }

  /** an untitled document named itself before its first save (html: from the first AI request);
   *  browser tabs retitle continuously the same way — their page owns the title */
  setTabTitleFor(webContentsId: number, title: string): void {
    const tab = this.tabs.find((t) => t.view?.webContents.id === webContentsId)
    if (!tab || tab.filePath || tab.title === title) return
    tab.title = title
    this.onChanged()
  }

  /** a browser tab's page published (or dropped) its favicon — sync the strip entry */
  setTabFaviconFor(webContentsId: number, faviconUrl: string | null): void {
    const tab = this.tabs.find((t) => t.view?.webContents.id === webContentsId)
    if (!tab || tab.favicon === faviconUrl) return
    if (faviconUrl === null) delete tab.favicon
    else tab.favicon = faviconUrl
    this.onChanged()
  }

  /** a file was renamed on disk (rename from the Home list) — sync any open tab's title/path;
   *  returns the affected views so callers can notify the embedded editors */
  renameTabFile(
    oldPath: string,
    newPath: string,
  ): Array<{ kind: TabKind; webContents: WebContents }> {
    const affected: Array<{ kind: TabKind; webContents: WebContents }> = []
    let renamed = 0
    for (const tab of this.tabs) {
      if (tab.filePath !== oldPath) continue
      tab.filePath = newPath
      tab.title = basename(newPath)
      renamed++
      if (tab.view) affected.push({ kind: tab.kind, webContents: tab.view.webContents })
    }
    if (renamed > 0) this.onChanged()
    return affected
  }

  /** live tabs of one app kind (MCP bridges and the close guard resolve their targets through this) */
  tabsOfKind(kind: DocumentTabKind): Array<{ id: string; webContents: WebContents }> {
    return this.tabs
      .filter((t) => t.kind === kind && t.view)
      .map((t) => ({ id: t.id, webContents: t.view!.webContents }))
  }

  /** tabs of one app kind whose module reports unsaved changes (shell-close guard) */
  dirtyTabsOfKind(kind: DocumentTabKind): Array<{ id: string; webContents: WebContents }> {
    const isDirty = appForKind(kind)?.isDirty
    if (!isDirty) return []
    return this.tabs
      .filter((t) => t.kind === kind && t.view && isDirty(t.view.webContents))
      .map((t) => ({ id: t.id, webContents: t.view!.webContents }))
  }

  /** sheets tabs whose renderer reports unsaved journal edits (shell-close guard) */
  dirtySheetsTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.dirtyTabsOfKind('sheets')
  }

  /** pdf tabs whose renderer reports unsaved markups/form edits (shell-close guard) */
  dirtyPdfTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.dirtyTabsOfKind('pdf')
  }

  /** markdown tabs whose renderer reports unsaved edits (shell-close guard) */
  dirtyMarkdownTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.dirtyTabsOfKind('markdown')
  }

  /** html tabs whose renderer reports unsaved edits (shell-close guard) */
  dirtyHtmlTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.dirtyTabsOfKind('html')
  }

  /** whiteboard tabs whose main-process board has unsaved edits (shell-close guard) */
  dirtyWhiteboardTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.dirtyTabsOfKind('whiteboard')
  }

  /** slides tabs whose main-process session has unsaved edits (shell-close guard) */
  dirtySlidesTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.dirtyTabsOfKind('slides')
  }

  /** all live docs tabs — dirtiness lives renderer-side, caller queries async (shell-close guard) */
  docsTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.tabsOfKind('docs')
  }

  /** all live slides tabs (MCP bridge resolves its new tab's webContents through this) */
  slidesTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.tabsOfKind('slides')
  }

  /** all live sheets tabs (MCP bridge resolves its new tab's webContents through this) */
  sheetsTabs(): Array<{ id: string; webContents: WebContents }> {
    return this.tabsOfKind('sheets')
  }

  /** Move focus to the adjacent tab, wrapping at either end (platform tab keys). */
  activateAdjacentTab(delta: 1 | -1): void {
    if (this.tabs.length <= 1) return
    const idx = this.tabs.findIndex((t) => t.id === this.activeId)
    if (idx < 0) return
    const nextIdx = (idx + delta + this.tabs.length) % this.tabs.length
    this.activateTab(this.tabs[nextIdx]!.id)
  }

  /** closes whichever tab is currently active; no-op for Home (Cmd+W target) */
  closeActiveTab(): void {
    void this.closeTab(this.activeId)
  }

  async closeTab(id: string): Promise<void> {
    if (id === HOME_ID) return
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab || this.closingIds.has(id)) return
    const descriptor = appForKind(tab.kind)
    let closeGuard: AppCloseGuard | null = null
    if (descriptor && tab.view) {
      if (descriptor.queryDirty) {
        // docs dirty state lives in the renderer and needs an async query; skip
        // the guard when clean (avoids a flash activation)
        this.closingIds.add(id)
        try {
          if (await descriptor.queryDirty(tab.view.webContents))
            closeGuard = descriptor.requestClose
        } finally {
          this.closingIds.delete(id)
        }
      } else if (descriptor.isDirty?.(tab.view.webContents)) {
        closeGuard = descriptor.requestClose
      }
    }
    if (closeGuard && tab.view) {
      // Bring the tab into view so the save prompt has visible context.
      if (this.activeId !== id) this.activateTab(id)
      this.closingIds.add(id)
      try {
        if (!(await closeGuard(tab.view.webContents, this.shellWindow))) return
      } finally {
        this.closingIds.delete(id)
      }
    }
    this.removeTab(id)
  }

  /**
   * Close a tab with no save prompt. The caller must have already settled the
   * document's unsaved changes (the MCP close tool saves or discards first):
   * this is the plain removal step of `closeTab`, so a dialog never appears in
   * a flow the user did not start.
   * Returns false when there is no such tab (already closed) or one is mid-prompt.
   */
  closeTabWithoutPrompt(id: string): boolean {
    if (id === HOME_ID) return false
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab || this.closingIds.has(id)) return false
    this.removeTab(id)
    return true
  }

  /** detach + drop one tab and re-activate a neighbour (no guards, no prompts) */
  private removeTab(id: string): void {
    const idx = this.tabs.findIndex((t) => t.id === id)
    if (idx < 0) return
    const wasSplitMember =
      this.split !== null && (this.split.leftTabId === id || this.split.rightTabId === id)
    const splitSiblingId = wasSplitMember
      ? this.split!.leftTabId === id
        ? this.split!.rightTabId
        : this.split!.leftTabId
      : null
    if (wasSplitMember) {
      this.split = null
    }
    if (this.pendingDocsReveal?.tabId === id) this.cancelPendingDocsReveal()
    else if (this.pendingDocsReveal?.visibleTabId === id) {
      this.finishPendingDocsReveal(this.pendingDocsReveal.tabId)
    }
    if (this.htmlFullScreenId === id) this.htmlFullScreenId = null
    const [removed] = this.tabs.splice(idx, 1)
    if (removed.filePath && !removed.present)
      this.closedListener?.({ kind: removed.kind, filePath: removed.filePath })
    if (removed.view) {
      const wcId = removed.view.webContents?.id
      if (wcId !== undefined) this.compareInits.delete(wcId)
      removed.view.setVisible(false)
      this.shellWindow.contentView.removeChildView(removed.view)
      destroyView(removed.kind, removed.view)
    }
    if (this.activeId === id) {
      const sibling = splitSiblingId ? this.tabs.find((t) => t.id === splitSiblingId) : undefined
      const fallback = sibling ?? this.tabs[idx - 1] ?? this.tabs[0]
      this.activateTab(fallback.id)
    } else {
      if (wasSplitMember) {
        this.layout()
        this.notifySplitChange()
      }
      this.onChanged()
    }
  }

  /** a tab with an available renderer; crashed tabs belong to the recovery prompt */
  private isLive(tab: TabRecord): boolean {
    const wc = tab.view?.webContents
    if (!wc || wc.isDestroyed()) return false
    return typeof wc.isCrashed !== 'function' || !wc.isCrashed()
  }

  setPinned(id: string, pinned: boolean): void {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab || tab.kind === 'home') return
    tab.pinned = pinned
    this.onChanged()
  }

  /**
   * Destroy the renderer of a background tab and keep only what is needed to
   * reopen it: kind, path, title, position. Refuses the active tab, pinned
   * tabs, untitled documents, Present tabs, the manual, a tab mid-prompt or in
   * HTML fullscreen, and anything with unsaved changes. Resolves true when the
   * tab went to sleep.
   */
  async sleepTab(id: string): Promise<boolean> {
    const tab = this.tabs.find((t) => t.id === id)
    if (!tab?.view || !this.canSleep(tab)) return false
    if (await this.tabIsDirty(tab)) return false
    // re-check: the dirty query yielded, and the user may have switched here meanwhile
    if (!tab.view || !this.canSleep(tab)) return false
    const view = tab.view
    tab.view = null
    tab.dormant = true
    view.setVisible(false)
    this.shellWindow.contentView.removeChildView(view)
    destroyView(tab.kind, view)
    this.onChanged()
    return true
  }

  private canSleep(tab: TabRecord): boolean {
    if (this.split && (tab.id === this.split.leftTabId || tab.id === this.split.rightTabId)) {
      return false
    }
    return (
      tab.id !== this.activeId &&
      this.isLive(tab) &&
      !tab.pinned &&
      !tab.present &&
      !!tab.filePath &&
      tab.kind !== 'home' &&
      tab.kind !== 'help' &&
      tab.kind !== 'terminal' &&
      !this.closingIds.has(tab.id) &&
      this.htmlFullScreenId !== tab.id
    )
  }

  /** rebuild a sleeping tab's view from its file, in place; the caller shows it */
  private reviveTab(tab: TabRecord): void {
    const view = tab.filePath ? appForKind(tab.kind)?.createView(tab.filePath) : undefined
    if (!view) return
    this.shellWindow.contentView.addChildView(view)
    view.setVisible(false)
    this.trackHtmlFullScreen(view)
    this.attachSplitFocusListener(view)
    tab.view = view
    tab.dormant = false
    // the wake is a lease for the sleep clock, not user attention: the
    // palette's MRU must keep ranking by visits, so this never touches
    // lastActiveAt (a background agent's read is not the user's editor)
    tab.lastWokenAt = Date.now()
  }

  /** a sleeping tab asked for by its webContents (agents, CLI, menus) wakes in the background */
  private ensureLive(tab: TabRecord | undefined): TabRecord | undefined {
    if (tab?.dormant) {
      this.reviveTab(tab)
      this.onChanged()
    }
    return tab
  }

  /**
   * One pass of the sleep policy: background tabs idle past `policy.idleMs`
   * sleep while more than `policy.maxLiveTabs` renderers are alive; over the
   * memory budget the oldest sleeps regardless. Returns the ids put to sleep.
   */
  async sleepIdleTabs(
    policy: SleepPolicy,
    now = Date.now(),
    overBudget = false,
  ): Promise<string[]> {
    const live = this.tabs.filter((t) => this.isLive(t))
    const candidates: { id: string; lastActiveAt: number }[] = []
    // dirtiness is resolved here, not in canSleep: it is async for docs, and a
    // dirty tab left among the candidates would be picked (and refused) on
    // every sweep, starving the clean tabs behind it
    for (const t of live) {
      if (this.canSleep(t) && !(await this.tabIsDirty(t)))
        // the idle clock counts the newest of the user's last visit and the
        // renderer's last wake: a background-woken tab keeps its lease
        // without pretending the user looked at it
        candidates.push({
          id: t.id,
          lastActiveAt: Math.max(t.lastActiveAt, t.lastWokenAt ?? 0),
        })
    }
    const slept: string[] = []
    for (const id of pickTabsToSleep(candidates, live.length, policy, now, overBudget)) {
      if (await this.sleepTab(id)) slept.push(id)
    }
    return slept
  }

  /**
   * Run the sleep policy every minute while `enabled()` holds. The live-tab
   * cap follows the machine's memory; the budget check sums every process of
   * the app against a share of physical memory.
   */
  startSleepSweeper(enabled: () => boolean): () => void {
    const policy: SleepPolicy = {
      maxLiveTabs:
        envNumber('GENOFFICE_TAB_SLEEP_MAX_LIVE') ??
        defaultMaxLiveTabs(process.getSystemMemoryInfo().total * 1024),
      idleMs: envNumber('GENOFFICE_TAB_SLEEP_IDLE_MS') ?? DEFAULT_IDLE_MS,
    }
    let running = false
    const timer = setInterval(
      () => {
        if (!enabled() || running || this.shellWindow.isDestroyed()) return
        running = true
        void this.sleepIdleTabs(policy, Date.now(), appOverMemoryBudget()).finally(() => {
          running = false
        })
      },
      envNumber('GENOFFICE_TAB_SLEEP_SWEEP_MS') ?? SLEEP_SWEEP_INTERVAL_MS,
    )
    timer.unref?.()
    return () => clearInterval(timer)
  }

  /** told when a tab with a file is closed (not detached), so it can be reopened */
  setClosedListener(listener: ((tab: { kind: TabKind; filePath: string }) => void) | null): void {
    this.closedListener = listener
  }

  /** Remove a tab from the strip WITHOUT destroying its WebContentsView and
   *  hand it to the caller ("Open in New Window" — the live document, unsaved
   *  edits included, moves into a detached editor window). Null while a close
   *  prompt is pending on the tab. */
  detachTab(id: string): DetachedTab | null {
    if (id === HOME_ID) return null
    const idx = this.tabs.findIndex((t) => t.id === id)
    const tab = idx >= 0 ? this.tabs[idx] : undefined
    if (!tab?.view || tab.present || this.closingIds.has(id)) return null
    const wasSplitMember =
      this.split !== null && (this.split.leftTabId === id || this.split.rightTabId === id)
    const splitSiblingId = wasSplitMember
      ? this.split!.leftTabId === id
        ? this.split!.rightTabId
        : this.split!.leftTabId
      : null
    if (wasSplitMember) {
      this.split = null
    }
    this.tabs.splice(idx, 1)
    if (this.pendingDocsReveal?.tabId === id) this.cancelPendingDocsReveal()
    else if (this.pendingDocsReveal?.visibleTabId === id) {
      this.finishPendingDocsReveal(this.pendingDocsReveal.tabId)
    }
    if (this.htmlFullScreenId === id) this.htmlFullScreenId = null
    const view = tab.view
    view.setVisible(false)
    // its AI-slot report is stale the moment the view leaves: the detached
    // window reflows it freely (its own resizes), and while the wc lives on —
    // so the tracker's keying would still match on re-dock — an armed
    // pre-detach rect would feed the overlay stale geometry before the
    // activation's own re-measure lands
    this.aiSlot.markStale(view.webContents.id)
    this.shellWindow.contentView.removeChildView(view)
    // the view leaves for its own window: a companion view beside it here (the
    // browser page) must be unparented now, before that window's teardown or
    // the strip's next activation leaves it painted where its tab no longer is
    appForKind(tab.kind)?.syncView?.(view.webContents, null)
    if (this.activeId === id) {
      const sibling = splitSiblingId ? this.tabs.find((t) => t.id === splitSiblingId) : undefined
      const fallback = sibling ?? this.tabs[idx - 1] ?? this.tabs[0]
      this.activateTab(fallback.id)
    } else {
      if (wasSplitMember) {
        this.layout()
        this.notifySplitChange()
      }
      this.onChanged()
    }
    return { view, kind: tab.kind, title: tab.title, filePath: tab.filePath }
  }

  /** Whether a tab can leave the strip for its own window (tear-off / Open in
   *  New Window): every document tab except a chrome-free Present tab. */
  canDetachTab(id: string): boolean {
    const tab = this.tabs.find((t) => t.id === id)
    return !!tab?.view && !tab.present && !this.closingIds.has(id)
  }

  /**
   * The inverse of detachTab: a live view coming back from a detached window
   * (dock by dragging the window onto the strip, or a tear-off that returned
   * mid-gesture) becomes a tab again at `index` — Home stays pinned at 0, an
   * out-of-range or omitted index appends — and is activated. The document,
   * unsaved edits included, is untouched: only the view's parent changes.
   */
  attachTab(record: DetachedTab, index?: number): string {
    const id = `t${this.nextId++}`
    const { view } = record
    this.shellWindow.contentView.addChildView(view)
    view.setVisible(false)
    this.trackHtmlFullScreen(view)
    this.attachSplitFocusListener(view)
    const slot =
      index === undefined || !Number.isFinite(index)
        ? this.tabs.length
        : Math.min(Math.max(Math.trunc(index), 1), this.tabs.length)
    this.tabs.splice(slot, 0, {
      id,
      kind: record.kind,
      view,
      title: record.title,
      filePath: record.filePath,
      lastActiveAt: Date.now(),
    })
    this.activateTab(id)
    return id
  }

  /** the editor tab showing this file, whichever app owns it (path compared after resolving links) */
  findTabByPath(
    path?: string,
  ): { id: string; kind: TabKind; webContents: WebContents } | undefined {
    const wanted = canonicalPath(path)
    const tab = this.ensureLive(
      this.tabs.find(
        (t) =>
          (t.view || t.dormant) && t.filePath && !t.present && canonicalPath(t.filePath) === wanted,
      ),
    )
    return tab?.view ? { id: tab.id, kind: tab.kind, webContents: tab.view.webContents } : undefined
  }

  webContentsForTab(id: string): WebContents | undefined {
    return this.ensureLive(this.tabs.find((t) => t.id === id))?.view?.webContents
  }

  /** the tab of one app kind showing this file (the open route's dedupe, per kind) */
  findTabOfKindByPath(kind: DocumentTabKind, path?: string): string | undefined {
    const wanted = canonicalPath(path)
    return this.tabs.find(
      (t) =>
        t.kind === kind &&
        (t.view || t.dormant) &&
        t.filePath &&
        !t.present &&
        canonicalPath(t.filePath) === wanted,
    )?.id
  }

  findDocsTabByPath(path?: string): string | undefined {
    return this.findTabOfKindByPath('docs', path)
  }

  findSheetsTab(): string | undefined {
    return this.tabs.find((t) => t.kind === 'sheets')?.id
  }

  findSheetsTabByPath(path?: string): string | undefined {
    return this.findTabOfKindByPath('sheets', path)
  }

  findSlidesTabByPath(path?: string): string | undefined {
    return this.findTabOfKindByPath('slides', path)
  }

  findPdfTabByPath(path?: string): string | undefined {
    return this.findTabOfKindByPath('pdf', path)
  }

  findMarkdownTabByPath(path?: string): string | undefined {
    return this.findTabOfKindByPath('markdown', path)
  }

  findHtmlTabByPath(path?: string): string | undefined {
    return this.findTabOfKindByPath('html', path)
  }

  /** the active tab's html view, if the active tab is html (html menu target) */
  activeHtmlTab(): { id: string; webContents: WebContents; filePath?: string } | undefined {
    const tab = this.tabs.find((t) => t.id === this.activeId)
    return tab?.kind === 'html' && tab.view && !tab.present
      ? { id: tab.id, webContents: tab.view.webContents, filePath: tab.filePath }
      : undefined
  }

  /** the active tab's markdown view, if the active tab is markdown (markdown menu target) */
  activeMarkdownTab(): { id: string; webContents: WebContents; filePath?: string } | undefined {
    const tab = this.tabs.find((t) => t.id === this.activeId)
    return tab?.kind === 'markdown' && tab.view
      ? { id: tab.id, webContents: tab.view.webContents, filePath: tab.filePath }
      : undefined
  }

  /** the active tab's pdf view, if the active tab is a pdf (pdf menu target) */
  activePdfTab(): { id: string; webContents: WebContents; filePath?: string } | undefined {
    const tab = this.tabs.find((t) => t.id === this.activeId)
    return tab?.kind === 'pdf' && tab.view
      ? { id: tab.id, webContents: tab.view.webContents, filePath: tab.filePath }
      : undefined
  }
}

/** release a view's renderer; an app whose teardown needs main-process bookkeeping
 *  (docs) gets it dropped before the close */
function destroyView(kind: TabKind, view: WebContentsView): void {
  // captured once and guarded: a view's webContents getter can read undefined
  // once the native side detaches (the destroyed-time crash class), and a
  // teardown with nothing left to destroy is a no-op, never a process crash
  const wc = view.webContents
  if (!wc || wc.isDestroyed()) return
  appForKind(kind)?.teardown?.(wc)
  wc.close()
}

/** test hooks: the sweep is minutes-scale by design, too slow for an e2e run */
function envNumber(name: string): number | undefined {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : undefined
}

function appOverMemoryBudget(): boolean {
  try {
    const usedKB = app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0)
    return usedKB > process.getSystemMemoryInfo().total * MEMORY_BUDGET_SHARE
  } catch {
    return false
  }
}

export function canonicalPath(path: string | undefined): string | undefined {
  if (path === undefined) return undefined
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/** The manual shares the shell's renderer bundle and preload: the view is just
    the shell renderer at ?mode=help. Dev serves it from the dev server, the
    packaged app from the `help` scheme root registered in shell main. */
function createHelpView(topic?: string): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // the help tab throttles like every other tab view: a hidden manual
      // must not keep its renderer awake (issue #27 item 1)
    },
  })
  view.webContents.setWindowOpenHandler(({ url }) => {
    const target = safeExternalUrl(url)
    if (target) void shell.openExternal(target)
    return { action: 'deny' }
  })
  void view.webContents.loadURL(
    rendererUrl(process.env.ELECTRON_RENDERER_URL, 'help', {
      mode: 'help',
      ...(topic ? { topic } : {}),
    }),
  )
  return view
}

/** The Document Compare view shares the shell's renderer bundle and preload at ?view=compare. */
function createCompareView(): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  view.webContents.setWindowOpenHandler(({ url }) => {
    const target = safeExternalUrl(url)
    if (target) void shell.openExternal(target)
    return { action: 'deny' }
  })
  void view.webContents.loadURL(
    rendererUrl(process.env.ELECTRON_RENDERER_URL, 'help', {
      view: 'compare',
    }),
  )
  return view
}

/** The standalone terminal view shares the shell's renderer bundle and preload at ?view=terminal. */
function createTerminalView(sessionId?: string): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  view.webContents.setWindowOpenHandler(({ url }) => {
    const target = safeExternalUrl(url)
    if (target) void shell.openExternal(target)
    return { action: 'deny' }
  })
  void view.webContents.loadURL(
    rendererUrl(process.env.ELECTRON_RENDERER_URL, 'help', {
      view: 'terminal',
      ...(sessionId ? { session: sessionId } : {}),
    }),
  )
  return view
}
