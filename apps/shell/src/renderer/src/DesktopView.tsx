import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  CSSProperties,
  DragEvent as ReactDragEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  ReactNode,
  WheelEvent as ReactWheelEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { htmlDir, type Lang } from '@genoffice/i18n'
import { useDismissablePopover } from '@genoffice/ui'
import type {
  DesktopBoxColor,
  DesktopGroupBox as DesktopGroupBoxModel,
  DesktopPinInfo,
  DesktopPrefs,
  DesktopRecentsMode,
  FolderRoot,
  HomeApi,
  RecentEntry,
  SystemDrivesSnapshot,
} from '../../shared/home-api'
import type { DockCustomAddStatus, DockCustomCandidate } from '../../shared/dock-prefs'
import type { DockGhostFrom } from './dock-ghost'
import { DesktopGroupBox } from './DesktopGroupBox'
import {
  assignItemsToBox,
  bringBoxToFront,
  clampBoxRect,
  createGroupBox,
  DESKTOP_BOX_COLORS,
  dissolveBox,
  findBoxAtPoint,
  MAX_DESKTOP_BOXES,
  partitionDesktopItems,
  removeItemsFromBoxes,
} from './desktop-boxes'
import type { DesktopPropsTarget } from './DesktopProperties'
const DesktopPropsDialog = lazy(() =>
  import('./DesktopProperties').then((m) => ({ default: m.DesktopPropsDialog })),
)
const IconPropsDialog = lazy(() =>
  import('./DesktopProperties').then((m) => ({ default: m.IconPropsDialog })),
)
import { ANIMATED_WALLPAPERS, STATIC_WALLPAPERS } from './desktop-wallpapers'
const DesktopWallpaperCenter = lazy(() =>
  import('./DesktopWallpaperCenter').then((m) => ({ default: m.DesktopWallpaperCenter })),
)
import { FileBadge } from './file-badge'
import { placeFolderMenu, submenuFlipsOutOfView } from './folder-menu-position'
import { computeSubmenuTopOffset, isMovingTowardSubmenu, type Point2D } from './menu-hover-intent'
import { handleMenuKeyDown } from './menu-keyboard'
import type { SettingsTarget } from './SettingsModal'
import {
  BrowserGlyph,
  ButlerGlyph,
  ComputerGlyph,
  DocsGlyph,
  DriveGlyph,
  FolderGlyph,
  GearGlyph,
  HtmlGlyph,
  KbGlyph,
  MarkdownGlyph,
  OsDesktopGlyph,
  PdfGlyph,
  PlayerGlyph,
  PlugGlyph,
  SessionsGlyph,
  SheetsGlyph,
  SlidesGlyph,
  SparkGlyph,
  TemplatesGlyph,
  TerminalGlyph,
  WhiteboardGlyph,
} from './app-glyphs'
import {
  defaultDesktopProviders,
  droppedFilePaths,
  mergeDesktopItems,
  widgetReservedCellKeys,
  type DesktopItem,
} from './desktop-items'
import {
  EMPTY_SELECTION,
  askPathsOf,
  geometryOrderOf,
  marqueeHits,
  marqueeRect,
  mergeMarqueeSelection,
  moveGridFocus,
  rangeSelection,
  toggleSelectionMember,
  type FocusDirection,
  type GridCell,
  type MarqueeMergeMode,
  type SelectionRect,
  type SelectionTarget,
} from './desktop-selection'
import { desktopStrings } from './desktop-strings'
import type { DesktopStrings } from './desktop-strings'
import { applyDesktopStacks, effectiveRecentsMode } from './desktop-stacks'
import { MAX_SCOPE_PATHS } from './ask-intent'
import { DesktopWidgetsHub } from './widgets/DesktopWidgetsHub'
import './desktop.css'

// ── grid geometry ───────────────────────────────────────
// One icon's footprint: a 64px glyph tile plus a two-line label underneath.
// Every position the layout file stores is the top-left pixel of such a cell,
// which is what makes saved positions, grid snap and free-cell flow all agree.

/** horizontal cell pitch of the icon grid at the medium icon size */
export const DESKTOP_CELL_W = 96
/** vertical cell pitch of the icon grid at the medium icon size */
export const DESKTOP_CELL_H = 104
/** inset of the first cell from the surface's top-left */
export const DESKTOP_PAD_X = 12
export const DESKTOP_PAD_Y = 12
/** the app tile's visual footprint at the medium icon size — desktop.css's
 * .desktop-tile — the size a dock fly-in ghost starts from */
export const DESKTOP_TILE_BASE = 64
/** write-through window: a burst of rearrangements costs one save */
const SAVE_DEBOUNCE_MS = 300
/** recents shown individually as icons, newest first */
const RECENT_LIMIT = 8
/** recents pulled when collapsed into the Recents stack card */
const STACK_RECENT_LIMIT = 24
/** how long a transient surface notice (a refused drop or open) stays up */
const NOTICE_MS = 4000
/**
 * How many aliases the desktop may hold — the store's own cap
 * (desktop-ipc.ts's MAX_ALIASES, mirrored here the way MAX_DROP_ALIASES in
 * desktop-items.ts mirrors the drop bridge's cap): the add channel refuses
 * beyond it, and the view says so instead of letting the drop vanish.
 */
const MAX_ALIASES = 100
/** pointer travel before a press becomes a drag */
const DRAG_THRESHOLD = 4
/** pointer travel before a blank-surface press becomes a rubber band */
const MARQUEE_THRESHOLD = 4
/** rows assumed before the surface is measured (one paint, then the real count) */
const UNMEASURED_ROWS = 5
/** pointer id a synthetic (test) mouse event carries */
const MOUSE_POINTER_ID = 1
/** a double-click this soon after a drop is a stray, not an open */
const DROP_DBLCLICK_GUARD_MS = 400

/** the icon-size multipliers: the cell pitch and the CSS --desktop-icon-scale
 * (desktop.css's icons-sm/md/lg) read the same numbers, so a cell always fits
 * its contents and saved positions re-quantize onto the same rows and columns */
const ICON_SCALES: Record<DesktopPrefs['iconSize'], number> = { sm: 0.75, md: 1, lg: 1.25 }

/** the New submenu: the six document types and their new* bridge calls */
const NEW_DOCUMENT_ACTIONS = [
  { action: 'newDoc', labelKey: 'appDocs' },
  { action: 'newSheet', labelKey: 'appSheets' },
  { action: 'newSlide', labelKey: 'appSlides' },
  { action: 'newPdf', labelKey: 'appPdf' },
  { action: 'newMarkdown', labelKey: 'appMarkdown' },
  { action: 'newHtml', labelKey: 'appHtml' },
] as const satisfies ReadonlyArray<{
  action: 'newDoc' | 'newSheet' | 'newSlide' | 'newPdf' | 'newMarkdown' | 'newHtml'
  labelKey: keyof DesktopStrings
}>

/** the Sort-by submenu: the read-only flows plus the free-drag default */
const SORT_MODE_ITEMS = [
  { mode: 'custom', labelKey: 'sortCustom' },
  { mode: 'name', labelKey: 'sortName' },
  { mode: 'kind', labelKey: 'sortKind' },
  { mode: 'mtime', labelKey: 'sortMtime' },
] as const satisfies ReadonlyArray<{
  mode: DesktopPrefs['sortMode']
  labelKey: keyof DesktopStrings
}>

/** the View ▸ Icon size submenu */
const ICON_SIZE_ITEMS = [
  { size: 'sm', labelKey: 'sizeSm' },
  { size: 'md', labelKey: 'sizeMd' },
  { size: 'lg', labelKey: 'sizeLg' },
] as const satisfies ReadonlyArray<{
  size: DesktopPrefs['iconSize']
  labelKey: keyof DesktopStrings
}>

/** the View ▸ Recent files presentation modes */
const RECENTS_MODE_ITEMS = [
  { mode: 'stack', labelKey: 'recentsStack' },
  { mode: 'spread', labelKey: 'recentsSpread' },
  { mode: 'off', labelKey: 'recentsOff' },
] as const satisfies ReadonlyArray<{
  mode: DesktopRecentsMode
  labelKey: keyof DesktopStrings
}>

/** one fit's background-* mapping, applied inline to every wallpaper layer so
 * the crossfading pair (and the whole mode) always agrees */
const WALLPAPER_FIT_STYLE: Record<DesktopPrefs['wallpaperFit'], CSSProperties> = {
  cover: { backgroundSize: 'cover', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' },
  contain: {
    backgroundSize: 'contain',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  },
  stretch: {
    backgroundSize: '100% 100%',
    backgroundPosition: 'center',
    backgroundRepeat: 'no-repeat',
  },
  tile: { backgroundSize: 'auto', backgroundPosition: 'left top', backgroundRepeat: 'repeat' },
  center: { backgroundSize: 'auto', backgroundPosition: 'center', backgroundRepeat: 'no-repeat' },
}

const WHEEL_ZOOM_THROTTLE_MS = 160
const SUBMENU_HOVER_DELAY_MS = 140
const ICON_SIZE_ORDER: readonly DesktopPrefs['iconSize'][] = ['sm', 'md', 'lg']

/** what a fresh profile (or a preload that predates the prefs) gets */
const DEFAULT_PREFS: DesktopPrefs = {
  wallpaper: 'default',
  carouselMinutes: 0,
  iconSize: 'md',
  sortMode: 'custom',
  wallpaperFit: 'cover',
  labelColor: '',
}

interface IconPos {
  x: number
  y: number
}

/** the view ▸ submenu rows key off these directions */
const ARROW_DIRECTIONS: Record<string, FocusDirection> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
}

export interface DesktopViewProps {
  /** the UI language, from the locale context the parent holds */
  readonly lang: Lang
  /** the Home folder roots, already loaded by the parent */
  readonly roots: readonly FolderRoot[]
  /** expand the docked AI panel and focus its composer (the ask tile) */
  readonly onOpenAsk: () => void
  /** open the knowledge base center (the Knowledge Base tile) */
  readonly onOpenKb: () => void
  /** open the global AI Sessions center */
  readonly onOpenSessions?: () => void
  /** open the Chief Butler command desk window */
  readonly onOpenButler?: () => void
  /** hand the selected desktop paths to the docked AI panel as its corpus (the Ask AI action) */
  readonly onAskAboutPaths: (paths: readonly string[]) => void
  /** open the template gallery overlay */
  readonly onOpenTemplates: () => void
  /** open Home's settings modal on a section */
  readonly onOpenSettings: (target: SettingsTarget) => void
  /** open the bottom terminal drawer */
  readonly onOpenTerminal?: () => void
  /** open the bottom terminal drawer at a target file/folder path */
  readonly onOpenTerminalAtPath?: (targetPath?: string) => void
  /** open the "This PC" local drives & quick places explorer */
  readonly onOpenComputer?: (initialPath?: string) => void
  /** refresh Home folder roots after pinning a local folder to the workspace */
  readonly onAddedFolderRoot?: () => void
  /** open one folder root's list view */
  readonly onOpenFolder: (root: FolderRoot) => void
  /**
   * The surface menu's add-folder verb: Home's addFolderRoot (the picker
   * flow, then the roots reload) — the retired sidebar tree's + button,
   * moved to the surface the folder icons already live on
   */
  readonly onAddFolderRoot: () => void
  /**
   * A folder root icon's remove-from-desktop verb: Home's removeFolderRoot
   * (the root leaves the list; the disk is never touched) — the retired
   * tree's ⋯ entry, moved onto the root's own icon
   */
  readonly onRemoveFolderRoot: (path: string) => void
  /**
   * The New submenu's folder verb: Home opens the default save root's own
   * view and starts the inline new-folder input there (the retired tree
   * header's + control — the folder view is where a created folder shows)
   */
  readonly onNewFolder: () => void
  /**
   * The Home dock's pill element, for the drag-onto-dock gesture: a release
   * whose pointer sits inside this rect is a dock drop, not a grid snap.
   * Absent (a standalone host, a test) and the drag stays grid-only.
   */
  readonly dockPillRef?: { current: HTMLElement | null }
  /**
   * Optional eligibility check run during drag-over so invalid/duplicate/full
   * items do not open a false gap on the dock before release.
   */
  readonly canDockDrop?: (candidate: DockCustomCandidate) => boolean
  /**
   * A dragged icon was released over the dock's pill: hand Home the
   * candidate (the desktop item's kind and target) with the release point
   * and the icon's visual footprint (the fly-in ghost's start), and read
   * back what the dock did with it — 'full' shows the surface notice, every
   * accepted answer springs the icon back to its cell (the desktop keeps
   * its icon; the dock gains a launcher).
   */
  readonly onDockDrop?: (
    candidate: DockCustomCandidate,
    at: DockGhostFrom,
  ) => DockCustomAddStatus | void
  /**
   * The drag-over insert preview's channel: while the drag is over the
   * dock's pill, each move reports the pointer's x in viewport px (the
   * pill's own hit rect decides "over"); null when the pointer leaves the
   * pill and on every drag end, whatever the outcome. The host feeds the x
   * to the dock, which opens the gap the drop would land in.
   */
  readonly onDockHover?: (x: number | null) => void
  /** the Home-root node the wallpaper backdrop portals into, so it paints
   * behind every surface; undefined (standalone) renders it in place */
  readonly backdropHost?: HTMLDivElement | null
  /** true when an OS-style desktop floating window currently holds focus */
  readonly windowFocused?: boolean
  /** notifies host that user interacted with desktop icons or surface */
  readonly onSurfaceFocus?: () => void
}

const pointerIdOf = (event: PointerEvent | ReactPointerEvent): number =>
  typeof event.pointerId === 'number' ? event.pointerId : MOUSE_POINTER_ID

const clampInt = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max))

const DOCK_DROP_TOP_PAD_PX = 18
const DOCK_DROP_BOTTOM_PAD_PX = 12
const DOCK_HIDDEN_OFFSET_PX = 12

const PLAYABLE_MEDIA_EXTS = new Set([
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'flac',
  'opus',
  'mp4',
  'webm',
  'mov',
  'm4v',
  'mkv',
])

const isClientDriveRoot = (dirPath: string): boolean => {
  const trimmed = dirPath.trim()
  return /^[a-zA-Z]:[\\/]?$/.test(trimmed) || trimmed === '/' || /^\/Volumes\/[^/]+$/.test(trimmed)
}

const isPlayableMediaItem = (icon: DesktopItem | undefined): boolean => {
  if (!icon) return false
  if (icon.id === 'app:player') return true
  if (icon.kind !== 'file') return false
  const ext = icon.ext.replace(/^\./, '').toLowerCase()
  return PLAYABLE_MEDIA_EXTS.has(ext)
}

const candidateForIcon = (icon: DesktopItem | undefined): DockCustomCandidate | null => {
  if (
    !icon ||
    icon.kind === 'widget' ||
    icon.kind === 'stack' ||
    (icon.kind !== 'app' && !icon.path)
  ) {
    return null
  }
  return { kind: icon.kind, target: icon.kind === 'app' ? icon.id : icon.path! }
}

/**
 * Hit-test the dock pill for drag-over preview and drop release so both paths
 * share identical geometry, with a forgiving vertical capture band and wakeup
 * reach when `.dock-hidden` has slid the pill off-screen under auto-hide.
 */
function isPointOverDockPill(
  pill: HTMLElement | null | undefined,
  clientX: number,
  clientY: number,
): boolean {
  if (!pill) return false
  const rect = pill.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  const hidden = pill.classList?.contains('dock-hidden') === true
  const top = rect.top - (hidden ? rect.height + DOCK_HIDDEN_OFFSET_PX : 0) - DOCK_DROP_TOP_PAD_PX
  const bottom = rect.bottom + DOCK_DROP_BOTTOM_PAD_PX
  return clientX >= rect.left && clientX <= rect.right && clientY >= top && clientY <= bottom
}

/** the file/folder name of a path, for the removal confirm dialog's list */
const baseNameOf = (path: string): string => path.split(/[\\/]/).pop() ?? path

/** case-insensitive codepoint order: deterministic across machines and ICU builds */
const compareText = (a: string, b: string): number => {
  const left = a.toLowerCase()
  const right = b.toLowerCase()
  return left < right ? -1 : left > right ? 1 : 0
}

/** app icons first (system furniture, never "modified"), then folders, stacks, then files */
const kindRank = (icon: DesktopItem): number =>
  icon.kind === 'app' ? 0 : icon.kind === 'folder' ? 1 : icon.kind === 'stack' ? 2 : 3

/**
 * The read-only sort flows (name / kind / modified-time): one stable ordering of the
 * icon set, laid out by the same free-cell flow as the default view. 'custom'
 * is the free-drag layout and returns the icon set untouched. Ties always fall
 * back to the icon id, so two sorts of one set are one order.
 */
function sortDesktopIcons(
  icons: readonly DesktopItem[],
  mode: DesktopPrefs['sortMode'],
): DesktopItem[] {
  if (mode === 'custom') return [...icons]
  const ranked = [...icons]
  if (mode === 'name') {
    ranked.sort((a, b) => compareText(a.title, b.title) || compareText(a.id, b.id))
  } else if (mode === 'kind') {
    ranked.sort(
      (a, b) =>
        kindRank(a) - kindRank(b) ||
        compareText(a.ext, b.ext) ||
        compareText(a.title, b.title) ||
        compareText(a.id, b.id),
    )
  } else {
    // modified-time: system icons have no mtime and rank as never-modified (first,
    // in their built order), files newest first
    const mtimeOf = (icon: DesktopItem): number => icon.mtimeMs ?? Number.POSITIVE_INFINITY
    ranked.sort((a, b) => mtimeOf(b) - mtimeOf(a) || compareText(a.id, b.id))
  }
  return ranked
}

/** prefers-reduced-motion, guarded for test DOMs that lack matchMedia */
function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * Relative luminance (WCAG) of a #rgb / #rrggbb hex, 0 (black) to 1 (white).
 * A custom label color above the threshold reads as light ink, so its scrim
 * darkens (a shadow); below it the scrim lightens (a white glow).
 */
function hexLuminance(hex: string): number {
  const digits =
    hex.length === 4
      ? [hex[1]! + hex[1]!, hex[2]! + hex[2]!, hex[3]! + hex[3]!]
      : [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)]
  const channel = (value: string): number => {
    const raw = Number.parseInt(value, 16) / 255
    return raw <= 0.03928 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(digits[0]!) + 0.7152 * channel(digits[1]!) + 0.0722 * channel(digits[2]!)
}

/** the label-color scrim that keeps a custom ink readable: light ink shades
 * into the dark scrim, dark ink into the light one (desktop.css defines both) */
const labelScrimOf = (labelColor: string): string =>
  hexLuminance(labelColor) > 0.5
    ? 'var(--desktop-label-scrim-light-ink)'
    : 'var(--desktop-label-scrim-dark-ink)'

