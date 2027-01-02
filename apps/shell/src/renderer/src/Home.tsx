import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import type { DragEvent as ReactDragEvent, ReactElement } from 'react'
import {
  AiDock,
  aiMotionReduced,
  defaultPetPos,
  normalizeAiDockPrefs,
  PET_SIZE,
  readLocalAiDockPrefs,
  writeLocalAiDockPrefs,
} from './AiDock'
import { IDLE_PET_RUN_SNAPSHOT, type AiPetRunSnapshot } from './ai-pet-state'
import {
  AI_PET_IDS,
  mergeAiPetPrefs,
  normalizeAiPetPrefs,
  type AiPetPrefs,
  type AiPetPrefsPatch,
} from '../../shared/ai-pet-prefs'
import { playPetSound } from './ai-pet-sound'
import {
  addDockCustom,
  type DockCustomPlace,
  normalizeDockPrefs,
  removeDockCustom,
  type DockCustomAddStatus,
  type DockCustomCandidate,
  type DockCustomItem,
  type DockOpenState,
  type DockPrefs,
} from '../../shared/dock-prefs'
import { useDockBounce } from './dock-bounce'
import { DOCK_AUTOHIDE_DELAY_MS, DOCK_LAUNCHERS_GROUP, applyDockOrder } from './dock-math'
import { dockCustomLabel, dockCustomIcon, dockCustomTile } from './dock-custom'
import { DockFlyGhost, useDockFlyGhost, type DockGhostFrom } from './dock-ghost'
import { desktopAppOpen, isOpenableDocument } from './desktop-items'
import { HomeTabs, useSplitCompareActions } from './HomeTabs'
import { SplitViewHandle } from './SplitViewHandle'
import { FileBadge } from './file-badge'
import { placeFolderMenu } from './folder-menu-position'
import type {
  AccountStatus,
  AiDockPrefs,
  ButlerOpenDeskPayload,
  DockNavIntent,
  DockPlayerAction,
  FolderRoot,
  HomeApi,
  HomeTabEntry,
  MoveConflictPolicy,
  RecentEntry,
  FileSearchPage,
  FileSearchRerank,
  SplitPaneSide,
  SplitState,
  WindowChromeState,
} from '../../shared/home-api'
import type { TabsApi } from '../../shared/tabs-api'
import type { IntegrationsApi } from '../../shared/integrations-api'
import { useDismissablePopover } from '@genoffice/ui'
import { fileCountLabel, visiblePageCount } from './counts'
import { useI18n } from './locale'
import type { StringKey } from './locale'
import type { SettingsTarget } from './SettingsModal'
import { TEMPLATE_GALLERY_STRINGS } from './template-gallery-strings'
import { normalizeAskDeepLink, type AskQueryOrigin, type PendingAskQuery } from './ask-intent'
import { DesktopView } from './DesktopView'
import { DESKTOP_STRINGS } from './desktop-strings'
import { Dock, type DockItem, type DockMenuEntry } from './Dock'
import {
  ButlerGlyph,
  CloudGlyph,
  ComputerGlyph,
  DockAskIcon,
  DockDesktopIcon,
  DockRecentIcon,
  DockStarredIcon,
  DocsGlyph,
  FolderGlyph,
  GearGlyph,
  KbGlyph,
  PlayerGlyph,
  PlugGlyph,
  SessionsGlyph,
  TemplatesGlyph,
} from './app-glyphs'
import { TodoCard } from './todo-card'
import { DesktopWindow } from './DesktopWindow'
import {
  INITIAL_DESKTOP_WM_STATE,
  desktopWmReducer,
  hasFocusedVisibleWindow,
  zIndexOfWindow,
  type DesktopAppWindowKind,
  type DesktopWindowInstance,
  type DesktopWmState,
} from './desktop-wm'
import type {
  DesktopWindowMode,
  DesktopWindowSnap,
  StageBounds,
  WindowRect,
} from './desktop-window-geometry'
import type {
  MediaExternalCommand,
  MediaExternalLoadRequest,
  MediaPlaybackReport,
} from './MediaViewer'
import { getMediaPlayerStrings } from './media-player-strings'
import { bindRecentsChanged, onFilesChanged } from './file-events'
import { aiSetupNeeded } from './ai-setup-state'
import { SettingsModalHost } from './settings-modal-host'
import { DropToOpenOverlay } from './DropToOpenOverlay'
import { ActiveTabLiveLinkSlot } from './LiveLinkStatusBar'

const TemplateGallery = lazy(() =>
  import('./TemplateGallery').then((m) => ({ default: m.TemplateGallery })),
)
const CommandPalette = lazy(() =>
  import('./CommandPalette').then((m) => ({ default: m.CommandPalette })),
)
const CloudProjectsView = lazy(() =>
  import('./CloudProjectsView').then((m) => ({ default: m.CloudProjectsView })),
)
const KbCenterView = lazy(() => import('./KbCenterView').then((m) => ({ default: m.KbCenterView })))
const SessionsCenterView = lazy(() =>
  import('./SessionsCenterView').then((m) => ({ default: m.SessionsCenterView })),
)
const ComputerView = lazy(() => import('./ComputerView').then((m) => ({ default: m.ComputerView })))
const ButlerDeskView = lazy(() =>
  import('./ButlerDeskView').then((m) => ({ default: m.ButlerDeskView })),
)
const FilePreviewPane = lazy(() =>
  import('./FilePreviewPane').then((m) => ({ default: m.FilePreviewPane })),
)
const TerminalDrawer = lazy(() =>
  import('./terminal/TerminalDrawer').then((m) => ({ default: m.TerminalDrawer })),
)
const KbAskPanel = lazy(() => import('./KbAskPanel').then((m) => ({ default: m.KbAskPanel })))
const DesktopMediaPlayerWindow = lazy(() =>
  import('./DesktopMediaPlayerWindow').then((m) => ({ default: m.DesktopMediaPlayerWindow })),
)
import { sessionKeyOf, type SessionTarget } from './ask-session-binding'
import { FolderPicker } from './FolderPicker'
import { ConflictPrompt, GroupPicker } from './home-dialogs'
import { FileRow, SubfolderRow, type FileRowActions } from './HomeFileRows'
import { FileSearchBox, FileSearchHeading, FileSearchResults } from './HomeSearchPanel'
import { useFolderListings } from './useFolderListings'
import { ConfirmDialog, useConfirm } from './ConfirmDialog'
import {
  DRAG_PATHS_MIME,
  EmptyHint,
  FILTERS,
  FolderIcon,
  OPEN_LOCAL_EXTENSIONS,
  SortCheck,
  baseName,
  dirOf,
  fileName,
  fixedViewportWidth,
  isUnder,
  matchesFilter,
  rootOf,
} from './home-shared'
import { homeViewReducer, initialHomeViewState, readLaunchView, writeLaunchView } from './home-view'

import type { ProjectApi } from '@genoffice/project-store'

declare global {
  interface Window {
    aiOffice: HomeApi
    aiOfficeIntegrations?: IntegrationsApi
    /** Optional: a build without the project bridge keeps the panel in memory. */
    projectApi?: ProjectApi
  }
}

/** page size of the home list; scrolling to the bottom auto-loads the next page */
const PAGE_SIZE = 50

/**
 * Field-wise root-list equality, so loadRoot can keep the previous array's
 * identity when nothing changed: the expanded-listings effect keys on the
 * roots array, and a fresh identity on every focus refresh would re-list
 * every expanded folder — the exact cost the focus dirty-check avoids.
 */
const sameRootList = (a: FolderRoot[], b: FolderRoot[]): boolean =>
  a.length === b.length &&
  a.every(
    (r, i) =>
      r.path === b[i]!.path &&
      r.name === b[i]!.name &&
      r.usable === b[i]!.usable &&
      r.readable === b[i]!.readable &&
      r.removable === b[i]!.removable,
  )

/** greeting sublines on the home page: one is picked at random on entry */
const GREET_ASK_KEYS = [
  'greetAsk1',
  'greetAsk2',
  'greetAsk3',
  'greetAsk4',
  'greetAsk5',
  'greetAsk6',
] as const satisfies readonly StringKey[]

/**
 * The dock's open-target report's `view` field: the Home surface currently
 * showing, null while a document tab covers it. Pure so the derivation is
 * testable alone (the triple ternary it replaces was easy to misread).
 */
const TERMINAL_HEIGHT_STORAGE_KEY = 'genoffice.terminalDrawerHeight'
const TERMINAL_HEIGHT_DEFAULT = 300
const TERMINAL_HEIGHT_MIN = 180
const TERMINAL_HEIGHT_MAX = 520

function clampTerminalHeight(value: number): number {
  if (!Number.isFinite(value)) return TERMINAL_HEIGHT_DEFAULT
  return Math.min(TERMINAL_HEIGHT_MAX, Math.max(TERMINAL_HEIGHT_MIN, Math.round(value)))
}

function readTerminalDrawerHeight(): number {
  try {
    const raw = window.localStorage.getItem(TERMINAL_HEIGHT_STORAGE_KEY)
    if (!raw) return TERMINAL_HEIGHT_DEFAULT
    return clampTerminalHeight(Number(raw))
  } catch {
    return TERMINAL_HEIGHT_DEFAULT
  }
}

export function dockOpenViewOf(
  surface: 'desktop' | 'recent' | 'starred' | 'cloud' | null,
  docTabActive: boolean,
): DockOpenState['view'] {
  if (docTabActive) return null
  return surface
}

function findWmWindowByKind(
  state: DesktopWmState,
  kind: DesktopAppWindowKind,
): DesktopWindowInstance | undefined {
  for (let i = state.order.length - 1; i >= 0; i -= 1) {
    const win = state.windows[state.order[i]!]
    if (win?.kind === kind) return win
  }
  return undefined
}

function wmDockVisual(kind: Exclude<DesktopAppWindowKind, 'player'>): {
  readonly tile: string
  readonly icon: ReactElement
} {
  switch (kind) {
    case 'computer':
      return { tile: 'computer', icon: <ComputerGlyph /> }
    case 'preview':
      return { tile: 'docs', icon: <DocsGlyph /> }
    case 'kb':
      return { tile: 'kb', icon: <KbGlyph /> }
    case 'sessions':
      return { tile: 'sessions', icon: <SessionsGlyph /> }
    case 'butler':
      return { tile: 'butler', icon: <ButlerGlyph /> }
    case 'folder':
      return { tile: 'folder', icon: <FolderGlyph /> }
  }
}

// ── Main component ──────────────────────────────────────