/** builtins whose artwork is dark enough that automatic label ink goes light */
const DARK_WALLPAPERS: ReadonlySet<string> = new Set([
  'builtin:brand-aurora',
  'builtin:starfield-night',
  'builtin:warm-dusk',
  'builtin:dot-grid-dark',
  'builtin:teal-deep',
])

/**
 * Saved positions are cell origins — but a hand-edited or foreign file can
 * carry anything, so every position read back is quantized onto the grid
 * before it is used. That keeps the no-overlap invariant: an icon can only
 * ever sit at a cell origin, so two icons can only collide by claiming the
 * same cell, and the layout algorithm never lets that happen. The pitch is
 * the current icon size's, so positions survive a size switch by cell index.
 */
function quantizePosition(pos: { x: number; y: number }, cellW: number, cellH: number): IconPos {
  const col = Math.max(0, Math.round((pos.x - DESKTOP_PAD_X) / cellW))
  const row = Math.max(0, Math.round((pos.y - DESKTOP_PAD_Y) / cellH))
  return { x: DESKTOP_PAD_X + col * cellW, y: DESKTOP_PAD_Y + row * cellH }
}

function quantizePositions(
  raw: Record<string, { x: number; y: number }> | undefined,
  cellW: number,
  cellH: number,
): Record<string, IconPos> {
  const out: Record<string, IconPos> = {}
  if (!raw) return out
  for (const [id, pos] of Object.entries(raw)) {
    if (!id || !pos || typeof pos.x !== 'number' || typeof pos.y !== 'number') continue
    out[id] = quantizePosition(pos, cellW, cellH)
  }
  return out
}

/** stable serialized form of positions + optional group boxes, for change detection */
function serializeLayoutSnapshot(
  positions: Readonly<Record<string, IconPos>>,
  boxes: readonly DesktopGroupBoxModel[],
  includeBoxes: boolean,
): string {
  const posList = Object.keys(positions)
    .sort()
    .map((id) => [id, positions[id]!.x, positions[id]!.y])
  return JSON.stringify(includeBoxes ? { positions: posList, boxes } : { positions: posList })
}

/** the read-only sort flows pin nothing: every icon flows in sorted order */
const EMPTY_POSITIONS: Readonly<Record<string, IconPos>> = {}

/**
 * The Home desktop: an icon-desktop view that takes over the content area.
 * System app tiles, the folder roots and the newest recents lay out as a
 * column-major grid (top-left, down then right, like an OS desktop); positions
 * the person drags are saved to `<userData>/desktop-layout.json` (debounced,
 * through `desktopLayoutSave`) and restored on the next launch, while icons
 * without a saved spot flow into free cells without overlapping saved ones.
 *
 * The icon set comes from a provider registry (desktop-items.ts): apps,
 * folder roots, recents, the aliases dragged in from the OS and the pinned
 * document widgets each register as a source of one DesktopItem model. A file
 * or folder dragged from Finder becomes an alias — the path is stored in the
 * same layout file, nothing is copied — and opens in a tab when the suite
 * knows the type, else through the main process's whitelisted OS default.
 * Pinned widgets are live windows floating over the surface's bottom-right;
 * the grid reserves that band so no icon renders underneath.
 *
 * The desktop's look-and-feel — wallpaper (and how it fills the surface),
 * timed carousel, icon size, sort mode, the label color — lives in
 * `<userData>/desktop-prefs.json` through `desktopPrefsSave`, applied the
 * moment its menu item is chosen. The right-click menu on empty surface
 * follows the OS conventions (New / Sort by / View / Refresh / Change
 * wallpaper / Properties) with one level of flyout submenus; file and folder
 * icons get a properties dialog off their own menu, aliases additionally a reveal and a
 * remove (the file on disk is never touched). The wallpaper center and the
 * two properties dialogs render from their own files
 * (DesktopWallpaperCenter.tsx, DesktopProperties.tsx); this view owns the
 * state they share — the prefs, the wallpaper bytes, the open flags.
 *
 * The wallpaper backdrop itself renders one level up: Home hands the view the
 * `backdropHost` node it mounts at its root, and the backdrop portals there so
 * the whole Home window sits on it. The fit styles ride every crossfade layer
 * so a slideshow never disagrees with itself.
 *
 * Everything the icons do goes through `window.aiOffice` or one of the
 * parent's callbacks (the docked AI panel, template gallery, settings modal,
 * folder view) — the desktop owns only its own layout. The look lives in
 * desktop.css; the context menu reuses Home's `.folder-menu` conventions,
 * carries the menu-keyboard.ts arrow/Home/End model, and its flyout geometry
 * follows the reading direction (`htmlDir(lang)`) so the rtl locales get
 * mirrored menus, not clipped ones.
 *
 * On top of the layout sits the OS-grade selection layer (the pure rules
 * in desktop-selection.ts): a render-state set of icon ids with an anchor,
 * a left press on empty surface arming a rubber-band marquee whose hits
 * merge under the press's modifier (replace / Shift-union / Cmd-toggle,
 * Escape or a blur rolling back), icon clicks with the same modifier
 * semantics plus Shift's range over the grid's visible-geometry order
 * (rows first — saved positions, not the provider order), arrows walking
 * the grid geometry, Cmd/Ctrl+A toggling all — and, off a 2+ selection, a
 * batch context menu (open, star, reveal, remove aliases, the Ask AI
 * action). Nothing of it persists: switching views or unmounting drops the
 * selection whole.
 */
export function DesktopView({
  lang,
  roots,
  onOpenAsk,
  onOpenKb,
  onOpenSessions,
  onOpenButler,
  onAskAboutPaths,
  onOpenTemplates,
  onOpenSettings,
  onOpenTerminal,
  onOpenTerminalAtPath,
  onOpenComputer,
  onAddedFolderRoot,
  onOpenFolder,
  onAddFolderRoot,
  onRemoveFolderRoot,
  onNewFolder,
  dockPillRef,
  canDockDrop,
  onDockDrop,
  onDockHover,
  backdropHost,
  windowFocused = false,
  onSurfaceFocus,
}: DesktopViewProps): ReactElement {
  const s = desktopStrings(lang)

  // ── data ──
  const [recents, setRecents] = useState<readonly RecentEntry[]>([])
  /** the dragged-in aliases, stat-resolved (name / ext / folder flag / mtime) */
  const [aliases, setAliases] = useState<readonly RecentEntry[]>([])
  /** the alias paths as stored: the layout file's list, what a save writes */
  const [aliasList, setAliasList] = useState<readonly string[]>([])
  /** the document widgets pinned to the desktop (main-process windows) */
  const [pins, setPins] = useState<readonly DesktopPinInfo[]>([])
  /** mounted OS drives & desktop quick place, loaded lazily when desktop drive mirroring is enabled */
  const [systemDrives, setSystemDrives] = useState<SystemDrivesSnapshot | null>(null)

  // ── look-and-feel prefs (wallpaper, carousel, icon size, sort) ──
  const [prefs, setPrefs] = useState<DesktopPrefs>(DEFAULT_PREFS)

  // ── layout state ──
  /** saved positions only: what the file holds, what a drag or reset edits */
  const [positions, setPositions] = useState<Readonly<Record<string, IconPos>>>({})
  const [boxes, setBoxes] = useState<readonly DesktopGroupBoxModel[]>([])
  const boxesRef = useRef(boxes)
  boxesRef.current = boxes
  const boxesTouchedRef = useRef(false)
  const [hoverBoxId, setHoverBoxId] = useState<string | null>(null)
  const [editingBoxId, setEditingBoxId] = useState<string | null>(null)
  const [boxMenu, setBoxMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [iconBoxSubOpen, setIconBoxSubOpen] = useState(false)
  const boxMenuRef = useRef<HTMLDivElement | null>(null)
  const [loaded, setLoaded] = useState(false)

  // ── the selection layer (render state only — nothing persists) ──
  // The OS-grade model: a set of icon ids plus the anchor the range
  // modifiers measure from. A left press on empty surface additionally arms
  // the rubber-band marquee; the band itself and the whole selection live in
  // this layer and never reach the layout file.
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(EMPTY_SELECTION)
  const [anchorId, setAnchorId] = useState<string | null>(null)
  /** the armed rubber-band gesture (stable for its whole lifetime) */
  const [marquee, setMarquee] = useState<MarqueeGesture | null>(null)
  /** the band currently showing, surface-local; null until the threshold crossing */
  const [marqueeBand, setMarqueeBand] = useState<SelectionRect | null>(null)
  /** alias paths queued for removal, awaiting the confirm dialog */
  const [confirmRemove, setConfirmRemove] = useState<readonly string[] | null>(null)
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null)
  const [dragOverDock, setDragOverDock] = useState(false)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  /** an OS file drag is over the surface: the drop-zone affordance shows */
  const [dragOver, setDragOver] = useState(false)

  // ── the empty-surface context menu and its one open submenu ──
  const [surfaceMenu, setSurfaceMenu] = useState<{ x: number; y: number } | null>(null)
  const [surfaceSub, setSurfaceSub] = useState<'new' | 'sort' | 'view' | null>(null)
  const surfaceSubRef = useRef<'new' | 'sort' | 'view' | null>(surfaceSub)
  surfaceSubRef.current = surfaceSub
  const subHoverTimerRef = useRef(0)
  const lastMenuPointerRef = useRef<Point2D>({ x: 0, y: 0 })
  const subTriggerPointRef = useRef<Point2D>({ x: 0, y: 0 })
  const submenuElRef = useRef<HTMLDivElement | null>(null)
  const surfaceFlippedRef = useRef(false)
  const wheelZoomAtRef = useRef(0)

  const clearSubHoverTimer = useCallback(() => {
    window.clearTimeout(subHoverTimerRef.current)
    subHoverTimerRef.current = 0
  }, [])
  useEffect(() => () => window.clearTimeout(subHoverTimerRef.current), [])

  const scheduleSubmenu = useCallback(
    (nextSub: 'new' | 'sort' | 'view' | null, pointer?: Point2D) => {
      clearSubHoverTimer()
      const currentSub = surfaceSubRef.current
      if (currentSub === nextSub) {
        if (pointer && nextSub !== null) subTriggerPointRef.current = pointer
        return
      }
      const submenuRect = submenuElRef.current?.getBoundingClientRect()
      const hasVisibleSub =
        currentSub !== null &&
        submenuRect !== undefined &&
        submenuRect.width > 0 &&
        submenuRect.height > 0
      const pt = pointer ?? lastMenuPointerRef.current
      if (
        hasVisibleSub &&
        isMovingTowardSubmenu(
          pt,
          subTriggerPointRef.current,
          {
            left: submenuRect.left,
            top: submenuRect.top,
            right: submenuRect.right,
            bottom: submenuRect.bottom,
          },
          surfaceFlippedRef.current,
        )
      ) {
        subHoverTimerRef.current = window.setTimeout(() => {
          subHoverTimerRef.current = 0
          if (nextSub !== null && pointer) subTriggerPointRef.current = pointer
          setSurfaceSub(nextSub)
        }, SUBMENU_HOVER_DELAY_MS)
        return
      }
      if (nextSub !== null && pointer) subTriggerPointRef.current = pointer
      setSurfaceSub(nextSub)
    },
    [clearSubHoverTimer],
  )

  // ── the transient surface notice: a refused drop or open, said out loud ──
  /** the notice text now showing, null while none is */
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimerRef = useRef(0)
  /** show a notice for a few seconds; a newer notice replaces an older one */
  const showNotice = useCallback((text: string) => {
    setNotice(text)
    window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), NOTICE_MS)
  }, [])
  useEffect(() => () => window.clearTimeout(noticeTimerRef.current), [])

  // ── the properties dialogs ──
  /** the icon whose properties dialog is open (file or folder icons only) */
  const [propsTarget, setPropsTarget] = useState<DesktopPropsTarget | null>(null)
  const [desktopPropsOpen, setDesktopPropsOpen] = useState(false)

  // ── the interactive stack popover ──
  const [openStackId, setOpenStackId] = useState<string | null>(null)
  const [stackFilter, setStackFilter] = useState('')
  const stackPopoverRef = useRef<HTMLDivElement | null>(null)
  const stackOwnerRef = useRef<HTMLElement | null>(null)
  const openStackPopover = useCallback((id: string) => {
    setMenu(null)
    setSurfaceMenu(null)
    setSurfaceSub(null)
    setStackFilter('')
    setOpenStackId(id)
  }, [])

  // ── the wallpaper center and the carousel ──
  const [wpCenterOpen, setWpCenterOpen] = useState(false)
  const [carouselIndex, setCarouselIndex] = useState(0)
  /** wallpaper data URLs by id, shared by the backdrop and the center's thumbnails */
  const [wallpaperImages, setWallpaperImages] = useState<Readonly<Record<string, string>>>({})
  /** the wallpaper ids currently mounted as crossfade layers (≤ 2, newest last) */
  const [wallpaperLayers, setWallpaperLayers] = useState<readonly string[]>([])
  const [reducedMotion] = useState(prefersReducedMotion)

  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const surfaceMenuRef = useRef<HTMLDivElement | null>(null)
  /** the element that had focus when a menu opened: what focus returns to
   *  when the menu closes, instead of stranding on <body> when the focused
   *  menu item unmounts */
  const menuInvokerRef = useRef<HTMLElement | null>(null)
  /** the menu was closed by Tab — focus is moving on by itself, so the
   *  restore must not fight it */
  const menuTabDismissRef = useRef(false)
  const starfieldRef = useRef<HTMLCanvasElement | null>(null)
  /** the backdrop layer's own root (portaled or in place): what the starfield
   * canvas sizes itself against — the whole Home window in desktop mode */
  const backdropRef = useRef<HTMLDivElement | null>(null)
  const [surfaceSize, setSurfaceSize] = useState({ w: 0, h: 0 })

  // ── the icon set ──
  // The registry of sources (apps / folder roots / recents / the dragged-in
  // aliases / the pinned widgets) produces one DesktopItem list; the widgets
  // are model entries but not grid icons — their live windows float over the
  // surface, and the grid reserves the cells underneath instead.

  const providers = useMemo(() => defaultDesktopProviders(), [])
  const aliasPaths = useMemo(() => new Set(aliasList), [aliasList])
  const recentsMode = effectiveRecentsMode(prefs)
  const useStacks = prefs.useStacks === true
  const hiddenRecentSet = useMemo(
    () => new Set(prefs.hiddenRecentPaths ?? []),
    [prefs.hiddenRecentPaths],
  )
  const recentsLimitRef = useRef(recentsMode === 'stack' ? STACK_RECENT_LIMIT : RECENT_LIMIT)
  recentsLimitRef.current = recentsMode === 'stack' ? STACK_RECENT_LIMIT : RECENT_LIMIT
  /** the OS gate refusing an alias open surfaces as the notice, not a silent no-op */
  const onOpenExternalFailed = useCallback(() => showNotice(s.noticeOpenFailed), [showNotice, s])
  const rawItems = useMemo<DesktopItem[]>(
    () =>
      mergeDesktopItems(providers, {
        strings: s,
        roots,
        recents,
        aliases,
        aliasPaths,
        pins,
        api: window.aiOffice as Partial<HomeApi>,
        onOpenAsk,
        onOpenKb,
        onOpenSessions,
        onOpenButler,
        onOpenTemplates,
        onOpenSettings,
        onOpenTerminal,
        onOpenComputer,
        onOpenFolder,
        showSystemDrivesOnDesktop: prefs.showSystemDrivesOnDesktop === true,
        systemDrives,
        onOpenExternalFailed,
      }),
    [
      providers,
      s,
      roots,
      recents,
      aliases,
      aliasPaths,
      pins,
      prefs.showSystemDrivesOnDesktop,
      systemDrives,
      onOpenAsk,
      onOpenKb,
      onOpenSessions,
      onOpenButler,
      onOpenTemplates,
      onOpenSettings,
      onOpenTerminal,
      onOpenComputer,
      onOpenFolder,
      onOpenExternalFailed,
    ],
  )
  const items = useMemo<DesktopItem[]>(
    () =>
      applyDesktopStacks(rawItems, {
        recentsMode,
        useStacks,
        hiddenRecentPaths: hiddenRecentSet,
        strings: s,
        onOpenStack: openStackPopover,
      }),
    [rawItems, recentsMode, useStacks, hiddenRecentSet, s, openStackPopover],
  )
  const icons = useMemo(() => items.filter((item) => item.kind !== 'widget'), [items])
  const { looseItems, boxItems, ownerByItemId } = useMemo(
    () => partitionDesktopItems(icons, boxes),
    [icons, boxes],
  )
  const ownerByItemIdRef = useRef(ownerByItemId)
  ownerByItemIdRef.current = ownerByItemId
  const widgetCount = items.length - icons.length
  const [extraWidgetCount, setExtraWidgetCount] = useState(0)
  const openStackItem = useMemo(
    () =>
      openStackId
        ? (icons.find((icon) => icon.id === openStackId && icon.kind === 'stack') ?? null)
        : null,
    [openStackId, icons],
  )
  useEffect(() => {
    if (openStackId === null) {
      stackOwnerRef.current = null
      return
    }
    if (openStackItem === null) {
      setOpenStackId(null)
    }
  }, [openStackId, openStackItem])

  // mirrors of render-time values, read by the window-level event handlers
  const iconsRef = useRef(icons)
  iconsRef.current = icons
  const effectiveRef = useRef(new Map<string, IconPos>())
  const rowsRef = useRef(UNMEASURED_ROWS)
  const colsRef = useRef(1)

  // ── load: the saved layout, the prefs and the recents ──

  /** re-pull the newest recents (launch, a recents-changed push, the Refresh item) */
  const reloadRecents = useCallback(() => {
    const request = (window.aiOffice as Partial<HomeApi>).recents?.({
      limit: recentsLimitRef.current,
    })
    if (!request) return
    request.then(
      (page) => setRecents(page.entries.filter((entry) => !entry.missing)),
      () => undefined,
    )
  }, [])

  const prevRecentsModeRef = useRef(recentsMode)
  useEffect(() => {
    if (prevRecentsModeRef.current === recentsMode) return
    prevRecentsModeRef.current = recentsMode
    reloadRecents()
  }, [recentsMode, reloadRecents])

  /**
   * Resolve the alias paths to names / extensions / folder flags through the
   * main process's stat. A bridge without statPaths (a preload that predates
   * the feature) falls back to path-derived names; missing files stay listed
   * like the recents list keeps them — an alias is the person's placement,
   * not something a transient stat failure may delete.
   */
  const statAliases = useCallback((paths: readonly string[]) => {
    if (paths.length === 0) {
      setAliases([])
      return
    }
    const api = window.aiOffice as Partial<HomeApi>
    const request = api.statPaths?.([...paths])
    if (!request) {
      setAliases(
        paths.map((path) => ({
          path,
          name: path.split(/[\\/]/).pop() ?? path,
          ext: (path.slice(path.lastIndexOf('.') + 1) || '').toLowerCase(),
          mtimeMs: 0,
          sizeBytes: 0,
          starred: false,
        })),
      )
      return
    }
    request.then(
      (entries) => setAliases(entries),
      () => undefined,
    )
  }, [])

  useEffect(() => {
    let alive = true
    const api = window.aiOffice as Partial<HomeApi>
    const layoutRequest = api.desktopLayout?.()
    if (!layoutRequest) {
      savedRef.current = serializeLayoutSnapshot({}, [], false)
      setLoaded(true)
    } else {
      layoutRequest.then(
        (layout) => {
          if (!alive) return
          const loaded = quantizePositions(layout?.positions, cellRef.current.w, cellRef.current.h)
          const aliases = layout?.aliases ?? []
          const loadedBoxes = layout?.boxes ?? []
          const hasBoxes = loadedBoxes.length > 0
          if (hasBoxes) boxesTouchedRef.current = true
          // the loaded map is what is on disk: reloading it must not rewrite it
          savedRef.current = serializeLayoutSnapshot(loaded, loadedBoxes, hasBoxes)
          setPositions(loaded)
          setBoxes(loadedBoxes)
          setAliasList(aliases)
          statAliases(aliases)
          setLoaded(true)
        },
        () => {
          if (alive) {
            savedRef.current = serializeLayoutSnapshot({}, [], false)
            setLoaded(true)
          }
        },
      )
    }
    const prefsRequest = api.desktopPrefs?.()
    if (prefsRequest) {
      prefsRequest.then(
        (loaded) => {
          if (alive) setPrefs(loaded)
        },
        () => undefined,
      )
    }
    // the CLI/MCP desktop domain broadcasts its writes: re-pull the prefs so a
    // mounted view swaps the wallpaper without waiting for its next mount
    const offPrefs = api.onDesktopPrefsChanged?.(() => {
      api.desktopPrefs?.().then(
        (loaded) => {
          if (alive) setPrefs(loaded)
        },
        () => undefined,
      )
    })
    reloadRecents()
    const off = api.onRecentsChanged?.(reloadRecents)
    return () => {
      alive = false
      off?.()
      offPrefs?.()
    }
  }, [reloadRecents, statAliases])

  // ── the pinned widgets: fetch the live list, follow it, show with the view ──

  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    // the widgets layer over this surface: they show while it is mounted and
    // hide when it leaves (another view, another tab)
    void api.setDesktopPinsVisible?.(true)
    const pull = () => {
      api.desktopPins?.().then(
        (pins) => setPins(pins),
        () => undefined,
      )
    }
    pull()
    const off = api.onDesktopPinsChanged?.(pull)
    return () => {
      off?.()
      void api.setDesktopPinsVisible?.(false)
    }
  }, [])

  // ── write-through: every layout change arms one save, 300ms out ──

  const positionsRef = useRef(positions)
  positionsRef.current = positions
  const aliasListRef = useRef(aliasList)
  aliasListRef.current = aliasList
  /** the serialized map that is on disk or in flight; a flush of it is a no-op */
  const savedRef = useRef<string | null>(null)
  const savingRef = useRef(false)
  const retryTimerRef = useRef(0)

  useEffect(() => {
    if (!loaded) return
    const timer = window.setTimeout(() => void flush(), SAVE_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)

    async function flush(): Promise<void> {
      if (savingRef.current) {
        retryTimerRef.current = window.setTimeout(() => void flush(), SAVE_DEBOUNCE_MS)
        return
      }
      const includeBoxes = boxesTouchedRef.current || boxesRef.current.length > 0
      const snapshot = serializeLayoutSnapshot(positionsRef.current, boxesRef.current, includeBoxes)
      if (snapshot === savedRef.current) return
      savingRef.current = true
      try {
        await (window.aiOffice as Partial<HomeApi>).desktopLayoutSave?.({
          positions: positionsRef.current,
          ...(includeBoxes ? { boxes: boxesRef.current } : {}),
        })
        savedRef.current = snapshot
        if (
          serializeLayoutSnapshot(
            positionsRef.current,
            boxesRef.current,
            boxesTouchedRef.current || boxesRef.current.length > 0,
          ) !== savedRef.current
        ) {
          retryTimerRef.current = window.setTimeout(() => void flush(), 0)
        }
      } catch {
        // a refused save is retried by the next change's debounce
      } finally {
        savingRef.current = false
      }
    }
  }, [positions, boxes, loaded])

  useEffect(() => () => window.clearTimeout(retryTimerRef.current), [])

  // ── prefs write-through: one whole-object save per choice ──

  const prefsRef = useRef(prefs)
  prefsRef.current = prefs

  const loadSystemDrives = useCallback((forceRefresh = false) => {
    const fetchDrives = (window.aiOffice as Partial<HomeApi>).systemDrives
    if (!fetchDrives) return
    void fetchDrives(forceRefresh).then(
      (snap) => setSystemDrives(snap),
      () => undefined,
    )
  }, [])

  useEffect(() => {
    if (prefs.showSystemDrivesOnDesktop === true) {
      loadSystemDrives(false)
    } else {
      setSystemDrives(null)
    }
  }, [prefs.showSystemDrivesOnDesktop, loadSystemDrives])

  /** apply a prefs patch now and persist the whole object; a refused save is
   * retried by nothing (the next choice), the UI already shows the choice */
  const applyPrefs = useCallback((patch: Partial<DesktopPrefs>) => {
    const next = { ...prefsRef.current, ...patch }
    prefsRef.current = next
    setPrefs(next)
    const save = (window.aiOffice as Partial<HomeApi>).desktopPrefsSave
    if (save) void save(next).then(undefined, () => undefined)
  }, [])

  const hideRecentPath = useCallback(
    (path: string) => {
      setMenu(null)
      const current = prefsRef.current.hiddenRecentPaths ?? []
      if (current.includes(path)) return
      applyPrefs({ hiddenRecentPaths: [...current, path] })
    },
    [applyPrefs],
  )

  const restoreHiddenRecents = useCallback(() => {
    applyPrefs({ hiddenRecentPaths: [] })
  }, [applyPrefs])

  // ── the wallpaper: which id is showing, and its bytes ──

  /** the slideshow owns the backdrop while it is on, starting from the chosen
   * static when it is one; a motion-sensitive setup never rotates */
  const carouselActive = prefs.carouselMinutes > 0 && !reducedMotion
  const carouselCurrent = STATIC_WALLPAPERS[carouselIndex] ?? STATIC_WALLPAPERS[0]
  const effectiveWallpaper = carouselActive ? carouselCurrent : prefs.wallpaper
  /** '' when the effective wallpaper is the CSS aurora (no file behind it) */
  const wallpaperImageId = effectiveWallpaper === 'default' ? '' : effectiveWallpaper
  /** the fit row only exists while an image is actually showing: the live CSS
   * aurora has no image to fill, while the carousel always shows statics */
  const fitApplies = effectiveWallpaper !== 'default'

  /** a custom wallpaper's sampled darkness (average luminance < 128), one
   * canvas read per id — drives the automatic label ink over unknown art */
  const [customDark, setCustomDark] = useState<Record<string, boolean>>({})
  useEffect(() => {
    if (!effectiveWallpaper.startsWith('custom:')) return
    if (customDark[effectiveWallpaper] !== undefined) return
    const url = wallpaperImages[effectiveWallpaper]
    if (!url) return
    let alive = true
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = 32
      c.height = 32
      const cx = c.getContext('2d')
      if (!cx) return
      cx.drawImage(img, 0, 0, 32, 32)
      const d = cx.getImageData(0, 0, 32, 32).data
      let sum = 0
      for (let i = 0; i < d.length; i += 4) {
        sum += 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!
      }
      if (alive) setCustomDark((m) => ({ ...m, [effectiveWallpaper]: sum / (d.length / 4) < 128 }))
    }
    img.src = url
    return () => {
      alive = false
    }
  }, [effectiveWallpaper, wallpaperImages, customDark])

  /** the aurora is theme-adaptive; image wallpapers carry their own darkness */
  const darkChrome =
    typeof document !== 'undefined' &&
    (document.documentElement.dataset.theme === 'dark' ||
      ((!document.documentElement.dataset.theme ||
        document.documentElement.dataset.theme === 'system') &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches))
  const darkWallpaper =
    effectiveWallpaper === 'default'
      ? darkChrome
      : DARK_WALLPAPERS.has(effectiveWallpaper)
        ? true
        : effectiveWallpaper.startsWith('custom:')
          ? (customDark[effectiveWallpaper] ?? false)
          : false

  // the index follows the chosen static, so turning the slideshow on starts
  // it where the person already is
  useEffect(() => {
    const at = STATIC_WALLPAPERS.indexOf(prefs.wallpaper as (typeof STATIC_WALLPAPERS)[number])
    setCarouselIndex(at >= 0 ? at : 0)
  }, [prefs.wallpaper])

  useEffect(() => {
    if (!carouselActive) return
    const timer = window.setInterval(
      () => setCarouselIndex((i) => (i + 1) % STATIC_WALLPAPERS.length),
      prefs.carouselMinutes * 60_000,
    )
    return () => window.clearInterval(timer)
  }, [carouselActive, prefs.carouselMinutes])

  // the crossfade layer stack: a change keeps the previous image mounted and
  // fading out under the new one (opacity only, never a transform)
  useEffect(() => {
    setWallpaperLayers((prev) => {
      if (prev[prev.length - 1] === wallpaperImageId) return prev
      return [...prev, wallpaperImageId].slice(-2)
    })
  }, [wallpaperImageId])

  /** every id the view needs bytes for: the backdrop's, the fading-out one,
   * and the whole catalog while the wallpaper center is open */
  const neededWallpaperIds = useMemo(() => {
    const ids = new Set<string>()
    if (wallpaperImageId !== '') ids.add(wallpaperImageId)
    for (const id of wallpaperLayers) if (id !== '') ids.add(id)
    if (wpCenterOpen) {
      for (const id of ANIMATED_WALLPAPERS) if (id !== 'default') ids.add(id)
      for (const id of STATIC_WALLPAPERS) ids.add(id)
    }
    return [...ids]
  }, [wallpaperImageId, wallpaperLayers, wpCenterOpen])

  const wallpaperImagesRef = useRef(wallpaperImages)
  wallpaperImagesRef.current = wallpaperImages
  const wallpaperPendingRef = useRef(new Set<string>())

  // fetch each needed id once; failures are dropped so a retry can happen
  useEffect(() => {
    const api = window.aiOffice as Partial<HomeApi>
    if (!api.wallpaperImage) return
    for (const id of neededWallpaperIds) {
      if (wallpaperImagesRef.current[id] !== undefined) continue
      if (wallpaperPendingRef.current.has(id)) continue
      wallpaperPendingRef.current.add(id)
      void api.wallpaperImage(id).then(
        (url) => {
          wallpaperPendingRef.current.delete(id)
          if (url !== '') {
            setWallpaperImages((prev) => (id in prev ? prev : { ...prev, [id]: url }))
          }
        },
        () => {
          wallpaperPendingRef.current.delete(id)
        },
      )
    }
  }, [neededWallpaperIds])

  // the starfield animation layer: twinkling stars over the static PNG.
  // Nothing draws without a 2d context (test DOMs), and a motion-sensitive
  // setup never mounts it at all — the PNG's own stars stand still.
  const showStarfield = effectiveWallpaper === 'builtin:starfield-night' && !reducedMotion
  useEffect(() => {
    if (!showStarfield) return
    const canvas = starfieldRef.current
    const backdrop = backdropRef.current
    if (!canvas || !backdrop) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    interface DriftStar {
      x: number
      y: number
      r: number
      phase: number
      speed: number
    }
    const stars: DriftStar[] = []
    const resize = () => {
      const rect = backdrop.getBoundingClientRect()
      canvas.width = Math.max(1, Math.round(rect.width))
      canvas.height = Math.max(1, Math.round(rect.height))
      stars.length = 0
      const count = Math.max(24, Math.min(160, Math.round((canvas.width * canvas.height) / 14000)))
      for (let i = 0; i < count; i += 1) {
        stars.push({
          x: Math.random() * canvas.width,
          y: Math.random() * canvas.height,
          r: 0.6 + Math.random() * 1.4,
          phase: Math.random() * Math.PI * 2,
          speed: 0.4 + Math.random() * 0.8,
        })
      }
    }
    resize()
    window.addEventListener('resize', resize)
    let frame = 0
    let tick = 0
    const draw = (t: number) => {
      // the twinkle is a slow sine (t * 0.001) — drawing it at 12fps is
      // visually identical to 60fps and costs a fifth of the GPU/CPU
      tick += 1
      if (tick % 5 === 0) {
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        for (const star of stars) {
          const twinkle = 0.5 + 0.5 * Math.sin(t * 0.001 * star.speed + star.phase)
          const alpha = 0.22 + 0.38 * twinkle
          ctx.fillStyle = `rgba(226, 236, 255, ${alpha.toFixed(3)})`
          ctx.beginPath()
          ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', resize)
    }
  }, [showStarfield])

  // ── surface measurement: the grid's row count depends on the height ──

  useLayoutEffect(() => {
    const measure = () => {
      const el = surfaceRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      setSurfaceSize((prev) =>
        prev.w === rect.width && prev.h === rect.height ? prev : { w: rect.width, h: rect.height },
      )
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [])

  // ── the cell pitch, scaled by the icon size (View ▸ Icon size) ──
  // The same multiplier desktop.css applies to the tiles, so a cell always
  // fits its contents; saved positions re-quantize onto the same row/column.

  const iconScale = ICON_SCALES[prefs.iconSize]
  const cellW = Math.round(DESKTOP_CELL_W * iconScale)
  const cellH = Math.round(DESKTOP_CELL_H * iconScale)
  const cellRef = useRef({ w: cellW, h: cellH })
  cellRef.current = { w: cellW, h: cellH }

  const rows =
    surfaceSize.h > 0
      ? Math.max(1, Math.floor((surfaceSize.h - DESKTOP_PAD_Y * 2) / cellH))
      : UNMEASURED_ROWS
  const viewportCols =
    surfaceSize.w > 0 ? Math.max(1, Math.floor((surfaceSize.w - DESKTOP_PAD_X * 2) / cellW)) : 1
  rowsRef.current = rows

  // ── the resolved grid: saved positions pin, the rest flow into free cells ──
  // Pinned widgets reserve the bottom-right band (widgetReservedCellKeys) —
  // simple avoidance: their windows live over that corner, so both a saved
  // position and a free-flow icon skip the reserved cells and nothing renders
  // under a widget.

  /** the read-only sort flows reorder the icon set and ignore the saved map;
   * choosing Custom restores it untouched */
  const orderedIcons = useMemo(
    () => sortDesktopIcons(looseItems, prefs.sortMode),
    [looseItems, prefs.sortMode],
  )
  const allOrderedIcons = useMemo(
    () => sortDesktopIcons(icons, prefs.sortMode),
    [icons, prefs.sortMode],
  )
  const freeLayout = prefs.sortMode === 'custom'
  const layoutPositions = freeLayout ? positions : EMPTY_POSITIONS
  const reservedCells = useMemo(
    () => widgetReservedCellKeys(widgetCount + extraWidgetCount, rows, viewportCols),
    [widgetCount, extraWidgetCount, rows, viewportCols],
  )

  const resolvedGrid = useMemo(() => {
    const cellOf = new Map<string, { col: number; row: number }>()
    // the reserved band counts as occupied from the start
    const taken = new Set<string>(reservedCells)
    const neededCols = Math.max(
      viewportCols,
      Math.ceil((orderedIcons.length + reservedCells.size) / rows),
    )
    let maxUsedCol = viewportCols - 1
    // pinned: quantized saved cells that fit within the active grid columns
    for (const icon of orderedIcons) {
      const pos = layoutPositions[icon.id]
      if (!pos) continue
      const cell = quantizePosition(pos, cellW, cellH)
      const col = (cell.x - DESKTOP_PAD_X) / cellW
      const row = (cell.y - DESKTOP_PAD_Y) / cellH
      if (col < 0 || col >= neededCols || row < 0 || row >= rows) continue
      const key = `${col}:${row}`
      if (taken.has(key)) continue
      taken.add(key)
      cellOf.set(icon.id, { col, row })
      if (col > maxUsedCol) maxUsedCol = col
    }
    // free icons flow in column-major order, extending horizontally past
    // viewportCols when dense so icons never pile onto (0,0) or clip
    const maxSearchCols = viewportCols + orderedIcons.length + 1
    for (const icon of orderedIcons) {
      if (cellOf.has(icon.id)) continue
      for (let col = 0; col < maxSearchCols; col += 1) {
        let placed = false
        for (let row = 0; row < rows; row += 1) {
          const key = `${col}:${row}`
          if (taken.has(key)) continue
          taken.add(key)
          cellOf.set(icon.id, { col, row })
          if (col > maxUsedCol) maxUsedCol = col
          placed = true
          break
        }
        if (placed) break
      }
    }
    const list = orderedIcons.map((icon) => {
      const cell = cellOf.get(icon.id) ?? { col: 0, row: 0 }
      return {
        icon,
        pos: {
          x: DESKTOP_PAD_X + cell.col * cellW,
          y: DESKTOP_PAD_Y + cell.row * cellH,
        },
      }
    })
    effectiveRef.current = new Map(list.map(({ icon, pos }) => [icon.id, pos]))
    return { list, totalCols: Math.max(viewportCols, maxUsedCol + 1) }
  }, [orderedIcons, layoutPositions, rows, viewportCols, cellW, cellH, reservedCells])
  const resolved = resolvedGrid.list
  colsRef.current = resolvedGrid.totalCols

  /**
   * Every icon's grid cell, straight off the resolved geometry — the same
   * numbers the arrow keys walk (moveGridFocus) and the Shift range orders
   * (geometryOrderOf). Refs, not state: both read it mid-gesture, when the
   * last committed render is the truth a press or a keypress should see.
   */
  const cellsOf = useCallback((): GridCell[] => {
    const { w: cellW, h: cellH } = cellRef.current
    const cells: GridCell[] = []
    for (const icon of iconsRef.current) {
      const pos = effectiveRef.current.get(icon.id)
      if (!pos) continue
      cells.push({
        id: icon.id,
        col: Math.round((pos.x - DESKTOP_PAD_X) / cellW),
        row: Math.round((pos.y - DESKTOP_PAD_Y) / cellH),
      })
    }
    return cells
  }, [])

  // The icon set is async (a recents push, an alias add or removal, a roots
  // change) while the selection is render state: an id whose icon left the
  // surface leaves the selection with it, or the batch menu and the keyboard
  // shortcuts would act on a ghost. The updater returns the same set when
  // nothing changed, so this never re-renders on its own.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const alive = new Set(icons.map((icon) => icon.id))
      let changed = false
      for (const id of prev) {
        if (!alive.has(id)) changed = true
      }
      if (!changed) return prev
      const next = new Set<string>()
      for (const id of prev) {
        if (alive.has(id)) next.add(id)
      }
      return next
    })
  }, [icons])

  // ── dragging (pointer events): the icon follows the pointer, drops snap ──
  // A press on an icon arms one effect-scoped set of window listeners for the
  // whole gesture, so every handler closes over the press it serves and no
  // callback ever goes stale mid-drag.

  interface PressState {
    id: string
    pointerId: number
    grabX: number
    grabY: number
    startX: number
    startY: number
    /**
     * The ids a group drop moves as one: the selection this press started
     * inside (2+ members including the pressed icon), else null — a plain
     * single-icon drag. Captured at press time, before the press's own
     * click semantics can replace the selection, so the gesture keeps the
     * multi-set it started with even though the click collapses it.
     */
    group: readonly string[] | null
  }
  const [press, setPress] = useState<PressState | null>(null)
  /** last drag end; a double-click fired this soon after is not an open */
  const dropGuardRef = useRef(0)
  /**
   * The gesture's read-time values, mirrored (the fisheye's physicsRef
   * idiom). The press effect's closure owns the gesture's progress
   * (`moved`, `last`), so the effect must re-arm ONLY for the gesture's own
   * lifecycle (a new press) — never because a render-time value changed
   * identity mid-flight. The drop callback is the live case: Home's
   * handler re-creates itself when the dock prefs state does (a store
   * broadcast — the watcher's delayed echo of the PREVIOUS drop's own
   * write — lands mid-gesture), and a re-arm at that beat resets the
   * gesture's closure state; the release then sees "never moved": no dock
   * drop, no grid snap, no error. Everything the handlers read at event
   * time rides this ref instead.
   */
  const gestureRef = useRef({
    dockPillRef,
    canDockDrop,
    onDockDrop,
    onDockHover,
    freeLayout,
    showNotice,
    s,
    iconScale,
  })
  gestureRef.current = {
    dockPillRef,
    canDockDrop,
    onDockDrop,
    onDockHover,
    freeLayout,
    showNotice,
    s,
    iconScale,
  }

  /**
   * Commit a drop. A plain drag claims the snapped cell and swaps whoever
   * sits there into the dragged icon's old cell. A group drag (the pressed
   * icon was one of a 2+ selection) translates the whole group by the same
   * displacement instead — every member keeps its relative arrangement, each
   * position is clamped into the grid, and one `setPositions` carries them
   * all so the debounced write-through saves them as one map. Group members
   * cannot collide with each other (uniform translation); a member landing
   * on an outsider's cell is resolved by the layout's pin-first-wins rule,
   * the loser flowing into a free cell.
   */
  const commitDrop = useCallback(
    (id: string, x: number, y: number, group: readonly string[] | null) => {
      const { w: pitchW, h: pitchH } = cellRef.current
      const col = clampInt(Math.round((x - DESKTOP_PAD_X) / pitchW), 0, colsRef.current - 1)
      const row = clampInt(Math.round((y - DESKTOP_PAD_Y) / pitchH), 0, rowsRef.current - 1)
      const target = {
        x: DESKTOP_PAD_X + col * pitchW,
        y: DESKTOP_PAD_Y + row * pitchH,
      }
      const from = effectiveRef.current.get(id)
      if (from && from.x === target.x && from.y === target.y) return
      if (group === null || group.length < 2) {
        if (!from) {
          setPositions((prev) => ({ ...prev, [id]: target }))
          return
        }
        // whoever sits at the target cell takes the dragged icon's old cell
        let occupant: string | null = null
        for (const [otherId, pos] of effectiveRef.current) {
          if (otherId !== id && pos.x === target.x && pos.y === target.y) {
            occupant = otherId
            break
          }
        }
        setPositions((prev) => {
          const next: Record<string, IconPos> = { ...prev }
          next[id] = target
          if (occupant !== null) next[occupant] = from
          return next
        })
        return
      }
      if (!from) {
        setPositions((prev) => {
          const next: Record<string, IconPos> = { ...prev }
          for (const member of group) {
            next[member] = target
          }
          return next
        })
        return
      }
      const dx = target.x - from.x
      const dy = target.y - from.y
      const snapped = (px: number, py: number): IconPos => {
        const mcol = clampInt(Math.round((px - DESKTOP_PAD_X) / pitchW), 0, colsRef.current - 1)
        const mrow = clampInt(Math.round((py - DESKTOP_PAD_Y) / pitchH), 0, rowsRef.current - 1)
        return { x: DESKTOP_PAD_X + mcol * pitchW, y: DESKTOP_PAD_Y + mrow * pitchH }
      }
      setPositions((prev) => {
        const next: Record<string, IconPos> = { ...prev }
        for (const member of group) {
          const memberFrom = effectiveRef.current.get(member)
          if (memberFrom) next[member] = snapped(memberFrom.x + dx, memberFrom.y + dy)
        }
        return next
      })
    },
    [],
  )

  useEffect(() => {
    if (press === null) return
    const d = press
    let moved = false
    let last: { x: number; y: number } | null = null
    let lastSurfacePt: { x: number; y: number } | null = null
    const onMove = (event: PointerEvent) => {
      if (pointerIdOf(event) !== d.pointerId) return
      const surface = surfaceRef.current
      if (!surface) return
      if (!moved) {
        if (Math.hypot(event.clientX - d.startX, event.clientY - d.startY) < DRAG_THRESHOLD) return
        moved = true
      }
      const rect = surface.getBoundingClientRect()
      const sx = event.clientX - rect.left + surface.scrollLeft
      const sy = event.clientY - rect.top
      lastSurfacePt = { x: sx, y: sy }
      last = {
        x: Math.max(0, sx - d.grabX),
        y: Math.max(0, sy - d.grabY),
      }
      setDrag({ id: d.id, x: last.x, y: last.y })
      const hitBox = findBoxAtPoint(boxesRef.current, sx, sy)
      setHoverBoxId((prev) => (prev === (hitBox?.id ?? null) ? prev : (hitBox?.id ?? null)))
      // the drag-over insert preview: while the carried icon is over the
      // pill, the host wants the pointer's x (the dock opens the gap the
      // drop would land in); off the pill, the gap closes. Read through the
      // gesture mirror — the channel's identity may churn per render
      const { onDockHover: hover, dockPillRef: pillRef, canDockDrop: canDrop } = gestureRef.current
      if (hover) {
        const groupDrag = d.group !== null && d.group.length >= 2
        const candidate = groupDrag
          ? null
          : candidateForIcon(iconsRef.current.find((item) => item.id === d.id))
        const eligible = candidate !== null && (!canDrop || canDrop(candidate))
        const over = eligible && isPointOverDockPill(pillRef?.current, event.clientX, event.clientY)
        setDragOverDock((prev) => (prev === over ? prev : over))
        hover(over ? event.clientX : null)
      } else {
        setDragOverDock(false)
      }
    }
    /**
     * A release over the dock's pill is a drop-onto-dock, not a grid snap:
     * the dragged icon's kind and target go to the host (Home adds the
     * launcher to the dock prefs) and — whatever the answer — the icon
     * itself stays where it was. The desktop never loses the icon: the dock
     * item is an alias of it, the copy semantics macOS's dock plays. Only a
     * plain single-icon drag carries: a group drop over the pill keeps the
     * grid's own commit (the dock takes one item, not a selection).
     */
    const dockDropAt = (
      client: { x: number; y: number },
      group: readonly string[] | null,
    ): boolean => {
      if (group !== null && group.length >= 2) return false
      const {
        dockPillRef: pillRef,
        onDockDrop: drop,
        showNotice: notice,
        s: strings,
        iconScale: scale,
      } = gestureRef.current
      const pill = pillRef?.current
      if (!pill || !drop || !isPointOverDockPill(pill, client.x, client.y)) return false
      const candidate = candidateForIcon(iconsRef.current.find((item) => item.id === d.id))
      if (!candidate) return false
      const at: DockGhostFrom = {
        x: client.x,
        y: client.y,
        // the icon's visual footprint at its current size — the fly-in
        // ghost's start scale (the desktop tile, not the cell)
        size: Math.round(DESKTOP_TILE_BASE * scale),
      }
      const status = drop(candidate, at) ?? 'added'
      if (status === 'full') notice(strings.noticeDockFull)
      // a duplicate earns the same honesty: the icon springs back AND the
      // person hears why nothing changed (a silent refusal reads as a bug)
      if (status === 'duplicate') notice(strings.noticeDockDuplicate)
      return true
    }
    const finish = (commit: boolean, client?: { x: number; y: number }) => {
      // the gesture is over, whatever the outcome: the preview's gap closes
      // (the batched state lands with the drop's own write in one commit —
      // on a dock drop the real slot takes the spacer's place)
      gestureRef.current.onDockHover?.(null)
      setDragOverDock(false)
      setHoverBoxId(null)
      if (commit && moved && last) {
        if (client && dockDropAt(client, d.group)) {
          dropGuardRef.current = Date.now() + DROP_DBLCLICK_GUARD_MS
          setPress(null)
          setDrag(null)
          return
        }
        dropGuardRef.current = Date.now() + DROP_DBLCLICK_GUARD_MS
        const movingIds = (d.group !== null && d.group.length >= 2 ? d.group : [d.id]).filter(
          (id) => {
            const item = iconsRef.current.find((candidate) => candidate.id === id)
            return item !== undefined && item.kind !== 'widget'
          },
        )
        const dropBox = lastSurfacePt
          ? findBoxAtPoint(boxesRef.current, lastSurfacePt.x, lastSurfacePt.y)
          : null
        if (dropBox && movingIds.length > 0) {
          boxesTouchedRef.current = true
          setBoxes((prev) => assignItemsToBox(prev, dropBox.id, movingIds))
          setPress(null)
          setDrag(null)
          return
        }
        const cameFromBox = movingIds.some((id) => ownerByItemIdRef.current.has(id))
        if (cameFromBox && movingIds.length > 0) {
          boxesTouchedRef.current = true
          setBoxes((prev) => removeItemsFromBoxes(prev, movingIds))
        }
        if (gestureRef.current.freeLayout) commitDrop(d.id, last.x, last.y, d.group)
      }
      setPress(null)
      setDrag(null)
    }
    const onUp = (event: PointerEvent) => {
      if (pointerIdOf(event) !== d.pointerId) return
      finish(true, { x: event.clientX, y: event.clientY })
    }
    // a cancel (or the window losing focus mid-drag) puts the icon back untouched
    const onCancel = () => finish(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
    }
  }, [press, commitDrop])

  // ── the rubber-band marquee (pointer events) ───────────
  // A left press on empty surface arms one gesture; ~4px of travel decides
  // between a plain click (which clears the selection on release) and the
  // band. The modifier the press carried freezes the merge mode for the
  // whole gesture: Shift unions the hits onto the pre-gesture selection,
  // Cmd/Ctrl toggles them, a plain band replaces it. Escape, a pointer
  // cancel and a window blur roll the selection back to `base`; the release
  // commits whatever the band last showed and parks the anchor on the last
  // hit. Icons intersect the band by cell rectangle (their grid footprint),
  // never containment.

  interface MarqueeGesture {
    pointerId: number
    startX: number
    startY: number
    mode: MarqueeMergeMode
    /** the selection the gesture started from — the rollback target */
    base: ReadonlySet<string>
  }

  /** the marquee's live cancellation, so Escape can end the gesture */
  const marqueeCancelRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (marquee === null) return
    const m = marquee
    let armed = false
    /** the hits the band last showed; a commit makes the last one the anchor */
    let lastHits: string[] = []
    const onMove = (event: PointerEvent) => {
      if (pointerIdOf(event) !== m.pointerId) return
      const surface = surfaceRef.current
      if (!surface) return
      const rect = surface.getBoundingClientRect()
      const x = event.clientX - rect.left + surface.scrollLeft
      const y = event.clientY - rect.top
      if (!armed) {
        if (Math.hypot(x - m.startX, y - m.startY) < MARQUEE_THRESHOLD) return
        armed = true
      }
      const band = marqueeRect(m.startX, m.startY, x, y)
      setMarqueeBand(band)
      const { w: cellW, h: cellH } = cellRef.current
      const targets: SelectionTarget[] = []
      for (const icon of iconsRef.current) {
        const pos = effectiveRef.current.get(icon.id)
        if (pos) targets.push({ id: icon.id, x: pos.x, y: pos.y, w: cellW, h: cellH })
      }
      lastHits = marqueeHits(band, targets)
      setSelectedIds(mergeMarqueeSelection(m.base, lastHits, m.mode))
    }
    const finish = (commit: boolean) => {
      if (!commit) {
        // Escape / a cancel / the window losing focus: the band never happened
        setSelectedIds(m.base)
      } else if (!armed) {
        // a press that stayed a click on empty surface: plain clears the
        // selection, a modifier press keeps what it started from
        if (m.mode === 'replace') {
          setSelectedIds(EMPTY_SELECTION)
          setAnchorId(null)
        }
      } else if (lastHits.length > 0) {
        // a committed band leaves the anchor where the gesture ended: the
        // band's last hit, so a following Shift+click ranges from it the
        // way it would after a plain click on that icon
        setAnchorId(lastHits[lastHits.length - 1]!)
      }
      setMarquee(null)
      setMarqueeBand(null)
    }
    const onUp = (event: PointerEvent) => {
      if (pointerIdOf(event) !== m.pointerId) return
      finish(true)
    }
    const cancel = () => finish(false)
    marqueeCancelRef.current = cancel
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    return () => {
      marqueeCancelRef.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
    }
  }, [marquee])

  const onIconPointerDown = useCallback(
    (event: ReactPointerEvent, icon: DesktopItem, pos: IconPos) => {
      onSurfaceFocus?.()
      if (event.button !== 0 || press !== null || marquee !== null) return
      // a press on one member of a 2+ selection drags the whole group: the
      // capture happens before the press's own click semantics below, which
      // replace the selection with the one icon (a plain press) — the move
      // still belongs to the set the gesture started inside
      const group = selectedIds.size >= 2 && selectedIds.has(icon.id) ? [...selectedIds] : null
      // the press's selection semantics: plain replaces with this icon,
      // Cmd/Ctrl toggles it, Shift ranges the grid's visible-geometry order
      // from the anchor (rows first, the same cells the arrow keys walk —
      // saved positions, not the provider order). The anchor survives a
      // Shift press so a later one re-ranges from the same origin; every
      // other press moves it.
      if (event.shiftKey && anchorId !== null) {
        setSelectedIds(rangeSelection(geometryOrderOf(cellsOf()), anchorId, icon.id))
      } else if (event.metaKey || event.ctrlKey) {
        setSelectedIds(toggleSelectionMember(selectedIds, icon.id))
        setAnchorId(icon.id)
      } else {
        setSelectedIds(new Set([icon.id]))
        setAnchorId(icon.id)
      }
      setMenu(null)
      setSurfaceMenu(null)
      setBoxMenu(null)
      setIconBoxSubOpen(false)
      // Read-only sort modes still allow drags toward the dock or group boxes while
      // leaving desktop grid reordering disabled (`finish` skips `commitDrop`).
      const canDragToDock =
        Boolean(dockPillRef?.current && onDockDrop) &&
        (group === null || group.length < 2) &&
        candidateForIcon(icon) !== null
      const canDragBoxes = boxesRef.current.length > 0
      if (!freeLayout && !canDragToDock && !canDragBoxes) return
      const surface = surfaceRef.current
      if (!surface) return
      const rect = surface.getBoundingClientRect()
      setPress({
        id: icon.id,
        pointerId: pointerIdOf(event),
        grabX: event.clientX - rect.left + surface.scrollLeft - pos.x,
        grabY: event.clientY - rect.top - pos.y,
        startX: event.clientX,
        startY: event.clientY,
        group,
      })
    },
    [
      press,
      marquee,
      anchorId,
      selectedIds,
      freeLayout,
      dockPillRef,
      onDockDrop,
      cellsOf,
      onSurfaceFocus,
    ],
  )

  const openIcon = useCallback((id: string) => {
    iconsRef.current.find((icon) => icon.id === id)?.open()
  }, [])

  /** the selection's open action (Enter, the multi-menu): every icon, in grid order */
  const openSelection = useCallback(() => {
    if (selectedIds.size === 0) return
    for (const icon of allOrderedIcons) {
      if (selectedIds.has(icon.id)) icon.open()
    }
  }, [selectedIds, allOrderedIcons])

  // ── the selection's batch actions ──

  /**
   * Star or unstar the selected files through the existing starred IPC:
   * starring toggles each unstarred path (the toggle flips), unstarring is
   * the bulk channel. Both file sources re-pull afterwards so the icons'
   * star flags and the Starred view agree.
   */
  const applyStar = useCallback(
    (star: boolean) => {
      setMenu(null)
      const api = window.aiOffice as Partial<HomeApi>
      const files = allOrderedIcons
        .filter((icon) => selectedIds.has(icon.id) && icon.kind === 'file' && icon.path !== null)
        .map((icon) => ({ path: icon.path!, starred: icon.starred === true }))
      if (files.length === 0) return
      const jobs: Promise<unknown>[] = []
      if (star) {
        for (const file of files) {
          if (!file.starred) jobs.push(api.toggleStar?.(file.path) ?? Promise.resolve())
        }
      } else {
        jobs.push(api.unstarPaths?.(files.map((file) => file.path)) ?? Promise.resolve())
      }
      void Promise.all(jobs).then(
        () => {
          reloadRecents()
          statAliases(aliasListRef.current)
        },
        () => undefined,
      )
    },
    [selectedIds, allOrderedIcons, reloadRecents, statAliases],
  )

  /**
   * Remove the given aliases from the desktop: each path goes through the
   * main process's remove channel (one refusal does not cost the rest),
   * the stored list, the stat-resolved set and the saved positions all drop
   * them, and the selection prunes icons that no longer exist. The files on
   * disk are never touched.
   */
  const removeAliases = useCallback((paths: readonly string[]) => {
    setMenu(null)
    if (paths.length === 0) return
    const remove = (window.aiOffice as Partial<HomeApi>).desktopRemoveAlias
    const ids = new Set(paths.map((path) => `alias:${path}`))
    void (async () => {
      let latest: readonly string[] | null = null
      for (const path of paths) {
        try {
          latest = (await remove?.(path)) ?? null
        } catch {
          // one refused removal must not cost the rest
        }
      }
      if (latest !== null) {
        setAliasList(latest)
        setAliases((prev) => prev.filter((entry) => !paths.includes(entry.path)))
      }
      setPositions((prev) => {
        let changed = false
        const next: Record<string, IconPos> = { ...prev }
        for (const id of ids) {
          if (id in next) {
            delete next[id]
            changed = true
          }
        }
        return changed ? next : prev
      })
      setBoxes((prev) => {
        const next = removeItemsFromBoxes(prev, [...ids])
        if (next.length !== prev.length || next.some((b, i) => b !== prev[i])) {
          boxesTouchedRef.current = true
          return next
        }
        return prev
      })
      setSelectedIds((prev) => {
        let changed = false
        const next = new Set(prev)
        for (const id of ids) {
          if (next.delete(id)) changed = true
        }
        return changed ? next : prev
      })
    })()
  }, [])

  // ── context menus (Home's .folder-menu conventions) ──

  useDismissablePopover(
    menu !== null,
    () => {
      setMenu(null)
      setIconBoxSubOpen(false)
    },
    {
      inside: () => [menuRef.current],
    },
  )

  useDismissablePopover(
    surfaceMenu !== null,
    () => {
      setSurfaceMenu(null)
      setSurfaceSub(null)
    },
    { inside: () => [surfaceMenuRef.current] },
  )

  useDismissablePopover(boxMenu !== null, () => setBoxMenu(null), {
    inside: () => [boxMenuRef.current],
  })

  useDismissablePopover(openStackItem !== null, () => setOpenStackId(null), {
    inside: () => [stackPopoverRef.current, stackOwnerRef.current],
  })

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!menu || !el) return
    const { left, top } = placeFolderMenu(
      { x: menu.x, y: menu.y, above: menu.y, align: 'start' },
      { width: el.offsetWidth, height: el.offsetHeight },
      {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      },
    )
    el.style.left = `${left}px`
    el.style.top = `${top}px`
    const flipped = submenuFlipsOutOfView(
      left,
      el.offsetWidth,
      document.documentElement.clientWidth,
      htmlDir(lang),
    )
    el.classList.toggle('flip-sub', flipped)
  }, [menu, lang])

  useLayoutEffect(() => {
    const el = boxMenuRef.current
    if (!boxMenu || !el) return
    const { left, top } = placeFolderMenu(
      { x: boxMenu.x, y: boxMenu.y, above: boxMenu.y, align: 'start' },
      { width: el.offsetWidth, height: el.offsetHeight },
      {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      },
    )
    el.style.left = `${left}px`
    el.style.top = `${top}px`
  }, [boxMenu])

  useLayoutEffect(() => {
    const el = surfaceMenuRef.current
    if (!surfaceMenu || !el) return
    const { left, top } = placeFolderMenu(
      { x: surfaceMenu.x, y: surfaceMenu.y, above: surfaceMenu.y, align: 'start' },
      { width: el.offsetWidth, height: el.offsetHeight },
      {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      },
    )
    el.style.left = `${left}px`
    el.style.top = `${top}px`
    // flyouts open toward the reading flow's end (right in ltr, left in rtl);
    // when that side has no room they mirror, so nothing is cut off
    const flipped = submenuFlipsOutOfView(
      left,
      el.offsetWidth,
      document.documentElement.clientWidth,
      htmlDir(lang),
    )
    surfaceFlippedRef.current = flipped
    el.classList.toggle('flip-sub', flipped)
  }, [surfaceMenu, lang])

  useLayoutEffect(() => {
    const subEl = submenuElRef.current
    if (!surfaceSub || !subEl) return
    subEl.style.top = ''
    const rowEl = subEl.closest('.desktop-menu-row')
    if (!rowEl) return
    const rowRect = rowEl.getBoundingClientRect()
    const subHeight = subEl.offsetHeight || subEl.getBoundingClientRect().height
    if (subHeight <= 0) return
    const topOffset = computeSubmenuTopOffset(
      rowRect.top,
      subHeight,
      document.documentElement.clientHeight,
    )
    subEl.style.top = `${topOffset}px`
  }, [surfaceSub, surfaceMenu])

  // a menu that opens is keyboard-reachable at once: focus lands on its first
  // item, so the arrows own the keyboard from the first press. The element
  // that had focus is remembered — focus returns to it when the menu closes
  // (the unmount of the focused item would otherwise leave it on <body>).
  // <body> itself is never the invoker: a menu that opens while another is
  // closing finds focus already fallen to <body> (the closing menu's focused
  // item unmounted), and overwriting the invoker with it would lose the
  // chain — the right-click-while-a-menu-is-open swap keeps the old invoker
  useLayoutEffect(() => {
    if (menu === null) return
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !menuRef.current?.contains(active)
    ) {
      menuInvokerRef.current = active
    }
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [menu])

  useLayoutEffect(() => {
    if (surfaceMenu === null) return
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !surfaceMenuRef.current?.contains(active)
    ) {
      menuInvokerRef.current = active
    }
    surfaceMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [surfaceMenu])

  // the submenu that opens — by click or the inline-end arrow — takes focus
  // on its first item, keeping the arrow walk inside it
  useLayoutEffect(() => {
    if (surfaceSub === null) return
    surfaceMenuRef.current
      ?.querySelector<HTMLElement>('.desktop-submenu [role="menuitem"]')
      ?.focus()
  }, [surfaceSub])

  useLayoutEffect(() => {
    if (boxMenu === null) return
    const active = document.activeElement
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      !boxMenuRef.current?.contains(active)
    ) {
      menuInvokerRef.current = active
    }
    boxMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [boxMenu])

  // every close path funnels here: restore the invoker unless focus is
  // already somewhere (Tab carried it on, another surface took it) or the
  // invoker is gone from the document
  useLayoutEffect(() => {
    if (menu !== null || surfaceMenu !== null || boxMenu !== null) return
    const invoker = menuInvokerRef.current
    menuInvokerRef.current = null
    const viaTab = menuTabDismissRef.current
    menuTabDismissRef.current = false
    if (viaTab || invoker === null || !invoker.isConnected) return
    if (document.activeElement === document.body) invoker.focus()
  }, [menu, surfaceMenu, boxMenu])

  const menuIcon = menu ? icons.find((icon) => icon.id === menu.id) : undefined
  const menuOwnerBoxId = menu ? (ownerByItemId.get(menu.id) ?? null) : null
  const menuTargetBoxes = boxes.filter((box) => box.id !== menuOwnerBoxId)
  // reveal applies to file icons, aliases, and virtual system drives/places
  const menuPath =
    menuIcon && (menuIcon.kind === 'file' || menuIcon.alias || menuIcon.systemDrive)
      ? menuIcon.path
      : null
  const menuCanAddWorkspace =
    Boolean(menuIcon?.systemDrive && menuIcon.path && !isClientDriveRoot(menuIcon.path)) &&
    !roots.some((r) => r.path === menuIcon?.path)
  const menuTerminalPath =
    menuIcon && (menuIcon.kind === 'file' || menuIcon.kind === 'folder') && menuIcon.path
      ? menuIcon.path
      : null
  /** file and folder icons get a Properties dialog; apps and stacks do not */
  const menuPropsIcon =
    menuIcon && (menuIcon.kind === 'file' || menuIcon.kind === 'folder') ? menuIcon : null
  /** the icon is a REMOVABLE folder ROOT (a roots-list icon, not a
   *  dragged-in alias, and not the default save root — main no-ops that
   *  removal, so the verb must not offer it): its menu carries the
   *  remove-from-desktop verb the retired tree's ⋯ had */
  const menuRootPath =
    menuIcon && menuIcon.kind === 'folder' && !menuIcon.alias
      ? (roots.find((root) => root.path === menuIcon.path && root.removable)?.path ?? null)
      : null
  const menuDockCandidate = menuIcon ? candidateForIcon(menuIcon) : null
  const canPinMenuIconToDock =
    Boolean(onDockDrop) &&
    menuDockCandidate !== null &&
    (!canDockDrop || canDockDrop(menuDockCandidate))

  // ── the multi-selection menu: right-click inside a 2+ selection ──
  // The menu acts on the whole selection, in grid order. Every row decides
  // from the selection's own contents: the star row needs real file paths,
  // the remove row needs every item to be a dragged-in alias (a mixed
  // selection disables it and says why), and the Ask AI action harvests the
  // real paths — refusing with a hint past the scope cap rather than handing
  // over a selection the ask side would silently truncate.
  const menuMulti = menu !== null && selectedIds.has(menu.id) && selectedIds.size > 1
  const menuSelection = useMemo(
    () => (menuMulti ? allOrderedIcons.filter((icon) => selectedIds.has(icon.id)) : []),
    [menuMulti, allOrderedIcons, selectedIds, menu],
  )
  const menuFiles = menuSelection.filter((icon) => icon.kind === 'file' && icon.path !== null)
  const menuAllStarred = menuFiles.length > 0 && menuFiles.every((icon) => icon.starred === true)
  const menuPaths = menuSelection.filter((icon) => icon.path !== null).map((icon) => icon.path!)
  const menuAllAliases = menuSelection.length > 0 && menuSelection.every((icon) => icon.alias)
  const menuAliasPaths = menuSelection
    .filter((icon) => icon.alias && icon.path !== null)
    .map((icon) => icon.path!)
  const menuAskPaths = useMemo(() => askPathsOf(menuSelection), [menuSelection])

  const resetPosition = useCallback((id: string) => {
    setMenu(null)
    setPositions((prev) => {
      if (!(id in prev)) return prev
      const next: Record<string, IconPos> = { ...prev }
      delete next[id]
      return next
    })
  }, [])

  // ── aliases: drag in from the OS, remove from the surface ──

  /**
   * Add the dropped paths as aliases: each one goes through the main
   * process's validated add channel — the store (and the launch whitelist it
   * feeds) is only ever grown there, never through a layout save — the stats
   * re-pull for their names, and the first icon lands under the pointer (the
   * rest flow into free cells). Nothing is copied — the path is the whole
   * item. A refused path (a program package, a file that vanished) never
   * joins the list, so no icon appears for it; a list already at the store's
   * cap is the one refusal the person did not cause, so it is said as the
   * surface notice while the paths that still fit land normally.
   */
  const addAliases = useCallback(
    (paths: readonly string[], at?: { clientX: number; clientY: number }, targetBoxId?: string) => {
      const known = aliasListRef.current
      const alreadyKnown = paths.filter((path) => known.includes(path))
      const fresh = paths.filter((path) => !known.includes(path))
      if (fresh.length === 0) {
        if (targetBoxId && alreadyKnown.length > 0) {
          boxesTouchedRef.current = true
          setBoxes((prev) =>
            assignItemsToBox(
              prev,
              targetBoxId,
              alreadyKnown.map((path) => `alias:${path}`),
            ),
          )
        }
        return
      }
      const add = (window.aiOffice as Partial<HomeApi>).desktopAddAlias
      // a preload without the add channel cannot grow the store, and the view
      // no longer writes aliases itself — the drop is a no-op
      if (!add) return
      let toAdd = fresh
      if (known.length + fresh.length > MAX_ALIASES) {
        // mirror the main process's cap refusal: add what fits, say the rest
        const fitting = Math.max(0, MAX_ALIASES - known.length)
        toAdd = fresh.slice(0, fitting)
        showNotice(s.noticeAliasLimit)
        if (toAdd.length === 0) {
          if (targetBoxId && alreadyKnown.length > 0) {
            boxesTouchedRef.current = true
            setBoxes((prev) =>
              assignItemsToBox(
                prev,
                targetBoxId,
                alreadyKnown.map((path) => `alias:${path}`),
              ),
            )
          }
          return
        }
      }
      void (async () => {
        let latest: readonly string[] | null = null
        for (const path of toAdd) {
          try {
            latest = await add(path)
          } catch {
            // one refused add (the cap raced a concurrent drop, a vanished
            // file) must not cost the rest of the drop
          }
        }
        if (latest === null) return
        const added = toAdd.filter((path) => latest.includes(path))
        const targetPaths = [...alreadyKnown, ...added]
        if (added.length > 0) {
          setAliasList(latest)
          statAliases(latest)
        }
        if (targetBoxId && targetPaths.length > 0) {
          boxesTouchedRef.current = true
          setBoxes((prev) =>
            assignItemsToBox(
              prev,
              targetBoxId,
              targetPaths.map((path) => `alias:${path}`),
            ),
          )
          return
        }
        if (added.length === 0) return
        const surface = surfaceRef.current
        if (at && surface) {
          const rect = surface.getBoundingClientRect()
          const { w, h } = cellRef.current
          const col = clampInt(
            Math.round((at.clientX - rect.left + surface.scrollLeft - DESKTOP_PAD_X) / w),
            0,
            colsRef.current - 1,
          )
          const row = clampInt(
            Math.round((at.clientY - rect.top - DESKTOP_PAD_Y) / h),
            0,
            rowsRef.current - 1,
          )
          setPositions((prev) =>
            `alias:${added[0]}` in prev
              ? prev
              : {
                  ...prev,
                  [`alias:${added[0]}`]: {
                    x: DESKTOP_PAD_X + col * w,
                    y: DESKTOP_PAD_Y + row * h,
                  },
                },
          )
        }
      })()
    },
    [showNotice, statAliases, s],
  )

  /** drop the alias and its saved position: the main process's remove channel
   * drops the stored path; the file on disk is untouched */
  const removeAlias = useCallback((icon: DesktopItem) => {
    setMenu(null)
    const path = icon.path
    if (path === null) return
    const remove = (window.aiOffice as Partial<HomeApi>).desktopRemoveAlias
    if (remove) {
      void remove(path).then(
        (latest) => {
          setAliasList(latest)
          setAliases((prev) => prev.filter((entry) => entry.path !== path))
        },
        () => undefined,
      )
    }
    setPositions((prev) => {
      if (!(icon.id in prev)) return prev
      const next: Record<string, IconPos> = { ...prev }
      delete next[icon.id]
      return next
    })
    setBoxes((prev) => {
      const next = removeItemsFromBoxes(prev, [icon.id])
      if (next.length !== prev.length || next.some((b, i) => b !== prev[i])) {
        boxesTouchedRef.current = true
        return next
      }
      return prev
    })
    setSelectedIds((prev) => {
      if (!prev.has(icon.id)) return prev
      const next = new Set(prev)
      next.delete(icon.id)
      return next
    })
  }, [])

  // ── custom group box actions ──

  const createGroupBoxAction = useCallback(
    (opts?: {
      clientX?: number
      clientY?: number
      itemIds?: readonly string[]
      autoRename?: boolean
    }) => {
      clearSubHoverTimer()
      setSurfaceMenu(null)
      setSurfaceSub(null)
      setMenu(null)
      setIconBoxSubOpen(false)
      if (boxesRef.current.length >= MAX_DESKTOP_BOXES) {
        showNotice(s.boxLimitNotice.replace('{n}', String(MAX_DESKTOP_BOXES)))
        return null
      }
      const surface = surfaceRef.current
      const rect = surface?.getBoundingClientRect()
      const stageWidth =
        surfaceSize.w ||
        (typeof document !== 'undefined' ? document.documentElement.clientWidth : 1200) ||
        1200
      const stageHeight =
        surfaceSize.h ||
        (typeof document !== 'undefined' ? document.documentElement.clientHeight : 800) ||
        800
      const x =
        typeof opts?.clientX === 'number' && rect
          ? opts.clientX - rect.left + (surface?.scrollLeft ?? 0)
          : undefined
      const y = typeof opts?.clientY === 'number' && rect ? opts.clientY - rect.top : undefined
      const itemIds = (opts?.itemIds ?? []).filter((id) => {
        const icon = iconsRef.current.find((candidate) => candidate.id === id)
        return icon !== undefined && icon.kind !== 'widget'
      })
      const created = createGroupBox(boxesRef.current, {
        title: s.boxDefaultTitle,
        x,
        y,
        itemIds,
        stageWidth,
        stageHeight,
      })
      boxesTouchedRef.current = true
      setBoxes((prev) => {
        const cleaned = itemIds.length > 0 ? removeItemsFromBoxes(prev, itemIds) : [...prev]
        return [...cleaned, created]
      })
      if (opts?.autoRename !== false) {
        setEditingBoxId(created.id)
      }
      return created
    },
    [clearSubHoverTimer, showNotice, s, surfaceSize],
  )

  const handleMoveItemsToBox = useCallback((targetBoxId: string, itemIds: readonly string[]) => {
    setMenu(null)
    setIconBoxSubOpen(false)
    const eligible = itemIds.filter((id) => {
      const icon = iconsRef.current.find((candidate) => candidate.id === id)
      return icon !== undefined && icon.kind !== 'widget'
    })
    if (eligible.length === 0) return
    boxesTouchedRef.current = true
    setBoxes((prev) => assignItemsToBox(prev, targetBoxId, eligible))
  }, [])

  const handleRemoveItemsFromBox = useCallback((itemIds: readonly string[]) => {
    setMenu(null)
    setIconBoxSubOpen(false)
    if (itemIds.length === 0) return
    boxesTouchedRef.current = true
    setBoxes((prev) => removeItemsFromBoxes(prev, itemIds))
  }, [])

  const handleBringBoxToFront = useCallback((boxId: string) => {
    setBoxes((prev) => {
      const next = bringBoxToFront(prev, boxId)
      const changed = next.length === prev.length && next.some((b, i) => b !== prev[i])
      if (!changed) return prev
      boxesTouchedRef.current = true
      return next
    })
  }, [])

  const handleBoxMoveCommit = useCallback(
    (boxId: string, x: number, y: number) => {
      boxesTouchedRef.current = true
      const stageWidth = surfaceSize.w || 1200
      const stageHeight = surfaceSize.h || 800
      setBoxes((prev) =>
        prev.map((box) => {
          if (box.id !== boxId) return box
          const clamped = clampBoxRect(
            { x, y, width: box.width, height: box.height },
            { width: stageWidth, height: stageHeight },
            box.collapsed,
          )
          return { ...box, x: clamped.x, y: clamped.y }
        }),
      )
    },
    [surfaceSize],
  )

  const handleBoxResizeCommit = useCallback(
    (boxId: string, rect: { x: number; y: number; width: number; height: number }) => {
      boxesTouchedRef.current = true
      const stageWidth = surfaceSize.w || 1200
      const stageHeight = surfaceSize.h || 800
      setBoxes((prev) =>
        prev.map((box) => {
          if (box.id !== boxId) return box
          const clamped = clampBoxRect(
            rect,
            { width: stageWidth, height: stageHeight },
            box.collapsed,
          )
          return { ...box, ...clamped }
        }),
      )
    },
    [surfaceSize],
  )

  const handleToggleBoxCollapse = useCallback((boxId: string) => {
    setBoxMenu(null)
    boxesTouchedRef.current = true
    setBoxes((prev) =>
      prev.map((box) => (box.id === boxId ? { ...box, collapsed: !box.collapsed } : box)),
    )
  }, [])

  const handleToggleBoxLock = useCallback((boxId: string) => {
    setBoxMenu(null)
    boxesTouchedRef.current = true
    setBoxes((prev) =>
      prev.map((box) => (box.id === boxId ? { ...box, locked: !box.locked } : box)),
    )
  }, [])

  const handleRenameBoxCommit = useCallback((boxId: string, title: string) => {
    boxesTouchedRef.current = true
    const trimmed = title.trim().slice(0, 80)
    setBoxes((prev) =>
      prev.map((box) => (box.id === boxId ? { ...box, title: trimmed || box.title } : box)),
    )
    setEditingBoxId((prev) => (prev === boxId ? null : prev))
  }, [])

  const handleBoxColorChange = useCallback((boxId: string, color: DesktopBoxColor) => {
    boxesTouchedRef.current = true
    setBoxes((prev) => prev.map((box) => (box.id === boxId ? { ...box, color } : box)))
  }, [])

  const handleDissolveBox = useCallback((boxId: string) => {
    setBoxMenu(null)
    setEditingBoxId((prev) => (prev === boxId ? null : prev))
    boxesTouchedRef.current = true
    setBoxes((prev) => dissolveBox(prev, boxId))
  }, [])

  const handleBoxExternalDrop = useCallback(
    (boxId: string, event: ReactDragEvent<HTMLElement>) => {
      dragDepthRef.current = 0
      setDragOver(false)
      const transfer = event.dataTransfer
      if (!transfer || !Array.from(transfer.types).includes('Files')) return
      const api = window.aiOffice as Partial<HomeApi>
      const paths = droppedFilePaths(Array.from(transfer.files), (file) => api.pathForFile?.(file))
      if (paths.length === 0) return
      addAliases(paths, undefined, boxId)
    },
    [addAliases],
  )

  // an OS file drag over the surface: allow the drop and show the affordance.
  // dragover fires continuously and only cancels the event; the enter/leave
  // pair carries a depth counter because they fire per crossed element
  const dragDepthRef = useRef(0)
  const onSurfaceDragEnter = (event: ReactDragEvent<HTMLDivElement>) => {
    const transfer = event.dataTransfer
    if (!transfer || !Array.from(transfer.types).includes('Files')) return
    event.preventDefault()
    dragDepthRef.current += 1
    if (dragDepthRef.current === 1) setDragOver(true)
  }
  const onSurfaceDragOver = (event: ReactDragEvent<HTMLDivElement>) => {
    const transfer = event.dataTransfer
    if (!transfer || !Array.from(transfer.types).includes('Files')) return
    // claim the drag: without a canceled dragover Chromium never fires drop
    event.preventDefault()
    transfer.dropEffect = 'copy'
  }
  const onSurfaceDragLeave = () => {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }
  const onSurfaceDrop = (event: ReactDragEvent<HTMLDivElement>) => {
    dragDepthRef.current = 0
    setDragOver(false)
    const transfer = event.dataTransfer
    if (!transfer || !Array.from(transfer.types).includes('Files')) return
    // claim the drop from the preload's open-in-tab bridge (drop-open.ts's
    // ownership contract: a zone that cancels the event owns it)
    event.preventDefault()
    const api = window.aiOffice as Partial<HomeApi>
    const paths = droppedFilePaths(Array.from(transfer.files), (file) => api.pathForFile?.(file))
    if (paths.length === 0) return
    const surface = surfaceRef.current
    const rect = surface?.getBoundingClientRect()
    const hitBox =
      surface && rect
        ? findBoxAtPoint(
            boxesRef.current,
            event.clientX - rect.left + surface.scrollLeft,
            event.clientY - rect.top,
          )
        : null
    addAliases(paths, { clientX: event.clientX, clientY: event.clientY }, hitBox?.id)
  }

  // ── surface-menu actions ──

  /** run one of the New submenu's create calls and close the menu */
  const createDocument = useCallback((action: (typeof NEW_DOCUMENT_ACTIONS)[number]['action']) => {
    setSurfaceMenu(null)
    setSurfaceSub(null)
    void (window.aiOffice as Partial<HomeApi>)[action]?.()
  }, [])

  const refreshRecents = useCallback(() => {
    setSurfaceMenu(null)
    setSurfaceSub(null)
    reloadRecents()
    if (prefsRef.current.showSystemDrivesOnDesktop === true) {
      loadSystemDrives(true)
    }
  }, [reloadRecents, loadSystemDrives])

  /** the surface menu's add-folder verb: Home owns the picker flow */
  const addFolderRoot = useCallback(() => {
    setSurfaceMenu(null)
    setSurfaceSub(null)
    onAddFolderRoot()
  }, [onAddFolderRoot])

  /** a root folder icon's remove verb: Home owns the roots list */
  const removeFolderRoot = useCallback(
    (path: string) => {
      setMenu(null)
      onRemoveFolderRoot(path)
    },
    [onRemoveFolderRoot],
  )

  const openWallpaperCenter = useCallback(() => {
    setSurfaceMenu(null)
    setSurfaceSub(null)
    setWpCenterOpen(true)
  }, [])

  const openDesktopProps = useCallback(() => {
    clearSubHoverTimer()
    setSurfaceMenu(null)
    setSurfaceSub(null)
    setDesktopPropsOpen(true)
  }, [clearSubHoverTimer])

  const tidyUpDesktop = useCallback(() => {
    clearSubHoverTimer()
    setSurfaceMenu(null)
    setSurfaceSub(null)
    if (!freeLayout) return
    setPositions({})
  }, [clearSubHoverTimer, freeLayout])

  const pinMenuIconToDock = useCallback(() => {
    if (!menuIcon || !onDockDrop) return
    const candidate = candidateForIcon(menuIcon)
    if (!candidate) return
    const x = menu?.x ?? Math.round((document.documentElement.clientWidth || 1200) / 2)
    const y = menu?.y ?? Math.round((document.documentElement.clientHeight || 800) / 2)
    setMenu(null)
    const status = onDockDrop(candidate, {
      x,
      y,
      size: Math.round(DESKTOP_TILE_BASE * iconScale),
    })
    if (status === 'full') showNotice(s.noticeDockFull)
    else if (status === 'duplicate') showNotice(s.noticeDockDuplicate)
  }, [menuIcon, menu, onDockDrop, iconScale, showNotice, s])

  /** open the icon properties dialog off the icon's own menu */
  const openIconProps = useCallback((icon: DesktopItem) => {
    setMenu(null)
    if (icon.path === null) return
    setPropsTarget({
      kind: icon.kind === 'folder' ? 'folder' : 'file',
      label: icon.title,
      ext: icon.ext,
      path: icon.path,
    })
  }, [])

  /** Apply a picked wallpaper live without closing the preview dialog, clearing any active carousel. */
  const applyWallpaper = useCallback(
    (id: string) => {
      applyPrefs({
        wallpaper: id,
        ...(prefsRef.current.carouselMinutes > 0 ? { carouselMinutes: 0 } : {}),
      })
    },
    [applyPrefs],
  )

  // ── keyboard: Enter opens the selection, Backspace/Delete removes the
  // selected aliases behind a confirm, Cmd/Ctrl+A selects all (or clears,
  // when everything is), Escape closes the marquee/menus/dialog/selection,
  // arrows walk the grid geometry, typing jumps to a matching label ──
  // (a dialog, while open, owns Escape itself)

  const dialogOpen = propsTarget !== null || desktopPropsOpen || wpCenterOpen

  /** the type-ahead buffer: keystrokes within 800ms extend the search */
  const typeAheadRef = useRef({ text: '', at: 0 })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (windowFocused) return
      if (event.key === 'Escape') {
        if (dialogOpen) return
        // a live marquee rolls back first — the gesture, not the selection, goes
        if (marqueeCancelRef.current) {
          marqueeCancelRef.current()
          return
        }
        if (confirmRemove !== null) setConfirmRemove(null)
        else if (openStackId !== null) setOpenStackId(null)
        else if (boxMenu !== null) setBoxMenu(null)
        else if (editingBoxId !== null) setEditingBoxId(null)
        else if (surfaceMenu !== null) setSurfaceMenu(null)
        else if (menu !== null) setMenu(null)
        else if (selectedIds.size > 0 || anchorId !== null) {
          setSelectedIds(EMPTY_SELECTION)
          setAnchorId(null)
        }
        return
      }
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement ||
        openStackId !== null
      ) {
        return
      }
      // the desktop owns the keyboard only while nothing else does: an icon,
      // the surface or nothing is focused — never an input elsewhere
      const ownsKeyboard =
        !(event.target instanceof Element) ||
        event.target === document.body ||
        (surfaceRef.current?.contains(event.target) ?? false)
      if (dialogOpen || confirmRemove !== null) return
      // Cmd/Ctrl+A selects every icon in the desktop's own scope, and only
      // there: with everything already selected it clears, the Finder toggle
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        (event.key === 'a' || event.key === 'A')
      ) {
        if (!ownsKeyboard) return
        // an open menu owns the keyboard even here, above the general gate:
        // the menus render inside the surface, so their focused items read as
        // desktop-owned, and select-all must not move the grid behind them
        if (menu !== null || surfaceMenu !== null) return
        if (icons.length === 0) return
        event.preventDefault()
        setSelectedIds((prev) =>
          // exact membership, not a size guess: a stale id in the set (trimmed
          // by the icons effect, but this runs before that lands) must not
          // read as "everything already selected" and clear instead of fill
          icons.every((icon) => prev.has(icon.id))
            ? EMPTY_SELECTION
            : new Set(icons.map((icon) => icon.id)),
        )
        return
      }
      if (
        menu === null &&
        surfaceMenu === null &&
        boxMenu === null &&
        ownsKeyboard &&
        ((event.altKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          event.key === 'Enter') ||
          ((event.metaKey || event.ctrlKey) &&
            !event.altKey &&
            !event.shiftKey &&
            (event.key === 'i' || event.key === 'I')))
      ) {
        event.preventDefault()
        if (selectedIds.size === 1) {
          const [onlyId] = selectedIds
          const hit = allOrderedIcons.find((icon) => icon.id === onlyId)
          if (hit && (hit.kind === 'file' || hit.kind === 'folder') && hit.path !== null) {
            openIconProps(hit)
            return
          }
        }
        openDesktopProps()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      // an open menu owns the keyboard: its own handler takes the arrows, and
      // nothing that slips past it may move the icon grid behind the menu.
      // Tab is the one exception — the menu's own handler dismisses on Tab,
      // and this branch repairs the state where focus already left the menu
      // (a Tab from before the menu handled it, or a press that blurred it):
      // the menu closes and Tab's default action carries focus on, so no open
      // menu ever strands the keyboard behind it
      if (menu !== null || surfaceMenu !== null || boxMenu !== null) {
        if (event.key === 'Tab') {
          menuTabDismissRef.current = true
          setMenu(null)
          setSurfaceMenu(null)
          setSurfaceSub(null)
          setBoxMenu(null)
        }
        return
      }
      if (!ownsKeyboard) return

      if (event.key === 'F5' && !event.shiftKey) {
        event.preventDefault()
        refreshRecents()
        return
      }

      // grid navigation walks the geometry: the nearest icon in a strictly
      // different column (left/right) or row (up/down), ties by the other axis
      const direction = ARROW_DIRECTIONS[event.key]
      if (direction !== undefined) {
        event.preventDefault()
        const next = moveGridFocus(cellsOf(), anchorId, direction)
        if (next === null) return
        setAnchorId(next)
        setSelectedIds(new Set([next]))
        return
      }

      if (event.key === 'Enter') {
        if (event.shiftKey || selectedIds.size === 0) return
        event.preventDefault()
        openSelection()
        return
      }

      if (
        (event.code === 'Space' || event.key === ' ') &&
        !event.shiftKey &&
        selectedIds.size === 1
      ) {
        const [onlyId] = selectedIds
        const hit = allOrderedIcons.find((icon) => icon.id === onlyId)
        if (isPlayableMediaItem(hit)) {
          event.preventDefault()
          hit!.open()
          return
        }
      }

      // removal of the selected aliases, guarded by the confirm dialog
      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (selectedIds.size === 0) return
        const aliasPaths = allOrderedIcons
          .filter((icon) => selectedIds.has(icon.id) && icon.alias && icon.path !== null)
          .map((icon) => icon.path!)
        if (aliasPaths.length === 0) return
        event.preventDefault()
        setConfirmRemove(aliasPaths)
        return
      }

      // type-ahead: printable runs within 800ms jump to the first label match
      if (event.key.length === 1) {
        const now = Date.now()
        const buf = now - typeAheadRef.current.at > 800 ? '' : typeAheadRef.current.text
        const next = (buf + event.key).toLowerCase()
        typeAheadRef.current = { text: next, at: now }
        const hit = allOrderedIcons.find((i) => i.title.toLowerCase().startsWith(next))
        if (hit) {
          event.preventDefault()
          setSelectedIds(new Set([hit.id]))
          setAnchorId(hit.id)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    menu,
    surfaceMenu,
    boxMenu,
    editingBoxId,
    selectedIds,
    anchorId,
    icons,
    allOrderedIcons,
    dialogOpen,
    confirmRemove,
    openStackId,
    openSelection,
    cellsOf,
    windowFocused,
    openIconProps,
    openDesktopProps,
    refreshRecents,
  ])

  // the dialogs' own Escape: the topmost one closes
  useEffect(() => {
    if (!dialogOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (wpCenterOpen) setWpCenterOpen(false)
      else if (propsTarget !== null) setPropsTarget(null)
      else if (desktopPropsOpen) setDesktopPropsOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dialogOpen, wpCenterOpen, propsTarget, desktopPropsOpen])

  // the glass surfaces' tone follows the WALLPAPER, not the app theme: the
  // desktop reads as one material, so over a dark wallpaper the bubble/dock/
  // todo card go dark-glass even when the app's chrome is in light mode
  // (a light-glass panel over a dark aurora reads as a washed-out slab and
  // its body text washes out with it). Published on the .home ancestor so
  // the fixed-position bubble/dock (siblings of the surface) share it.
  useEffect(() => {
    const home = surfaceRef.current?.closest('.home')
    if (!home) return
    home.setAttribute('data-wallpaper-tone', darkWallpaper ? 'dark' : 'light')
    window.aiOffice.setTitleBarDark?.(darkWallpaper)
    return () => {
      home.removeAttribute('data-wallpaper-tone')
      window.aiOffice.setTitleBarDark?.(false)
    }
  }, [darkWallpaper])

  // ── render ──

  /** the label color's two custom properties; a custom color always wins, a
   * dark wallpaper under '' flips the automatic ink to light (the theme pair
   * stays in charge over light art) */
  const labelStyle: CSSProperties | undefined = useMemo(() => {
    const ink = prefs.labelColor !== '' ? prefs.labelColor : darkWallpaper ? '#ffffff' : ''
    if (ink === '') return undefined
    return {
      '--desktop-label-ink': ink,
      '--desktop-label-scrim': labelScrimOf(ink),
    } as CSSProperties
  }, [prefs.labelColor, darkWallpaper])

  const filteredStackItems = useMemo(() => {
    const list = openStackItem?.stackItems ?? []
    const needle = stackFilter.trim().toLowerCase()
    if (!needle) return list
    return list.filter(
      (item) =>
        item.title.toLowerCase().includes(needle) || item.ext.toLowerCase().includes(needle),
    )
  }, [openStackItem, stackFilter])

  const stackPopoverStyle = useMemo<CSSProperties | undefined>(() => {
    if (!openStackItem) return undefined
    const vw = document.documentElement.clientWidth || 1200
    const vh = document.documentElement.clientHeight || 800
    const popW = Math.min(420, Math.max(260, vw - 24))
    const popH = Math.min(440, Math.max(200, vh - 132))
    const entry = resolved.find((candidate) => candidate.icon.id === openStackItem.id)
    if (!entry) {
      return { left: Math.round((vw - popW) / 2), top: 80, width: popW }
    }
    const surface = surfaceRef.current
    const rect = surface?.getBoundingClientRect()
    const tileViewportLeft = (rect?.left ?? 0) + entry.pos.x - (surface?.scrollLeft ?? 0)
    const tileViewportTop = (rect?.top ?? 0) + entry.pos.y
    const preferRight = tileViewportLeft + cellW + 8
    const left =
      preferRight + popW <= vw - 12
        ? preferRight
        : Math.max(12, Math.min(vw - popW - 12, tileViewportLeft - popW - 8))
    const maxTop = Math.max(12, vh - popH - 96)
    const top = Math.max(12, Math.min(maxTop, tileViewportTop))
    return { left, top, width: popW }
  }, [openStackItem, resolved, cellW, surfaceSize])

  const renderTile = (icon: DesktopItem): ReactNode => {
    if (icon.kind === 'file') return <FileBadge ext={icon.ext} size={64} />
    if (icon.kind === 'stack') {
      const members = icon.stackItems ?? []
      const lead = members[0]
      return (
        <span className={`desktop-stack-tile stack-cat-${icon.stackCategory ?? 'other'}`}>
          <span className="desktop-stack-layer layer-1" aria-hidden="true" />
          <span className="desktop-stack-layer layer-2" aria-hidden="true" />
          <span className="desktop-stack-face">
            <FileBadge ext={lead?.ext ?? ''} size={52} />
          </span>
          <span className="desktop-stack-count" aria-hidden="true">
            {members.length}
          </span>
        </span>
      )
    }
    if (icon.kind === 'folder') {
      if (icon.systemDrive) {
        return (
          <span className="desktop-tile desktop-tile-drive">
            {icon.id === 'sys-place:desktop' ? <OsDesktopGlyph /> : <DriveGlyph />}
          </span>
        )
      }
      return (
        <span className="desktop-tile desktop-tile-folder">
          <FolderGlyph />
        </span>
      )
    }
    return (
      <span className={`desktop-tile desktop-tile-${icon.tile}`}>
        {icon.tile === 'docs' && <DocsGlyph />}
        {icon.tile === 'sheets' && <SheetsGlyph />}
        {icon.tile === 'slides' && <SlidesGlyph />}
        {icon.tile === 'pdf' && <PdfGlyph />}
        {icon.tile === 'markdown' && <MarkdownGlyph />}
        {icon.tile === 'html' && <HtmlGlyph />}
        {icon.tile === 'whiteboard' && <WhiteboardGlyph />}
        {icon.tile === 'browser' && <BrowserGlyph />}
        {icon.tile === 'ask' && <SparkGlyph />}
        {icon.tile === 'templates' && <TemplatesGlyph />}
        {icon.tile === 'plugins' && <PlugGlyph />}
        {icon.tile === 'settings' && <GearGlyph />}
        {icon.tile === 'kb' && <KbGlyph />}
        {icon.tile === 'sessions' && <SessionsGlyph />}
        {icon.tile === 'butler' && <ButlerGlyph />}
        {icon.tile === 'player' && <PlayerGlyph />}
        {icon.tile === 'terminal' && <TerminalGlyph />}
        {icon.tile === 'computer' && <ComputerGlyph />}
      </span>
    )
  }

  /** the wallpaper backdrop: lifted to the Home root through the portal host
   * Home provides (so the whole window sits on it), or rendered in place when
   * the view stands alone. Null while Home's host node is committing. */
  const backdrop = (
    <div className="desktop-backdrop" ref={backdropRef} aria-hidden="true">
      <div className="desktop-wallpaper">
        {wallpaperLayers
          .filter((id) => id !== '' && wallpaperImages[id] !== undefined)
          .map((id) => {
            const src = wallpaperImages[id]
            if (src === undefined) return null
            return (
              <div
                key={id}
                className={id === wallpaperImageId ? 'active' : undefined}
                style={{
                  backgroundImage: `url("${src}")`,
                  ...WALLPAPER_FIT_STYLE[prefs.wallpaperFit],
                }}
              />
            )
          })}
      </div>
      {effectiveWallpaper === 'default' && (
        <>
          <div className="desktop-aurora desktop-aurora-a" />
          <div className="desktop-aurora desktop-aurora-b" />
          <div className="desktop-aurora desktop-aurora-c" />
          <div className="desktop-dots" />
        </>
      )}
      {showStarfield && <canvas ref={starfieldRef} className="desktop-starfield" />}
    </div>
  )

  const onSurfaceWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      if (event.deltaY === 0) return
      const now = Date.now()
      if (now - wheelZoomAtRef.current < WHEEL_ZOOM_THROTTLE_MS) return
      wheelZoomAtRef.current = now
      const curIdx = ICON_SIZE_ORDER.indexOf(prefs.iconSize)
      const step = event.deltaY < 0 ? 1 : -1
      const nextSize = ICON_SIZE_ORDER[clampInt(curIdx + step, 0, ICON_SIZE_ORDER.length - 1)]!
      if (nextSize !== prefs.iconSize) applyPrefs({ iconSize: nextSize })
      return
    }
    const surface = surfaceRef.current
    if (
      !surface ||
      surface.scrollWidth <= surface.clientWidth ||
      event.deltaX !== 0 ||
      event.deltaY === 0
    ) {
      return
    }
    event.preventDefault()
    surface.scrollLeft += event.deltaY
  }

  const dragSnapPos =
    drag !== null && freeLayout && !dragOverDock && hoverBoxId === null
      ? {
          x:
            DESKTOP_PAD_X +
            clampInt(Math.round((drag.x - DESKTOP_PAD_X) / cellW), 0, colsRef.current - 1) * cellW,
          y:
            DESKTOP_PAD_Y +
            clampInt(Math.round((drag.y - DESKTOP_PAD_Y) / cellH), 0, rowsRef.current - 1) * cellH,
        }
      : null

  const activeBoxMenuTarget = boxMenu ? boxes.find((b) => b.id === boxMenu.id) : undefined

  return (
    <main className={`content desktop-content icons-${prefs.iconSize}`} style={labelStyle}>
      {backdropHost
        ? createPortal(backdrop, backdropHost)
        : backdropHost === undefined
          ? backdrop
          : null}
      <div
        className={`desktop-surface${dragOver ? ' drag-over' : ''}`}
        ref={surfaceRef}
        onWheel={onSurfaceWheel}
        onPointerDown={(event) => {
          if (event.target !== event.currentTarget) return
          onSurfaceFocus?.()
          clearSubHoverTimer()
          setMenu(null)
          setSurfaceMenu(null)
          setSurfaceSub(null)
          setBoxMenu(null)
          setIconBoxSubOpen(false)
          setEditingBoxId(null)
          // only a left press on the empty surface arms the rubber band — a
          // press on an icon is the icon's own drag; the modifier the press
          // carries freezes the band's merge mode for its whole gesture
          if (event.button !== 0 || press !== null || marquee !== null) return
          const surface = surfaceRef.current
          if (!surface) return
          const rect = surface.getBoundingClientRect()
          const mode: MarqueeMergeMode = event.shiftKey
            ? 'add'
            : event.metaKey || event.ctrlKey
              ? 'toggle'
              : 'replace'
          setMarquee({
            pointerId: pointerIdOf(event),
            startX: event.clientX - rect.left + surface.scrollLeft,
            startY: event.clientY - rect.top,
            mode,
            base: selectedIds,
          })
        }}
        onContextMenu={(event) => {
          // only empty surface: an icon's own menu wins on the icon itself
          if (event.target !== event.currentTarget) return
          event.preventDefault()
          // a live rubber band owns the surface: the right-click finds a
          // gesture in progress, not a menu — nothing opens, nothing clears
          // (the band still commits on its own release)
          if (marqueeBand !== null) return
          onSurfaceFocus?.()
          clearSubHoverTimer()
          setSelectedIds(EMPTY_SELECTION)
          setAnchorId(null)
          setMenu(null)
          setBoxMenu(null)
          setIconBoxSubOpen(false)
          setEditingBoxId(null)
          setSurfaceMenu({ x: event.clientX + 2, y: event.clientY + 2 })
          setSurfaceSub(null)
        }}
        onDragEnter={onSurfaceDragEnter}
        onDragOver={onSurfaceDragOver}
        onDragLeave={onSurfaceDragLeave}
        onDrop={onSurfaceDrop}
      >
        {dragSnapPos !== null && (
          <div
            className="desktop-drop-ghost"
            aria-hidden="true"
            style={{
              left: dragSnapPos.x,
              top: dragSnapPos.y,
              width: cellW,
              height: cellH,
            }}
          />
        )}
        <ul
          className="desktop-icons"
          role="listbox"
          aria-label={s.desktopAria}
          style={
            resolvedGrid.totalCols > viewportCols
              ? { minWidth: `${DESKTOP_PAD_X * 2 + resolvedGrid.totalCols * cellW}px` }
              : undefined
          }
        >
          {resolved.map(({ icon, pos }, index) => {
            const dragging = drag !== null && drag.id === icon.id
            // the source cell stays put (dimmed) while the carried copy lives
            // in the body portal below — nothing in the surface's subtree
            // (overflow, transforms, a future z-index) can clip or cover the
            // icon mid-flight over the dock
            const style = { left: pos.x, top: pos.y }
            return (
              <li
                key={icon.id}
                className={`desktop-icon${dragging ? ' drag-source' : ''}${selectedIds.has(icon.id) ? ' selected' : ''}`}
                style={{ ...style, animationDelay: `${Math.min(index, 12) * 20}ms` }}
                role="presentation"
              >
                <div
                  ref={
                    icon.id === openStackId
                      ? (el) => {
                          stackOwnerRef.current = el
                        }
                      : undefined
                  }
                  className="desktop-icon-item"
                  role="option"
                  aria-selected={selectedIds.has(icon.id)}
                  aria-expanded={icon.kind === 'stack' ? openStackId === icon.id : undefined}
                  tabIndex={0}
                  aria-label={icon.title}
                  title={icon.kind === 'folder' ? (icon.path ?? icon.title) : icon.title}
                  onDragStart={(event) => event.preventDefault()}
                  onPointerDown={(event) => onIconPointerDown(event, icon, pos)}
                  onClick={(event) => {
                    if (icon.kind !== 'stack') return
                    if (event.shiftKey || event.metaKey || event.ctrlKey) return
                    if (Date.now() < dropGuardRef.current) return
                    icon.open()
                  }}
                  onDoubleClick={() => {
                    if (Date.now() < dropGuardRef.current) return
                    icon.open()
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    onSurfaceFocus?.()
                    clearSubHoverTimer()
                    // a right-click inside the selection keeps it (the menu
                    // acts on the whole set); one outside replaces it
                    if (!(selectedIds.has(icon.id) && selectedIds.size > 1)) {
                      setSelectedIds(new Set([icon.id]))
                      setAnchorId(icon.id)
                    }
                    setSurfaceMenu(null)
                    setSurfaceSub(null)
                    setBoxMenu(null)
                    setIconBoxSubOpen(false)
                    setMenu({ id: icon.id, x: event.clientX + 2, y: event.clientY + 2 })
                  }}
                >
                  {renderTile(icon)}
                  <span className="desktop-icon-label">{icon.title}</span>
                </div>
              </li>
            )
          })}
        </ul>
        {boxes.length > 0 && (
          <div className="desktop-boxes-layer">
            {boxes.map((box) => (
              <DesktopGroupBox
                key={box.id}
                box={box}
                items={boxItems.get(box.id) ?? []}
                iconScale={iconScale}
                labelStyle={labelStyle}
                strings={s}
                selectedIds={selectedIds}
                draggingId={drag?.id ?? null}
                isDropTarget={hoverBoxId === box.id}
                editingTitle={editingBoxId === box.id}
                stageBounds={{
                  width: surfaceSize.w || 1200,
                  height: surfaceSize.h || 800,
                }}
                renderTile={renderTile}
                onBringToFront={handleBringBoxToFront}
                onMoveCommit={handleBoxMoveCommit}
                onResizeCommit={handleBoxResizeCommit}
                onToggleCollapse={handleToggleBoxCollapse}
                onToggleLock={handleToggleBoxLock}
                onRenameStart={(id) => setEditingBoxId(id)}
                onRenameCommit={handleRenameBoxCommit}
                onRenameCancel={() => setEditingBoxId(null)}
                onBoxContextMenu={(id, clientX, clientY) => {
                  clearSubHoverTimer()
                  setMenu(null)
                  setSurfaceMenu(null)
                  setSurfaceSub(null)
                  setIconBoxSubOpen(false)
                  setBoxMenu({ id, x: clientX, y: clientY })
                }}
                onIconPointerDown={onIconPointerDown}
                onIconClick={(event, icon) => {
                  if (icon.kind !== 'stack') return
                  if (event.shiftKey || event.metaKey || event.ctrlKey) return
                  if (Date.now() < dropGuardRef.current) return
                  icon.open()
                }}
                onIconDoubleClick={(icon) => {
                  if (Date.now() < dropGuardRef.current) return
                  icon.open()
                }}
                onIconContextMenu={(event, icon) => {
                  onSurfaceFocus?.()
                  clearSubHoverTimer()
                  if (!(selectedIds.has(icon.id) && selectedIds.size > 1)) {
                    setSelectedIds(new Set([icon.id]))
                    setAnchorId(icon.id)
                  }
                  setSurfaceMenu(null)
                  setSurfaceSub(null)
                  setBoxMenu(null)
                  setIconBoxSubOpen(false)
                  setMenu({ id: icon.id, x: event.clientX + 2, y: event.clientY + 2 })
                }}
                onExternalDrop={handleBoxExternalDrop}
              />
            ))}
          </div>
        )}
        {marqueeBand !== null && (
          <div
            className="desktop-marquee"
            aria-hidden="true"
            style={{
              left: marqueeBand.x,
              top: marqueeBand.y,
              width: marqueeBand.w,
              height: marqueeBand.h,
            }}
          />
        )}
        {/* the carried icon's avatar: portaled to the body so nothing in the
         * surface's subtree can clip or stack over it while it flies to the
         * dock (43). drag.x/y are surface-relative; the avatar positions in
         * viewport px */}
        {drag !== null &&
          (() => {
            const icon = iconsRef.current.find((candidate) => candidate.id === drag.id)
            if (!icon) return null
            const surface = surfaceRef.current
            const rect = surface?.getBoundingClientRect()
            const x = (rect?.left ?? 0) + drag.x - (surface?.scrollLeft ?? 0)
            const y = (rect?.top ?? 0) + drag.y
            return createPortal(
              <div
                className="desktop-icon desktop-icon-avatar"
                role="presentation"
                style={
                  {
                    left: x,
                    top: y,
                    ...labelStyle,
                    '--desktop-icon-scale': String(iconScale),
                  } as CSSProperties
                }
              >
                <div className="desktop-icon-item">
                  {renderTile(icon)}
                  <span className="desktop-icon-label">{icon.title}</span>
                </div>
              </div>,
              document.body,
            )
          })()}
        {notice !== null && (
          <div className="desktop-notice" role="status">
            {notice}
          </div>
        )}
        {openStackItem !== null && (
          <div
            ref={stackPopoverRef}
            className="desktop-stack-popover"
            role="dialog"
            aria-label={openStackItem.title}
            style={stackPopoverStyle}
            onPointerDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.stopPropagation()}
          >
            <div className="desktop-stack-pop-head">
              <h3 className="desktop-stack-pop-title">
                <span>{openStackItem.title}</span>
                <span className="desktop-stack-pop-meta">
                  {s.stackItemCount.replace('{n}', String(openStackItem.stackItems?.length ?? 0))}
                </span>
              </h3>
              <button
                type="button"
                className="desktop-stack-pop-close"
                aria-label={s.wpClose}
                onClick={() => setOpenStackId(null)}
              >
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <path
                    d="M2 2l10 10M12 2L2 12"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
            <div className="desktop-stack-search-wrap">
              <input
                type="search"
                className="desktop-stack-search"
                placeholder={s.stackSearchPlaceholder}
                aria-label={s.stackSearchPlaceholder}
                value={stackFilter}
                onChange={(event) => setStackFilter(event.currentTarget.value)}
              />
            </div>
            <ul className="desktop-stack-list">
              {filteredStackItems.length === 0 ? (
                <li className="desktop-stack-empty">{s.stackEmptyMatch}</li>
              ) : (
                filteredStackItems.map((entry) => (
                  <li key={entry.id} className="desktop-stack-row">
                    <button
                      type="button"
                      className="desktop-stack-row-open"
                      title={entry.path ?? entry.title}
                      onClick={() => {
                        setOpenStackId(null)
                        entry.open()
                      }}
                    >
                      <span className="desktop-stack-row-icon">
                        <FileBadge ext={entry.ext} size={26} />
                      </span>
                      <span className="desktop-stack-row-name">{entry.title}</span>
                    </button>
                    {entry.path !== null && (
                      <div className="desktop-stack-row-actions">
                        {!entry.alias && (
                          <button
                            type="button"
                            className="desktop-stack-act"
                            title={s.menuPinToDesktop}
                            aria-label={s.menuPinToDesktop}
                            onClick={() => addAliases([entry.path!])}
                          >
                            <svg
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              aria-hidden="true"
                            >
                              <path
                                d="M5.5 2.5h5l-.8 4 2.3 2v1.2H8.6V14l-.6.6-.6-.6V9.7H4V8.5l2.3-2-.8-4Z"
                                stroke="currentColor"
                                strokeWidth="1.3"
                                strokeLinejoin="round"
                              />
                            </svg>
                          </button>
                        )}
                        <button
                          type="button"
                          className="desktop-stack-act"
                          title={s.menuReveal}
                          aria-label={s.menuReveal}
                          onClick={() =>
                            void (window.aiOffice as Partial<HomeApi>).revealPath?.(entry.path!)
                          }
                        >
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 16 16"
                            fill="none"
                            aria-hidden="true"
                          >
                            <path
                              d="M2.2 4.2a1.2 1.2 0 0 1 1.2-1.2h3l1.3 1.5h4.9a1.2 1.2 0 0 1 1.2 1.2v6.1a1.2 1.2 0 0 1-1.2 1.2H3.4a1.2 1.2 0 0 1-1.2-1.2V4.2Z"
                              stroke="currentColor"
                              strokeWidth="1.3"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </button>
                        {!entry.alias && (
                          <button
                            type="button"
                            className="desktop-stack-act"
                            title={s.menuHideFromDesktop}
                            aria-label={s.menuHideFromDesktop}
                            onClick={() => hideRecentPath(entry.path!)}
                          >
                            <svg
                              width="14"
                              height="14"
                              viewBox="0 0 16 16"
                              fill="none"
                              aria-hidden="true"
                            >
                              <path
                                d="M2 8s2.3-3.8 6-3.8c1.1 0 2.1.3 3 .9m2.3 1.7c.4.4.7.8.7 1.2 0 0-2.3 3.8-6 3.8-1 0-1.9-.3-2.7-.7M3 13 13 3"
                                stroke="currentColor"
                                strokeWidth="1.3"
                                strokeLinecap="round"
                              />
                            </svg>
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                ))
              )}
            </ul>
            <div className="desktop-stack-pop-foot">
              {openStackItem.stackCategory === 'recent' ? (
                <>
                  <button
                    type="button"
                    className="desktop-stack-foot-btn"
                    onClick={() => {
                      setOpenStackId(null)
                      applyPrefs({ recentsMode: 'spread' })
                    }}
                  >
                    {s.recentsSpread}
                  </button>
                  <button
                    type="button"
                    className="desktop-stack-foot-btn"
                    onClick={() => {
                      setOpenStackId(null)
                      applyPrefs({ recentsMode: 'off' })
                    }}
                  >
                    {s.menuHideAllRecents}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="desktop-stack-foot-btn"
                  onClick={() => {
                    setOpenStackId(null)
                    applyPrefs({ useStacks: false })
                  }}
                >
                  {s.menuUnstackAll}
                </button>
              )}
            </div>
          </div>
        )}
        {menu && !menuMulti && (
          <div
            className="folder-menu desktop-icon-menu"
            role="menu"
            ref={(el) => {
              menuRef.current = el
            }}
            onKeyDown={(event) => {
              handleMenuKeyDown(event, event.currentTarget, {
                openSub: null,
                onOpenSubmenu: () => {},
                onCloseSubmenu: () => {},
                onDismiss: () => {
                  menuTabDismissRef.current = true
                  setMenu(null)
                },
                dir: htmlDir(lang),
              })
            }}
          >
            <button
              role="menuitem"
              onClick={() => {
                setMenu(null)
                openIcon(menu.id)
              }}
            >
              {menuIcon?.kind === 'stack' ? s.menuOpenStack : s.menuOpen}
            </button>
            {menuIcon?.kind === 'stack' && menuIcon.stackCategory === 'recent' && (
              <>
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(null)
                    applyPrefs({ recentsMode: 'spread' })
                  }}
                >
                  {s.recentsSpread}
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(null)
                    applyPrefs({ recentsMode: 'off' })
                  }}
                >
                  {s.menuHideAllRecents}
                </button>
              </>
            )}
            {menuIcon?.kind === 'stack' && menuIcon.stackCategory !== 'recent' && (
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(null)
                  applyPrefs({ useStacks: false })
                }}
              >
                {s.menuUnstackAll}
              </button>
            )}
            {menuPath !== null && (
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(null)
                  if (menuPath !== null) {
                    void (window.aiOffice as Partial<HomeApi>).revealPath?.(menuPath)
                  }
                }}
              >
                {s.menuReveal}
              </button>
            )}
            {menuTerminalPath !== null && (
              <button
                role="menuitem"
                data-testid="desktop-icon-menu-open-terminal"
                onClick={() => {
                  setMenu(null)
                  onOpenTerminalAtPath?.(menuTerminalPath)
                }}
              >
                {s.menuOpenInTerminal}
              </button>
            )}
            {menuCanAddWorkspace && menuIcon?.path && (
              <button
                role="menuitem"
                data-testid="desktop-icon-menu-add-workspace"
                onClick={() => {
                  const targetPath = menuIcon.path!
                  setMenu(null)
                  void (window.aiOffice as Partial<HomeApi>)
                    .dropFolderRoots?.([targetPath])
                    .then(() => {
                      onAddedFolderRoot?.()
                    })
                }}
              >
                {s.menuAddToWorkspace}
              </button>
            )}
            {menuPropsIcon !== null && (
              <button role="menuitem" onClick={() => openIconProps(menuPropsIcon)}>
                {s.menuProps}
              </button>
            )}
            {canPinMenuIconToDock && (
              <button role="menuitem" onClick={pinMenuIconToDock}>
                {s.menuPinToDock}
              </button>
            )}
            {menuIcon !== undefined && menuIcon.kind !== 'widget' && (
              <>
                {menuOwnerBoxId !== null && (
                  <button role="menuitem" onClick={() => handleRemoveItemsFromBox([menu.id])}>
                    {s.menuRemoveFromBox}
                  </button>
                )}
                <div
                  className="desktop-icon-menu-row"
                  onMouseEnter={() => setIconBoxSubOpen(true)}
                  onMouseLeave={() => setIconBoxSubOpen(false)}
                >
                  <button
                    role="menuitem"
                    aria-haspopup="menu"
                    aria-expanded={iconBoxSubOpen}
                    onClick={() => setIconBoxSubOpen((open) => !open)}
                  >
                    {s.menuMoveToBox}
                  </button>
                  {iconBoxSubOpen && (
                    <div className="desktop-submenu" role="menu">
                      {menuTargetBoxes.map((box) => (
                        <button
                          key={box.id}
                          role="menuitem"
                          onClick={() => handleMoveItemsToBox(box.id, [menu.id])}
                        >
                          {box.title}
                        </button>
                      ))}
                      {menuTargetBoxes.length > 0 && <div className="row-menu-divider" />}
                      <button
                        role="menuitem"
                        onClick={() =>
                          createGroupBoxAction({
                            itemIds: [menu.id],
                          })
                        }
                      >
                        {s.menuNewGroupBox}
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
            {menuIcon?.kind === 'file' && !menuIcon.alias && menuIcon.path !== null && (
              <>
                <button
                  role="menuitem"
                  onClick={() => {
                    setMenu(null)
                    addAliases([menuIcon.path!])
                  }}
                >
                  {s.menuPinToDesktop}
                </button>
                <button role="menuitem" onClick={() => hideRecentPath(menuIcon.path!)}>
                  {s.menuHideFromDesktop}
                </button>
              </>
            )}
            {menuIcon !== undefined && menuIcon.alias && (
              <button role="menuitem" onClick={() => removeAlias(menuIcon)}>
                {s.menuRemove}
              </button>
            )}
            {menuIcon !== undefined && menuRootPath !== null && (
              // the retired tree's ⋯ entry, on the root's own icon: the
              // folder leaves the roots list (and the desktop with it);
              // the disk is never touched — removeFolderRoot's contract
              <button role="menuitem" onClick={() => removeFolderRoot(menuRootPath)}>
                {s.menuRemoveRoot}
              </button>
            )}
            <div className="row-menu-divider" />
            <button role="menuitem" onClick={() => resetPosition(menu.id)}>
              {s.menuReset}
            </button>
          </div>
        )}
        {menu && menuMulti && (
          <div
            className="folder-menu desktop-menu desktop-menu-multi"
            role="menu"
            ref={(el) => {
              menuRef.current = el
            }}
            onKeyDown={(event) => {
              handleMenuKeyDown(event, event.currentTarget, {
                openSub: null,
                onOpenSubmenu: () => {},
                onCloseSubmenu: () => {},
                onDismiss: () => {
                  menuTabDismissRef.current = true
                  setMenu(null)
                },
                dir: htmlDir(lang),
              })
            }}
          >
            <button
              role="menuitem"
              onClick={() => {
                setMenu(null)
                for (const icon of menuSelection) icon.open()
              }}
            >
              {s.menuOpen}
            </button>
            <button
              role="menuitem"
              onClick={() =>
                createGroupBoxAction({
                  itemIds: [...selectedIds],
                })
              }
            >
              {s.menuGroupIntoNewBox}
            </button>
            {menuFiles.length > 0 && (
              <button role="menuitem" onClick={() => applyStar(!menuAllStarred)}>
                {menuAllStarred ? s.menuUnstar : s.menuStar}
              </button>
            )}
            {menuPaths.length > 0 && (
              <button
                role="menuitem"
                onClick={() => {
                  setMenu(null)
                  const api = window.aiOffice as Partial<HomeApi>
                  for (const path of menuPaths) void api.revealPath?.(path)
                }}
              >
                {s.menuReveal}
              </button>
            )}
            <button
              role="menuitem"
              disabled={!menuAllAliases}
              aria-disabled={!menuAllAliases}
              onClick={() => {
                setMenu(null)
                setConfirmRemove(menuAliasPaths)
              }}
            >
              {s.menuRemove}
            </button>
            {!menuAllAliases && <div className="desktop-menu-hint">{s.menuRemoveAliasOnly}</div>}
            {menuAskPaths.length > 0 && (
              <button
                role="menuitem"
                disabled={menuAskPaths.length > MAX_SCOPE_PATHS}
                aria-disabled={menuAskPaths.length > MAX_SCOPE_PATHS}
                onClick={() => {
                  if (menuAskPaths.length > MAX_SCOPE_PATHS) return
                  setMenu(null)
                  onAskAboutPaths(menuAskPaths)
                }}
              >
                {s.menuAskAi}
              </button>
            )}
            {menuAskPaths.length > MAX_SCOPE_PATHS && (
              <div className="desktop-menu-hint">
                {s.menuAskAiLimit.replace('{n}', String(MAX_SCOPE_PATHS))}
              </div>
            )}
          </div>
        )}
        {surfaceMenu && (
          <div
            className="folder-menu desktop-menu"
            role="menu"
            aria-label={s.navDesktop}
            ref={(el) => {
              surfaceMenuRef.current = el
            }}
            onMouseMove={(event) => {
              lastMenuPointerRef.current = { x: event.clientX, y: event.clientY }
            }}
            onMouseLeave={() => clearSubHoverTimer()}
            onKeyDown={(event) => {
              handleMenuKeyDown(event, event.currentTarget, {
                openSub: surfaceSub,
                onOpenSubmenu: (sub) => setSurfaceSub(sub),
                onCloseSubmenu: () => setSurfaceSub(null),
                onDismiss: () => {
                  menuTabDismissRef.current = true
                  clearSubHoverTimer()
                  setSurfaceMenu(null)
                  setSurfaceSub(null)
                },
                dir: htmlDir(lang),
              })
            }}
          >
            <div
              className="desktop-menu-row"
              onMouseEnter={(event) =>
                scheduleSubmenu('new', { x: event.clientX, y: event.clientY })
              }
            >
              <button
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={surfaceSub === 'new'}
                data-submenu="new"
                onClick={() => {
                  clearSubHoverTimer()
                  setSurfaceSub(surfaceSub === 'new' ? null : 'new')
                }}
              >
                {s.menuNew}
              </button>
              {surfaceSub === 'new' && (
                <div
                  className="desktop-submenu"
                  role="menu"
                  ref={(el) => {
                    submenuElRef.current = el
                  }}
                  onMouseEnter={() => clearSubHoverTimer()}
                >
                  {NEW_DOCUMENT_ACTIONS.map(({ action, labelKey }) => (
                    <button key={action} role="menuitem" onClick={() => createDocument(action)}>
                      {s[labelKey]}
                    </button>
                  ))}
                  <div className="row-menu-divider" />
                  <button
                    role="menuitem"
                    onClick={() => {
                      clearSubHoverTimer()
                      setSurfaceMenu(null)
                      setSurfaceSub(null)
                      onNewFolder()
                    }}
                  >
                    {s.menuNewFolder}
                  </button>
                  <button
                    role="menuitem"
                    onClick={() =>
                      createGroupBoxAction({
                        clientX: surfaceMenu.x,
                        clientY: surfaceMenu.y,
                      })
                    }
                  >
                    {s.menuNewGroupBox}
                  </button>
                </div>
              )}
            </div>
            <div
              className="desktop-menu-row"
              onMouseEnter={(event) =>
                scheduleSubmenu('sort', { x: event.clientX, y: event.clientY })
              }
            >
              <button
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={surfaceSub === 'sort'}
                data-submenu="sort"
                onClick={() => {
                  clearSubHoverTimer()
                  setSurfaceSub(surfaceSub === 'sort' ? null : 'sort')
                }}
              >
                {s.menuSort}
              </button>
              {surfaceSub === 'sort' && (
                <div
                  className="desktop-submenu"
                  role="menu"
                  ref={(el) => {
                    submenuElRef.current = el
                  }}
                  onMouseEnter={() => clearSubHoverTimer()}
                >
                  {SORT_MODE_ITEMS.map(({ mode, labelKey }) => (
                    <button
                      key={mode}
                      role="menuitem"
                      className={prefs.sortMode === mode ? 'checked' : undefined}
                      onClick={() => {
                        clearSubHoverTimer()
                        setSurfaceMenu(null)
                        setSurfaceSub(null)
                        applyPrefs({ sortMode: mode })
                      }}
                    >
                      {s[labelKey]}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div
              className="desktop-menu-row"
              onMouseEnter={(event) =>
                scheduleSubmenu('view', { x: event.clientX, y: event.clientY })
              }
            >
              <button
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={surfaceSub === 'view'}
                data-submenu="view"
                onClick={() => {
                  clearSubHoverTimer()
                  setSurfaceSub(surfaceSub === 'view' ? null : 'view')
                }}
              >
                {s.menuView}
              </button>
              {surfaceSub === 'view' && (
                <div
                  className="desktop-submenu"
                  role="menu"
                  ref={(el) => {
                    submenuElRef.current = el
                  }}
                  onMouseEnter={() => clearSubHoverTimer()}
                >
                  <div className="desktop-submenu-label">{s.iconSizeLabel}</div>
                  {ICON_SIZE_ITEMS.map(({ size, labelKey }) => (
                    <button
                      key={size}
                      role="menuitem"
                      className={prefs.iconSize === size ? 'checked' : undefined}
                      onClick={() => {
                        clearSubHoverTimer()
                        setSurfaceMenu(null)
                        setSurfaceSub(null)
                        applyPrefs({ iconSize: size })
                      }}
                    >
                      {s[labelKey]}
                    </button>
                  ))}
                  <div className="row-menu-divider" />
                  <button
                    role="menuitem"
                    className={useStacks ? 'checked' : undefined}
                    onClick={() => {
                      clearSubHoverTimer()
                      setSurfaceMenu(null)
                      setSurfaceSub(null)
                      applyPrefs({ useStacks: !useStacks })
                    }}
                  >
                    {s.viewUseStacks}
                  </button>
                  <button
                    role="menuitem"
                    data-testid="desktop-view-show-drives"
                    className={prefs.showSystemDrivesOnDesktop === true ? 'checked' : undefined}
                    onClick={() => {
                      clearSubHoverTimer()
                      setSurfaceMenu(null)
                      setSurfaceSub(null)
                      applyPrefs({
                        showSystemDrivesOnDesktop: !(prefs.showSystemDrivesOnDesktop === true),
                      })
                    }}
                  >
                    {s.viewShowSystemDrives}
                  </button>
                  <div className="row-menu-divider" />
                  <div className="desktop-submenu-label">{s.viewRecentsLabel}</div>
                  {RECENTS_MODE_ITEMS.map(({ mode, labelKey }) => (
                    <button
                      key={mode}
                      role="menuitem"
                      className={recentsMode === mode ? 'checked' : undefined}
                      onClick={() => {
                        clearSubHoverTimer()
                        setSurfaceMenu(null)
                        setSurfaceSub(null)
                        applyPrefs({ recentsMode: mode })
                      }}
                    >
                      {s[labelKey]}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="row-menu-divider" />
            <button
              role="menuitem"
              onMouseEnter={(event) =>
                scheduleSubmenu(null, { x: event.clientX, y: event.clientY })
              }
              onClick={refreshRecents}
            >
              {s.menuRefresh}
            </button>
            {/* the retired sidebar tree's + button: adding a folder root is
                the surface's own verb now, next to the refresh it reloads */}
            <button
              role="menuitem"
              onMouseEnter={(event) =>
                scheduleSubmenu(null, { x: event.clientX, y: event.clientY })
              }
              onClick={addFolderRoot}
            >
              {s.menuAddFolder}
            </button>
            <button
              role="menuitem"
              onMouseEnter={(event) =>
                scheduleSubmenu(null, { x: event.clientX, y: event.clientY })
              }
              onClick={() =>
                createGroupBoxAction({
                  clientX: surfaceMenu.x,
                  clientY: surfaceMenu.y,
                })
              }
            >
              {s.menuNewGroupBox}
            </button>
            <button
              role="menuitem"
              data-testid="desktop-menu-open-terminal"
              onMouseEnter={(event) =>
                scheduleSubmenu(null, { x: event.clientX, y: event.clientY })
              }
              onClick={() => {
                clearSubHoverTimer()
                setSurfaceMenu(null)
                setSurfaceSub(null)
                onOpenTerminalAtPath?.()
              }}
            >
              {s.menuOpenTerminal}
            </button>
            <button
              role="menuitem"
              onMouseEnter={(event) =>
                scheduleSubmenu(null, { x: event.clientX, y: event.clientY })
              }
              onClick={openWallpaperCenter}
            >
              {s.menuWallpaper}
            </button>
            {freeLayout && (
              <button
                role="menuitem"
                disabled={Object.keys(positions).length === 0}
                aria-disabled={Object.keys(positions).length === 0}
                onMouseEnter={(event) =>
                  scheduleSubmenu(null, { x: event.clientX, y: event.clientY })
                }
                onClick={tidyUpDesktop}
              >
                {s.menuTidyUp}
              </button>
            )}
            <div className="row-menu-divider" />
            <button
              role="menuitem"
              onMouseEnter={(event) =>
                scheduleSubmenu(null, { x: event.clientX, y: event.clientY })
              }
              onClick={openDesktopProps}
            >
              {s.menuProps}
            </button>
          </div>
        )}
        {boxMenu && activeBoxMenuTarget && (
          <div
            className="folder-menu desktop-menu desktop-box-menu"
            role="menu"
            aria-label={activeBoxMenuTarget.title}
            data-testid="desktop-box-menu"
            ref={(el) => {
              boxMenuRef.current = el
            }}
            onKeyDown={(event) => {
              handleMenuKeyDown(event, event.currentTarget, {
                openSub: null,
                onOpenSubmenu: () => {},
                onCloseSubmenu: () => {},
                onDismiss: () => {
                  menuTabDismissRef.current = true
                  setBoxMenu(null)
                },
                dir: htmlDir(lang),
              })
            }}
          >
            <button
              role="menuitem"
              onClick={() => {
                const targetId = activeBoxMenuTarget.id
                setBoxMenu(null)
                setEditingBoxId(targetId)
              }}
            >
              {s.boxRename}
            </button>
            <button role="menuitem" onClick={() => handleToggleBoxCollapse(activeBoxMenuTarget.id)}>
              {activeBoxMenuTarget.collapsed ? s.boxExpand : s.boxCollapse}
            </button>
            <button role="menuitem" onClick={() => handleToggleBoxLock(activeBoxMenuTarget.id)}>
              {activeBoxMenuTarget.locked ? s.boxUnlock : s.boxLock}
            </button>
            <div className="row-menu-divider" />
            <div className="desktop-box-color-row" role="group" aria-label={s.boxColor}>
              {DESKTOP_BOX_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className="desktop-box-swatch"
                  data-box-color={color}
                  aria-label={color}
                  aria-pressed={activeBoxMenuTarget.color === color}
                  onClick={() => {
                    handleBoxColorChange(activeBoxMenuTarget.id, color)
                    setBoxMenu(null)
                  }}
                />
              ))}
            </div>
            <div className="row-menu-divider" />
            <button role="menuitem" onClick={() => handleDissolveBox(activeBoxMenuTarget.id)}>
              {s.boxDissolve}
            </button>
          </div>
        )}
      </div>
      <DesktopWidgetsHub
        lang={lang}
        onOpenButler={onOpenButler}
        onPinnedCountChange={setExtraWidgetCount}
      />
      {propsTarget !== null && (
        <Suspense fallback={null}>
          <IconPropsDialog
            key={propsTarget.path}
            target={propsTarget}
            lang={lang}
            strings={s}
            onClose={() => setPropsTarget(null)}
          />
        </Suspense>
      )}
      {desktopPropsOpen && (
        <Suspense fallback={null}>
          <DesktopPropsDialog
            strings={s}
            fileCount={icons.reduce(
              (sum, icon) =>
                sum +
                (icon.kind === 'file'
                  ? 1
                  : icon.kind === 'stack'
                    ? (icon.stackItems?.length ?? 0)
                    : 0),
              0,
            )}
            folderCount={icons.filter((icon) => icon.kind === 'folder').length}
            recentsMode={recentsMode}
            useStacks={useStacks}
            hiddenRecentsCount={prefs.hiddenRecentPaths?.length ?? 0}
            onChangeRecentsMode={(mode) => applyPrefs({ recentsMode: mode })}
            onToggleUseStacks={(next) => applyPrefs({ useStacks: next })}
            onRestoreHiddenRecents={restoreHiddenRecents}
            onClose={() => setDesktopPropsOpen(false)}
            onOpenSettings={() => onOpenSettings({ section: 'desktop' })}
          />
        </Suspense>
      )}
      {wpCenterOpen && (
        <Suspense fallback={null}>
          <DesktopWallpaperCenter
            strings={s}
            prefs={prefs}
            applyPrefs={applyPrefs}
            applyWallpaper={applyWallpaper}
            wallpaperImages={wallpaperImages}
            fitApplies={fitApplies}
            onClose={() => setWpCenterOpen(false)}
          />
        </Suspense>
      )}
      {confirmRemove !== null && (
        <div
          className="desktop-confirm-overlay"
          onClick={(event) => {
            if (event.target === event.currentTarget) setConfirmRemove(null)
          }}
        >
          <div
            className="desktop-confirm"
            role="dialog"
            aria-modal="true"
            aria-label={s.confirmRemoveTitle}
            onClick={(event) => event.stopPropagation()}
          >
            <h3>{s.confirmRemoveTitle}</h3>
            <p>
              {confirmRemove.length === 1
                ? s.confirmRemoveOne.replace('{name}', baseNameOf(confirmRemove[0]!))
                : s.confirmRemoveMany.replace('{n}', String(confirmRemove.length))}
            </p>
            {confirmRemove.length > 1 && (
              <ul className="desktop-confirm-list">
                {confirmRemove.slice(0, 6).map((path) => (
                  <li key={path}>{baseNameOf(path)}</li>
                ))}
                {confirmRemove.length > 6 && (
                  <li>{s.confirmRemoveMore.replace('{n}', String(confirmRemove.length - 6))}</li>
                )}
              </ul>
            )}
            <div className="desktop-confirm-buttons">
              <button autoFocus onClick={() => setConfirmRemove(null)}>
                {s.dialogCancel}
              </button>
              <button
                className="danger"
                onClick={() => {
                  const paths = confirmRemove
                  setConfirmRemove(null)
                  removeAliases(paths)
                }}
              >
                {s.dialogRemove}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