export function Home() {
  const i18n = useI18n()
  const { t, lang } = i18n
  const langRef = useRef(lang)
  langRef.current = lang
  const tRef = useRef(t)
  tRef.current = t
  // the in-app confirm/alert pair that replaces the native window.confirm /
  // window.alert calls below; `dialog` renders at the component root
  const { alert: alertBox, dialog: confirmDialog } = useConfirm(t('ok'))
  // ── Paged list state (rows loaded for the current view + filter) ──
  const [entries, setEntries] = useState<RecentEntry[]>([])
  /** total count under the current view + filter (not just the loaded rows) */
  const [listTotal, setListTotal] = useState(0)
  /** Recent / Starred counts under the active type filter (empty-state copy) */
  const [navCounts, setNavCounts] = useState({ recent: 0, starred: 0 })
  const [loadingMore, setLoadingMore] = useState(false)
  // ── view-mode state machine ──
  // One reducer owns the four mutually exclusive content surfaces (see
  // home-view.ts); the old hand-written flags each switch function had to
  // clear are the reducer's single transition now. The `view`/`desktopMode`/
  // `cloudMode` locals below are the derived names the rest of this component
  // was written against. The ask panel is no longer among them: it is the AI
  // dock beside the content column, always mounted (see the dock state below).
  const [viewState, dispatchView] = useReducer(homeViewReducer, undefined, () =>
    initialHomeViewState(readLaunchView()),
  )
  const [wmState, dispatchWm] = useReducer(desktopWmReducer, INITIAL_DESKTOP_WM_STATE)
  const wmStateRef = useRef(wmState)
  wmStateRef.current = wmState
  const { surface, list: view } = viewState
  const desktopMode = surface === 'desktop'
  const desktopModeRef = useRef(desktopMode)
  desktopModeRef.current = desktopMode
  // Genspark web projects take over the content area (like a selected folder)
  const cloudMode = surface === 'cloud'
  const folderWindow = useMemo(() => {
    for (let i = wmState.order.length - 1; i >= 0; i -= 1) {
      const win = wmState.windows[wmState.order[i]!]
      if (win?.kind === 'folder') return win
    }
    return undefined
  }, [wmState.order, wmState.windows])
  const folderWindowPath =
    typeof folderWindow?.payload?.folderPath === 'string' ? folderWindow.payload.folderPath : null
  // non-null while a folder surface or desktop folder window is up
  const selectedFolder =
    surface === 'folder' ? viewState.folder : desktopMode ? folderWindowPath : null
  const [filter, setFilter] = useState('all')

  // ── the workbench: the AI drawer (overlay) and the embedded tab strip ──
  // The drawer's prefs persist in app-settings.json through the `aiDock`
  // channels; while a channel is absent (a partial test stub, a preload from
  // before the workbench), the localStorage copy stands in — written only
  // then, so it never shadows the real store once the channels exist. The
  // panel itself is mounted below whatever the prefs say — closed hides it,
  // it never unmounts it.
  const [dock, setDock] = useState<AiDockPrefs>(() => readLocalAiDockPrefs())
  const dockRef = useRef(dock)
  dockRef.current = dock
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.getAiDock !== 'function') return
    let alive = true
    void api
      .getAiDock()
      .then((prefs) => {
        if (alive) setDock(normalizeAiDockPrefs(prefs))
      })
      .catch(() => undefined)
    // the store is shared by every surface that renders the drawer: a write
    // made elsewhere (the native overlay's pet, panel-entry.tsx) arrives as a
    // broadcast so this copy never paints stale. Own writes ride it too, with
    // the value they just applied — a no-op, never a revert.
    if (typeof api.onAiDockChanged === 'function') {
      const off = api.onAiDockChanged((prefs) => setDock(normalizeAiDockPrefs(prefs)))
      return () => {
        alive = false
        off()
      }
    }
    return () => {
      alive = false
    }
  }, [])
  const [petRunState, setPetRunState] = useState<AiPetRunSnapshot>(IDLE_PET_RUN_SNAPSHOT)
  /** the dock prefs' one writer: state, ref, then the store — the same order
   *  the ask thread's ref-then-state writers keep, so a read right after the
   *  write sees the new value even before the paint */
  const applyDockPrefs = useCallback((patch: Partial<AiDockPrefs>) => {
    const next = normalizeAiDockPrefs({ ...dockRef.current, ...patch })
    dockRef.current = next
    setDock(next)
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.setAiDock === 'function') {
      void api.setAiDock(patch).catch(() => undefined)
    } else {
      writeLocalAiDockPrefs(next)
    }
  }, [])

  // ── the AI companion pet prefs (selected species, bubbles, sound, bond count) ──
  const [petPrefs, setPetPrefs] = useState<AiPetPrefs>(() => normalizeAiPetPrefs(undefined))
  const petPrefsRef = useRef(petPrefs)
  petPrefsRef.current = petPrefs
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.getAiPetPrefs !== 'function') return
    let alive = true
    void api
      .getAiPetPrefs()
      .then((prefs) => {
        if (alive) setPetPrefs(normalizeAiPetPrefs(prefs))
      })
      .catch(() => undefined)
    if (typeof api.onAiPetPrefsChanged === 'function') {
      const off = api.onAiPetPrefsChanged((prefs) => setPetPrefs(normalizeAiPetPrefs(prefs)))
      return () => {
        alive = false
        off()
      }
    }
    return () => {
      alive = false
    }
  }, [])
  const commitPetPrefs = useCallback((patch: AiPetPrefsPatch) => {
    setPetPrefs((prev) => {
      const next = mergeAiPetPrefs(prev, patch)
      petPrefsRef.current = next
      return next
    })
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.setAiPetPrefs === 'function') {
      void api.setAiPetPrefs(patch).catch(() => undefined)
    }
  }, [])
  const cycleNextPet = useCallback(() => {
    const current = petPrefsRef.current
    const idx = AI_PET_IDS.indexOf(current.petId)
    const nextId = AI_PET_IDS[(idx + 1) % AI_PET_IDS.length]
    commitPetPrefs({ petId: nextId })
    playPetSound(nextId, 'select', {
      enabled: current.sound,
      reducedMotion: aiMotionReduced(),
    })
  }, [commitPetPrefs])

  // ── the dock's own prefs (Settings > Dock: magnify, icon size, strength,
  // auto-hide, item order). The aiDock pair's shape: read normalized on
  // mount, follow the store's broadcast, write through the channel — the
  // optimistic local state keeps a drag's arrangement from snapping back
  // while the write round-trips, and the broadcast lands the same value.
  const [dockPrefs, setDockPrefs] = useState<DockPrefs>(() => normalizeDockPrefs(undefined))
  /**
   * The prefs' latest value, mirrored for event-time readers: the drop
   * handler below must keep a STABLE identity — the desktop's drag gesture
   * re-arms on its prop's identity, and the store watcher's delayed
   * broadcast (the echo of the previous drop's own write) would otherwise
   * change it mid-gesture. The render-time consumers keep reading the state.
   */
  const dockPrefsRef = useRef(dockPrefs)
  dockPrefsRef.current = dockPrefs
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.getDockPrefs !== 'function') return
    let alive = true
    void api
      .getDockPrefs()
      .then((prefs) => {
        if (alive) setDockPrefs(normalizeDockPrefs(prefs))
      })
      .catch(() => undefined)
    if (typeof api.onDockPrefsChanged === 'function') {
      const off = api.onDockPrefsChanged((prefs) => setDockPrefs(normalizeDockPrefs(prefs)))
      return () => {
        alive = false
        off()
      }
    }
    return () => {
      alive = false
    }
  }, [])
  const commitDockPrefs = useCallback((patch: Partial<DockPrefs>) => {
    setDockPrefs((prev) => normalizeDockPrefs({ ...prev, ...patch }))
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.setDockPrefs === 'function') {
      void api.setDockPrefs(patch).catch(() => undefined)
    }
  }, [])

  // the launch bounce's lifecycle: Home bounces only the templates item —
  // the one target that actually loads (its gallery list is a round trip);
  // nav switches are instant by contract and the drawer opens locally
  const bounce = useDockBounce()

  // The open document tabs, and which one is active: the main process pushes
  // them over the `onTabsChanged` contract (docs dirtiness resolved, detached
  // windows flagged, Home always first); a preload that predates it falls
  // back to the tab strip's own bridge (no dirty flags on that face — the
  // dots simply stay off until the contract is live). Home never edits the
  // list; every click rides back through `tabsActivate` / `tabsClose`.
  const [workTabs, setWorkTabs] = useState<readonly HomeTabEntry[]>([])
  const [workActiveId, setWorkActiveId] = useState<string | null>(null)
  const [splitState, setSplitState] = useState<SplitState | null>(null)
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    const stripBridge = window.aiOfficeTabs as Partial<TabsApi> | undefined
    let alive = true
    if (typeof api.splitGetState === 'function') {
      void api
        .splitGetState()
        .then((next) => {
          if (alive) setSplitState(next ?? null)
        })
        .catch(() => undefined)
    }
    if (typeof api.onTabsChanged === 'function') {
      const off = api.onTabsChanged((state) => {
        // the push includes Home itself; the strip renders its own desktop
        // item, so that entry never doubles up here
        setWorkTabs(state.tabs.filter((tab) => tab.kind !== 'home'))
        setWorkActiveId(state.activeId)
        setSplitState(state.split ?? null)
      })
      return () => {
        alive = false
        off()
      }
    }
    if (typeof stripBridge?.list !== 'function' || !stripBridge.onChanged) {
      return () => {
        alive = false
      }
    }
    const apply = (
      tabs: { id: string; kind: string; title: string; active: boolean; dirty?: boolean }[],
    ) => {
      setWorkTabs(
        tabs
          .filter((tab) => tab.kind !== 'home')
          .map((tab) => ({
            id: tab.id,
            kind: tab.kind as HomeTabEntry['kind'],
            title: tab.title,
            active: tab.active,
            dirty: tab.dirty === true,
            detached: false,
          })),
      )
      setWorkActiveId(tabs.find((tab) => tab.active)?.id ?? null)
    }
    void stripBridge.list().then(apply, () => undefined)
    const offStrip = stripBridge.onChanged(apply)
    return () => {
      alive = false
      offStrip()
    }
  }, [])
  /** a document tab is the active tab right now (the desktop item is not) */
  const docTabActive = workActiveId !== null && workActiveId !== 'home'
  const activeWorkTab = workTabs.find((tab) => tab.id === workActiveId) ?? null
  const activeLiveLinkHost =
    activeWorkTab &&
    (activeWorkTab.kind === 'docs' ||
      activeWorkTab.kind === 'slides' ||
      activeWorkTab.kind === 'whiteboard')
      ? activeWorkTab.kind
      : null
  const activeLiveLinkDocKey = activeWorkTab ? activeWorkTab.id : null
  const {
    onSplitToggle: handleSplitToggle,
    onSplitSwap: handleSplitSwap,
    onSplitSyncToggle: handleSplitSyncToggle,
    onOpenCompare: handleOpenCompare,
  } = useSplitCompareActions(workTabs, workActiveId, splitState)
  const handleSplitRatioChange = useCallback((ratio: number, commit: boolean) => {
    setSplitState((prev) => (prev ? { ...prev, ratio } : prev))
    const api = window.aiOffice as Partial<HomeApi>
    api.splitSetRatio?.(ratio, commit)
  }, [])
  const handleSplitFocusPane = useCallback((side: SplitPaneSide) => {
    setSplitState((prev) => (prev ? { ...prev, activePane: side } : prev))
    const api = window.aiOffice as Partial<HomeApi>
    void api.splitFocusPane?.(side).catch(() => undefined)
  }, [])
  const activateWorkTab = useCallback((id: string) => {
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.tabsActivate === 'function') void api.tabsActivate(id).catch(() => undefined)
    else window.aiOfficeTabs?.activate(id)
  }, [])
  const closeWorkTab = useCallback((id: string) => {
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.tabsClose === 'function') void api.tabsClose(id).catch(() => undefined)
    else window.aiOfficeTabs?.close(id)
  }, [])
  // the reveal verb below is a stable callback the dock's handlers capture
  // once, so the flag it gates on is read through a ref kept live per render
  const docTabActiveRef = useRef(docTabActive)
  docTabActiveRef.current = docTabActive

  /**
   * The dock's reveal verb — the one mechanism every dock navigation whose
   * outcome is content in Home's own surface calls alongside its view switch
   * (the same verb the work-tab strip's desktop item performs; the palette's
   * summon does the same). A document tab's native view covers the whole
   * content stage, and the dock's own surface is the one Home region the
   * covering view never reaches (the doc-mode overlay view), so without this
   * the click flips the view state underneath the document: the recent list
   * "opens" where nobody can see it, and the person reports the dock as
   * blocked by the document. It no-ops while Home already is the active tab.
   */
  const raiseHomeTab = useCallback(() => {
    if (!docTabActiveRef.current) return
    activateWorkTab('home')
  }, [activateWorkTab])

  // The content stage's rect, pushed to the main process on mount and on
  // every resize: the active document's WebContentsView is bounded to exactly
  // this area there, so the dock and the embedded strip keep their margins
  // around a document. Softened to a no-op wherever the channel is absent.
  const stageRef = useRef<HTMLDivElement>(null)
  const [windowStage, setWindowStage] = useState<StageBounds>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1200,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }))
  const [windowChromeState, setWindowChromeState] = useState<WindowChromeState>({
    maximized: false,
    fullScreen: false,
    autoHideEnabled: true,
    autoHideActive: false,
    revealed: false,
  })
  const [autoHideTopBarEnabled, setAutoHideTopBarEnabled] = useState(true)
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    let alive = true
    void api.getWindowChromeState?.().then(
      (state) => {
        if (alive) setWindowChromeState(state)
      },
      () => undefined,
    )
    const offChrome = api.onWindowChromeStateChanged?.((state) => {
      if (alive) setWindowChromeState(state)
    })
    void api.desktopPrefs?.().then(
      (prefs) => {
        if (alive) setAutoHideTopBarEnabled(prefs.autoHideTopBarOnMaximize !== false)
      },
      () => undefined,
    )
    const offPrefs = api.onDesktopPrefsChanged?.((prefs) => {
      if (alive) setAutoHideTopBarEnabled(prefs.autoHideTopBarOnMaximize !== false)
    })
    return () => {
      alive = false
      offChrome?.()
      offPrefs?.()
    }
  }, [])
  const topBarAutoHide = windowChromeState.autoHideActive
  const topBarRevealed = topBarAutoHide && windowChromeState.revealed
  useEffect(() => {
    if (!topBarAutoHide || !topBarRevealed) return
    let leaveReported = false
    const handlePointerMove = (event: PointerEvent) => {
      const tabsRect = document.querySelector('.work-tabs')?.getBoundingClientRect()
      const bandBottom = Math.max(52, Math.round((tabsRect?.bottom ?? 44) + 12))
      if (event.clientY > bandBottom) {
        if (!leaveReported) {
          leaveReported = true
          window.aiOffice.topBarHotEdge?.({ leave: true })
        }
      } else {
        leaveReported = false
      }
    }
    window.addEventListener('pointermove', handlePointerMove, { passive: true })
    return () => window.removeEventListener('pointermove', handlePointerMove)
  }, [topBarAutoHide, topBarRevealed])
  const effectivePlayerStage = useMemo<StageBounds>(
    () => (topBarAutoHide ? { ...windowStage, topInset: 8 } : windowStage),
    [topBarAutoHide, windowStage],
  )
  const effectiveStageRef = useRef(effectivePlayerStage)
  effectiveStageRef.current = effectivePlayerStage
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    const stage = stageRef.current
    const report = () => {
      const vw = window.innerWidth || Math.round(stage?.getBoundingClientRect().width ?? 1200)
      const vh = window.innerHeight || Math.round(stage?.getBoundingClientRect().height ?? 800)
      setWindowStage((prev) =>
        prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh },
      )
      if (typeof api.homeContentRect === 'function' && stage) {
        const rect = stage.getBoundingClientRect()
        api.homeContentRect({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
      }
    }
    report()
    const observer =
      typeof ResizeObserver === 'function' && stage ? new ResizeObserver(report) : null
    if (stage) observer?.observe(stage)
    window.addEventListener('resize', report)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [])

  /** the ask panel's focus request channel: each bump focuses its composer */
  const [focusComposerSeq, setFocusComposerSeq] = useState(0)
  // ── the desktop's lifted wallpaper ──
  // Home mounts the backdrop host at its root while the desktop view is
  // active; DesktopView portals its wallpaper layers in, so the whole window
  // sits on the wallpaper
  // pane. Leaving the desktop unmounts both — the list views see none of it.
  const [backdropHost, setBackdropHost] = useState<HTMLDivElement | null>(null)
  // ── Starred groups (named buckets the Starred view can filter on) ──
  // groups that currently have at least one starred file (drives the pills)
  const [starredGroups, setStarredGroups] = useState<string[]>([])
  // the group pill filtering the Starred list; null shows every group
  const [groupFilter, setGroupFilter] = useState<string | null>(null)
  // starred rows being moved to a group (GroupPicker modal)
  const [groupPicker, setGroupPicker] = useState<string[] | null>(null)
  // ── File search (names + indexed content); active while the box has text ──
  const [searchQuery, setSearchQuery] = useState('')
  const [searchPage, setSearchPage] = useState<FileSearchPage | null>(null)
  const [rerank, setRerank] = useState<{ key: string; result: FileSearchRerank } | null>(null)
  // bumped when the Jev settings change so the current results are judged again (or the order dropped)
  const [rerankSettingsTick, setRerankSettingsTick] = useState(0)
  const [settingsRequest, setSettingsRequest] = useState<SettingsTarget | null>(null)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const playerWin = wmState.windows['player']
  const playerOpen = playerWin !== undefined
  const playerMode: DesktopWindowMode = playerWin?.mode ?? 'normal'
  const playerFocused = playerOpen && wmState.activeId === 'player' && playerMode !== 'minimized'
  const [playerLoadReq, setPlayerLoadReq] = useState<MediaExternalLoadRequest | null>(null)
  const [playerCmd, setPlayerCmd] = useState<MediaExternalCommand | null>(null)
  const [playerPlayback, setPlayerPlayback] = useState<MediaPlaybackReport>({
    playing: false,
    title: '',
    hasPrev: false,
    hasNext: false,
  })
  const playerRestoreModeRef = useRef<DesktopWindowMode>('normal')
  const playerModeRef = useRef(playerMode)
  playerModeRef.current = playerMode

  const openOrFocusPlayerWindow = useCallback((requestedMode?: DesktopWindowMode) => {
    const existing = wmStateRef.current.windows['player']
    dispatchWm({
      type: 'open',
      spec: {
        id: 'player',
        kind: 'player',
        title: DESKTOP_STRINGS[langRef.current].appPlayer,
        stage: effectiveStageRef.current,
        singleton: true,
        reuseKey: 'player:main',
        preferredSize: { width: 920, height: 600 },
        minSize: { width: 520, height: 360 },
      },
    })
    const targetMode =
      requestedMode ??
      (existing?.mode === 'minimized'
        ? playerRestoreModeRef.current === 'minimized'
          ? 'normal'
          : playerRestoreModeRef.current
        : undefined)
    if (targetMode && targetMode !== 'minimized') {
      playerRestoreModeRef.current = targetMode
      dispatchWm({ type: 'set-mode', id: 'player', mode: targetMode })
    }
  }, [])

  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    return api.onDesktopMediaOpen?.((payload) => {
      if (payload?.command === 'close') {
        dispatchWm({ type: 'close', id: 'player' })
        return
      }
      dispatchView({ type: 'show-desktop' })
      openOrFocusPlayerWindow(payload?.mode === 'mini' ? 'mini' : undefined)
      if (payload?.filePath || payload?.token || !payload?.command) {
        setPlayerLoadReq((prev) => ({
          seq: (prev?.seq ?? 0) + 1,
          ...(payload?.token ? { token: payload.token } : {}),
          ...(payload?.filePath ? { filePath: payload.filePath } : {}),
        }))
      }
      if (payload?.command) {
        const cmdType = payload.command
        setPlayerCmd((prev) => ({ seq: (prev?.seq ?? 0) + 1, type: cmdType }))
      }
    })
  }, [openOrFocusPlayerWindow])

  const handlePlayerModeChange = useCallback((next: DesktopWindowMode) => {
    if (next !== 'minimized') playerRestoreModeRef.current = next
    dispatchWm({ type: 'set-mode', id: 'player', mode: next })
  }, [])

  const handleOpenMediaInTab = useCallback((filePath?: string) => {
    dispatchWm({ type: 'close', id: 'player' })
    void (window.aiOffice as Partial<HomeApi>).openMediaInTab?.(filePath)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !desktopModeRef.current ||
        docTabActiveRef.current ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.key !== 'Tab' ||
        wmStateRef.current.order.length === 0
      ) {
        return
      }
      event.preventDefault()
      dispatchWm({ type: 'cycle', reverse: event.shiftKey })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // ── bottom terminal drawer state & IPC command sync ──
  const [terminalOpen, setTerminalOpen] = useState(false)
  const terminalOpenRef = useRef(terminalOpen)
  terminalOpenRef.current = terminalOpen
  const [terminalHeight, setTerminalHeight] = useState<number>(() => readTerminalDrawerHeight())
  const [terminalSessionId, setTerminalSessionId] = useState<string | null>(null)

  const handleTerminalHeightChange = useCallback((nextHeight: number) => {
    const clamped = clampTerminalHeight(nextHeight)
    setTerminalHeight(clamped)
    try {
      window.localStorage.setItem(TERMINAL_HEIGHT_STORAGE_KEY, String(clamped))
    } catch {
      // ignore storage failures
    }
  }, [])

  const applyTerminalOpen = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen && !dockRef.current.collapsed) {
        applyDockPrefs({ collapsed: true })
      }
      setTerminalOpen(nextOpen)
    },
    [applyDockPrefs],
  )

  const openTerminalDrawer = useCallback(() => applyTerminalOpen(true), [applyTerminalOpen])
  const openTerminalAtPath = useCallback((targetPath?: string) => {
    const api = window.aiOffice as Partial<HomeApi>
    void api.terminalRequestDrawer?.({
      action: 'open',
      createNew: true,
      ...(targetPath ? { path: targetPath } : {}),
    })
  }, [])
  const toggleTerminalDrawer = useCallback(
    () => applyTerminalOpen(!terminalOpenRef.current),
    [applyTerminalOpen],
  )

  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    return api.onTerminalDrawerCommand?.((req) => {
      if (req.sessionId) setTerminalSessionId(req.sessionId)
      if (req.action === 'open') applyTerminalOpen(true)
      else if (req.action === 'close') applyTerminalOpen(false)
      else applyTerminalOpen(!terminalOpenRef.current)
    })
  }, [applyTerminalOpen])

  const effectivePetPos = useMemo(() => {
    if (!terminalOpen) return dock.petPos
    const rawScale = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue('--ui-scale'),
    )
    const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1
    const viewport = {
      width: Math.max(320, Math.round(windowStage.width / scale)),
      height: Math.max(240, Math.round(windowStage.height / scale)),
    }
    const basePos = dock.petPos ?? defaultPetPos(viewport)
    const drawerTop = viewport.height - Math.round(terminalHeight / scale)
    const safeBottomY = Math.max(56, drawerTop - PET_SIZE.height - 12)
    if (basePos.y > safeBottomY) {
      return { x: basePos.x, y: safeBottomY }
    }
    return dock.petPos
  }, [dock.petPos, terminalHeight, terminalOpen, windowStage])

  const [paletteOpen, setPaletteOpen] = useState(false)
  // the palette's mount mode: 'files' is the Ctrl/Cmd+P quick-open shape, and
  // the shell's Ctrl/Cmd+K summon (tab views, global hotkey, tray) is always
  // the full registry — every open path stamps the scope it opened with
  const [paletteScope, setPaletteScope] = useState<'files' | undefined>(undefined)
  const paletteScopeRef = useRef<'files' | undefined>(undefined)
  paletteScopeRef.current = paletteScope
  useEffect(
    () =>
      window.aiOffice.onPaletteOpen?.(() => {
        const wasFiles = paletteScopeRef.current === 'files'
        setPaletteScope(undefined)
        setPaletteOpen((open) => (wasFiles ? true : !open))
      }),
    [],
  )
  // a tab was pinned to the desktop: main asks Home to show the surface the
  // widget lives on (the pin action lands the shell on this view)
  useEffect(
    () =>
      window.aiOffice.onShowDesktop?.(() => {
        dispatchView({ type: 'show-desktop' })
        writeLaunchView('desktop')
        setSelected(new Set())
        setRowMenu(null)
      }),
    [],
  )
  // a question handed to the ask panel from outside: the palette's Ask AI
  // fallback row or a genoffice:// deep link. The seq bumps per submission so
  // the same question twice is still two handoffs; the origin decides whether
  // the panel may submit it (palette: the user's own text) or must park it in
  // the composer for an explicit Enter (deep link: web-supplied text).
  const [pendingAskQuery, setPendingAskQuery] = useState<PendingAskQuery | null>(null)
  /**
   * The ask handoff's seq source: one per submission whether it stays in this
   * renderer or is forwarded to the overlay's panel (P0-2), so the consuming
   * panel's consume-once seq accounting never sees two handoffs share a number.
   */
  const askSeqRef = useRef(0)
  useEffect(
    () =>
      window.aiOffice.onOpenSettings?.((target) =>
        setSettingsRequest({ section: target.section as SettingsTarget['section'] }),
      ),
    [],
  )
  const searchInputRef = useRef<HTMLInputElement>(null)
  // IME composition: wait for the committed text instead of searching each keystroke
  const composingRef = useRef(false)
  const searchSeq = useRef(0)
  const searchActive = searchQuery.trim().length > 0
  // modified-column sort (WPS-style header popover), shared by the global and folder tables
  const [fileSort, setFileSort] = useState<'recent' | 'oldest'>('recent')
  const [fileSortMenuOpen, setFileSortMenuOpen] = useState(false)
  const fileSortRef = useRef<HTMLDivElement>(null)
  const [rowMenu, setRowMenu] = useState<string | null>(null)
  // actions cell (… button + menu) of the row whose menu is open — the dismissal guard root
  const rowMenuWrapRef = useRef<HTMLSpanElement>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [renaming, setRenaming] = useState<{ path: string; value: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string[] | null>(null)
  // unavailable recent entry (missing flag) the user clicked — offer list removal
  const [confirmMissing, setConfirmMissing] = useState<RecentEntry | null>(null)
  // name in the greeting; omitted when logged out
  const [accountName, setAccountName] = useState('')
  // Genspark Projects is web-account data, so its nav entry only shows when logged in
  const [loggedIn, setLoggedIn] = useState(false)
  // single source of account state: the settings modal host reports every change (initial
  // load, login, logout), keeping the greeting name and the nav entry in sync
  const handleAccountStatus = useCallback((s: AccountStatus | null) => {
    const on = s?.loggedIn ?? false
    setLoggedIn(on)
    // web-account data leaves with the account; every other surface stays
    if (!on) dispatchView({ type: 'exit-cloud' })
    const name = on ? (s?.email ?? '').split('@')[0] : ''
    setAccountName(name ? name[0].toUpperCase() + name.slice(1) : '')
  }, [])
  // AI setup entry: shows while no provider is configured and gsk is signed
  // out; the ai:settings-changed broadcast re-checks it after any save
  const [aiSetup, setAiSetup] = useState<'needed' | 'ready'>('ready')
  const refreshAiSetup = useCallback(() => {
    let alive = true
    void window.aiOffice
      .aiGetSettings()
      .then((settings) =>
        window.aiOffice
          .aiGskStatus()
          .then((gsk) => {
            if (alive) setAiSetup(aiSetupNeeded(settings, gsk.loggedIn) ? 'needed' : 'ready')
          })
          .catch(() => undefined),
      )
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    const off = refreshAiSetup()
    const offSettings = window.aiOffice.onAiSettingsChanged?.(() => refreshAiSetup())
    return () => {
      off?.()
      offSettings?.()
    }
  }, [refreshAiSetup])
  const showAiSetupEntry = aiSetup === 'needed'
  const [greetAskKey] = useState(
    () => GREET_ASK_KEYS[Math.floor(Math.random() * GREET_ASK_KEYS.length)]!,
  )

  // ── Folder tree state ──
  // the default save folder first, then the folders the user added; `root` is the default one
  const [roots, setRoots] = useState<FolderRoot[]>([])
  const root = roots[0] ?? null
  const canMove = roots.some((r) => r.usable)
  const editableAt = (path: string) => rootOf(path, roots)?.usable !== false
  // a root without a saved layout of its own is opened once when first seen
  const {
    listings,
    load: loadFolder,
    invalidate: invalidateFolders,
    revalidate: revalidateFolders,
    reset: resetFolders,
    tracked: trackedFolder,
  } = useFolderListings()
  // open folder menu: path + fixed-position anchor (viewport coords), so the
  // popup can escape the scrollable table without the table losing overflow-y
  const [folderMenu, setFolderMenu] = useState<{
    path: string
    where: 'table'
    x: number
    y: number
    above: number
    align: 'start' | 'end'
  } | null>(null)
  const folderMenuWrapRef = useRef<HTMLDivElement>(null)
  const folderMenuPopRef = useRef<HTMLDivElement>(null)
  const [folderRenaming, setFolderRenaming] = useState<{
    path: string
    where: 'table'
    value: string
  } | null>(null)
  // the folder view's inline "new folder" input, under this parent (the
  // retired tree's own flow, moved into the table it browses)
  const [creating, setCreating] = useState<{ parent: string } | null>(null)
  const [newFolderName, setNewFolderName] = useState('')
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState<string | null>(null)
  // move-to-folder picker for these paths; then the conflict prompt for the ones that collided
  const [movePicker, setMovePicker] = useState<string[] | null>(null)
  const [conflict, setConflict] = useState<{ paths: string[]; targetDir: string } | null>(null)
  // folder row currently hovered by a drag (a table row)
  const [dropTarget, setDropTarget] = useState<string | null>(null)

  const loadRoot = useCallback(() => {
    void window.aiOffice.folderRoots().then((next) => {
      setRoots((prev) => {
        if (prev[0] && prev[0].path !== next[0]?.path) {
          // the default save folder changed in settings: the old folder views
          // are meaningless
          resetFolders()
          dispatchView({ type: 'set-folder', dir: null })
        }
        // an unchanged answer keeps the previous array's identity: the
        // folder-view effects below key on it, and a fresh identity on every
        // focus refresh would re-list every open folder — the exact cost the
        // focus dirty-check exists to avoid
        return sameRootList(prev, next) ? prev : next
      })
    })
  }, [resetFolders])

  useEffect(loadRoot, [loadRoot])

  useEffect(() => {
    if (selectedFolder) loadFolder(selectedFolder)
  }, [selectedFolder, loadFolder])

  // a remembered selection that no longer exists (deleted in Finder) falls back to the root
  useEffect(() => {
    if (!selectedFolder || roots.length === 0) return
    const owner = rootOf(selectedFolder, roots)
    if (!owner?.readable) {
      if (folderWindow && desktopMode) {
        dispatchWm({ type: 'close', id: folderWindow.id })
      } else {
        dispatchView({ type: 'set-folder', dir: null })
      }
      return
    }
    if (listings.get(selectedFolder)?.missing) {
      const fallback = selectedFolder === owner.path ? null : dirOf(selectedFolder)
      if (folderWindow && desktopMode) {
        if (fallback) {
          dispatchWm({
            type: 'update',
            id: folderWindow.id,
            title: fileName(fallback) || fallback,
            payload: { folderPath: fallback },
          })
        } else {
          dispatchWm({ type: 'close', id: folderWindow.id })
        }
      } else {
        dispatchView({
          type: 'set-folder',
          dir: fallback,
        })
      }
    }
  }, [roots, selectedFolder, listings, folderWindow, desktopMode])

  useEffect(() => {
    return window.aiOffice.onFolderChanged((dirs) => {
      // a change in a folder the pane never listed (a collapsed child) still
      // flips data its parent's cached listing embeds — the hasSubfolders
      // flag behind the child's expand chevron — so a tracked parent
      // invalidates too; without this the chevron stays hidden until the
      // folder is re-selected
      const targets = new Set<string>()
      for (const dir of dirs) {
        if (trackedFolder(dir)) {
          targets.add(dir)
          continue
        }
        const parent = dirOf(dir)
        if (parent !== dir && trackedFolder(parent)) targets.add(parent)
      }
      if (targets.size > 0) invalidateFolders([...targets])
    })
  }, [invalidateFolders, trackedFolder])

  // ── Paged loading ──
  // stale responses are dropped via a request sequence number (when views/filters switch quickly)
  const requestSeq = useRef(0)
  const entriesLen = useRef(0)
  entriesLen.current = entries.length

  /** reload the list; keepCount keeps the loaded row count (refresh), otherwise back to page one */
  const reload = (keepCount: boolean) => {
    const seq = ++requestSeq.current
    const ext = filter === 'all' ? undefined : filter
    // the group pills only scope the Starred view's own list; the counters
    // and the other view stay group-agnostic
    const group = view === 'starred' && groupFilter ? groupFilter : undefined
    const limit = keepCount ? Math.max(entriesLen.current, PAGE_SIZE) : PAGE_SIZE
    const primary = view === 'recent' ? window.aiOffice.recents : window.aiOffice.starred
    const secondary = view === 'recent' ? window.aiOffice.starred : window.aiOffice.recents
    void primary({ offset: 0, limit, ext, group }).then((page) => {
      if (seq !== requestSeq.current) return
      setEntries(page.entries)
      setListTotal(page.total)
      setNavCounts((prev) =>
        view === 'recent'
          ? { ...prev, recent: visiblePageCount(page) }
          : { ...prev, starred: visiblePageCount(page) },
      )
    })
    // The other view fetches only its count under the same active filter.
    void secondary({ offset: 0, limit: 0, ext }).then((page) => {
      if (seq !== requestSeq.current) return
      setNavCounts((prev) =>
        view === 'recent'
          ? { ...prev, starred: visiblePageCount(page) }
          : { ...prev, recent: visiblePageCount(page) },
      )
    })
    // the group pills live on the renderer, so their list rides along with
    // every reload; a vanished group (last file unstarred/ungrouped) clears
    // the filter instead of showing a silently empty list
    void window.aiOffice.starredGroups().then((groups) => {
      if (seq !== requestSeq.current) return
      setStarredGroups(groups)
      setGroupFilter((cur) => (cur && !groups.includes(cur) ? null : cur))
    })
  }
  const reloadRef = useRef(reload)
  reloadRef.current = reload

  /** everything on screen re-pulls: the paged list, the root and every loaded folder */
  const refresh = () => {
    reloadRef.current(true)
    loadRoot()
    // the listings re-list, not dirty-check: a refresh follows a mutation this
    // renderer made (star toggle, group assignment, a save in a tab), and the
    // cached rows embed data the mtime probe cannot see — the starred flag is
    // JSON state and never moves the dir's mtime, so a probe would answer
    // unchanged and leave the row stale
    invalidateFolders([...listings.keys()])
  }
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

  /**
   * The focus variant: nothing is known to have changed while the window was
   * unfocused, so the folder listings dirty-check via their mtimes instead of
   * re-listing every expanded folder (an unchanged directory costs the main
   * process one stat, not a readdir).
   */
  const refreshOnFocus = () => {
    reloadRef.current(true)
    loadRoot()
    revalidateFolders()
  }
  const refreshOnFocusRef = useRef(refreshOnFocus)
  refreshOnFocusRef.current = refreshOnFocus

  useEffect(() => {
    reloadRef.current(false)
  }, [view, filter, groupFilter])

  const q = searchQuery.trim()
  useEffect(() => {
    if (!q) {
      searchSeq.current++
      setSearchPage(null)
      return
    }
    let timer = 0
    // one query in flight at a time. While the index is busy each searchFiles
    // waits out the settle cap (up to ~2 s) and pushes arrive far faster than
    // that, so an unguarded run() would bump the sequence and discard every
    // in-flight reply — the results would freeze mid-build. A push that lands
    // while a query is outstanding marks one re-query instead, chained after
    // the reply renders.
    const inflight = { on: false, queued: false }
    const run = () => {
      if (composingRef.current) {
        timer = window.setTimeout(run, 150)
        return
      }
      if (inflight.on) {
        inflight.queued = true
        return
      }
      const ext = filter === 'all' ? undefined : filter
      const seq = ++searchSeq.current
      inflight.on = true
      void window.aiOffice.searchFiles({ q, ext, limit: 100 }).then((page) => {
        inflight.on = false
        if (seq !== searchSeq.current) return
        setSearchPage(page)
        if (inflight.queued) {
          inflight.queued = false
          run()
        } else if (!hasPush && (page.index.pending > 0 || page.index.scanning)) {
          // a preload from before the push channel (one launch after an app
          // update): keep the slow re-poll while the index catches up
          timer = window.setTimeout(run, 1500)
        }
      })
    }
    timer = window.setTimeout(run, 150)
    // No blind re-poll while the index catches up: the main process pushes
    // index-updated when a scan diff or an extraction lands (coalesced), and
    // each push re-queries — results grow the moment they exist, not on the
    // next 1.5 s tick. Optional-chained: component tests stub a partial
    // aiOffice, and a preload that predates the channel falls back above.
    const hasPush = typeof window.aiOffice.onIndexUpdated === 'function'
    const off = hasPush
      ? window.aiOffice.onIndexUpdated?.(() => {
          window.clearTimeout(timer)
          run()
        })
      : undefined
    return () => {
      window.clearTimeout(timer)
      off?.()
    }
  }, [q, filter])

  // Jev judges the top local hits once they settle; the main process answers null when reranking is off.
  // The key changes only with the query, filter or candidate set, so index polls do not restart the timer.
  const rerankKey =
    q && searchPage && searchPage.hits.length >= 2
      ? [q, filter, ...searchPage.hits.slice(0, 20).map((h) => h.path)].join('\n')
      : ''
  useEffect(() => {
    if (!rerankKey) return
    const key = rerankKey
    const paths = key.split('\n').slice(2)
    const timer = window.setTimeout(() => {
      void window.aiOffice.rerankSearch({ q, paths }).then((result) => {
        if (result) setRerank({ key, result })
        else setRerank((cur) => (cur && cur.key === key ? null : cur))
      })
    }, 600)
    return () => window.clearTimeout(timer)
  }, [q, filter, rerankKey, rerankSettingsTick])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.code === 'Backquote' && !event.isComposing) {
        event.preventDefault()
        toggleTerminalDrawer()
        return
      }
      // the chord treaty (issue #56 P0 #3): Ctrl/Cmd+F is "find in the active
      // scope" everywhere, and Home's scope is the file search
      if (event.key === 'f') {
        const input = searchInputRef.current
        if (!input) return
        event.preventDefault()
        input.focus()
        input.select()
        return
      }
      // Ctrl/Cmd+P is print in every editor (their menus carry the
      // accelerator); Home has nothing to print, so instead of silently
      // stealing the chord for search focus — the muscle-memory crossfire the
      // treaty closes — the chord takes VS Code's meaning here: the palette
      // in its file scope
      if (event.key === 'p') {
        event.preventDefault()
        setPaletteScope('files')
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggleTerminalDrawer])

  useEffect(() => {
    const onFocus = () => refreshOnFocusRef.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  // a rename from the tab strip happens while this renderer already has focus
  useEffect(() => onFilesChanged(() => refreshRef.current()), [])

  // a save landing in any editor tab pushes recents-changed from the main
  // process; binding it here re-pulls the list immediately instead of waiting
  // for the next window focus (a save inside a tab never moves focus)
  useEffect(() => bindRecentsChanged(), [])

  const hasMore = entries.length < listTotal

  // unified dismissal: outside press, window blur, chrome press (tab strip / window drag)
  useDismissablePopover(fileSortMenuOpen, () => setFileSortMenuOpen(false), {
    inside: () => [fileSortRef.current],
  })

  const loadMore = () => {
    if (loadingMore || !hasMore) return
    setLoadingMore(true)
    const seq = requestSeq.current
    const ext = filter === 'all' ? undefined : filter
    const api = view === 'recent' ? window.aiOffice.recents : window.aiOffice.starred
    void api({ offset: entriesLen.current, limit: PAGE_SIZE, ext }).then((page) => {
      setLoadingMore(false)
      if (seq !== requestSeq.current) return
      setEntries((prev) => [...prev, ...page.entries])
      setListTotal(page.total)
    })
  }
  const loadMoreRef = useRef(loadMore)
  loadMoreRef.current = loadMore

  // oldest-first over a partially loaded list would miss the tail pages —
  // keep pulling until the list is complete (backend caps recents at 100)
  useEffect(() => {
    if (fileSort === 'oldest' && hasMore) loadMoreRef.current()
  }, [fileSort, hasMore, entries.length])

  // Load the next page once the bottom sentinel enters the viewport (240px early);
  // depending on entries.length rebuilds the observer after each page — observe fires an immediate
  // callback, so while the sentinel stays in view we keep loading until full or exhausted
  const sentinelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = sentinelRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((r) => r.isIntersecting)) loadMoreRef.current()
      },
      { rootMargin: '240px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasMore, entries.length])

  // unified dismissal: outside press, window blur, chrome press (tab strip / window drag)
  useDismissablePopover(rowMenu !== null, () => setRowMenu(null), {
    inside: () => [rowMenuWrapRef.current],
  })
  useDismissablePopover(folderMenu !== null, () => setFolderMenu(null), {
    inside: () => [folderMenuWrapRef.current],
  })
  // the fixed-position folder menu would detach from its row while the tree scrolls
  useEffect(() => {
    if (!folderMenu) return
    const close = () => setFolderMenu(null)
    window.addEventListener('scroll', close, true)
    return () => window.removeEventListener('scroll', close, true)
  }, [folderMenu])
  // open to the right of the anchor, flipped above when short of room below, clamped to the viewport
  useLayoutEffect(() => {
    const el = folderMenuPopRef.current
    if (!folderMenu || !el) return
    const { left, top } = placeFolderMenu(
      folderMenu,
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: fixedViewportWidth(), height: document.documentElement.clientHeight },
    )
    el.style.left = `${left}px`
    el.style.top = `${top}px`
  }, [folderMenu])

  // Escape closes the row menu and the confirm dialogs
  useEffect(() => {
    if (
      rowMenu === null &&
      folderMenu === null &&
      confirmDelete === null &&
      confirmMissing === null &&
      confirmDeleteFolder === null
    )
      return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setRowMenu(null)
        setFolderMenu(null)
        setConfirmDelete(null)
        setConfirmMissing(null)
        setConfirmDeleteFolder(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [rowMenu, folderMenu, confirmDelete, confirmMissing, confirmDeleteFolder])

  // WPS-style sortable "modified" column header, shared by both file tables
  const renderModifiedHeader = () => (
    <div className="cloud-col-sort" ref={fileSortRef}>
      <button
        className="cloud-col-sort-btn"
        aria-haspopup="menu"
        aria-expanded={fileSortMenuOpen}
        onClick={() => setFileSortMenuOpen((o) => !o)}
      >
        {t('colModified')}
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          style={fileSort === 'oldest' ? { transform: 'rotate(180deg)' } : undefined}
        >
          <path
            d="M8 3v10M4.5 9.5L8 13l3.5-3.5"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {fileSortMenuOpen && (
        <div className="cloud-sort-menu" role="menu">
          {(['recent', 'oldest'] as const).map((key) => (
            <button
              key={key}
              className={fileSort === key ? 'active' : ''}
              role="menuitemradio"
              aria-checked={fileSort === key}
              onClick={() => {
                setFileSort(key)
                setFileSortMenuOpen(false)
              }}
            >
              <SortCheck visible={fileSort === key} />
              {t(key === 'recent' ? 'cloudSortRecent' : 'cloudSortOldest')}
            </button>
          ))}
        </div>
      )}
    </div>
  )

  // ── Plain view (no folder selected): filtering runs in the main process; entries is the visible list ──
  const selectedPaths = entries.filter((e) => selected.has(e.path)).map((e) => e.path)
  const allSelected = entries.length > 0 && selectedPaths.length === entries.length

  // folder view: files of the selected folder under the type filter; shares the same `selected` set
  const folderListing = selectedFolder ? listings.get(selectedFolder) : undefined
  const folderFiles = (folderListing?.files ?? []).filter((e) => matchesFilter(e, filter))
  const folderSubfolders = folderListing?.folders ?? []
  const folderSelectedPaths = folderFiles.filter((e) => selected.has(e.path)).map((e) => e.path)
  const folderAllSelected =
    folderFiles.length > 0 && folderSelectedPaths.length === folderFiles.length

  // ── surface switching: one reducer transition each, plus the row-UI resets
  // the hand-written switchers also performed (selection / menus are shared
  // row state, not view-mode state, so they stay here with the wiring) ──

  // stable (every captured setter is stable) so the dock-nav subscription
  // below can hold one handler across renders
  const changeView = useCallback((next: 'recent' | 'starred') => {
    dispatchView({ type: 'show-list', list: next })
    writeLaunchView(next)
    setSelected(new Set())
    setRowMenu(null)
    setGroupFilter(null)
  }, [])

  /** the desktop nav item and the genoffice://desktop link: the icon desktop
   *  takes over the content area (a callback so the deep-link subscription
   *  below can call it without re-subscribing every render) */
  const showDesktop = useCallback(() => {
    dispatchView({ type: 'show-desktop' })
    writeLaunchView('desktop')
    setSelected(new Set())
    setRowMenu(null)
  }, [])

  /** the cloud launcher's switch (the retired sidebar item's verb, verbatim):
   *  the Genspark projects take over the content area like a selected folder */
  const showCloud = useCallback(() => {
    dispatchView({ type: 'show-cloud' })
    writeLaunchView('cloud')
    setSelected(new Set())
    setRowMenu(null)
  }, [])

  /** the KB tile's verb: opens the knowledge base center as a floating window on desktop */
  const showKbCenter = useCallback(() => {
    dispatchView({ type: 'show-desktop' })
    writeLaunchView('desktop')
    setSelected(new Set())
    setRowMenu(null)
    dispatchWm({
      type: 'open',
      spec: {
        kind: 'kb',
        title: DESKTOP_STRINGS[langRef.current].appKb,
        stage: effectiveStageRef.current,
        preferredSize: { width: 940, height: 640 },
        minSize: { width: 520, height: 380 },
        singleton: true,
        reuseKey: 'kb:main',
      },
    })
  }, [])

  /** Shows the global AI Sessions center in a floating desktop window. */
  const showSessionsCenter = useCallback(() => {
    dispatchView({ type: 'show-desktop' })
    writeLaunchView('desktop')
    setSelected(new Set())
    setRowMenu(null)
    dispatchWm({
      type: 'open',
      spec: {
        kind: 'sessions',
        title: DESKTOP_STRINGS[langRef.current].appSessions,
        stage: effectiveStageRef.current,
        preferredSize: { width: 960, height: 640 },
        minSize: { width: 560, height: 400 },
        singleton: true,
        reuseKey: 'sessions:main',
      },
    })
  }, [])

  /** Shows the single-point Chief Butler command desk in a floating desktop window. */
  const showButlerDesk = useCallback((payload?: ButlerOpenDeskPayload) => {
    dispatchView({ type: 'show-desktop' })
    writeLaunchView('desktop')
    setSelected(new Set())
    setRowMenu(null)
    dispatchWm({
      type: 'open',
      spec: {
        kind: 'butler',
        title: DESKTOP_STRINGS[langRef.current].appButler,
        stage: effectiveStageRef.current,
        preferredSize: { width: 1020, height: 680 },
        minSize: { width: 620, height: 420 },
        singleton: true,
        reuseKey: 'butler:main',
        ...(payload ? { payload: { ...payload } } : {}),
      },
    })
  }, [])

  /** Shows the "This PC" local drives & quick places explorer floating window. */
  const showComputer = useCallback((initialPath?: string) => {
    dispatchView({ type: 'show-desktop' })
    writeLaunchView('desktop')
    setSelected(new Set())
    setRowMenu(null)
    dispatchWm({
      type: 'open',
      spec: {
        kind: 'computer',
        title: initialPath ? fileName(initialPath) || initialPath : tRef.current('pcTitle'),
        stage: effectiveStageRef.current,
        preferredSize: { width: 940, height: 620 },
        minSize: { width: 540, height: 380 },
        reuseKey: initialPath ? `computer-path:${initialPath}` : 'computer:main',
        ...(initialPath ? { payload: { initialPath } } : {}),
      },
    })
  }, [])

  /** Always opens a brand-new cascaded "This PC" explorer window on the desktop. */
  const openNewComputerWindow = useCallback((targetPath?: string) => {
    dispatchView({ type: 'show-desktop' })
    writeLaunchView('desktop')
    setSelected(new Set())
    setRowMenu(null)
    dispatchWm({
      type: 'open',
      spec: {
        kind: 'computer',
        title: targetPath ? fileName(targetPath) || targetPath : tRef.current('pcTitle'),
        stage: effectiveStageRef.current,
        preferredSize: { width: 940, height: 620 },
        minSize: { width: 540, height: 380 },
        ...(targetPath ? { payload: { initialPath: targetPath } } : {}),
      },
    })
  }, [])

  /** Opens a dedicated QuickLook preview window for the given file path. */
  const openPreviewWindow = useCallback((filePath: string) => {
    dispatchView({ type: 'show-desktop' })
    setSelected(new Set())
    setRowMenu(null)
    dispatchWm({
      type: 'open',
      spec: {
        kind: 'preview',
        title: fileName(filePath) || tRef.current('pcQuickPreview'),
        stage: effectiveStageRef.current,
        preferredSize: { width: 760, height: 560 },
        minSize: { width: 420, height: 340 },
        reuseKey: `preview:${filePath}`,
        payload: { filePath },
      },
    })
  }, [])

  /** Opens audio/video directly in the desktop Media Player floating window via main-process token. */
  const openMediaInDesktopPlayer = useCallback((filePath: string) => {
    void (window.aiOffice as Partial<HomeApi>).openPath?.(filePath)
  }, [])

  const changeFilter = (key: string) => {
    setFilter(key)
    setSelected(new Set())
    setRowMenu(null)
  }

  const changeGroupFilter = (group: string | null) => {
    setGroupFilter(group)
    setSelected(new Set())
    setRowMenu(null)
  }

  const selectFolder = useCallback((dir: string) => {
    setSelected(new Set())
    setRowMenu(null)
    setFolderMenu(null)
    if (desktopModeRef.current) {
      dispatchWm({
        type: 'open',
        spec: {
          kind: 'folder',
          title: fileName(dir) || dir,
          stage: effectiveStageRef.current,
          preferredSize: { width: 900, height: 600 },
          minSize: { width: 520, height: 380 },
          singleton: true,
          reuseKey: 'folder:workspace',
          payload: { folderPath: dir },
        },
      })
      return
    }
    dispatchView({ type: 'select-folder', dir })
  }, [])

  /**
   * The drawer's one focus verb — everything that used to switch to the ask
   * surface now performs it: the dock's Ask AI item, the desktop's ask
   * tile, the palette's fallback and the ask deep link. Opening is a prefs
   * write, the composer focus is a seq bump the panel consumes, and no
   * surface moves — the drawer overlays the content, it never displaces it.
   * While a document tab is active the drawer's HTML stays covered by the
   * document's native view, so the write records the intent: the drawer is
   * there when Home becomes the active tab again.
   */
  const openAskDock = useCallback(() => {
    if (dockRef.current.collapsed) applyDockPrefs({ collapsed: false })
    setFocusComposerSeq((n) => n + 1)
    setRowMenu(null)
  }, [applyDockPrefs])
  /** the intent bus's fallback route: hand the question to the docked panel —
   *  or, while a document tab is active, to the overlay copy that is the only
   *  panel the person can see (P0-2: the handoff rides the main process, which
   *  routes by its own live tab state — a handoff sent on a stale docActive
   *  here bounces back over onForwardedAskQuery and consumes like a local one).
   *  The dock's open write goes before the handoff, the annotation path's
   *  order: main also routes by the prefs it holds when the forward arrives,
   *  and IPC is FIFO — a forward that beats the write lands while aiDock
   *  still says collapsed, bounces to Home's covered copy, and the overlay
   *  mounts empty */
  const handAskQuery = useCallback(
    (query: string, origin: AskQueryOrigin) => {
      const text = query.trim()
      if (!text) return
      askSeqRef.current += 1
      const handoff: PendingAskQuery = { text, seq: askSeqRef.current, origin }
      openAskDock()
      const forward = window.aiOffice as Partial<HomeApi>
      if (docTabActive && typeof forward.forwardAskQuery === 'function') {
        void forward.forwardAskQuery(handoff).catch(() => undefined)
      } else {
        setPendingAskQuery(handoff)
      }
    },
    [docTabActive, openAskDock],
  )
  /** the palette fallback's route into the shared handoff core */
  const submitAskQuery = useCallback(
    (query: string) => handAskQuery(query, 'palette'),
    [handAskQuery],
  )
  /**
   * The desktop's Ask AI action: expand the dock and park the selected paths
   * as the question's corpus — a blank palette-origin query carrying
   * `scopePaths`, the shape the panel consumes as its round scope. No text is
   * injected; the person asks in their own words. The dock's open write goes
   * before the handoff for the same FIFO reason handAskQuery documents: the
   * overlay's copy is routed by the prefs main holds at arrival.
   */
  const askAboutPaths = useCallback(
    (paths: readonly string[]) => {
      if (paths.length === 0) return
      askSeqRef.current += 1
      const handoff: PendingAskQuery = {
        text: '',
        seq: askSeqRef.current,
        origin: 'palette',
        scopePaths: [...paths],
      }
      openAskDock()
      const forward = window.aiOffice as Partial<HomeApi>
      if (docTabActive && typeof forward.forwardAskQuery === 'function') {
        void forward.forwardAskQuery(handoff).catch(() => undefined)
      } else {
        setPendingAskQuery(handoff)
      }
    },
    [docTabActive, openAskDock],
  )

  // the shell:open_folder tool's surface half: main verified the path sits
  // inside a folder root, activated this tab, and pushed the directory — the
  // file rows open on it exactly as a folder click in the sidebar does
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    return api?.onOpenFolder?.((dir) => selectFolder(dir))
  }, [selectFolder])

  // genoffice://ask?q=… and friends: the main process forwards deep links over
  // the home:deep-link channel. Softened because a preload from before the
  // contract shipped simply has no onDeepLink — the palette path above works
  // regardless. The query is web-supplied (any page can location.href a link),
  // so it is handed over with the deep-link origin: it parks in the ask
  // composer as a draft and only an explicit Enter sends it. The desktop verb
  // carries no web-supplied data — it only switches surfaces.
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    return api.onDeepLink?.((payload) => {
      if ((payload as { view?: unknown } | null)?.view === 'desktop') {
        showDesktop()
        return
      }
      const link = normalizeAskDeepLink(payload)
      if (!link) return
      if (link.query.trim()) handAskQuery(link.query, 'deep-link')
      else openAskDock()
    })
  }, [handAskQuery, openAskDock, showDesktop])
  /**
   * A webpage annotation's "Ask AI" arrives from the browser (the panel parks
   * the draft on its own subscription); Home's share of the work is making
   * sure the dock is actually open — a draft parked in a collapsed dock is
   * invisible. While a document tab is active (P0-2), the drawer the person
   * sees is the native overlay's copy, so the annotation is forwarded there
   * too — Home's own (covered) copy still parks it, exactly as before.
   */
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    return api.onBrowserAskAbout?.((payload) => {
      openAskDock()
      if (docTabActive && typeof api.forwardBrowserAskAbout === 'function') {
        void api.forwardBrowserAskAbout(payload).catch(() => undefined)
      }
    })
  }, [openAskDock, docTabActive])
  /**
   * The forward's bounce (P0-2): a handoff Home sent to the overlay that the
   * main process routed back — the overlay was not the drawer's live host
   * after all (Home was activated between the handoff and the delivery, or
   * the drawer never left Home's surface). The payload already crossed the
   * preload's validator; it consumes exactly like a local handoff.
   */
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    return api.onForwardedAskQuery?.((query) => setPendingAskQuery(query))
  }, [])
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    // a mirror mount's question: consumed like a palette submit by the single
    // executor (this mount's loop), never routed back into the mirror itself
    return api.onAskRunQuestion?.((query) => setPendingAskQuery(query))
  }, [])
  const requestedSessionSeqRef = useRef(0)
  const [requestedSession, setRequestedSession] = useState<
    (SessionTarget & { readonly seq: number }) | null
  >(null)

  const openSessionFromCenter = useCallback(
    (target: SessionTarget) => {
      const seq = ++requestedSessionSeqRef.current
      setRequestedSession({ ...target, seq })
      if (typeof window.aiOffice?.setActiveAskSession === 'function') {
        void window.aiOffice.setActiveAskSession(target).catch(() => undefined)
      } else {
        window.aiOffice?.askRunEvent?.({
          type: 'switch-session',
          sessionKey: sessionKeyOf(target.projectId, target.chatId),
          payload: target,
        })
      }
      openAskDock()
      if (target.docPath) {
        void window.aiOffice?.openPath?.(target.docPath).catch(() => undefined)
      }
    },
    [openAskDock],
  )

  const openTemplates = useCallback(() => setTemplatesOpen(true), [])
  const openSettings = useCallback((target: SettingsTarget) => setSettingsRequest(target), [])
  const openFolderView = useCallback((root: FolderRoot) => {
    dispatchView({ type: 'show-desktop' })
    setSelected(new Set())
    setRowMenu(null)
    setFolderMenu(null)
    dispatchWm({
      type: 'open',
      spec: {
        kind: 'folder',
        title: root.name || fileName(root.path) || root.path,
        stage: effectiveStageRef.current,
        preferredSize: { width: 900, height: 600 },
        minSize: { width: 520, height: 380 },
        singleton: true,
        reuseKey: 'folder:workspace',
        payload: { folderPath: root.path },
      },
    })
  }, [])

  // ── the dragged-in dock launchers (dockPrefs.customItems) ──
  // The desktop view hands a dropped icon over (onDockDrop below); Home owns
  // the prefs write and the click verb, because the verb is the desktop
  // icon's own: a file opens the way the icon would, a folder root opens the
  // suite's folder view, an app tile runs its launch. The doc-mode overlay
  // cannot resolve any of that — it routes its clicks back here over
  // `home:dock-action`, the same path every launcher's doc-mode click takes.

  /** the pill's own element: the drop hit-test's rect, threaded into the dock and the desktop view */
  const dockPillRef = useRef<HTMLElement | null>(null)

  /** the drop's fly-in ghost: the first half of the drop-into-dock moment */
  const flyGhost = useDockFlyGhost(dockPillRef)
  const beginFly = flyGhost.beginFly

  // ── the drag-over insert preview: the desktop reports the pointer over
  // the pill, the dock reports back where its gap opened. The x rides state
  // (the dock's prop must follow the pointer live); the INDEX rides a ref —
  // nothing renders from it, and the drop handler reads it at event time
  // without re-creating itself (the gesture-stability lesson: the handler's
  // identity must never churn mid-drag).
  const showDockRef = useRef<() => void>(() => {})
  const [dockInsertPreview, setDockInsertPreview] = useState<number | null>(null)
  const handleDockHover = useCallback((x: number | null) => {
    if (x !== null) showDockRef.current()
    setDockInsertPreview((prev) => (prev === x ? prev : x))
  }, [])
  const dockInsertIndexRef = useRef<number | null>(null)
  const handleInsertPreview = useCallback((index: number | null) => {
    dockInsertIndexRef.current = index
  }, [])

  /** Predict whether a dragged desktop item can join the dock before opening a preview gap. */
  const canDockDrop = useCallback((candidate: DockCustomCandidate): boolean => {
    if (candidate.kind === 'app') {
      const builtIn = `dock:${candidate.target.replace(/^app:/, '')}`
      if (dockGroupsRef.current.some((group) => group.some((item) => item.id === builtIn))) {
        return false
      }
    }
    return addDockCustom(dockPrefsRef.current, candidate).status === 'added'
  }, [])

  /** a dragged-in icon's release over the pill: join it to the dock, read back what happened */
  const handleDockDrop = useCallback(
    (candidate: DockCustomCandidate, at: DockGhostFrom): DockCustomAddStatus => {
      // an app tile that already IS a built-in dock item must not duplicate
      // itself — the dock's own Settings Center beside a dragged-in one reads as a
      // bug, not a feature (the mapping is app:X → dock:X by convention; the
      // built-in ids arrive through a ref because the groups are built later
      // in this component body)
      if (candidate.kind === 'app') {
        const builtIn = `dock:${candidate.target.replace(/^app:/, '')}`
        const groups = dockGroupsRef.current
        if (groups.some((group) => group.some((item) => item.id === builtIn))) {
          return 'duplicate'
        }
      }
      // the prefs arrive through the mirror: this callback's identity is
      // the desktop gesture's stability (see dockPrefsRef above), and the
      // broadcast's value is at most one beat stale at event time — the
      // optimistic commit below has already applied the newer state
      const prefs = dockPrefsRef.current
      // the previewed position: the dock reported the launchers-group index
      // its gap opened at, and the drop lands exactly there — the group's
      // displayed ids come from the same applyDockOrder the dock runs, so
      // the newcomer ranks where the gap was. No preview rode the drag (a
      // quick release, a pointer that never crossed the pill's hit rect
      // before the up) → the append-before-ask default
      let place: DockCustomPlace | undefined
      const index = dockInsertIndexRef.current
      if (index !== null) {
        const launchers =
          applyDockOrder(
            dockGroupsRef.current.map((group) => group.map((item) => item.id)),
            prefs.order,
          )[DOCK_LAUNCHERS_GROUP] ?? []
        place = { launchers, index }
      }
      const result = addDockCustom(prefs, candidate, place)
      if (result.status === 'added') {
        commitDockPrefs({ customItems: result.prefs.customItems, order: result.prefs.order })
        // the fly-in ghost takes the release point as its start and flies
        // the dock item's own artwork to its slot (reduced motion refuses
        // the flight — the insert is simply instant); the dock's parting
        // FLIP is the other half, already armed by the composition change
        const added = result.prefs.customItems[result.prefs.customItems.length - 1]!
        beginFly(added, at, prefs.baseSize)
      }
      return result.status
    },
    [commitDockPrefs, beginFly],
  )

  /** drop one custom launcher: the definition and its order entry go together */
  const removeDockCustomItem = useCallback(
    (id: string) => {
      const next = removeDockCustom(dockPrefs, id)
      if (next !== dockPrefs) {
        commitDockPrefs({ customItems: next.customItems, order: next.order })
      }
    },
    [dockPrefs, commitDockPrefs],
  )

  // ── the dock's transient notice: a vanished custom target, said out loud ──
  // A custom launcher the disk no longer backs stays in the pill (the person
  // pinned it) and the click answers honestly instead of a silent no-op —
  // the desktop's surface notice pattern, on the surface every mode shows.
  const [dockNotice, setDockNotice] = useState<string | null>(null)
  const dockNoticeTimer = useRef(0)
  const showDockNotice = useCallback((text: string) => {
    setDockNotice(text)
    window.clearTimeout(dockNoticeTimer.current)
    dockNoticeTimer.current = window.setTimeout(() => setDockNotice(null), 4000)
  }, [])
  useEffect(() => () => window.clearTimeout(dockNoticeTimer.current), [])

  // the bounce's two verbs, pulled out because the hook's returned object is
  // a fresh identity every render — launch and settle themselves are stable,
  // and launchDockCustom below must not churn with them (the dock-nav
  // subscription re-arms on its identity)
  const bounceLaunch = bounce.launch
  const bounceSettle = bounce.settle

  /**
   * Run one custom launcher's verb — the desktop icon's own. A file opens
   * only after a stat vouches it exists (a vanished target shows the notice,
   * never a silent no-op); a folder that is one of the roots opens the
   * suite's folder view, any other folder the OS file manager; an app tile
   * runs the registry's verb against Home's own callbacks. The launch bounce
   * rides the round trips that actually wait (the stat + open, the OS open),
   * and every path settles it — the 8s cap only catches a lost target.
   */
  const launchDockCustom = useCallback(
    (custom: DockCustomItem) => {
      const api = window.aiOffice as Partial<HomeApi>
      if (custom.kind === 'app') {
        bounceLaunch(custom.id)
        desktopAppOpen(custom.target, {
          api,
          onOpenAsk: openAskDock,
          onOpenKb: showKbCenter,
          onOpenSessions: showSessionsCenter,
          onOpenButler: showButlerDesk,
          onOpenTemplates: openTemplates,
          onOpenSettings: openSettings,
          onOpenTerminal: openTerminalDrawer,
          onOpenComputer: showComputer,
        })?.()
        bounceSettle(custom.id)
        return
      }
      if (custom.kind === 'folder') {
        // a root of the desktop opens the suite's own folder view; a folder
        // the person dragged in from the OS goes to the OS file manager
        const root = roots.find((candidate) => candidate.path === custom.target)
        if (root && root.readable) {
          bounceLaunch(custom.id)
          openFolderView(root)
          bounceSettle(custom.id)
          return
        }
        bounceLaunch(custom.id)
        const opened = api.desktopOpenExternal?.(custom.target)
        if (opened) {
          void opened.then((ok) => {
            if (!ok)
              showDockNotice(tRef.current('dockCustomMissing', { name: fileName(custom.target) }))
            bounceSettle(custom.id)
          })
        } else {
          bounceSettle(custom.id)
        }
        return
      }
      bounceLaunch(custom.id)
      void (async () => {
        // the existence check a vanished file deserves: the launcher stays,
        // the click says what happened
        if (typeof api.statPaths === 'function') {
          try {
            const [entry] = await api.statPaths([custom.target])
            if (!entry || entry.missing) {
              showDockNotice(tRef.current('dockCustomMissing', { name: fileName(custom.target) }))
              bounceSettle(custom.id)
              return
            }
          } catch {
            // a failed stat is not a failed open: let the open path speak
          }
        }
        if (isOpenableDocument(custom.target)) {
          try {
            await api.openPath?.(custom.target)
          } catch {
            showDockNotice(tRef.current('dockCustomMissing', { name: fileName(custom.target) }))
          }
        } else {
          const opened = api.desktopOpenExternal?.(custom.target)
          if (opened) {
            const ok = await opened
            if (!ok)
              showDockNotice(tRef.current('dockCustomMissing', { name: fileName(custom.target) }))
          }
        }
        bounceSettle(custom.id)
      })()
    },
    [
      bounceLaunch,
      bounceSettle,
      showDockNotice,
      roots,
      openAskDock,
      showKbCenter,
      showSessionsCenter,
      showButlerDesk,
      openTemplates,
      openSettings,
      openTerminalDrawer,
      showComputer,
      openFolderView,
      tRef,
    ],
  )

  // the doc-mode dock's routed clicks (home:dock-nav): main delivers the
  // intent and activates the Home tab in the same beat, so the handler only
  // performs the outcome — the view switch, the settings request or the
  // templates opening — and the person sees it the moment the tab rises.
  // The push can beat this subscription (cold boot: main routed the click
  // while this renderer was still mounting, and a push nobody listens for
  // is lost), so the mount arms the subscription FIRST and then pulls
  // main's buffer of the same beat — the subscribe-then-pull order means
  // the worst case is one intent performed twice (idempotent: the same view
  // switch, the same settings request, the same gallery), never one lost
  const launchPlayerCommand = useCallback(
    (action: DockPlayerAction) => {
      if (action === 'show') {
        raiseHomeTab()
        showDesktop()
        openOrFocusPlayerWindow()
        return
      }
      if (action === 'mini') {
        raiseHomeTab()
        showDesktop()
        const nextMode = playerModeRef.current === 'mini' ? 'normal' : 'mini'
        openOrFocusPlayerWindow(nextMode)
        return
      }
      if (action === 'close') {
        dispatchWm({ type: 'close', id: 'player' })
        return
      }
      setPlayerCmd((prev) => ({ seq: (prev?.seq ?? 0) + 1, type: action }))
    },
    [raiseHomeTab, showDesktop, openOrFocusPlayerWindow],
  )

  const performDockNav = useCallback(
    (intent: DockNavIntent) => {
      if (intent.kind === 'player') {
        launchPlayerCommand(intent.action)
        return
      }
      if (intent.kind === 'nav') {
        if (intent.view === 'desktop') showDesktop()
        else if (intent.view === 'cloud') showCloud()
        else if (intent.view === 'sessions') showSessionsCenter()
        else changeView(intent.view)
        return
      }
      if (intent.kind === 'settings') {
        setSettingsRequest({ section: intent.section })
        return
      }
      if (intent.kind === 'close') {
        // the dock context menu's Close Tab (a doc-mode click routed here):
        // close the named surface without raising the Home tab — main's
        // dockNavAction already skips the raise for close intents
        if (intent.target === 'templates') setTemplatesOpen(false)
        else setSettingsCloseSeq((n) => n + 1)
        return
      }
      if (intent.kind === 'custom') {
        // a dragged-in launcher's doc-mode click: the whole item rides the
        // intent, so the verb resolves even while Home's own prefs pull is
        // still in flight (the cold-boot race a bare id would lose)
        launchDockCustom(intent.custom)
        return
      }
      setTemplatesOpen(true)
    },
    [showDesktop, showCloud, showSessionsCenter, changeView, launchDockCustom, launchPlayerCommand],
  )
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    const unsubscribe = api?.onDockNav?.(performDockNav)
    void api
      ?.takeDockNavPending?.()
      .then((intent) => {
        if (intent) performDockNav(intent)
      })
      .catch(() => undefined)
    return unsubscribe
  }, [performDockNav])

  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    return api?.onButlerOpenDesk?.((payload) => {
      showButlerDesk(payload)
    })
  }, [showButlerDesk])

  const toggleSelect = (path: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(path)
      else next.delete(path)
      return next
    })
  }

  const toggleSelectAll = () => {
    setSelected(allSelected ? new Set() : new Set(entries.map((e) => e.path)))
  }

  const toggleSelectAllFolder = () => {
    setSelected(folderAllSelected ? new Set() : new Set(folderFiles.map((e) => e.path)))
  }

  const toggleStar = (path: string) => {
    void window.aiOffice.toggleStar(path).then(refresh)
  }

  const removeRecent = (paths: string[]) => {
    setRowMenu(null)
    setSelected(new Set())
    void window.aiOffice.removeRecent(paths).then(refresh)
  }

  /** the Starred view's bulk action: drop the stars, keep the recents entries */
  const unstarSelected = (paths: string[]) => {
    setRowMenu(null)
    setSelected(new Set())
    void window.aiOffice.unstarPaths(paths).then(refresh)
  }

  /** put rows into a group (null = out of their group); the pills list and
   *  the filtered list come back with the refresh */
  const assignGroup = (paths: string[], group: string | null) => {
    setGroupPicker(null)
    setRowMenu(null)
    void window.aiOffice.setStarredGroup(paths, group).then(refresh)
  }

  const deleteFiles = (paths: string[]) => {
    setRowMenu(null)
    setConfirmDelete(paths)
  }

  const confirmDeleteNow = () => {
    const paths = confirmDelete ?? []
    setConfirmDelete(null)
    setSelected(new Set())
    void window.aiOffice.deleteFiles(paths).then(refresh)
  }

  const duplicateFile = (path: string) => {
    setRowMenu(null)
    void window.aiOffice.duplicateFile(path).then(refresh)
  }

  const startRename = (entry: RecentEntry) => {
    setRowMenu(null)
    setRenaming({ path: entry.path, value: baseName(entry) })
  }

  const commitRename = (entry: RecentEntry) => {
    const value = renaming?.value.trim() ?? ''
    setRenaming(null)
    if (!value || value === baseName(entry)) return
    const newName = entry.ext ? `${value}.${entry.ext}` : value
    void window.aiOffice.renameFile(entry.path, newName).then((result) => {
      if (!result.ok) void alertBox(result.error ?? t('renameFailed'))
      refresh()
    })
  }

  // ── Folder actions ──

  // inline inputs commit on Enter or blur and cancel on Escape; the blur an
  // unmount may fire reads the edit from a ref mirrored during render, so a
  // finished or cancelled edit is a no-op
  const folderRenamingRef = useRef(folderRenaming)
  folderRenamingRef.current = folderRenaming

  const startCreateFolder = (parent: string) => {
    setFolderMenu(null)
    if (!desktopModeRef.current) dispatchView({ type: 'set-folder', dir: parent })
    setCreating({ parent })
    setNewFolderName('')
  }

  // inline inputs commit on Enter or blur and cancel on Escape; the blur an
  // unmount may fire reads the edit from a ref mirrored during render, so a
  // finished or cancelled edit is a no-op (see FolderPicker.commitCreate)
  const creatingFolderRef = useRef<{ parent: string; name: string } | null>(null)
  creatingFolderRef.current = creating ? { parent: creating.parent, name: newFolderName } : null

  const commitCreateFolder = async () => {
    const pending = creatingFolderRef.current
    creatingFolderRef.current = null
    const name = pending?.name.trim()
    setCreating(null)
    setNewFolderName('')
    if (!pending || !name) return
    const result = await window.aiOffice.createFolder(pending.parent, name)
    if (!result.ok) {
      void alertBox(result.error ?? t('renameFailed'))
      return
    }
    invalidateFolders([pending.parent])
  }

  const startRenameFolder = (entry: { path: string; name: string }, where: 'table') => {
    setFolderMenu(null)
    setRowMenu(null)
    setFolderRenaming({ path: entry.path, where, value: entry.name })
  }

  const commitRenameFolder = async () => {
    const pending = folderRenamingRef.current
    folderRenamingRef.current = null
    setFolderRenaming(null)
    if (!pending) return
    const value = pending.value.trim()
    if (!value || value === fileName(pending.path)) return
    const result = await window.aiOffice.renameFolder(pending.path, value)
    if (!result.ok) {
      void alertBox(result.error ?? t('renameFailed'))
      return
    }
    if (result.path) {
      const renamed = result.path
      // the selection follows the renamed folder (and anything inside it)
      const rebase = (p: string) =>
        p === pending.path || isUnder(pending.path, p) ? renamed + p.slice(pending.path.length) : p
      if (surface === 'folder' && selectedFolder) {
        dispatchView({ type: 'set-folder', dir: rebase(selectedFolder) })
      } else if (desktopMode && folderWindow && folderWindowPath) {
        const nextPath = rebase(folderWindowPath)
        if (nextPath !== folderWindowPath) {
          dispatchWm({
            type: 'update',
            id: folderWindow.id,
            title: fileName(nextPath) || nextPath,
            payload: { folderPath: nextPath },
          })
        }
      }
    }
    refresh()
  }

  const confirmDeleteFolderNow = async () => {
    const dir = confirmDeleteFolder
    setConfirmDeleteFolder(null)
    if (!dir) return
    await window.aiOffice.deleteFolder(dir)
    if (selectedFolder && (selectedFolder === dir || isUnder(dir, selectedFolder))) {
      const parentDir = dirOf(dir)
      if (surface === 'folder') {
        dispatchView({ type: 'set-folder', dir: parentDir })
      } else if (desktopMode && folderWindow) {
        if (rootOf(parentDir, roots)?.readable) {
          dispatchWm({
            type: 'update',
            id: folderWindow.id,
            title: fileName(parentDir) || parentDir,
            payload: { folderPath: parentDir },
          })
        } else {
          dispatchWm({ type: 'close', id: folderWindow.id })
        }
      }
    }
    refresh()
  }

  const startMove = (paths: string[]) => {
    setRowMenu(null)
    setFolderMenu(null)
    if (paths.length > 0) setMovePicker(paths)
  }

  const doMove = async (paths: string[], targetDir: string, policy: MoveConflictPolicy) => {
    setMovePicker(null)
    setConflict(null)
    setSelected(new Set())
    const result = await window.aiOffice.movePaths(paths, targetDir, policy)
    if (result.moved.length > 0 && selectedFolder) {
      // a moved folder that held the selection drags the selection along
      for (const { from, to } of result.moved) {
        if (selectedFolder === from || isUnder(from, selectedFolder)) {
          const nextPath = to + selectedFolder.slice(from.length)
          if (surface === 'folder') {
            dispatchView({ type: 'set-folder', dir: nextPath })
          } else if (desktopMode && folderWindow) {
            dispatchWm({
              type: 'update',
              id: folderWindow.id,
              title: fileName(nextPath) || nextPath,
              payload: { folderPath: nextPath },
            })
          }
        }
      }
    }
    refresh()
    // the alert lands before the conflict prompt mounts: both are
    // z-index-100 overlays and the prompt renders later in the tree, so a
    // simultaneous mount buries the error dialog — and its capture-phase
    // Escape would then swallow the first keypress aimed at the prompt. The
    // old native alert blocked here; awaiting preserves that ordering.
    if (result.failed.length > 0) await alertBox(result.failed[0].error)
    if (result.conflicts.length > 0) setConflict({ paths: result.conflicts, targetDir })
  }

  // ── Drag & drop (rows → folder rows) ──

  const dragPathsFor = (path: string, context: 'global' | 'folder'): string[] => {
    const pool = context === 'folder' ? folderSelectedPaths : selectedPaths
    return pool.includes(path) ? pool : [path]
  }

  const onRowDragStart = (event: ReactDragEvent, paths: string[]) => {
    event.dataTransfer.setData(DRAG_PATHS_MIME, JSON.stringify(paths))
    event.dataTransfer.effectAllowed = 'move'
    setRowMenu(null)
  }

  const readDragPaths = (event: ReactDragEvent): string[] => {
    try {
      const raw = JSON.parse(event.dataTransfer.getData(DRAG_PATHS_MIME)) as unknown
      return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : []
    } catch {
      return []
    }
  }

  // the table rows' drop surface (moving files into the folder the row
  // names) — the tree's own hover-expand is gone with the tree; the drop
  // itself is exactly what it was
  const folderDropProps = (dir: string) => ({
    onDragOver: (event: ReactDragEvent) => {
      if (rootOf(dir, roots)?.usable === false) return
      if (!event.dataTransfer.types.includes(DRAG_PATHS_MIME)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (dropTarget !== dir) setDropTarget(dir)
    },
    onDragLeave: (event: ReactDragEvent) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      if (dropTarget === dir) setDropTarget(null)
    },
    onDrop: (event: ReactDragEvent) => {
      event.preventDefault()
      setDropTarget(null)
      const paths = readDragPaths(event).filter((p) => p !== dir && !isUnder(p, dir))
      if (paths.length > 0) void doMove(paths, dir, 'ask')
    },
  })

  // ── New file (lands in the selected folder) ──
  const newFileOpts =
    selectedFolder && root && selectedFolder !== root.path && rootOf(selectedFolder, roots)?.usable
      ? { dir: selectedFolder }
      : undefined

  const NEW_ITEMS = [
    {
      ext: 'docx',
      title: t('newDoc'),
      sub: '.docx',
      action: () => window.aiOffice.newDoc(newFileOpts),
    },
    {
      ext: 'xlsx',
      title: t('newSheet'),
      sub: '.xlsx',
      action: () => window.aiOffice.newSheet(newFileOpts),
    },
    {
      ext: 'pptx',
      title: t('newSlide'),
      sub: '.pptx',
      action: () => window.aiOffice.newSlide(newFileOpts),
    },
    {
      ext: 'md',
      title: t('newMarkdown'),
      sub: '.md',
      action: () => window.aiOffice.newMarkdown(newFileOpts),
    },
    {
      ext: 'html',
      title: t('newHtml'),
      sub: '.html',
      action: () => window.aiOffice.newHtml(newFileOpts),
    },
    {
      ext: 'board',
      title: t('newWhiteboard'),
      sub: '.board',
      action: () => window.aiOffice.newWhiteboard(newFileOpts),
    },
    {
      ext: 'pdf',
      title: t('newPdf'),
      sub: '.pdf',
      action: () => window.aiOffice.newPdf(newFileOpts),
    },
  ]

  function renderQuickCards() {
    return (
      <div className="quick-cards">
        {NEW_ITEMS.map((item) => (
          <button key={item.ext} className="quick-card" onClick={() => void item.action()}>
            <FileBadge ext={item.ext} size={30} />
            <span className="quick-text">
              <span className="quick-title-row">
                <span className="quick-title">{item.title}</span>
                <span className="ai-chip">AI</span>
              </span>
              <span className="quick-sub">{item.sub}</span>
            </span>
          </button>
        ))}
        <button
          className="quick-card"
          onClick={() => setTemplatesOpen(true)}
          data-tip={TEMPLATE_GALLERY_STRINGS[lang].subtitle}
        >
          <span className="quick-folder">
            <FileBadge ext="docx" size={18} />
          </span>
          <span className="quick-text">
            <span className="quick-title-row">
              <span className="quick-title">{TEMPLATE_GALLERY_STRINGS[lang].title}</span>
            </span>
            <span className="quick-sub">{TEMPLATE_GALLERY_STRINGS[lang].subtitle}</span>
          </span>
        </button>
        <button
          className="quick-card"
          onClick={() => void window.aiOffice.browse()}
          data-tip={OPEN_LOCAL_EXTENSIONS}
        >
          <span className="quick-folder">
            <FolderIcon size={18} />
          </span>
          <span className="quick-text">
            <span className="quick-title-row">
              <span className="quick-title">{t('openLocal')}</span>
            </span>
            <span className="quick-sub">{OPEN_LOCAL_EXTENSIONS}</span>
          </span>
        </button>
      </div>
    )
  }

  // ── the folder roots' own verbs (the desktop carries them now: the
  // surface menu's add entry, the root icon's remove) ──

  const addFolderRoot = () => {
    void window.aiOffice.addFolderRoot().then((added) => {
      if (added) loadRoot()
    })
  }

  /**
   * The desktop's New ▸ New folder verb: the default save root's view opens
   * with the inline new-folder input armed — the folder view is where a
   * created subfolder shows, and the desktop has no folder of its own to
   * create into
   */
  const newFolderOnDesktop = useCallback(() => {
    const root = roots[0]
    if (!root?.usable) return
    startCreateFolder(root.path)
  }, [roots])
  /** the folder leaves the list only; whatever it held on disk stays where it is */
  const removeFolderRoot = (path: string) => {
    setFolderMenu(null)
    if (selectedFolder && isUnder(path, selectedFolder)) {
      dispatchView({ type: 'set-folder', dir: null })
    }
    void window.aiOffice.removeFolderRoot(path).then(loadRoot)
  }

  // ── File row rendering (shared by the plain view and the folder view) ──

  // ── the row components' action bundle: Home owns the state, the rows in
  // HomeFileRows.tsx own the markup (one bundle object so both row kinds and
  // both tables share it without a prop per callback) ──
  const rowActions: FileRowActions = {
    openPath: (path) => void window.aiOffice.openPath(path),
    reportMissing: setConfirmMissing,
    toggleSelect,
    toggleStar,
    dragStart: onRowDragStart,
    startRename,
    setRenameValue: (path, value) => setRenaming({ path, value }),
    commitRename,
    cancelRename: () => setRenaming(null),
    setRowMenu,
    startMove,
    duplicateFile,
    unstar: unstarSelected,
    removeRecent,
    deleteFiles,
    pickGroup: (paths) => setGroupPicker(paths),
    dropProps: folderDropProps,
    selectFolder,
    setFolderRenaming: setFolderRenaming,
    commitRenameFolder,
    setFolderMenu,
    startRenameFolder,
    confirmDeleteFolder: setConfirmDeleteFolder,
    openInTerminal: (targetPath) => openTerminalAtPath(targetPath),
  }

  // ── Empty-state card (shared markup in home-shared.tsx) ──
  const renderEmpty = (hint: string) => <EmptyHint hint={hint} />

  // ── Search panel wiring (markup in HomeSearchPanel.tsx) ──

  const clearSearch = () => {
    setSearchQuery('')
    searchInputRef.current?.focus()
  }

  // the search box and results render through HomeSearchPanel.tsx; the query
  // state, debounce and rerank timer stay here
  const rerankApplied = rerank && rerank.key === rerankKey ? rerank.result : null
  const renderSearchBox = () => (
    <FileSearchBox
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      searchActive={searchActive}
      clearSearch={clearSearch}
      searchInputRef={searchInputRef}
      composingRef={composingRef}
      onOpenSearchSettings={() => setSettingsRequest({ section: 'aiMedia', block: 'rerank' })}
    />
  )

  const renderSearchResults = () => (
    <FileSearchResults
      searchPage={searchPage}
      q={q}
      rerankApplied={rerankApplied}
      roots={roots}
      onAskAi={submitAskQuery}
    />
  )

  const renderSearchHeading = () => (
    <FileSearchHeading total={searchPage?.total ?? 0} rerankApplied={rerankApplied} />
  )

  function renderFolderContent() {
    if (roots.length === 0) return null
    const total = folderSubfolders.length + folderFiles.length
    const sortedFiles = fileSort === 'oldest' ? [...folderFiles].reverse() : folderFiles
    return (
      <main className="content">
        <section className="quick-start" aria-label={t('secQuickStart')}>
          <div className="section-head">
            <span className="section-label">{t('secQuickStart')}</span>
          </div>
          {renderQuickCards()}
        </section>

        <section className="recents" aria-label={t('folders')}>
          <div className="recents-toolbar">
            {folderSelectedPaths.length > 0 ? (
              <div className="selection-bar">
                <span className="selection-count">
                  {t('selectedCount', { n: folderSelectedPaths.length })}
                </span>
                {selectedFolder && editableAt(selectedFolder) && (
                  <>
                    <button
                      className="selection-action"
                      onClick={() => startMove(folderSelectedPaths)}
                    >
                      {t('moveToFolder')}
                    </button>
                    <button
                      className="selection-action danger"
                      onClick={() => deleteFiles(folderSelectedPaths)}
                    >
                      {t('deleteFiles')}
                    </button>
                  </>
                )}
                <button className="selection-action" onClick={() => setSelected(new Set())}>
                  {t('cancel')}
                </button>
              </div>
            ) : (
              <div className="filter-pills" role="tablist" aria-label={t('filterAria')}>
                {FILTERS.map((f) => (
                  <button
                    key={f.key}
                    className={`filter-pill${filter === f.key ? ' active' : ''}`}
                    onClick={() => changeFilter(f.key)}
                  >
                    {t(f.label)}
                  </button>
                ))}
              </div>
            )}
            {renderSearchBox()}
            {searchActive ? (
              renderSearchHeading()
            ) : (
              <div className="recents-heading folder-heading">
                <span className="file-count">
                  {t(total === 1 ? 'itemCountOne' : 'itemCount', { n: total })}
                </span>
                {selectedFolder && editableAt(selectedFolder) && !creating && (
                  <button
                    className="folder-new-btn"
                    data-tip={t('newFolder')}
                    aria-label={t('newFolder')}
                    onClick={() => startCreateFolder(selectedFolder)}
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                      <path
                        d="M7 1v12M1 7h12"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                )}
              </div>
            )}
          </div>

          {searchActive ? (
            renderSearchResults()
          ) : total === 0 ? (
            renderEmpty(filter === 'all' ? t('emptyFolder') : t('emptyFiltered'))
          ) : (
            <div
              className={`recent-table${folderSelectedPaths.length > 0 ? ' has-selection' : ''}`}
            >
              <div className="recent-columns">
                <span className="col-check">
                  <input
                    type="checkbox"
                    checked={folderAllSelected}
                    disabled={folderFiles.length === 0}
                    onChange={toggleSelectAllFolder}
                    aria-label={t('selectAll')}
                  />
                </span>
                <span className="col-name">{t('colName')}</span>
                <span className="col-path">{t('colLocation')}</span>
                {renderModifiedHeader()}
                <span className="col-size">{t('colSize')}</span>
                <span />
                <span />
              </div>
              <ul className="recent-list">
                {creating?.parent === selectedFolder && (
                  <li className="recent-row">
                    <div className="recent-item folder-item">
                      <span className="col-check" aria-hidden="true" />
                      <span className="recent-icon folder-badge">
                        <FolderIcon size={22} />
                      </span>
                      <input
                        className="rename-input"
                        autoFocus
                        placeholder={t('untitledFolder')}
                        value={newFolderName}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => setNewFolderName(e.target.value)}
                        onBlur={() => void commitCreateFolder()}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          if (e.nativeEvent.isComposing) return
                          if (e.key === 'Enter') void commitCreateFolder()
                          if (e.key === 'Escape') {
                            setCreating(null)
                            setNewFolderName('')
                          }
                        }}
                      />
                      <span className="recent-path">{t('folderType')}</span>
                      <span className="recent-time">—</span>
                      <span className="recent-size">—</span>
                      <span />
                      <span />
                    </div>
                  </li>
                )}
                {folderSubfolders.map((entry) => (
                  <SubfolderRow
                    key={entry.path}
                    entry={entry}
                    dropTarget={dropTarget}
                    renaming={folderRenaming}
                    folderMenuOpen={folderMenu?.where === 'table' && folderMenu.path === entry.path}
                    folderMenuWrapRef={folderMenuWrapRef}
                    folderMenuPopRef={folderMenuPopRef}
                    roots={roots}
                    actions={rowActions}
                  />
                ))}
                {sortedFiles.map((entry) => (
                  <FileRow
                    key={entry.path}
                    entry={entry}
                    context="folder"
                    dragPool={dragPathsFor(entry.path, 'folder')}
                    selected={selected}
                    renaming={renaming}
                    rowMenu={rowMenu}
                    rowMenuWrapRef={rowMenuWrapRef}
                    roots={roots}
                    view={view}
                    canMove={canMove}
                    canDelete={folderSelectedPaths.length === 0}
                    actions={rowActions}
                  />
                ))}
              </ul>
            </div>
          )}
        </section>
      </main>
    )
  }

  // ── Plain view ────────────────────────────────────────

  function renderGlobalContent() {
    const now = new Date()
    const hour = now.getHours()
    const greetKey =
      hour < 6
        ? 'greetEvening'
        : hour < 12
          ? 'greetMorning'
          : hour < 18
            ? 'greetAfternoon'
            : 'greetEvening'
    const cjk = lang === 'zh' || lang === 'zh-TW' || lang === 'ja'
    const greeting = `${t(greetKey)}${accountName ? (cjk ? '，' : ', ') + accountName : ''}${cjk ? '。' : '. '}`
    return (
      <main className="content">
        <section className="quick-start" aria-label={t('secQuickStart')}>
          <div className="home-hero">
            <h1 className="hero-title">
              {greeting}
              <span className="hero-ask">{t(greetAskKey)}</span>
            </h1>
          </div>
          {showAiSetupEntry && (
            <button
              className="ai-setup-entry"
              onClick={() => setSettingsRequest({ section: 'aiModel' })}
            >
              <span className="ai-setup-icon" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M8 1.8 9.5 6l4.2 1.5L9.5 9 8 13.2 6.5 9 2.3 7.5 6.5 6 8 1.8Z"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M12.8 11.2v3M11.3 12.7h3"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <span className="ai-setup-copy">
                <span className="ai-setup-title">{t('homeAiSetupTitle')}</span>
                <span className="ai-setup-body">{t('homeAiSetupBody')}</span>
              </span>
              <span className="ai-setup-action">{t('homeAiSetupAction')}</span>
            </button>
          )}
          {renderQuickCards()}
        </section>

        <section
          className="recents"
          aria-label={view === 'recent' ? t('secRecent') : t('secStarred')}
        >
          <div className="recents-toolbar">
            {selectedPaths.length > 0 ? (
              <div className="selection-bar">
                <span className="selection-count">
                  {t('selectedCount', { n: selectedPaths.length })}
                </span>
                {canMove && (
                  <button className="selection-action" onClick={() => startMove(selectedPaths)}>
                    {t('moveToFolder')}
                  </button>
                )}
                {view === 'starred' ? (
                  // every Starred-view row is a favorite, so the selection
                  // action unstars; removeRecent there kept the stars and the
                  // rows came straight back on refresh
                  <button
                    className="selection-action"
                    onClick={() => unstarSelected(selectedPaths)}
                  >
                    {t('unstar')}
                  </button>
                ) : (
                  <button className="selection-action" onClick={() => removeRecent(selectedPaths)}>
                    {t('removeFromList')}
                  </button>
                )}
                <button
                  className="selection-action danger"
                  onClick={() => deleteFiles(selectedPaths)}
                >
                  {t('deleteFiles')}
                </button>
                <button className="selection-action" onClick={() => setSelected(new Set())}>
                  {t('cancel')}
                </button>
              </div>
            ) : (
              <div className="toolbar-filters">
                <div className="filter-pills" role="tablist" aria-label={t('filterAria')}>
                  {FILTERS.map((f) => (
                    <button
                      key={f.key}
                      className={`filter-pill${filter === f.key ? ' active' : ''}`}
                      onClick={() => changeFilter(f.key)}
                    >
                      {t(f.label)}
                    </button>
                  ))}
                </div>
                {view === 'starred' && starredGroups.length > 0 && (
                  // the group pills refine the Starred view further; the type
                  // pills above them keep working on the group-scoped list
                  <div className="filter-pills" role="tablist" aria-label={t('groupFilterAria')}>
                    <button
                      className={`filter-pill${groupFilter === null ? ' active' : ''}`}
                      onClick={() => changeGroupFilter(null)}
                    >
                      {t('filterAll')}
                    </button>
                    {starredGroups.map((g) => (
                      <button
                        key={g}
                        className={`filter-pill${groupFilter === g ? ' active' : ''}`}
                        onClick={() => changeGroupFilter(g)}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {renderSearchBox()}
            {searchActive ? (
              renderSearchHeading()
            ) : (
              <div className="recents-heading">
                <span className="section-label">
                  {view === 'recent' ? t('secRecent') : t('secStarred')}
                </span>
                <span className="file-count">{fileCountLabel(listTotal, lang, t)}</span>
              </div>
            )}
          </div>

          {searchActive ? (
            renderSearchResults()
          ) : entries.length === 0 ? (
            renderEmpty(
              view === 'starred'
                ? t('emptyStarred')
                : navCounts.recent === 0
                  ? t('emptyRecent')
                  : t('emptyFiltered'),
            )
          ) : (
            <div className={`recent-table${selectedPaths.length > 0 ? ' has-selection' : ''}`}>
              <div className="recent-columns">
                <span className="col-check">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleSelectAll}
                    aria-label={t('selectAll')}
                  />
                </span>
                <span className="col-name">{t('colName')}</span>
                <span className="col-path">{t('colLocation')}</span>
                {renderModifiedHeader()}
                <span className="col-size">{t('colSize')}</span>
                <span />
                <span />
              </div>
              <ul className="recent-list">
                {(fileSort === 'oldest' ? [...entries].reverse() : entries).map((entry) => (
                  <FileRow
                    key={entry.path}
                    entry={entry}
                    context="global"
                    dragPool={dragPathsFor(entry.path, 'global')}
                    selected={selected}
                    renaming={renaming}
                    rowMenu={rowMenu}
                    rowMenuWrapRef={rowMenuWrapRef}
                    roots={roots}
                    view={view}
                    canMove={canMove}
                    canDelete={selectedPaths.length === 0}
                    actions={rowActions}
                  />
                ))}
              </ul>
              {hasMore && (
                <div ref={sentinelRef} className="load-more" aria-hidden="true">
                  <span className="load-more-spinner" />
                </div>
              )}
            </div>
          )}
        </section>
      </main>
    )
  }

  const movingDirs = (paths: string[]) =>
    paths.filter((p) => {
      // a folder being moved: its own listing is cached, or it is a known sub-folder
      if (listings.has(p)) return true
      const parent = listings.get(dirOf(p))
      return parent?.folders.some((f) => f.path === p) ?? false
    })

  const activeNav = desktopMode
    ? 'desktop'
    : !selectedFolder && !cloudMode && surface === 'list'
      ? view
      : null

  /** the embedded strip's desktop item: the same surface switch the dock's
   *  Desktop item performs, plus the home tab rising in the main process's
   *  strip — an active document yields the stage back to the desktop. The
   *  rise is unconditional here where the dock's is guarded (raiseHomeTab
   *  no-ops when Home already shows): this item lives in the strip, whose
   *  whole job is tab switching, and clicking it always means "hand the
   *  stage back" */
  const showDesktopTab = useCallback(() => {
    showDesktop()
    activateWorkTab('home')
  }, [showDesktop, activateWorkTab])

  /**
   * The dock's contents: the nav group (view switches, carrying the reveal
   * semantics — raiseHomeTab under a covering document tab), the launcher
   * group (the cloud launcher when signed in, then the desktop icons' own
   * handlers and glyphs: settings, templates, plugins), and the ask tail
   * (the drawer's open verb, which works in doc mode through the native
   * overlay and so never raises). The active flags are the showing-view
   * predicates; the running dots and context menus are the macOS
   * operability layer.
   */
  // the settings modal's live state, reported up by the host (the modal
  // lives inside it): the running dots and the doc-mode overlay's report
  // both need the truth, not the open request
  const [settingsModalOpen, setSettingsModalOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsTarget['section']>('general')
  // the doc-mode overlay's close verb routes back here (a dock-nav intent);
  // the counter is the imperative signal — the modal host closes on the bump
  const [settingsCloseSeq, setSettingsCloseSeq] = useState(0)

  // ── the dock's open-target report (`home:dock-open`): which targets are
  // open, as this surface sees them — the doc-mode overlay's dock renders
  // its running dots from the push main relays and ends its launch bounce
  // on it. Reported on change only: a static state costs nothing after its
  // first send (main caches the last report either way).
  // the surface the report names: the active nav view, or the cloud
  // surface when it (not a folder) is showing — null while covered
  const dockOpenView = dockOpenViewOf(
    activeNav ?? (cloudMode && !selectedFolder ? 'cloud' : null),
    docTabActive,
  )
  const dockOpen: DockOpenState = {
    view: dockOpenView,
    settings: settingsModalOpen,
    plugins: settingsModalOpen && settingsSection === 'plugins',
    templates: templatesOpen,
    ask: !dock.collapsed,
    // the cloud launcher's gate: a signed-in person keeps their way in, and
    // the doc-mode overlay's composition (main's item count) follows it
    loggedIn,
    ...(playerOpen
      ? {
          player: true,
          playerPlaying: playerPlayback.playing,
          ...(playerPlayback.title ? { playerTitle: playerPlayback.title } : {}),
        }
      : {}),
  }
  const dockOpenRef = useRef(dockOpen)
  dockOpenRef.current = dockOpen
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    if (typeof api.reportDockOpen !== 'function') return
    api.reportDockOpen(dockOpenRef.current)
  }, [
    dockOpen.view,
    dockOpen.settings,
    dockOpen.plugins,
    dockOpen.templates,
    dockOpen.ask,
    dockOpen.loggedIn,
    dockOpen.player,
    dockOpen.playerPlaying,
    dockOpen.playerTitle,
  ])

  // ── Home-mode auto-hide (Settings > Auto-hide dock): the pill slides below
  // the window edge once the pointer leaves (a short grace, the same idea
  // as the doc-mode overlay's reveal grace), and the stage's own bottom hot
  // zone summons it back — Home's HTML, no native view (the doc-mode
  // overlay has its own summon-and-hide state machine and ignores the pref).
  // The same interaction pin the doc-mode entry uses holds the pill up
  // while its own context menu is open or a drag is rearranging it: the
  // leave that fires when the pointer moves onto the menu (above the pill,
  // outside its subtree) must not slide the dock away under it.
  const [dockShown, setDockShown] = useState(true)
  const dockHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** the pin: a dock interaction (menu, drag) suspends the auto-hide */
  const dockPinnedRef = useRef(false)
  /** whether the pointer is over the pill — the unpin decision needs it */
  const dockHoveredRef = useRef(false)
  const clearDockHideTimer = useCallback(() => {
    if (dockHideTimer.current) {
      clearTimeout(dockHideTimer.current)
      dockHideTimer.current = null
    }
  }, [])
  const showDock = useCallback(() => {
    clearDockHideTimer()
    setDockShown(true)
  }, [clearDockHideTimer])
  showDockRef.current = showDock
  const scheduleDockHide = useCallback(() => {
    // a pinned dock stays up whatever the pointer does
    if (dockPinnedRef.current) return
    clearDockHideTimer()
    dockHideTimer.current = setTimeout(() => {
      dockHideTimer.current = null
      setDockShown(false)
    }, DOCK_AUTOHIDE_DELAY_MS)
  }, [clearDockHideTimer])
  /** the dock's own interaction pin: a menu or a drag holds the pill open,
   *  and its end re-arms the hide only when the pointer is not on the pill */
  const onDockInteraction = useCallback(
    (active: boolean) => {
      dockPinnedRef.current = active
      if (active) {
        clearDockHideTimer()
        setDockShown(true)
      } else if (!dockHoveredRef.current) {
        scheduleDockHide()
      }
    },
    [clearDockHideTimer, scheduleDockHide],
  )
  useEffect(() => clearDockHideTimer, [clearDockHideTimer])
  // the pref flip applies immediately: on = rest hidden until summoned,
  // off = always shown (the pointer may be over the pill — its next leave
  // re-arms, and the zone summons meanwhile)
  useEffect(() => {
    setDockShown(!dockPrefs.autoHide)
  }, [dockPrefs.autoHide])

  /** one launcher menu: bring the target forward, plus close when it is open */
  const targetMenu = (
    isOpen: boolean,
    open: () => void,
    close: () => void,
  ): readonly DockMenuEntry[] => [
    { label: t('dockMenuOpen'), onSelect: open },
    ...(isOpen ? [{ label: t('dockMenuClose'), onSelect: close, danger: true }] : []),
  ]

  /** the built-in dock ids, read at drop time (the groups are built below the
   *  drop handler's definition — a ref keeps the drop's duplicate check out
   *  of the declaration-order trap) */
  const ps = getMediaPlayerStrings(lang)
  const buildPlayerDockMenu = (): readonly DockMenuEntry[] => [
    {
      label: playerPlayback.playing ? ps.dockPause : ps.dockPlay,
      onSelect: () => launchPlayerCommand('toggle-play'),
    },
    ...(playerPlayback.hasPrev
      ? [{ label: ps.dockPrev, onSelect: () => launchPlayerCommand('prev') }]
      : []),
    ...(playerPlayback.hasNext
      ? [{ label: ps.dockNext, onSelect: () => launchPlayerCommand('next') }]
      : []),
    { label: ps.dockShowPlayer, onSelect: () => launchPlayerCommand('show') },
    {
      label: playerMode === 'mini' ? ps.expandMode : ps.miniMode,
      onSelect: () => launchPlayerCommand('mini'),
    },
    { label: ps.dockQuitPlayer, onSelect: () => launchPlayerCommand('close'), danger: true },
  ]
  const hasPlayerCustomInDock = dockPrefs.customItems.some(
    (custom) => custom.kind === 'app' && custom.target === 'app:player',
  )
  const wmWindowsList = Object.values(wmState.windows)
  const wmLabels = {
    minimize: t('wmMinimize'),
    maximize: t('wmMaximize'),
    restore: t('wmRestore'),
    close: t('wmClose'),
  }
  const coveredWmIds = new Set<string>()
  const matchCustomWindow = (custom: DockCustomItem): DesktopWindowInstance | undefined => {
    if (custom.kind === 'app') {
      if (custom.target === 'app:player') return wmState.windows['player']
      if (custom.target === 'app:computer') return findWmWindowByKind(wmState, 'computer')
      if (custom.target === 'app:kb') return findWmWindowByKind(wmState, 'kb')
      if (custom.target === 'app:sessions') return findWmWindowByKind(wmState, 'sessions')
      if (custom.target === 'app:butler') return findWmWindowByKind(wmState, 'butler')
      return undefined
    }
    if (
      custom.kind === 'folder' &&
      folderWindow &&
      folderWindowPath &&
      (folderWindowPath === custom.target ||
        (roots.some((r) => r.path === custom.target) && isUnder(custom.target, folderWindowPath)))
    ) {
      return folderWindow
    }
    return undefined
  }

  const dockGroupsRef = useRef<readonly (readonly DockItem[])[]>([])
  const dockGroups: readonly (readonly DockItem[])[] = [
    [
      {
        id: 'dock:desktop',
        label: DESKTOP_STRINGS[lang].navDesktop,
        icon: <DockDesktopIcon />,
        tile: 'desktop',
        active: desktopMode,
        menu: [
          {
            label: DESKTOP_STRINGS[lang].navDesktop,
            onSelect: () => {
              raiseHomeTab()
              showDesktop()
            },
          },
        ],
        onSelect: () => {
          raiseHomeTab()
          showDesktop()
        },
      },
      {
        id: 'dock:recent',
        label: t('navRecent'),
        icon: <DockRecentIcon />,
        tile: 'recent',
        active: activeNav === 'recent',
        menu: [
          {
            label: t('navRecent'),
            onSelect: () => {
              raiseHomeTab()
              changeView('recent')
            },
          },
        ],
        onSelect: () => {
          raiseHomeTab()
          changeView('recent')
        },
      },
      {
        id: 'dock:starred',
        label: t('navStarred'),
        icon: <DockStarredIcon />,
        tile: 'starred',
        active: activeNav === 'starred',
        menu: [
          {
            label: t('navStarred'),
            onSelect: () => {
              raiseHomeTab()
              changeView('starred')
            },
          },
        ],
        onSelect: () => {
          raiseHomeTab()
          changeView('starred')
        },
      },
    ],
    [
      // the cloud launcher (Cloud Projects): the retired sidebar's one nav item the
      // dock did not carry, now a launcher in its own right — visible only
      // while signed in (the report's loggedIn gate, mirroring the old
      // sidebar gating), its dot lit while the projects view is showing
      ...(loggedIn
        ? [
            {
              id: 'dock:cloud',
              label: t('navCloud'),
              icon: <CloudGlyph />,
              tile: 'cloud',
              active: cloudMode && !selectedFolder,
              running: cloudMode && !selectedFolder,
              menu: [
                {
                  label: t('navCloud'),
                  onSelect: () => {
                    raiseHomeTab()
                    showCloud()
                  },
                },
              ],
              onSelect: () => {
                raiseHomeTab()
                showCloud()
              },
            } as DockItem,
          ]
        : []),
      {
        id: 'dock:settings',
        label: DESKTOP_STRINGS[lang].appSettings,
        icon: <GearGlyph />,
        tile: 'settings',
        running: settingsModalOpen,
        menu: targetMenu(
          settingsModalOpen,
          () => openSettings({ section: 'general' }),
          () => setSettingsCloseSeq((n) => n + 1),
        ),
        onSelect: () => openSettings({ section: 'general' }),
      },
      {
        id: 'dock:templates',
        label: DESKTOP_STRINGS[lang].appTemplates,
        icon: <TemplatesGlyph />,
        tile: 'templates',
        running: templatesOpen,
        menu: targetMenu(templatesOpen, openTemplates, () => setTemplatesOpen(false)),
        // the one target that actually loads: its gallery list is a round
        // trip, so the click bounces the tile until the list lands (or
        // fails — the same settle) or the 8s cap stops it. An already-open
        // gallery is a bring-forward, not a launch — no bounce for it
        onSelect: () => {
          if (!templatesOpen) bounce.launch('dock:templates')
          openTemplates()
        },
      },
      {
        id: 'dock:plugins',
        label: DESKTOP_STRINGS[lang].appPlugins,
        icon: <PlugGlyph />,
        tile: 'plugins',
        running: settingsModalOpen && settingsSection === 'plugins',
        menu: targetMenu(
          settingsModalOpen && settingsSection === 'plugins',
          () => openSettings({ section: 'plugins' }),
          () => setSettingsCloseSeq((n) => n + 1),
        ),
        onSelect: () => openSettings({ section: 'plugins' }),
      },
      // the dragged-in launchers (desktop icons dropped onto the pill): they
      // join the launchers group after the coded members, before the ask
      // tail — the persisted order ranks them within the group like any
      // other item, and each carries its open verb plus the remove (Remove)
      // that takes the definition and its order entry together
      ...dockPrefs.customItems.map((custom) => {
        const isPlayerCustom = custom.kind === 'app' && custom.target === 'app:player'
        const matchedWin = matchCustomWindow(custom)
        if (!isPlayerCustom && matchedWin) {
          coveredWmIds.add(matchedWin.id)
        }
        const focusMatchedWin = matchedWin
          ? () => {
              raiseHomeTab()
              showDesktop()
              dispatchWm({ type: 'focus', id: matchedWin.id })
            }
          : null
        return {
          id: custom.id,
          label:
            isPlayerCustom && playerOpen && playerPlayback.title
              ? playerPlayback.title
              : dockCustomLabel(custom, DESKTOP_STRINGS[lang]),
          icon: dockCustomIcon(custom),
          tile: dockCustomTile(custom),
          ...(isPlayerCustom && playerOpen
            ? { running: true, playing: playerPlayback.playing }
            : matchedWin
              ? {
                  running: true,
                  active:
                    desktopMode &&
                    !docTabActive &&
                    wmState.activeId === matchedWin.id &&
                    matchedWin.mode !== 'minimized',
                }
              : {}),
          onSelect: () => {
            if (isPlayerCustom && playerOpen) launchPlayerCommand('show')
            else if (focusMatchedWin) focusMatchedWin()
            else launchDockCustom(custom)
          },
          menu:
            isPlayerCustom && playerOpen
              ? [
                  ...buildPlayerDockMenu(),
                  {
                    label: t('dockMenuRemove'),
                    onSelect: () => removeDockCustomItem(custom.id),
                    danger: true,
                  },
                ]
              : matchedWin && focusMatchedWin
                ? [
                    { label: t('dockMenuOpen'), onSelect: focusMatchedWin },
                    ...(matchedWin.kind === 'computer'
                      ? [{ label: t('wmOpenNewWindow'), onSelect: () => openNewComputerWindow() }]
                      : []),
                    ...(matchedWin.mode !== 'minimized'
                      ? [
                          {
                            label: t('wmMinimize'),
                            onSelect: () =>
                              dispatchWm({
                                type: 'set-mode',
                                id: matchedWin.id,
                                mode: 'minimized',
                              }),
                          },
                        ]
                      : []),
                    {
                      label: t('dockMenuClose'),
                      onSelect: () => dispatchWm({ type: 'close', id: matchedWin.id }),
                      danger: true,
                    },
                    {
                      label: t('dockMenuRemove'),
                      onSelect: () => removeDockCustomItem(custom.id),
                      danger: true,
                    },
                  ]
                : [
                    { label: t('dockMenuOpen'), onSelect: () => launchDockCustom(custom) },
                    {
                      label: t('dockMenuRemove'),
                      onSelect: () => removeDockCustomItem(custom.id),
                      danger: true,
                    },
                  ],
        } as DockItem
      }),
      ...(playerOpen && !hasPlayerCustomInDock
        ? [
            {
              id: 'dock:player',
              label: playerPlayback.title || DESKTOP_STRINGS[lang].appPlayer,
              icon: <PlayerGlyph />,
              tile: 'player',
              running: true,
              playing: playerPlayback.playing,
              menu: buildPlayerDockMenu(),
              onSelect: () => launchPlayerCommand('show'),
            } as DockItem,
          ]
        : []),
      ...wmWindowsList
        .filter(
          (
            win,
          ): win is DesktopWindowInstance & {
            kind: Exclude<DesktopAppWindowKind, 'player'>
          } => win.kind !== 'player' && !coveredWmIds.has(win.id),
        )
        .map((win) => {
          const visual = wmDockVisual(win.kind)
          const focusWmWindow = () => {
            raiseHomeTab()
            showDesktop()
            dispatchWm({ type: 'focus', id: win.id })
          }
          return {
            id: `wm-dock:${win.id}`,
            label: win.title,
            icon: visual.icon,
            tile: visual.tile,
            running: true,
            active:
              desktopMode &&
              !docTabActive &&
              wmState.activeId === win.id &&
              win.mode !== 'minimized',
            onSelect: focusWmWindow,
            menu: [
              { label: t('dockMenuOpen'), onSelect: focusWmWindow },
              ...(win.kind === 'computer'
                ? [{ label: t('wmOpenNewWindow'), onSelect: () => openNewComputerWindow() }]
                : []),
              ...(win.mode !== 'minimized'
                ? [
                    {
                      label: t('wmMinimize'),
                      onSelect: () =>
                        dispatchWm({ type: 'set-mode', id: win.id, mode: 'minimized' }),
                    },
                  ]
                : []),
              {
                label: t('dockMenuClose'),
                onSelect: () => dispatchWm({ type: 'close', id: win.id }),
                danger: true,
              },
            ],
          } as DockItem
        }),
    ],
    [
      {
        id: 'dock:ask',
        label: t('navAsk'),
        icon: <DockAskIcon />,
        tile: 'ask',
        running: !dock.collapsed,
        menu: [
          {
            label: dock.collapsed ? t('dockMenuOpenDrawer') : t('dockMenuCollapseDrawer'),
            onSelect: () => applyDockPrefs({ collapsed: !dock.collapsed }),
          },
        ],
        onSelect: openAskDock,
      },
    ],
  ]
  dockGroupsRef.current = dockGroups

  return (
    <div
      className={`home${desktopMode ? ' desktop-mode' : ''}${topBarAutoHide ? ' topbar-autohide' : ''}${topBarRevealed ? ' topbar-revealed' : ''}`}
    >
      {desktopMode && (
        <div className="home-desktop-backdrop" aria-hidden="true" ref={setBackdropHost} />
      )}
      {desktopMode && <TodoCard lang={lang} />}
      {wmWindowsList.length > 0 && (
        <div className="desktop-wm-layer" data-testid="desktop-wm-layer">
          {wmWindowsList.map((win) => {
            const zIndex = zIndexOfWindow(wmState, win.id)
            const focused = wmState.activeId === win.id && win.mode !== 'minimized'
            const visible = desktopMode && !docTabActive
            if (win.kind === 'player') {
              return (
                <Suspense key={win.id} fallback={null}>
                  <DesktopMediaPlayerWindow
                    windowId={win.id}
                    zIndex={zIndex}
                    lang={lang}
                    visible={visible}
                    focused={focused}
                    stage={effectivePlayerStage}
                    mode={win.mode}
                    autoHideHeaderOnMaximize={autoHideTopBarEnabled}
                    loadRequest={playerLoadReq}
                    command={playerCmd}
                    onFocus={() => dispatchWm({ type: 'focus', id: win.id })}
                    onModeChange={handlePlayerModeChange}
                    onClose={() => dispatchWm({ type: 'close', id: win.id })}
                    onOpenInTab={handleOpenMediaInTab}
                    onPlaybackChange={setPlayerPlayback}
                  />
                </Suspense>
              )
            }
            const onFocus = () => dispatchWm({ type: 'focus', id: win.id })
            const onRectChange = (rect: WindowRect, snap?: DesktopWindowSnap) =>
              dispatchWm({ type: 'set-rect', id: win.id, rect, snap })
            const onModeChange = (mode: DesktopWindowMode, snap?: DesktopWindowSnap) =>
              dispatchWm({ type: 'set-mode', id: win.id, mode, snap })
            const onClose = () => dispatchWm({ type: 'close', id: win.id })
            if (win.kind === 'computer') {
              const initialPath =
                typeof win.payload?.initialPath === 'string' ? win.payload.initialPath : null
              return (
                <DesktopWindow
                  key={win.id}
                  windowId={win.id}
                  zIndex={zIndex}
                  testId="desktop-computer-window"
                  title={win.title}
                  icon={<ComputerGlyph />}
                  mode={win.mode}
                  snap={win.snap}
                  rect={win.rect}
                  stage={effectivePlayerStage}
                  focused={focused}
                  visualHidden={!visible}
                  minWidth={540}
                  minHeight={380}
                  labels={wmLabels}
                  autoHideHeaderOnMaximize={autoHideTopBarEnabled}
                  headerActions={
                    <button
                      type="button"
                      className="desktop-window-action-btn"
                      data-testid="wm-new-computer-btn"
                      title={t('pcNewWindow')}
                      onClick={() => openNewComputerWindow()}
                    >
                      {t('pcNewWindow')}
                    </button>
                  }
                  onFocus={onFocus}
                  onRectChange={onRectChange}
                  onModeChange={onModeChange}
                  onClose={onClose}
                >
                  <Suspense fallback={null}>
                    <ComputerView
                      embeddedInWindow
                      initialPath={initialPath}
                      onBackToDesktop={onClose}
                      onOpenTerminalAtPath={openTerminalAtPath}
                      onAddedFolderRoot={loadRoot}
                      onTitleChange={(title) => dispatchWm({ type: 'update', id: win.id, title })}
                      onPreviewFile={openPreviewWindow}
                      onOpenMediaInPlayer={openMediaInDesktopPlayer}
                      onNewWindow={openNewComputerWindow}
                    />
                  </Suspense>
                </DesktopWindow>
              )
            }
            if (win.kind === 'preview') {
              const previewPath =
                typeof win.payload?.filePath === 'string' ? win.payload.filePath : null
              return (
                <DesktopWindow
                  key={win.id}
                  windowId={win.id}
                  zIndex={zIndex}
                  testId="desktop-preview-window"
                  title={win.title}
                  icon={<DocsGlyph />}
                  mode={win.mode}
                  snap={win.snap}
                  rect={win.rect}
                  stage={effectivePlayerStage}
                  focused={focused}
                  visualHidden={!visible}
                  minWidth={420}
                  minHeight={340}
                  labels={wmLabels}
                  autoHideHeaderOnMaximize={autoHideTopBarEnabled}
                  onFocus={onFocus}
                  onRectChange={onRectChange}
                  onModeChange={onModeChange}
                  onClose={onClose}
                >
                  <Suspense fallback={null}>
                    <FilePreviewPane
                      filePath={previewPath}
                      variant="window"
                      onOpenInEditor={(p) => void window.aiOffice.openPath?.(p)}
                      onOpenInMediaPlayer={openMediaInDesktopPlayer}
                      onOpenSystemDefault={(p) =>
                        void (window.aiOffice as Partial<HomeApi>).desktopOpenExternal?.(p)
                      }
                      onClose={onClose}
                    />
                  </Suspense>
                </DesktopWindow>
              )
            }
            if (win.kind === 'kb') {
              return (
                <DesktopWindow
                  key={win.id}
                  windowId={win.id}
                  zIndex={zIndex}
                  testId="desktop-kb-window"
                  title={win.title}
                  icon={<KbGlyph />}
                  mode={win.mode}
                  snap={win.snap}
                  rect={win.rect}
                  stage={effectivePlayerStage}
                  focused={focused}
                  visualHidden={!visible}
                  minWidth={520}
                  minHeight={380}
                  labels={wmLabels}
                  autoHideHeaderOnMaximize={autoHideTopBarEnabled}
                  onFocus={onFocus}
                  onRectChange={onRectChange}
                  onModeChange={onModeChange}
                  onClose={onClose}
                >
                  <Suspense fallback={null}>
                    <KbCenterView
                      lang={lang}
                      onOpenScopeSettings={() => openSettings({ section: 'general' })}
                    />
                  </Suspense>
                </DesktopWindow>
              )
            }
            if (win.kind === 'sessions') {
              return (
                <DesktopWindow
                  key={win.id}
                  windowId={win.id}
                  zIndex={zIndex}
                  testId="desktop-sessions-window"
                  title={win.title}
                  icon={<SessionsGlyph />}
                  mode={win.mode}
                  snap={win.snap}
                  rect={win.rect}
                  stage={effectivePlayerStage}
                  focused={focused}
                  visualHidden={!visible}
                  minWidth={560}
                  minHeight={400}
                  labels={wmLabels}
                  autoHideHeaderOnMaximize={autoHideTopBarEnabled}
                  onFocus={onFocus}
                  onRectChange={onRectChange}
                  onModeChange={onModeChange}
                  onClose={onClose}
                >
                  <Suspense fallback={null}>
                    <SessionsCenterView onOpenSession={openSessionFromCenter} />
                  </Suspense>
                </DesktopWindow>
              )
            }
            if (win.kind === 'butler') {
              return (
                <DesktopWindow
                  key={win.id}
                  windowId={win.id}
                  zIndex={zIndex}
                  testId="desktop-butler-window"
                  title={win.title}
                  icon={<ButlerGlyph />}
                  mode={win.mode}
                  snap={win.snap}
                  rect={win.rect}
                  stage={effectivePlayerStage}
                  focused={focused}
                  visualHidden={!visible}
                  minWidth={620}
                  minHeight={420}
                  labels={wmLabels}
                  autoHideHeaderOnMaximize={autoHideTopBarEnabled}
                  onFocus={onFocus}
                  onRectChange={onRectChange}
                  onModeChange={onModeChange}
                  onClose={onClose}
                >
                  <Suspense fallback={null}>
                    <ButlerDeskView
                      focusTarget={(win.payload as ButlerOpenDeskPayload | undefined) ?? null}
                      onPreviewFile={openPreviewWindow}
                      onOpenFile={(filePath) => void window.aiOffice.openPath?.(filePath)}
                    />
                  </Suspense>
                </DesktopWindow>
              )
            }
            const winFolderPath =
              typeof win.payload?.folderPath === 'string' ? win.payload.folderPath : null
            return (
              <DesktopWindow
                key={win.id}
                windowId={win.id}
                zIndex={zIndex}
                testId="desktop-folder-window"
                title={win.title}
                icon={<FolderGlyph />}
                mode={win.mode}
                snap={win.snap}
                rect={win.rect}
                stage={effectivePlayerStage}
                focused={focused}
                visualHidden={!visible}
                minWidth={520}
                minHeight={380}
                labels={wmLabels}
                autoHideHeaderOnMaximize={autoHideTopBarEnabled}
                onFocus={onFocus}
                onRectChange={onRectChange}
                onModeChange={onModeChange}
                onClose={onClose}
              >
                {winFolderPath && rootOf(winFolderPath, roots)?.readable
                  ? renderFolderContent()
                  : null}
              </DesktopWindow>
            )
          })}
        </div>
      )}
      <SettingsModalHost
        onStatusChange={handleAccountStatus}
        onFileSearchSettingsChange={() => setRerankSettingsTick((n) => n + 1)}
        openRequest={settingsRequest}
        closeRequest={settingsCloseSeq}
        onOpenChange={setSettingsModalOpen}
        onSectionChange={setSettingsSection}
      />
      {/* the primary launcher: a macOS-style fisheye dock pinned to the
          window's bottom center over whatever the content stage shows; its
          nav items carry the reveal contract (raiseHomeTab). The prefs
          (设置 ▸ 程序坞) drive its physics and shape; auto-hide slides it
          below the edge with the hot zone below as the summon */}
      <Dock
        groups={dockGroups}
        ariaLabel={t('dockLabel')}
        magnify={dockPrefs.magnify}
        baseSize={dockPrefs.baseSize}
        maxScale={dockPrefs.maxScale}
        order={dockPrefs.order}
        onReorder={(order) => commitDockPrefs({ order: [...order] })}
        bouncing={bounce.bouncing}
        hidden={terminalOpen || (dockPrefs.autoHide && !dockShown)}
        pillRef={dockPillRef}
        insertPreview={dockInsertPreview}
        onInsertPreview={handleInsertPreview}
        onInteractionChange={onDockInteraction}
        onPointerEnter={() => {
          dockHoveredRef.current = true
          showDock()
        }}
        onPointerLeave={() => {
          dockHoveredRef.current = false
          scheduleDockHide()
        }}
      />
      {dockNotice !== null && (
        <div className="dock-notice" role="status">
          {dockNotice}
        </div>
      )}
      {flyGhost.ghost && <DockFlyGhost ghost={flyGhost.ghost} />}
      {dockPrefs.autoHide && !terminalOpen && (
        <div
          className="dock-hot-zone"
          aria-hidden="true"
          onPointerEnter={showDock}
          onPointerLeave={scheduleDockHide}
          onClick={showDock}
        />
      )}
      <div className="home-body">
        {topBarAutoHide && !docTabActive && (
          <div
            className="work-tabs-hotedge"
            data-testid="topbar-hotedge"
            aria-hidden="true"
            onPointerEnter={() => window.aiOffice.topBarHotEdge?.({ enter: true })}
          />
        )}
        <HomeTabs
          lang={lang}
          tabs={workTabs}
          desktopActive={!docTabActive}
          onShowDesktop={showDesktopTab}
          onActivate={activateWorkTab}
          onClose={closeWorkTab}
          split={splitState}
          onSplitToggle={handleSplitToggle}
          onSplitSwap={handleSplitSwap}
          onSplitSyncToggle={handleSplitSyncToggle}
          onOpenCompare={handleOpenCompare}
          terminalOpen={terminalOpen}
          onToggleTerminal={toggleTerminalDrawer}
          onPointerEnter={
            topBarAutoHide ? () => window.aiOffice.topBarHotEdge?.({ enter: true }) : undefined
          }
          onPointerLeave={
            topBarAutoHide ? () => window.aiOffice.topBarHotEdge?.({ leave: true }) : undefined
          }
        />
        {/* the content stage: the desktop or a list view while nothing else
         *  owns it, and the exact rect the main process bounds the active
         *  document's WebContentsView to (reported through homeContentRect)
         *  when a document tab is up — the strip keeps its margin above
         *  whatever lands here, and the AI drawer overlays it rather than
         *  carving anything off */}
        {activeLiveLinkHost && activeLiveLinkDocKey && (
          <ActiveTabLiveLinkSlot
            documentKey={activeLiveLinkDocKey}
            hostKind={activeLiveLinkHost}
            lang={lang}
          />
        )}
        <div className="home-stage" ref={stageRef}>
          {docTabActive && splitState && !splitState.suspended && (
            <SplitViewHandle
              ratio={splitState.ratio}
              activePane={splitState.activePane}
              containerRef={stageRef}
              splitActive={true}
              lang={lang}
              onRatioChange={handleSplitRatioChange}
              onFocusPane={handleSplitFocusPane}
              onSwap={handleSplitSwap}
              onClose={handleSplitToggle}
            />
          )}
          {desktopMode ? (
            <DesktopView
              lang={lang}
              roots={roots}
              onOpenAsk={openAskDock}
              onOpenKb={showKbCenter}
              onOpenSessions={showSessionsCenter}
              onOpenButler={showButlerDesk}
              onAskAboutPaths={askAboutPaths}
              onOpenTemplates={openTemplates}
              onOpenSettings={openSettings}
              onOpenTerminal={openTerminalDrawer}
              onOpenTerminalAtPath={openTerminalAtPath}
              onOpenComputer={showComputer}
              onAddedFolderRoot={loadRoot}
              onOpenFolder={openFolderView}
              onAddFolderRoot={addFolderRoot}
              onRemoveFolderRoot={removeFolderRoot}
              onNewFolder={newFolderOnDesktop}
              dockPillRef={dockPillRef}
              canDockDrop={canDockDrop}
              onDockDrop={handleDockDrop}
              onDockHover={handleDockHover}
              backdropHost={backdropHost}
              windowFocused={hasFocusedVisibleWindow(wmState)}
              onSurfaceFocus={() => dispatchWm({ type: 'blur-all' })}
            />
          ) : selectedFolder && rootOf(selectedFolder, roots)?.readable ? (
            renderFolderContent()
          ) : cloudMode ? (
            <Suspense fallback={null}>
              <CloudProjectsView />
            </Suspense>
          ) : surface === 'kb' ? (
            <Suspense fallback={null}>
              <KbCenterView
                lang={lang}
                onOpenScopeSettings={() => openSettings({ section: 'general' })}
              />
            </Suspense>
          ) : surface === 'sessions' ? (
            <Suspense fallback={null}>
              <SessionsCenterView onOpenSession={openSessionFromCenter} />
            </Suspense>
          ) : surface === 'computer' ? (
            <Suspense fallback={null}>
              <ComputerView
                initialPath={viewState.computerPath}
                onBackToDesktop={showDesktop}
                onOpenTerminalAtPath={openTerminalAtPath}
                onAddedFolderRoot={loadRoot}
                onPreviewFile={openPreviewWindow}
                onOpenMediaInPlayer={openMediaInDesktopPlayer}
                onNewWindow={openNewComputerWindow}
              />
            </Suspense>
          ) : (
            renderGlobalContent()
          )}
        </div>
        {terminalOpen && (
          <Suspense fallback={null}>
            <TerminalDrawer
              open={terminalOpen}
              height={terminalHeight}
              activeSessionId={terminalSessionId}
              onHeightChange={handleTerminalHeightChange}
              onActiveSessionChange={setTerminalSessionId}
              onClose={() => setTerminalOpen(false)}
              onPopOutTab={(sessionId) => {
                setTerminalOpen(false)
                void (window.aiOffice as Partial<HomeApi> | undefined)?.terminalOpenTab?.({
                  sessionId,
                })
              }}
            />
          </Suspense>
        )}
      </div>
      {/* the AI drawer: the panel overlay plus the floating pet, both fixed —
       *  no layout column. `docActive` is the document-mode seam: the native
       *  view covers this renderer, so this copy stays hidden while the
       *  native overlay view (main/ai-drawer-view.ts) hosts the drawer's
       *  visual above the document; the panel underneath stays mounted. */}
      <AiDock
        collapsed={dock.collapsed}
        width={dock.width}
        petPos={effectivePetPos}
        docActive={docTabActive}
        petRunState={petRunState}
        petPrefs={petPrefs}
        onCollapse={() => applyDockPrefs({ collapsed: true })}
        onExpand={() => applyDockPrefs({ collapsed: false })}
        onWidthCommit={(width) => applyDockPrefs({ width })}
        onPetPosCommit={(petPos) => applyDockPrefs({ petPos })}
        onPetPosReset={() => applyDockPrefs({ petPos: null })}
        onPetInteract={() => commitPetPrefs({ incrementInteraction: petPrefsRef.current.petId })}
        onNextPet={cycleNextPet}
        onOpenPetSettings={() => setSettingsRequest({ section: 'aiPet' })}
      >
        <Suspense fallback={null}>
          <KbAskPanel
            petId={petPrefs.petId}
            onOpenPath={(path, text, page) =>
              void window.aiOffice.openPath(
                path,
                text || page !== undefined
                  ? { ...(text ? { text } : {}), ...(page !== undefined ? { page } : {}) }
                  : undefined,
              )
            }
            onGoToRecents={() => changeView('recent')}
            onOpenModelSettings={() => setSettingsRequest({ section: 'aiModel' })}
            onOpenScopeSettings={() => setSettingsRequest({ section: 'general' })}
            pendingQuery={pendingAskQuery}
            onPendingQueryConsumed={() => setPendingAskQuery(null)}
            focusSignal={focusComposerSeq}
            onCollapse={() => applyDockPrefs({ collapsed: true })}
            onOpenKbCenter={showKbCenter}
            onOpenSessionsCenter={showSessionsCenter}
            requestedSession={requestedSession}
            onRequestedSessionConsumed={() => setRequestedSession(null)}
            onPetActivityChange={setPetRunState}
          />
        </Suspense>
      </AiDock>
      {confirmDialog}
      {confirmDelete && (
        <ConfirmDialog
          title={t('deleteModalTitle')}
          body={
            <>
              <p>
                {confirmDelete.length === 1
                  ? t('deleteConfirmOne', { name: fileName(confirmDelete[0]) })
                  : t('deleteConfirmMany', { n: confirmDelete.length })}
              </p>
              {confirmDelete.length > 1 && (
                <ul className="modal-file-list">
                  {confirmDelete.slice(0, 6).map((p) => (
                    <li key={p}>{fileName(p)}</li>
                  ))}
                  {confirmDelete.length > 6 && (
                    <li>{t('deleteMoreCount', { n: confirmDelete.length })}</li>
                  )}
                </ul>
              )}
            </>
          }
          confirmLabel={t('delete')}
          cancelLabel={t('cancel')}
          danger
          onCancel={() => setConfirmDelete(null)}
          onConfirm={confirmDeleteNow}
        />
      )}

      {confirmDeleteFolder && (
        <ConfirmDialog
          title={t('deleteFolderTitle')}
          body={<p>{t('deleteFolderConfirm', { name: fileName(confirmDeleteFolder) })}</p>}
          confirmLabel={t('delete')}
          cancelLabel={t('cancel')}
          danger
          onCancel={() => setConfirmDeleteFolder(null)}
          onConfirm={() => void confirmDeleteFolderNow()}
        />
      )}

      {confirmMissing && (
        <ConfirmDialog
          title={t('missingFileTitle')}
          body={<p>{t('missingFileBody', { name: confirmMissing.name })}</p>}
          confirmLabel={t('removeFromList')}
          cancelLabel={t('cancel')}
          danger
          onCancel={() => setConfirmMissing(null)}
          onConfirm={() => {
            // main drops the star of an unavailable entry with the row
            removeRecent([confirmMissing.path])
            setConfirmMissing(null)
          }}
        />
      )}

      {movePicker && canMove && (
        <FolderPicker
          roots={roots}
          currentDirs={new Set(movePicker.map(dirOf))}
          movingDirs={movingDirs(movePicker)}
          count={movePicker.length}
          onCancel={() => setMovePicker(null)}
          onPick={(dir) => void doMove(movePicker, dir, 'ask')}
        />
      )}

      {groupPicker && (
        <GroupPicker
          groups={starredGroups}
          count={groupPicker.length}
          onCancel={() => setGroupPicker(null)}
          onPick={(group) => assignGroup(groupPicker, group)}
          onCreate={(name) => assignGroup(groupPicker, name)}
          onRemove={() => assignGroup(groupPicker, null)}
        />
      )}

      {conflict && (
        <ConflictPrompt
          names={conflict.paths.map(fileName)}
          onChoose={(policy) => {
            if (policy === 'skip') setConflict(null)
            else void doMove(conflict.paths, conflict.targetDir, policy)
          }}
        />
      )}

      <DropToOpenOverlay />
      {templatesOpen && (
        <Suspense fallback={null}>
          <TemplateGallery
            lang={lang}
            onClose={() => setTemplatesOpen(false)}
            // the launch bounce's ready signal: the gallery's list round trip
            // settled (loaded or failed — either way the tile stops bouncing)
            onLoaded={() => bounce.settle('dock:templates')}
          />
        </Suspense>
      )}
      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            lang={lang}
            onClose={() => setPaletteOpen(false)}
            onAskAi={submitAskQuery}
            onOpenSettings={openSettings}
            onOpenTerminal={toggleTerminalDrawer}
            scope={paletteScope}
          />
        </Suspense>
      )}
    </div>
  )
}
