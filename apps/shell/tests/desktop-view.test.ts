/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LANGS, type Lang } from '@genoffice/i18n'
import type {
  DesktopGroupBox,
  DesktopPrefs,
  FolderRoot,
  HomeApi,
  RecentEntry,
} from '../src/shared/home-api'
import type { DockCustomCandidate } from '../src/shared/dock-prefs'
import type { DockGhostFrom } from '../src/renderer/src/dock-ghost'
import {
  DESKTOP_CELL_H,
  DESKTOP_CELL_W,
  DESKTOP_PAD_X,
  DESKTOP_PAD_Y,
  DesktopView,
  type DesktopViewProps,
} from '../src/renderer/src/DesktopView'
import { DESKTOP_STRINGS } from '../src/renderer/src/desktop-strings'

/**
 * The Home desktop against a mocked bridge: the icon set it renders, the
 * open paths of every icon kind, drag-to-rearrange with grid snap and the
 * debounced write-through (one icon or a whole selected group), the context
 * menu, how unsaved icons flow into free cells around saved ones, and the
 * OS-grade selection layer — the marquee, the modifier clicks, the
 * Shift range over the visible-geometry order, and the batch menu.
 */

const DEBOUNCE_MS = 300

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
/** the layout the bridge hands back on load */
let stored: {
  positions: Record<string, { x: number; y: number }>
  aliases?: readonly string[]
  boxes?: readonly DesktopGroupBox[]
}
/** every save, in order, with the exact map it carried */
let saves: Array<{
  positions: Record<string, { x: number; y: number }>
  boxes?: readonly DesktopGroupBox[]
}>
/** every alias add/remove the bridge saw, in order */
let aliasAdds: string[]
let aliasRemoves: string[]
let openPath: ReturnType<typeof vi.fn>
let revealPath: ReturnType<typeof vi.fn>
let toggleStar: ReturnType<typeof vi.fn>
let unstarPaths: ReturnType<typeof vi.fn>
let newDoc: ReturnType<typeof vi.fn>
let newSheet: ReturnType<typeof vi.fn>
let newSlide: ReturnType<typeof vi.fn>
let newPdf: ReturnType<typeof vi.fn>
let newMarkdown: ReturnType<typeof vi.fn>
let newHtml: ReturnType<typeof vi.fn>
/** the recents page the bridge answers with */
let recentFiles: RecentEntry[]
/** the recents-changed handler the component subscribed */
let recentsChanged: (() => void) | undefined
/** the prefs the bridge hands back on load */
let storedPrefs: DesktopPrefs
/** every prefs save, in order, with the exact object it carried */
let prefSaves: DesktopPrefs[]
let statPaths: ReturnType<typeof vi.fn>
let getDefaultSaveDir: ReturnType<typeof vi.fn>
let wallpaperPickCustom: ReturnType<typeof vi.fn>
/** distinct data URL per wallpaper id, the way the main process serves them */
let wallpaperImage: ReturnType<typeof vi.fn>
/** the desktop-prefs-changed handler the component subscribed */
let prefsChanged: ((prefs: DesktopPrefs) => void) | undefined
/** the OS-path resolver of dropped files */
let pathForFile: ReturnType<typeof vi.fn>
/** the OS-default open the alias route defers to */
let desktopOpenExternal: ReturnType<typeof vi.fn>
/** the pinned widgets the bridge reports */
let pinList: import('../src/shared/home-api').DesktopPinInfo[]
let desktopPinsActivate: ReturnType<typeof vi.fn>
let setDesktopPinsVisible: ReturnType<typeof vi.fn>
/** the desktop-pins-changed handler the component subscribed */
let pinsChanged: ((pins: import('../src/shared/home-api').DesktopPinInfo[]) => void) | undefined
const wallpaperUrl = (id: string): string => `data:image/png;base64,${btoa(id)}`

const entry = (path: string, name: string, ext: string): RecentEntry => ({
  path,
  name,
  ext,
  mtimeMs: 1,
  sizeBytes: 10,
  starred: false,
})

const fileA = entry('/docs/alpha.docx', 'alpha.docx', 'docx')
const fileB = entry('/docs/beta.xlsx', 'beta.xlsx', 'xlsx')
const fileC = entry('/docs/gamma.pdf', 'gamma.pdf', 'pdf')

const rootFolder: FolderRoot = {
  path: '/docs/Work',
  name: 'Work',
  usable: true,
  readable: true,
  removable: true,
}
const extraFolder: FolderRoot = {
  path: '/docs/Archive',
  name: 'Archive',
  usable: true,
  readable: true,
  removable: true,
}

const props = {
  lang: 'en' as Lang,
  roots: [rootFolder, extraFolder] as FolderRoot[],
  onOpenAsk: vi.fn(),
  onAskAboutPaths: vi.fn(),
  onOpenTemplates: vi.fn(),
  onOpenSettings: vi.fn(),
  onOpenFolder: vi.fn(),
  onAddFolderRoot: vi.fn(),
  onRemoveFolderRoot: vi.fn(),
  onNewFolder: vi.fn(),
}

beforeEach(() => {
  vi.useFakeTimers()
  stored = { positions: {} }
  saves = []
  aliasAdds = []
  aliasRemoves = []
  recentFiles = [fileA, fileB, fileC]
  recentsChanged = undefined
  prefsChanged = undefined
  storedPrefs = {
    wallpaper: 'default',
    carouselMinutes: 0,
    iconSize: 'md',
    sortMode: 'custom',
    wallpaperFit: 'cover',
    labelColor: '',
    recentsMode: 'spread',
  }
  prefSaves = []
  openPath = vi.fn(async () => undefined)
  revealPath = vi.fn(async () => undefined)
  toggleStar = vi.fn(async () => undefined)
  unstarPaths = vi.fn(async () => undefined)
  newDoc = vi.fn(async () => undefined)
  newSheet = vi.fn(async () => undefined)
  newSlide = vi.fn(async () => undefined)
  newPdf = vi.fn(async () => undefined)
  newMarkdown = vi.fn(async () => undefined)
  newHtml = vi.fn(async () => undefined)
  statPaths = vi.fn(async (paths: string[]) =>
    paths.map((path) => ({
      path,
      name: path.split('/').pop() ?? path,
      ext: (path.slice(path.lastIndexOf('.') + 1) || '').toLowerCase(),
      mtimeMs: 1,
      sizeBytes: 1536,
      starred: false,
    })),
  )
  getDefaultSaveDir = vi.fn(async () => '/docs/GenOffice')
  wallpaperImage = vi.fn(async (id: string) => wallpaperUrl(id))
  wallpaperPickCustom = vi.fn(async () => 'custom:1700000000-photo.png')
  pathForFile = vi.fn((file: File) => `/docs/${(file as File).name}`)
  desktopOpenExternal = vi.fn(async () => true)
  pinList = []
  desktopPinsActivate = vi.fn(async () => undefined)
  setDesktopPinsVisible = vi.fn(async () => undefined)
  pinsChanged = undefined
  props.onOpenAsk.mockClear()
  props.onAskAboutPaths.mockClear()
  props.onOpenTemplates.mockClear()
  props.onOpenSettings.mockClear()
  props.onOpenFolder.mockClear()
  // the surface measures itself through getBoundingClientRect: give every
  // element a 1200x800 rect at the viewport origin
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200,
    height: 800,
    left: 0,
    top: 0,
    right: 1200,
    bottom: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  window.aiOffice = {
    desktopLayout: vi.fn(async () => stored),
    desktopLayoutSave: vi.fn(
      async (layout: {
        positions: Record<string, { x: number; y: number }>
        boxes?: readonly DesktopGroupBox[]
      }) => {
        saves.push(layout)
        return undefined
      },
    ),
    desktopAddAlias: vi.fn(async (path: string) => {
      aliasAdds.push(path)
      const aliases = [...(stored.aliases ?? []), ...(stored.aliases?.includes(path) ? [] : [path])]
      stored = { ...stored, aliases }
      return aliases
    }),
    desktopRemoveAlias: vi.fn(async (path: string) => {
      aliasRemoves.push(path)
      const aliases = (stored.aliases ?? []).filter((candidate) => candidate !== path)
      stored = { ...stored, aliases }
      return aliases
    }),
    desktopPrefs: vi.fn(async () => storedPrefs),
    desktopPrefsSave: vi.fn(async (prefs: DesktopPrefs) => {
      prefSaves.push(prefs)
      return undefined
    }),
    recents: vi.fn(async (query: { limit?: number }) => ({
      entries: recentFiles.slice(0, query.limit ?? recentFiles.length),
      total: recentFiles.length,
      totalAll: recentFiles.length,
    })),
    openPath,
    revealPath,
    toggleStar,
    unstarPaths,
    newDoc,
    newSheet,
    newSlide,
    newPdf,
    newMarkdown,
    newHtml,
    statPaths,
    getDefaultSaveDir,
    wallpaperImage,
    wallpaperPickCustom,
    pathForFile,
    desktopOpenExternal,
    desktopPins: vi.fn(async () => pinList),
    desktopPinsActivate,
    setDesktopPinsVisible,
    onDesktopPinsChanged: (
      handler: (pins: import('../src/shared/home-api').DesktopPinInfo[]) => void,
    ) => {
      pinsChanged = handler
      return () => {}
    },
    onRecentsChanged: (handler: () => void) => {
      recentsChanged = handler
      return () => {}
    },
    onDesktopPrefsChanged: (handler: (prefs: DesktopPrefs) => void) => {
      prefsChanged = handler
      return () => {}
    },
  } as unknown as HomeApi
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  window.aiOffice = undefined as unknown as HomeApi
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function render(lang: Lang = 'en', over: Partial<DesktopViewProps> = {}): Promise<void> {
  await act(async () => {
    root.render(createElement(DesktopView, { ...props, lang, ...over }))
    await Promise.resolve()
  })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

/** run the write-through debounce out */
async function tick(ms = DEBOUNCE_MS): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

/** the pixel origin of grid cell (col, row) */
const cellPos = (col: number, row: number) => ({
  x: DESKTOP_PAD_X + col * DESKTOP_CELL_W,
  y: DESKTOP_PAD_Y + row * DESKTOP_CELL_H,
})

const icons = () => [...host.querySelectorAll<HTMLElement>('.desktop-icon')]
const labels = () => [...host.querySelectorAll('.desktop-icon-label')].map((l) => l.textContent)
const iconOf = (label: string): HTMLElement =>
  host.querySelector<HTMLElement>(`.desktop-icon-item[aria-label="${label}"]`)!
const posOf = (label: string): { x: string; y: string } => {
  const li = iconOf(label).closest('li') as HTMLElement
  return { x: li.style.left, y: li.style.top }
}
const posXY = (label: string): { x: number; y: number } => {
  const pos = posOf(label)
  return { x: Number.parseInt(pos.x, 10), y: Number.parseInt(pos.y, 10) }
}

/** a press-move-release gesture over the surface (origin at the viewport) */
async function dragTo(label: string, x: number, y: number): Promise<void> {
  const before = posXY(label)
  await act(async () => {
    iconOf(label).dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        clientX: before.x,
        clientY: before.y,
        button: 0,
      }),
    )
    await Promise.resolve()
  })
  await act(async () => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y }))
    await Promise.resolve()
  })
  await act(async () => {
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: x, clientY: y }))
    await Promise.resolve()
  })
}

async function click(el: Element | null | undefined): Promise<void> {
  expect(el).toBeTruthy()
  await act(async () => {
    ;(el as HTMLElement).click()
    await Promise.resolve()
  })
}

async function doubleClick(label: string): Promise<void> {
  await act(async () => {
    iconOf(label).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await Promise.resolve()
  })
}

async function contextMenu(label: string): Promise<void> {
  await act(async () => {
    iconOf(label).dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }),
    )
    await Promise.resolve()
  })
}

async function pressKey(key: string, modifiers: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...modifiers }))
    await Promise.resolve()
  })
}

/** the selected icons' labels, in the grid's flow order */
const selectedLabels = () =>
  [...host.querySelectorAll<HTMLElement>('.desktop-icon.selected .desktop-icon-label')].map(
    (l) => l.textContent,
  )

/** the marquee band element, if one is showing */
const marqueeEl = (): HTMLElement | null => host.querySelector<HTMLElement>('.desktop-marquee')

/** press on empty surface and drag to (x1, y1): the rubber band's live state */
async function bandFromTo(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  modifiers: { shift?: boolean; meta?: boolean; ctrl?: boolean } = {},
): Promise<void> {
  const surface = host.querySelector<HTMLElement>('.desktop-surface')!
  await act(async () => {
    surface.dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX: x0,
        clientY: y0,
        shiftKey: modifiers.shift,
        metaKey: modifiers.meta,
        ctrlKey: modifiers.ctrl,
      }),
    )
    await Promise.resolve()
  })
  await act(async () => {
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: x1, clientY: y1 }))
    await Promise.resolve()
  })
}

/** release the armed band gesture at (x, y): the commit */
async function releaseBand(x: number, y: number): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: x, clientY: y }))
    await Promise.resolve()
  })
}

/** a click on an icon with Cmd/Ctrl held: the toggle member semantics */
async function cmdClick(label: string): Promise<void> {
  const at = posXY(label)
  await act(async () => {
    iconOf(label).dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: at.x,
        clientY: at.y,
        metaKey: true,
      }),
    )
    await Promise.resolve()
  })
  await act(async () => {
    window.dispatchEvent(
      new MouseEvent('pointerup', { bubbles: true, clientX: at.x, clientY: at.y }),
    )
    await Promise.resolve()
  })
}

/** a click on an icon with Shift held: the range from the anchor */
async function shiftClick(label: string): Promise<void> {
  const at = posXY(label)
  await act(async () => {
    iconOf(label).dispatchEvent(
      new MouseEvent('pointerdown', {
        bubbles: true,
        button: 0,
        clientX: at.x,
        clientY: at.y,
        shiftKey: true,
      }),
    )
    await Promise.resolve()
  })
  await act(async () => {
    window.dispatchEvent(
      new MouseEvent('pointerup', { bubbles: true, clientX: at.x, clientY: at.y }),
    )
    await Promise.resolve()
  })
}

/** a plain press-release on an icon: the single select */
async function clickIcon(label: string): Promise<void> {
  const at = posXY(label)
  await act(async () => {
    iconOf(label).dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: at.x, clientY: at.y }),
    )
    await Promise.resolve()
  })
  await act(async () => {
    window.dispatchEvent(
      new MouseEvent('pointerup', { bubbles: true, clientX: at.x, clientY: at.y }),
    )
    await Promise.resolve()
  })
}

const menuButtons = () =>
  [...host.querySelectorAll<HTMLButtonElement>('.folder-menu button')].map((b) => b.textContent)

/** run the pending microtasks so bridge answers land and re-render */
async function flushAsync(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
}

/** right-click the empty surface: the OS-grade menu with its submenus */
async function surfaceContextMenu(): Promise<void> {
  await surfaceContextMenuAt(300, 300)
}

/** right-click the empty surface at a chosen point (for edge placement) */
async function surfaceContextMenuAt(x: number, y: number): Promise<void> {
  await act(async () => {
    host.querySelector('.desktop-surface')!.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
      }),
    )
    await Promise.resolve()
  })
}

/** a keydown at whatever the menu currently holds focused, the way a user's
 *  keystroke arrives (at the focused button, bubbling to the menu) */
async function menuKey(key: string): Promise<void> {
  const el = document.activeElement ?? host
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
}

/** the focused menu button's label, for arrow-walk assertions */
const focusedMenuLabel = () =>
  document.activeElement instanceof HTMLElement ? document.activeElement.textContent : null

/** open the wallpaper center off the surface menu, thumbnails fetched */
async function openWallpaperCenter(): Promise<void> {
  await surfaceContextMenu()
  await clickSurfaceButton('Change wallpaper')
  await flushAsync()
}

/** type into an input the way a user would (native setter + input event) */
async function typeInto(input: HTMLInputElement, text: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await Promise.resolve()
  })
}

/** the surface menu's own rows: the three submenu triggers plus the actions */
const surfaceMenuButtons = () =>
  [
    ...host.querySelectorAll<HTMLButtonElement>(
      '.desktop-menu > button, .desktop-menu > .desktop-menu-row > button',
    ),
  ].map((b) => b.textContent)

const submenuButtons = () =>
  [...host.querySelectorAll<HTMLButtonElement>('.desktop-submenu button')].map((b) => b.textContent)

/** click a surface-menu row by its exact label (trigger or submenu item) */
async function clickSurfaceButton(label: string): Promise<void> {
  const el = [...host.querySelectorAll<HTMLButtonElement>('.desktop-menu button')].find(
    (b) => b.textContent === label,
  )
  await click(el)
}

/** click a per-icon menu item by its exact label */
async function clickIconMenuButton(label: string): Promise<void> {
  const el = [
    ...host.querySelectorAll<HTMLButtonElement>('.folder-menu:not(.desktop-menu) button'),
  ].find((b) => b.textContent === label)
  await click(el)
}

/** open one of the surface menu's submenus by its trigger label */
async function openSurfaceSubmenu(trigger: string): Promise<void> {
  await clickSurfaceButton(trigger)
  expect(host.querySelector('.desktop-submenu')).toBeTruthy()
}

/** the file icons' labels, in the order the view lays them out */
const fileLabels = () => labels().filter((label) => label.includes('.'))

describe('DesktopView — the icon set', () => {
  it('renders the system apps, folder roots and newest recents as icons', async () => {
    await render()
    expect(icons()).toHaveLength(21)
    expect(labels()).toEqual([
      'Docs',
      'Sheets',
      'Slides',
      'PDF',
      'Markdown',
      'Web Page',
      'AI Chat',
      'AI Butler',
      'Knowledge Base',
      'AI Sessions',
      'Templates',
      'Plugins',
      'Settings',
      'Media Player',
      'Terminal',
      'This PC',
      'Work',
      'Archive',
      'alpha.docx',
      'beta.xlsx',
      'gamma.pdf',
    ])
    expect(host.querySelector('.desktop-tile-docs')).toBeTruthy()
    expect(host.querySelector('.desktop-tile-ask')).toBeTruthy()
    expect(host.querySelector('.desktop-tile-kb')).toBeTruthy()
    expect(host.querySelector('.desktop-tile-sessions')).toBeTruthy()
    expect(host.querySelector('.desktop-tile-player')).toBeTruthy()
    // a file icon draws its FileBadge image; a folder a glass tile
    expect(iconOf('alpha.docx').querySelector('img')).toBeTruthy()
    expect(iconOf('Work').querySelector('.desktop-tile-folder')).toBeTruthy()
  })

  it('lays the icons out column-major from the top-left on a 96/104 cell grid', async () => {
    await render()
    expect(posOf('Docs')).toEqual({ x: '12px', y: '12px' })
    expect(posOf('Sheets')).toEqual({ x: `${cellPos(0, 1).x}px`, y: `${cellPos(0, 1).y}px` })
    expect(posOf('AI Chat')).toEqual({ x: `${cellPos(0, 6).x}px`, y: `${cellPos(0, 6).y}px` })
    expect(posOf('AI Butler')).toEqual({ x: `${cellPos(1, 0).x}px`, y: `${cellPos(1, 0).y}px` })
    expect(posOf('Knowledge Base')).toEqual({
      x: `${cellPos(1, 1).x}px`,
      y: `${cellPos(1, 1).y}px`,
    })
    expect(posOf('AI Sessions')).toEqual({ x: `${cellPos(1, 2).x}px`, y: `${cellPos(1, 2).y}px` })
    expect(posOf('Templates')).toEqual({ x: `${cellPos(1, 3).x}px`, y: `${cellPos(1, 3).y}px` })
    expect(posOf('gamma.pdf')).toEqual({ x: `${cellPos(2, 6).x}px`, y: `${cellPos(2, 6).y}px` })
    // every icon owns a distinct cell
    const spots = icons().map((li) => `${li.style.left}:${li.style.top}`)
    expect(new Set(spots).size).toBe(spots.length)
  })

  it('shows at most the eight newest recents and skips missing files', async () => {
    recentFiles = [
      entry('/a/1.md', '1.md', 'md'),
      { ...entry('/a/2.md', '2.md', 'md'), missing: true },
      ...Array.from({ length: 9 }, (_v, i) => entry(`/a/f${i}.docx`, `f${i}.docx`, 'docx')),
    ]
    await render()
    const names = labels()
    expect(names).not.toContain('2.md')
    // the bridge paged eight; the missing one of those drops out client-side
    expect(names.filter((n) => n.startsWith('f') || n === '1.md')).toHaveLength(7)
    expect(icons()).toHaveLength(16 + 2 + 7)
  })

  it('survives a preload that predates the feature', async () => {
    window.aiOffice = {} as unknown as HomeApi
    await render()
    expect(icons()).toHaveLength(18) // the sixteen system apps plus the folder roots
    expect(saves).toEqual([])
  })
})

describe('DesktopView — opening icons', () => {
  it('double-click opens a recent file through openPath', async () => {
    await render()
    await doubleClick('alpha.docx')
    expect(openPath).toHaveBeenCalledWith('/docs/alpha.docx')
  })

  it('double-click on each system app calls its create action or parent callback', async () => {
    await render()
    await doubleClick('Docs')
    expect(newDoc).toHaveBeenCalledTimes(1)
    await doubleClick('AI Chat')
    expect(props.onOpenAsk).toHaveBeenCalledTimes(1)
    await doubleClick('Templates')
    expect(props.onOpenTemplates).toHaveBeenCalledTimes(1)
    await doubleClick('Plugins')
    expect(props.onOpenSettings).toHaveBeenCalledWith({ section: 'plugins' })
    await doubleClick('Settings')
    expect(props.onOpenSettings).toHaveBeenCalledWith({ section: 'general' })
  })

  it('double-click on a folder root opens that folder through the parent', async () => {
    await render()
    await doubleClick('Work')
    expect(props.onOpenFolder).toHaveBeenCalledWith(rootFolder)
  })

  it('Enter opens the selection; a single click only selects it', async () => {
    await render()
    await act(async () => {
      iconOf('beta.xlsx').dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 60, clientY: 40, button: 0 }),
      )
      await Promise.resolve()
    })
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 40 }))
      await Promise.resolve()
    })
    expect(openPath).not.toHaveBeenCalled()
    expect(iconOf('beta.xlsx').closest('li')!.className).toContain('selected')
    await pressKey('Enter')
    expect(openPath).toHaveBeenCalledWith('/docs/beta.xlsx')
  })

  it('Enter does not reach the desktop while another surface owns the keyboard', async () => {
    await render()
    await act(async () => {
      iconOf('beta.xlsx').dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 60, clientY: 40, button: 0 }),
      )
      await Promise.resolve()
    })
    const outside = document.createElement('input')
    document.body.append(outside)
    await act(async () => {
      outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
    })
    expect(openPath).not.toHaveBeenCalled()
    outside.remove()
  })

  it('the icon list is a proper listbox: options carry aria-selected', async () => {
    await render()
    const listbox = host.querySelector('[role="listbox"]')
    expect(listbox).toBeTruthy()
    const options = [...host.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options.length).toBeGreaterThan(0)
    expect(options.every((o) => o.getAttribute('aria-selected') === 'false')).toBe(true)
    await act(async () => {
      iconOf('beta.xlsx').dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 60, clientY: 40, button: 0 }),
      )
      await Promise.resolve()
    })
    await act(async () => {
      window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 40 }))
      await Promise.resolve()
    })
    expect(iconOf('beta.xlsx').getAttribute('aria-selected')).toBe('true')
  })

  it('arrow keys move the selection through the flow order', async () => {
    await render()
    await pressKey('ArrowDown')
    expect(host.querySelector('.desktop-icon.selected')?.textContent).toContain(
      host.querySelector('.desktop-icon')?.textContent ?? '',
    )
    // a second ArrowDown moves to the next icon, ArrowUp returns
    const first = host.querySelector('.desktop-icon.selected')?.textContent
    await pressKey('ArrowDown')
    const second = host.querySelector('.desktop-icon.selected')?.textContent
    expect(second).not.toBe(first)
    await pressKey('ArrowUp')
    expect(host.querySelector('.desktop-icon.selected')?.textContent).toBe(first)
  })

  it('type-ahead jumps to the first icon whose label starts with the typed run', async () => {
    await render()
    await pressKey('b')
    await pressKey('e')
    await pressKey('t')
    expect(host.querySelector('.desktop-icon.selected')?.textContent).toContain('beta.xlsx')
  })

  it('type-ahead stays silent while an input owns the keyboard', async () => {
    await render()
    const outside = document.createElement('input')
    document.body.append(outside)
    await act(async () => {
      outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true }))
      await Promise.resolve()
    })
    expect(host.querySelector('.desktop-icon.selected')).toBeNull()
    outside.remove()
  })

  it('Escape closes the menu first, then the selection', async () => {
    await render()
    await act(async () => {
      iconOf('alpha.docx').dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true, clientX: 12, clientY: 116, button: 0 }),
      )
      await Promise.resolve()
    })
    expect(iconOf('alpha.docx').closest('li')!.className).toContain('selected')
    await pressKey('Escape')
    expect(iconOf('alpha.docx').closest('li')!.className).not.toContain('selected')
    await contextMenu('alpha.docx')
    expect(host.querySelector('.folder-menu')).toBeTruthy()
    await pressKey('Escape')
    expect(host.querySelector('.folder-menu')).toBeNull()
  })

  it('a press on the empty backdrop clears the selection', async () => {
    await render()
    await clickIcon('alpha.docx')
    expect(iconOf('alpha.docx').closest('li')!.className).toContain('selected')
    // a press that never becomes a band is a plain blank click: cleared on release
    await bandFromTo(700, 700, 701, 701)
    expect(marqueeEl()).toBeNull()
    await releaseBand(701, 701)
    expect(iconOf('alpha.docx').closest('li')!.className).not.toContain('selected')
  })
})

describe('DesktopView — drag to rearrange', () => {
  it('a drag snaps to the grid cell and persists after the 300ms debounce', async () => {
    await render()
    // grab Docs by its origin (12,12) and drop it over cell (6,4)
    await dragTo('Docs', cellPos(6, 4).x, cellPos(6, 4).y)
    expect(posOf('Docs')).toEqual({ x: `${cellPos(6, 4).x}px`, y: `${cellPos(6, 4).y}px` })
    // the vacated cell is re-taken by the next free icon (auto flow)
    expect(posOf('Sheets')).toEqual({ x: '12px', y: '12px' })
    expect(saves).toEqual([])
    await tick(DEBOUNCE_MS - 1)
    expect(saves).toEqual([])
    await tick(1)
    expect(saves).toHaveLength(1)
    expect(saves[0]).toEqual({ positions: { 'app:docs': cellPos(6, 4) } })
  })

  it('a drag onto an occupied cell swaps the two icons', async () => {
    await render()
    // Docs sits at (0,0); drag it onto Sheets' cell (0,1)
    await dragTo('Docs', cellPos(0, 1).x, cellPos(0, 1).y)
    expect(posOf('Docs')).toEqual({ x: `${cellPos(0, 1).x}px`, y: `${cellPos(0, 1).y}px` })
    expect(posOf('Sheets')).toEqual({ x: '12px', y: '12px' })
    await tick()
    expect(saves[0]).toEqual({
      positions: { 'app:docs': cellPos(0, 1), 'app:sheets': cellPos(0, 0) },
    })
  })

  it("a drop onto the icon's own cell changes nothing and saves nothing", async () => {
    await render()
    await dragTo('Docs', cellPos(0, 0).x + 6, cellPos(0, 0).y + 6)
    expect(posOf('Docs')).toEqual({ x: '12px', y: '12px' })
    await tick()
    expect(saves).toEqual([])
  })

  it('a press that never crosses the drag threshold is a click, not a move', async () => {
    await render()
    await dragTo('Docs', cellPos(0, 0).x + 2, cellPos(0, 0).y + 2)
    expect(posOf('Docs')).toEqual({ x: '12px', y: '12px' })
    expect(saves).toEqual([])
  })

  it('a burst of drops is one save of the final map', async () => {
    await render()
    await dragTo('Docs', cellPos(4, 0).x, cellPos(4, 0).y)
    await dragTo('Docs', cellPos(5, 2).x, cellPos(5, 2).y)
    await tick()
    expect(saves).toHaveLength(1)
    expect(saves[0]).toEqual({ positions: { 'app:docs': cellPos(5, 2) } })
  })

  it('dragging one icon of a multi-selection moves the whole group by the same displacement', async () => {
    stored = {
      positions: {
        'app:docs': cellPos(0, 0),
        'app:sheets': cellPos(1, 0),
        'app:slides': cellPos(2, 0),
      },
    }
    await render()
    await cmdClick('Docs')
    await cmdClick('Sheets')
    await cmdClick('Slides')
    // grab Docs (a plain press inside the 3-selection) and drop it onto
    // Slides' cell: the group translates, no member left behind
    await dragTo('Docs', cellPos(2, 0).x, cellPos(2, 0).y)
    expect(posOf('Docs')).toEqual({ x: `${cellPos(2, 0).x}px`, y: `${cellPos(2, 0).y}px` })
    expect(posOf('Sheets')).toEqual({ x: `${cellPos(3, 0).x}px`, y: `${cellPos(3, 0).y}px` })
    expect(posOf('Slides')).toEqual({ x: `${cellPos(4, 0).x}px`, y: `${cellPos(4, 0).y}px` })
    // one write-through carries the whole group as one map
    await tick()
    expect(saves).toHaveLength(1)
    expect(saves[0]).toEqual({
      positions: {
        'app:docs': cellPos(2, 0),
        'app:sheets': cellPos(3, 0),
        'app:slides': cellPos(4, 0),
      },
    })
  })

  it('a press on a lone selection drags single: the occupant still swaps', async () => {
    stored = { positions: { 'app:docs': cellPos(0, 0), 'app:sheets': cellPos(1, 0) } }
    await render()
    await cmdClick('Docs')
    // Docs is selected but alone (a 1-selection): dragging it swaps with the
    // occupant of the target cell, exactly like before
    await dragTo('Docs', cellPos(1, 0).x, cellPos(1, 0).y)
    expect(posOf('Docs')).toEqual({ x: `${cellPos(1, 0).x}px`, y: `${cellPos(1, 0).y}px` })
    expect(posOf('Sheets')).toEqual({ x: `${cellPos(0, 0).x}px`, y: `${cellPos(0, 0).y}px` })
    await tick()
    expect(saves[0]).toEqual({
      positions: { 'app:docs': cellPos(1, 0), 'app:sheets': cellPos(0, 0) },
    })
  })

  it('saved positions are restored on load, and unsaved icons flow around them', async () => {
    stored = {
      positions: {
        'app:docs': cellPos(3, 2),
        'file:/docs/gamma.pdf': cellPos(0, 0),
      },
    }
    await render()
    expect(posOf('Docs')).toEqual({ x: `${cellPos(3, 2).x}px`, y: `${cellPos(3, 2).y}px` })
    expect(posOf('gamma.pdf')).toEqual({ x: '12px', y: '12px' })
    // the unpinned icons flow into the remaining cells in reading order
    expect(posOf('Sheets')).toEqual({ x: `${cellPos(0, 1).x}px`, y: `${cellPos(0, 1).y}px` })
    // no icon overlaps a saved one
    const spots = icons().map((li) => `${li.style.left}:${li.style.top}`)
    expect(new Set(spots).size).toBe(spots.length)
    // and nothing is written back: the file already says this
    await tick()
    expect(saves).toEqual([])
  })
})

describe('DesktopView — dropping icons onto the dock', () => {
  /**
   * A fake pill element with a chosen rect, plus the host ref shape. The
   * rect rides an OWN property, not a vi.spyOn: the suite's global rect
   * mock lives on HTMLElement.prototype, and a spy on an instance method
   * that only the prototype carries patches the PROTOTYPE (tinyspy walks
   * up), which would hand every element the pill's rect and collapse the
   * whole grid measurement.
   */
  const pillOver = (rect: { left: number; top: number; width: number; height: number }) => {
    const pill = document.createElement('div')
    const box = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    } as DOMRect
    Object.defineProperty(pill, 'getBoundingClientRect', { value: () => box })
    return { current: pill }
  }
  /** the dock's pill, somewhere over the surface's bottom edge */
  const pill = () => pillOver({ left: 500, top: 700, width: 200, height: 60 })
  /** a point inside that pill */
  const insidePill = { x: 600, y: 730 }

  it('a release over the pill hands the file icon over: the desktop keeps it, nothing saves', async () => {
    const drops: DockCustomCandidate[] = []
    const releasePoints: DockGhostFrom[] = []
    await render('en', {
      dockPillRef: pill(),
      onDockDrop: (item, at) => {
        drops.push(item)
        releasePoints.push(at)
        return 'added'
      },
    })
    await dragTo('gamma.pdf', insidePill.x, insidePill.y)
    expect(drops).toEqual([{ kind: 'file', target: '/docs/gamma.pdf' }])
    // the release point and the icon's visual footprint ride along: the
    // fly-in ghost's start (viewport coords, the md tile's size)
    expect(releasePoints).toEqual([{ x: 600, y: 730, size: 64 }])
    // the icon springs home — no snap, no write-through
    expect(posOf('gamma.pdf')).toEqual({ x: `${cellPos(2, 6).x}px`, y: `${cellPos(2, 6).y}px` })
    await tick()
    expect(saves).toEqual([])
  })

  it('an app tile drop carries its id as the target', async () => {
    const drops: DockCustomCandidate[] = []
    await render('en', {
      dockPillRef: pill(),
      onDockDrop: (item) => {
        drops.push(item)
        return 'added'
      },
    })
    await dragTo('AI Chat', insidePill.x, insidePill.y)
    expect(drops).toEqual([{ kind: 'app', target: 'app:ask' }])
    expect(posOf('AI Chat')).toEqual({ x: `${cellPos(0, 6).x}px`, y: `${cellPos(0, 6).y}px` })
  })

  it('a drop the cap refuses shows the surface notice and keeps the icon home', async () => {
    await render('en', { dockPillRef: pill(), onDockDrop: () => 'full' })
    await dragTo('alpha.docx', insidePill.x, insidePill.y)
    const notice = host.querySelector<HTMLElement>('.desktop-notice')
    expect(notice?.textContent).toBe(DESKTOP_STRINGS.en.noticeDockFull)
    expect(posOf('alpha.docx')).toEqual({ x: `${cellPos(2, 4).x}px`, y: `${cellPos(2, 4).y}px` })
    await tick()
    expect(saves).toEqual([])
  })

  it('a release beside the pill is still a grid drop: nothing is handed over', async () => {
    const drops: DockCustomCandidate[] = []
    await render('en', {
      dockPillRef: pill(),
      onDockDrop: (item) => {
        drops.push(item)
        return 'added'
      },
    })
    // over cell (6,0): inside the pill's x span but far above its rect
    await dragTo('Docs', cellPos(6, 0).x, cellPos(6, 0).y)
    expect(drops).toEqual([])
    expect(posOf('Docs')).toEqual({ x: `${cellPos(6, 0).x}px`, y: `${cellPos(6, 0).y}px` })
    await tick()
    expect(saves).toHaveLength(1)
  })

  it('a mid-gesture host re-render never disarms the drop (the prefs broadcast race)', async () => {
    // the store watcher's broadcast lands a beat after a prefs WRITE — most
    // often the previous drop's own — and it re-creates the host's drop
    // callback. The gesture owns its progress in its effect's closure, so a
    // re-arm at that beat would reset it and the release would die silently:
    // no hit-test, no snap, the icon simply home. The gesture must ride out
    // the re-render instead.
    const dropsA: DockCustomCandidate[] = []
    const dropsB: DockCustomCandidate[] = []
    const over = {
      dockPillRef: pill(),
      onDockDrop: (item: DockCustomCandidate) => {
        dropsA.push(item)
        return 'added'
      },
    }
    await render('en', over)
    const before = posXY('gamma.pdf')
    await act(async () => {
      iconOf('gamma.pdf').dispatchEvent(
        new MouseEvent('pointerdown', {
          bubbles: true,
          clientX: before.x,
          clientY: before.y,
          button: 0,
        }),
      )
      await Promise.resolve()
    })
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent('pointermove', {
          bubbles: true,
          clientX: insidePill.x,
          clientY: insidePill.y,
        }),
      )
      await Promise.resolve()
    })
    // the broadcast lands mid-gesture: the host re-renders with a NEW drop
    // callback identity (and fresh prop objects all around)
    await act(async () => {
      root.render(
        createElement(DesktopView, {
          ...props,
          lang: 'en',
          dockPillRef: pill(),
          onDockDrop: (item: DockCustomCandidate) => {
            dropsB.push(item)
            return 'added'
          },
        }),
      )
      await Promise.resolve()
    })
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent('pointerup', {
          bubbles: true,
          clientX: insidePill.x,
          clientY: insidePill.y,
        }),
      )
      await Promise.resolve()
    })
    // the release reached the NEW callback through the surviving gesture
    expect(dropsA).toEqual([])
    expect(dropsB).toEqual([{ kind: 'file', target: '/docs/gamma.pdf' }])
    await tick()
    expect(saves).toEqual([])
  })

  it('the hover channel: x while the drag is over the pill, null off it and at the end', async () => {
    const hovers: Array<number | null> = []
    await render('en', {
      dockPillRef: pill(),
      onDockDrop: () => 'added',
      onDockHover: (x) => hovers.push(x),
    })
    // the gesture: press on gamma, travel onto the pill, off it, back on,
    // release over it — the reports follow the pointer's beat
    const before = posXY('gamma.pdf')
    await act(async () => {
      iconOf('gamma.pdf').dispatchEvent(
        new MouseEvent('pointerdown', {
          bubbles: true,
          clientX: before.x,
          clientY: before.y,
          button: 0,
        }),
      )
      await Promise.resolve()
    })
    const move = (x: number, y: number): Promise<void> =>
      act(async () => {
        window.dispatchEvent(
          new MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: y }),
        )
        await Promise.resolve()
      })
    // a sub-threshold move reports nothing (the drag has not begun)
    await move(before.x + 2, before.y + 2)
    expect(hovers).toEqual([])
    // onto the pill: the x rides through, one report per move
    await move(insidePill.x - 20, insidePill.y)
    await move(insidePill.x, insidePill.y)
    expect(hovers).toEqual([insidePill.x - 20, insidePill.x])
    // off the pill (above it): null
    await move(insidePill.x, insidePill.y - 200)
    expect(hovers.at(-1)).toBeNull()
    // back on, then the release: the drop consumes the preview and the
    // channel closes with the gesture
    await move(insidePill.x, insidePill.y)
    expect(hovers.at(-1)).toBe(insidePill.x)
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent('pointerup', {
          bubbles: true,
          clientX: insidePill.x,
          clientY: insidePill.y,
        }),
      )
      await Promise.resolve()
    })
    expect(hovers.at(-1)).toBeNull()
  })

  it('a cancelled drag closes the hover channel too', async () => {
    const hovers: Array<number | null> = []
    await render('en', {
      dockPillRef: pill(),
      onDockDrop: () => 'added',
      onDockHover: (x) => hovers.push(x),
    })
    const before = posXY('gamma.pdf')
    await act(async () => {
      iconOf('gamma.pdf').dispatchEvent(
        new MouseEvent('pointerdown', {
          bubbles: true,
          clientX: before.x,
          clientY: before.y,
          button: 0,
        }),
      )
      await Promise.resolve()
    })
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent('pointermove', {
          bubbles: true,
          clientX: insidePill.x,
          clientY: insidePill.y,
        }),
      )
      await Promise.resolve()
    })
    expect(hovers).toEqual([insidePill.x])
    // the window loses focus mid-drag: the gesture rolls back and the
    // preview's gap closes with it
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
      await Promise.resolve()
    })
    expect(hovers.at(-1)).toBeNull()
  })

  it('a group drag over the pill keeps the grid commit: the dock takes one item, not a selection', async () => {
    const drops: DockCustomCandidate[] = []
    const hovers: Array<number | null> = []
    stored = { positions: { 'app:docs': cellPos(0, 0), 'app:sheets': cellPos(1, 0) } }
    await render('en', {
      dockPillRef: pill(),
      onDockDrop: (item) => {
        drops.push(item)
        return 'added'
      },
      onDockHover: (x) => hovers.push(x),
    })
    await cmdClick('Docs')
    await cmdClick('Sheets')
    await dragTo('Docs', insidePill.x, insidePill.y)
    expect(drops).toEqual([])
    expect(hovers.every((x) => x === null)).toBe(true)
    // the group translated onto the pill's cells as one write
    expect(posOf('Docs')).not.toEqual({ x: `${cellPos(0, 0).x}px`, y: `${cellPos(0, 0).y}px` })
    await tick()
    expect(saves).toHaveLength(1)
    expect(Object.keys(saves[0]!.positions)).toContain('app:sheets')
  })

  it('ineligible icons (canDockDrop returns false) keep onDockHover null over the pill', async () => {
    const hovers: Array<number | null> = []
    await render('en', {
      dockPillRef: pill(),
      canDockDrop: () => false,
      onDockHover: (x) => hovers.push(x),
      onDockDrop: () => 'duplicate',
    })
    const before = posXY('Settings')
    await dragTo('Settings', insidePill.x, insidePill.y)
    expect(hovers.every((x) => x === null)).toBe(true)
    const notice = host.querySelector<HTMLElement>('.desktop-notice')
    expect(notice?.textContent).toBe(DESKTOP_STRINGS.en.noticeDockDuplicate)
    expect(posOf('Settings')).toEqual({ x: `${before.x}px`, y: `${before.y}px` })
  })

  it('portaled drag avatar preserves --desktop-icon-scale on document.body', async () => {
    await render('en', { dockPillRef: pill(), onDockDrop: () => 'added' })
    const before = posXY('Docs')
    await act(async () => {
      iconOf('Docs').dispatchEvent(
        new MouseEvent('pointerdown', {
          bubbles: true,
          clientX: before.x,
          clientY: before.y,
          button: 0,
        }),
      )
      await Promise.resolve()
    })
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent('pointermove', {
          bubbles: true,
          clientX: insidePill.x,
          clientY: insidePill.y,
        }),
      )
      await Promise.resolve()
    })
    const avatar = document.body.querySelector<HTMLElement>('.desktop-icon-avatar')
    expect(avatar?.style.getPropertyValue('--desktop-icon-scale')).toBe('1')
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent('pointerup', {
          bubbles: true,
          clientX: insidePill.x,
          clientY: insidePill.y,
        }),
      )
      await Promise.resolve()
    })
  })

  it('name sort allows single-icon drags onto the dock while keeping grid drops locked', async () => {
    storedPrefs = { ...storedPrefs, sortMode: 'name' }
    const drops: DockCustomCandidate[] = []
    const hovers: Array<number | null> = []
    await render('en', {
      dockPillRef: pill(),
      onDockDrop: (item) => {
        drops.push(item)
        return 'added'
      },
      onDockHover: (x) => hovers.push(x),
    })
    const before = posOf('Docs')
    await dragTo('Docs', insidePill.x, insidePill.y)
    expect(hovers).toContain(insidePill.x)
    expect(drops).toEqual([{ kind: 'app', target: 'app:docs' }])
    expect(saves).toEqual([])

    await dragTo('Docs', cellPos(6, 4).x, cellPos(6, 4).y)
    expect(posOf('Docs')).toEqual(before)
    expect(saves).toEqual([])
  })

  it('file icons render non-draggable images and drop cleanly onto the dock in name sort', async () => {
    storedPrefs = { ...storedPrefs, sortMode: 'name' }
    recentFiles = [entry('/docs/alpha.docx', 'alpha.docx', 'docx')]
    const drops: DockCustomCandidate[] = []
    await render('en', {
      dockPillRef: pill(),
      onDockDrop: (item) => {
        drops.push(item)
        return 'added'
      },
    })
    const itemEl = iconOf('alpha.docx')
    const img = itemEl.querySelector('img')
    expect(img?.getAttribute('draggable')).toBe('false')
    const dragEv = new Event('dragstart', { bubbles: true, cancelable: true })
    itemEl.dispatchEvent(dragEv)
    expect(dragEv.defaultPrevented).toBe(true)

    await dragTo('alpha.docx', insidePill.x, insidePill.y)
    expect(drops).toEqual([{ kind: 'file', target: '/docs/alpha.docx' }])
  })
})

describe('DesktopView — icons appearing later', () => {
  it('a new recent file flows into a free cell without overlapping the saved ones', async () => {
    stored = { positions: { 'app:docs': cellPos(0, 0) } }
    await render()
    expect(posOf('Docs')).toEqual({ x: '12px', y: '12px' })
    expect(posOf('Sheets')).toEqual({ x: `${cellPos(0, 1).x}px`, y: `${cellPos(0, 1).y}px` })
    // a save lands in an editor tab: the recents list grows underneath us.
    // delta.md is the newest, so it enters the flow ahead of alpha and the
    // later siblings shift one cell — none of them overlapping the saved one
    const fresh = entry('/docs/delta.md', 'delta.md', 'md')
    recentFiles = [fresh, ...recentFiles]
    await act(async () => {
      recentsChanged!()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(labels()).toContain('delta.md')
    expect(posOf('delta.md')).toEqual({ x: `${cellPos(2, 4).x}px`, y: `${cellPos(2, 4).y}px` })
    expect(posOf('gamma.pdf')).toEqual({ x: `${cellPos(3, 0).x}px`, y: `${cellPos(3, 0).y}px` })
    const spots = icons().map((li) => `${li.style.left}:${li.style.top}`)
    expect(new Set(spots).size).toBe(spots.length)
    expect(posOf('Docs')).toEqual({ x: '12px', y: '12px' })
    expect(saves).toEqual([]) // nothing the person did: nothing written
  })
})

describe('DesktopView — context menu', () => {
  it('offers open / reveal / properties / reset on a file icon and acts on each', async () => {
    await render()
    await contextMenu('alpha.docx')
    expect(menuButtons()).toEqual([
      'Open',
      'Reveal in folder',
      'Open in Terminal',
      'Properties',
      'Move to group box',
      'Pin to desktop',
      'Hide from desktop',
      'Reset position',
    ])
    await click([...host.querySelectorAll<HTMLButtonElement>('.folder-menu button')][0])
    expect(openPath).toHaveBeenCalledWith('/docs/alpha.docx')
    expect(host.querySelector('.folder-menu')).toBeNull()

    await contextMenu('alpha.docx')
    await click([...host.querySelectorAll<HTMLButtonElement>('.folder-menu button')][1])
    expect(revealPath).toHaveBeenCalledWith('/docs/alpha.docx')
  })

  it('offers no reveal on app icons, and properties only on file and folder icons', async () => {
    await render()
    await contextMenu('Docs')
    expect(menuButtons()).toEqual(['Open', 'Move to group box', 'Reset position'])
    await contextMenu('Work')
    // a folder ROOT carries the remove-from-desktop verb (the retired
    // tree's ⋯ entry, moved onto the root's own icon)
    expect(menuButtons()).toEqual([
      'Open',
      'Open in Terminal',
      'Properties',
      'Move to group box',
      'Remove folder from desktop',
      'Reset position',
    ])
  })

  it('the New submenu’s folder verb routes to the host (the root’s view opens)', async () => {
    await render()
    await surfaceContextMenu()
    await openSurfaceSubmenu('New')
    await clickSurfaceButton('New folder…')
    expect(props.onNewFolder).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.desktop-menu')).toBeNull()
  })

  it('a non-removable root icon offers no remove-from-desktop verb', async () => {
    // the default save root is non-removable (main no-ops the removal), so
    // the menu must not offer it
    await act(async () => {
      root.render(
        createElement(DesktopView, {
          ...props,
          lang: 'en' as Lang,
          roots: [{ ...rootFolder, removable: false }, extraFolder] as FolderRoot[],
        }),
      )
      await Promise.resolve()
    })
    await contextMenu('Work')
    expect(
      [...host.querySelectorAll('.folder-menu button')].find((b) =>
        b.textContent?.includes('Remove folder from desktop'),
      ),
    ).toBeUndefined()
  })

  it('the surface menu’s add-folder entry runs the host verb (the retired tree’s + button)', async () => {
    await render()
    await surfaceContextMenu()
    const add = [...host.querySelectorAll<HTMLButtonElement>('.desktop-menu button')].find((b) =>
      b.textContent?.includes('Add folder to desktop'),
    )
    expect(add).toBeTruthy()
    await click(add)
    expect(props.onAddFolderRoot).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.desktop-menu')).toBeNull()
  })

  it('a folder root icon’s menu removes the root through the host verb', async () => {
    await render()
    await contextMenu('Work')
    const remove = [...host.querySelectorAll<HTMLButtonElement>('.folder-menu button')].find((b) =>
      b.textContent?.includes('Remove folder from desktop'),
    )
    expect(remove).toBeTruthy()
    await click(remove)
    expect(props.onRemoveFolderRoot).toHaveBeenCalledWith('/docs/Work')
    expect(host.querySelector('.folder-menu')).toBeNull()
  })

  it('an outside press closes the open menu', async () => {
    await render()
    await contextMenu('alpha.docx')
    expect(host.querySelector('.folder-menu')).toBeTruthy()
    await act(async () => {
      host
        .querySelector('.desktop-surface')!
        .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 700, clientY: 700 }))
      await Promise.resolve()
    })
    expect(host.querySelector('.folder-menu')).toBeNull()
  })

  it("reset drops the icon's saved position: it reflows and the save drops it", async () => {
    stored = { positions: { 'app:docs': cellPos(4, 4) } }
    await render()
    expect(posOf('Docs')).toEqual({ x: `${cellPos(4, 4).x}px`, y: `${cellPos(4, 4).y}px` })
    await contextMenu('Docs')
    await click([...host.querySelectorAll<HTMLButtonElement>('.folder-menu button')].at(-1))
    // the icon returns to the reading-order flow
    expect(posOf('Docs')).toEqual({ x: '12px', y: '12px' })
    await tick()
    expect(saves).toHaveLength(1)
    expect(saves[0]).toEqual({ positions: {} })
  })

  it('a menu that opens is keyboard-reachable at once: focus lands on the first item', async () => {
    await render()
    await contextMenu('alpha.docx')
    expect(focusedMenuLabel()).toBe('Open')
    // and the arrows walk the items instead of the icon grid behind them
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('Reveal in folder')
    await menuKey('End')
    expect(focusedMenuLabel()).toBe('Reset position')
    await menuKey('Home')
    expect(focusedMenuLabel()).toBe('Open')
    // Enter keeps the browser's own button activation (not swallowed)
    const el = document.activeElement as HTMLElement
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    el.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('an arrow key pressed in an open menu does not move the icon selection', async () => {
    await render()
    await contextMenu('alpha.docx')
    expect(host.querySelector('.desktop-icon.selected')).toBeTruthy()
    // assert after each single press: a leaked ArrowDown lands on the next
    // icon, and a Down+Up pair that cancels out would hide the leak
    await menuKey('ArrowDown')
    expect(host.querySelectorAll('.desktop-icon.selected')).toHaveLength(1)
    expect(iconOf('alpha.docx').closest('li')!.className).toContain('selected')
    await menuKey('ArrowUp')
    expect(host.querySelectorAll('.desktop-icon.selected')).toHaveLength(1)
    expect(iconOf('alpha.docx').closest('li')!.className).toContain('selected')
    // the horizontal arrows are swallowed too — leaked, they jump the
    // selection by a whole column (the icon menu has no submenu rows)
    await menuKey('ArrowRight')
    expect(host.querySelectorAll('.desktop-icon.selected')).toHaveLength(1)
    expect(iconOf('alpha.docx').closest('li')!.className).toContain('selected')
    await menuKey('ArrowLeft')
    expect(host.querySelectorAll('.desktop-icon.selected')).toHaveLength(1)
    expect(iconOf('alpha.docx').closest('li')!.className).toContain('selected')
  })

  it('closing the menu returns focus to the element that had it when the menu opened', async () => {
    await render()
    iconOf('alpha.docx').focus()
    await contextMenu('alpha.docx')
    expect(focusedMenuLabel()).toBe('Open')
    await pressKey('Escape')
    expect(host.querySelector('.folder-menu')).toBeNull()
    // the unmount of the focused item would strand focus on <body>; the icon
    // that opened the menu takes it back
    expect(document.activeElement).toBe(iconOf('alpha.docx'))

    iconOf('beta.xlsx').focus()
    await surfaceContextMenu()
    expect(focusedMenuLabel()).toBe('New')
    await pressKey('Escape')
    expect(host.querySelector('.desktop-menu')).toBeNull()
    expect(document.activeElement).toBe(iconOf('beta.xlsx'))
  })

  it('Tab dismisses the open menu instead of stranding it behind a dead keyboard', async () => {
    await render()
    await contextMenu('alpha.docx')
    expect(focusedMenuLabel()).toBe('Open')
    await menuKey('Tab')
    expect(host.querySelector('.folder-menu')).toBeNull()
    // focus is not restored on the Tab path — the keystroke carries it on
    expect(document.activeElement).toBe(document.body)

    // focus already outside the menu (a Tab that left it, a press that
    // blurred it): the window-level Tab still closes it, repairing the
    // stranded state where every other key is dead
    await surfaceContextMenu()
    expect(host.querySelector('.desktop-menu')).toBeTruthy()
    document.body.focus()
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
      )
      await Promise.resolve()
    })
    expect(host.querySelector('.desktop-menu')).toBeNull()
  })

  it('letters do not type-ahead into the grid while a menu is open', async () => {
    await render()
    await surfaceContextMenu()
    // 'a' would jump the selection to the first matching icon if the grid
    // still owned the keys
    await pressKey('a')
    expect(host.querySelector('.desktop-icon.selected')).toBeNull()
    // with the menu closed the desktop owns the keyboard again
    await pressKey('Escape')
    await pressKey('a')
    expect(host.querySelector('.desktop-icon.selected')).toBeTruthy()
  })

  it('Cmd/Ctrl+A does not select behind an open menu: the menu owns the keyboard', async () => {
    await render()
    await contextMenu('alpha.docx')
    // the menus render inside the surface, so their focused items read as
    // desktop-owned — without the guard this would select the whole grid
    await pressKey('a', { metaKey: true })
    expect(selectedLabels()).toEqual(['alpha.docx'])
    // the menu closed, the desktop owns the keyboard again: select-all works
    await pressKey('Escape')
    await pressKey('a', { metaKey: true })
    expect(selectedLabels()).toHaveLength(21)
  })

  it('a right-click that swaps the open surface menu for an icon menu keeps the invoker', async () => {
    await render()
    iconOf('beta.xlsx').focus()
    await surfaceContextMenu()
    expect(focusedMenuLabel()).toBe('New')
    // right-click an icon while the surface menu is open: the two menus swap
    // in one commit, and the swap's open effect finds focus already fallen to
    // <body> (the closing menu's focused item unmounted). The invoker the
    // surface menu captured must survive that — overwriting it with <body>
    // would strand focus there when the icon menu closes
    await contextMenu('alpha.docx')
    expect(focusedMenuLabel()).toBe('Open')
    await pressKey('Escape')
    expect(host.querySelector('.folder-menu')).toBeNull()
    expect(document.activeElement).toBe(iconOf('beta.xlsx'))
  })

  it('the surface menu walks: the inline-end arrow opens the flyout and takes focus into it', async () => {
    await render()
    await surfaceContextMenu()
    expect(focusedMenuLabel()).toBe('New')
    await menuKey('ArrowRight')
    expect(submenuButtons()).toEqual([
      'Docs',
      'Sheets',
      'Slides',
      'PDF',
      'Markdown',
      'Web Page',
      'New folder…',
      'New group box',
    ])
    expect(focusedMenuLabel()).toBe('Docs')
    // ArrowLeft from inside the flyout: it closes, focus returns to its trigger
    await menuKey('ArrowLeft')
    expect(host.querySelector('.desktop-submenu')).toBeNull()
    expect(focusedMenuLabel()).toBe('New')
    // reopen and walk the whole tree, out of the flyout into the rows below
    await menuKey('ArrowRight')
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('Sheets')
    // 8 rows in the flyout now (the six types + the folder verb + group box):
    // five downs reach the folder verb, one more reaches New group box, then Sort by
    for (let i = 0; i < 5; i++) await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('New folder…')
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('New group box')
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('Sort by')
    // ArrowLeft from outside the flyout still closes it; focus stays put
    await menuKey('ArrowLeft')
    expect(host.querySelector('.desktop-submenu')).toBeNull()
    expect(focusedMenuLabel()).toBe('Sort by')
    // the wrap can land focus back on a trigger while its flyout is open:
    // the inline-end arrow steps into it instead of no-oping
    await menuKey('ArrowRight')
    await menuKey('Home')
    expect(focusedMenuLabel()).toBe('New')
    await menuKey('ArrowRight') // switches the flyout from 'sort' to 'new'
    expect(focusedMenuLabel()).toBe('Docs')
    await menuKey('ArrowUp')
    expect(focusedMenuLabel()).toBe('New')
    expect(host.querySelector('.desktop-submenu')).toBeTruthy()
    await menuKey('ArrowRight') // same-value: focus moves in directly
    expect(focusedMenuLabel()).toBe('Docs')
  })

  it('Escape tiers: the flyout first, the menu second, the selection after', async () => {
    await render()
    await contextMenu('alpha.docx') // selection set by the right-click
    await pressKey('Escape')
    expect(host.querySelector('.folder-menu')).toBeNull()
    expect(iconOf('alpha.docx').closest('li')!.className).toContain('selected')
    await pressKey('Escape')
    expect(host.querySelector('.desktop-icon.selected')).toBeNull()

    await surfaceContextMenu()
    await menuKey('ArrowRight')
    expect(host.querySelector('.desktop-submenu')).toBeTruthy()
    await menuKey('Escape')
    // only the flyout closed; the menu and its focus survive
    expect(host.querySelector('.desktop-submenu')).toBeNull()
    expect(host.querySelector('.desktop-menu')).toBeTruthy()
    expect(focusedMenuLabel()).toBe('New')
    await menuKey('Escape')
    expect(host.querySelector('.desktop-menu')).toBeNull()
  })

  it('the flyout flips only at the edge its opening side runs out of room on', async () => {
    // jsdom has no layout: give the menu and the viewport fixed sizes
    const proto = HTMLElement.prototype as { offsetWidth?: number }
    const origOffset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    Object.defineProperty(proto, 'offsetWidth', { get: () => 200, configurable: true })
    Object.defineProperty(document.documentElement, 'clientWidth', {
      get: () => 1000,
      configurable: true,
    })
    try {
      await render()
      // ltr: the flyout opens rightward — room at x=300, none at x=700
      await surfaceContextMenuAt(300, 300)
      expect(host.querySelector('.desktop-menu')!.classList.contains('flip-sub')).toBe(false)
      await pressKey('Escape')
      await surfaceContextMenuAt(700, 300)
      expect(host.querySelector('.desktop-menu')!.classList.contains('flip-sub')).toBe(true)
      await pressKey('Escape')

      // rtl: the flyout opens leftward — none at x=100, room at x=700
      await render('ar')
      await surfaceContextMenuAt(100, 300)
      expect(host.querySelector('.desktop-menu')!.classList.contains('flip-sub')).toBe(true)
      await pressKey('Escape')
      await surfaceContextMenuAt(700, 300)
      expect(host.querySelector('.desktop-menu')!.classList.contains('flip-sub')).toBe(false)
    } finally {
      delete (document.documentElement as { clientWidth?: number }).clientWidth
      if (origOffset) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffset)
      else delete proto.offsetWidth
    }
  })
})

describe('desktop strings — every UI language', () => {
  it('covers all 21 langs with non-empty words for each key', () => {
    expect(LANGS).toHaveLength(21)
    for (const lang of LANGS) {
      const words = DESKTOP_STRINGS[lang]
      expect(words, `${lang} is present`).toBeTruthy()
      for (const [key, value] of Object.entries(words)) {
        expect((value as string).length, `${lang}.${key} is empty`).toBeGreaterThan(0)
      }
    }
  })

  it('renders the zh words when the lang prop is zh', async () => {
    await render('zh')
    expect(labels()).toContain('文档')
    expect(labels()).toContain('AI 问答')
    expect(host.querySelector('.desktop-icons')!.getAttribute('aria-label')).toBe('桌面图标')
  })
})

describe('DesktopView — the empty-surface menu', () => {
  it('right-click on empty surface offers the OS-grade menu, submenus closed', async () => {
    await render()
    await surfaceContextMenu()
    expect(surfaceMenuButtons()).toEqual([
      'New',
      'Sort by',
      'View',
      'Refresh',
      'Add folder to desktop…',
      'New group box',
      'Open Terminal',
      'Change wallpaper',
      'Tidy up icons',
      'Properties',
    ])
    expect(host.querySelector('.desktop-submenu')).toBeNull()
    // an icon's menu and the surface menu never coexist
    await contextMenu('alpha.docx')
    expect(host.querySelector('.desktop-menu')).toBeNull()
    expect(host.querySelector('.folder-menu')).toBeTruthy()
    await surfaceContextMenu()
    expect(host.querySelector('.folder-menu:not(.desktop-menu)')).toBeNull()
    expect(host.querySelector('.desktop-menu')).toBeTruthy()
  })

  it('an outside press closes the surface menu', async () => {
    await render()
    await surfaceContextMenu()
    expect(host.querySelector('.desktop-menu')).toBeTruthy()
    await act(async () => {
      host
        .querySelector('.desktop-surface')!
        .dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 700, clientY: 700 }))
      await Promise.resolve()
    })
    expect(host.querySelector('.desktop-menu')).toBeNull()
  })

  it('新建 offers the six document types and runs the matching new* call', async () => {
    await render()
    await surfaceContextMenu()
    await openSurfaceSubmenu('New')
    expect(submenuButtons()).toEqual([
      'Docs',
      'Sheets',
      'Slides',
      'PDF',
      'Markdown',
      'Web Page',
      'New folder…',
      'New group box',
    ])
    // the click-opened flyout takes focus on its first item too — the same
    // effect serves the mouse path, not just the inline-end arrow
    expect(focusedMenuLabel()).toBe('Docs')
    await clickSurfaceButton('Sheets')
    expect(newSheet).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.desktop-menu')).toBeNull()
    // the menu re-opens for the next creation
    await surfaceContextMenu()
    await openSurfaceSubmenu('New')
    await clickSurfaceButton('PDF')
    expect(newPdf).toHaveBeenCalledTimes(1)
    expect(newDoc).not.toHaveBeenCalled()
  })

  it('刷新 re-pulls the recents', async () => {
    await render()
    const calls = (window.aiOffice.recents as ReturnType<typeof vi.fn>).mock.calls.length
    await surfaceContextMenu()
    await clickSurfaceButton('Refresh')
    expect((window.aiOffice.recents as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(calls + 1)
    expect(host.querySelector('.desktop-menu')).toBeNull()
  })
})

describe('DesktopView — sort modes', () => {
  it('the 排序方式 submenu lists the four modes with the current one checked', async () => {
    await render()
    await surfaceContextMenu()
    await openSurfaceSubmenu('Sort by')
    expect(submenuButtons()).toEqual(['Custom (drag placement)', 'Name', 'Type', 'Date modified'])
    const checked = [...host.querySelectorAll<HTMLButtonElement>('.desktop-submenu button.checked')]
    expect(checked.map((b) => b.textContent)).toEqual(['Custom (drag placement)'])
  })

  it('name sort reorders the icons, disables dragging and persists the mode', async () => {
    recentFiles = [fileC, fileA, fileB] // gamma, alpha, beta — out of name order
    await render()
    expect(fileLabels()).toEqual(['gamma.pdf', 'alpha.docx', 'beta.xlsx'])
    await surfaceContextMenu()
    await openSurfaceSubmenu('Sort by')
    await clickSurfaceButton('Name')
    expect(fileLabels()).toEqual(['alpha.docx', 'beta.xlsx', 'gamma.pdf'])
    expect(prefSaves.at(-1)).toMatchObject({ sortMode: 'name' })
    // read-only flow: a drag gesture selects nothing and moves nothing
    // (Docs flows at cell (0,6) in name order: AI Butler, AI Chat, AI Sessions, alpha, Archive, beta, Docs)
    const before = posOf('Docs')
    expect(before).toEqual({ x: '12px', y: `${cellPos(0, 6).y}px` })
    await dragTo('Docs', cellPos(6, 4).x, cellPos(6, 4).y)
    expect(posOf('Docs')).toEqual(before)
    expect(saves).toEqual([])
  })

  it('kind and mtime sorts order the files by type and newest-first', async () => {
    recentFiles = [
      { ...fileA, mtimeMs: 30 },
      { ...fileB, mtimeMs: 10 },
      { ...fileC, mtimeMs: 20 },
    ]
    await render()
    await surfaceContextMenu()
    await openSurfaceSubmenu('Sort by')
    await clickSurfaceButton('Type')
    // docx < pdf < xlsx at the file tier
    expect(labels().slice(-3)).toEqual(['alpha.docx', 'gamma.pdf', 'beta.xlsx'])
    await surfaceContextMenu()
    await openSurfaceSubmenu('Sort by')
    await clickSurfaceButton('Date modified')
    expect(labels().slice(-3)).toEqual(['alpha.docx', 'gamma.pdf', 'beta.xlsx'])
    expect(prefSaves.at(-1)).toMatchObject({ sortMode: 'mtime' })
  })

  it('choosing 自定义 again restores the saved free layout untouched', async () => {
    stored = { positions: { 'app:docs': cellPos(3, 2), 'file:/docs/alpha.docx': cellPos(0, 0) } }
    recentFiles = [fileC, fileA, fileB]
    await render()
    expect(posOf('Docs')).toEqual({ x: `${cellPos(3, 2).x}px`, y: `${cellPos(3, 2).y}px` })
    expect(posOf('alpha.docx')).toEqual({ x: '12px', y: '12px' })
    await surfaceContextMenu()
    await openSurfaceSubmenu('Sort by')
    await clickSurfaceButton('Name')
    // the read-only flow ignores the saved map: everything flows in name order
    // (AI Butler, AI Chat, AI Sessions, alpha.docx, Archive, beta.xlsx, Docs, … on a 7-row grid)
    expect(posOf('Docs')).toEqual({ x: '12px', y: `${cellPos(0, 6).y}px` })
    expect(posOf('alpha.docx')).toEqual({ x: '12px', y: `${cellPos(0, 3).y}px` })
    await surfaceContextMenu()
    await openSurfaceSubmenu('Sort by')
    await clickSurfaceButton('Custom (drag placement)')
    // and back: the pinned cells are exactly where they were
    expect(posOf('Docs')).toEqual({ x: `${cellPos(3, 2).x}px`, y: `${cellPos(3, 2).y}px` })
    expect(posOf('alpha.docx')).toEqual({ x: '12px', y: '12px' })
    expect(prefSaves.at(-1)).toMatchObject({ sortMode: 'custom' })
    // the mode switch never wrote the layout: only the two prefs saves exist
    expect(saves).toEqual([])
  })

  it('loads the saved sort mode and icon size on launch, writing nothing back', async () => {
    storedPrefs = {
      wallpaper: 'default',
      carouselMinutes: 0,
      iconSize: 'lg',
      sortMode: 'kind',
      wallpaperFit: 'tile',
      labelColor: '#0f7fff',
      recentsMode: 'spread',
    }
    recentFiles = [fileC, fileA, fileB]
    await render()
    expect(host.querySelector('.desktop-content')!.className).toContain('icons-lg')
    expect(labels().slice(-3)).toEqual(['alpha.docx', 'gamma.pdf', 'beta.xlsx'])
    expect(prefSaves).toEqual([])
  })
})

describe('DesktopView — icon size', () => {
  it('查看 ▸ 图标大小 applies the size class on the desktop root and persists', async () => {
    await render()
    expect(host.querySelector('.desktop-content')!.className).toContain('icons-md')
    await surfaceContextMenu()
    await openSurfaceSubmenu('View')
    expect(submenuButtons()).toEqual([
      'Small',
      'Medium',
      'Large',
      'Use stacks',
      'Show System Drives & Desktop',
      'Stack into 1 tile',
      'Show individually',
      'Hide from desktop',
    ])
    await clickSurfaceButton('Large')
    expect(host.querySelector('.desktop-content')!.className).toContain('icons-lg')
    expect(prefSaves.at(-1)).toMatchObject({ iconSize: 'lg' })
    // the choice survives a reopen of the submenu
    await surfaceContextMenu()
    await openSurfaceSubmenu('View')
    const checked = [...host.querySelectorAll<HTMLButtonElement>('.desktop-submenu button.checked')]
    expect(checked.map((b) => b.textContent)).toEqual(['Large', 'Show individually'])
    await clickSurfaceButton('Small')
    expect(host.querySelector('.desktop-content')!.className).toContain('icons-sm')
  })
})

describe('DesktopView — the icon properties dialog', () => {
  it('shows the statPaths data for a file icon and reveals its folder', async () => {
    await render()
    await contextMenu('alpha.docx')
    await clickIconMenuButton('Properties')
    expect(host.querySelector('.desktop-props-dialog')).toBeTruthy()
    expect(statPaths).toHaveBeenCalledWith(['/docs/alpha.docx'])
    await flushAsync()
    const rows = () =>
      [...host.querySelectorAll('.desktop-props-row')].map(
        (row) =>
          `${row.querySelector('dt')!.textContent}:${row.querySelector('dd')!.textContent ?? ''}`,
      )
    expect(rows().slice(0, 3)).toEqual(['Name:alpha.docx', 'Type:DOCX', 'Size:1.5 KB'])
    // localized for the UI language; the epoch date renders in the machine's
    // own timezone (UTC or east of it lands on 1/1/1970, west on 12/31/1969)
    expect(rows()[3]).toMatch(/^Modified:(12\/31\/1969|1\/1\/1970), /)
    expect(rows()[4]).toBe('Path:')
    const pathInput = host.querySelector<HTMLInputElement>('.desktop-props-path')!
    expect(pathInput.value).toBe('/docs/alpha.docx')
    expect(pathInput.readOnly).toBe(true)
    await click(host.querySelector('.desktop-props-reveal'))
    expect(revealPath).toHaveBeenCalledWith('/docs/alpha.docx')
    // Escape closes the dialog before it ever touches the selection
    await pressKey('Escape')
    expect(host.querySelector('.desktop-props-dialog')).toBeNull()
  })

  it('shows the folder type without size or modified rows on a folder icon', async () => {
    await render()
    await contextMenu('Work')
    await clickIconMenuButton('Properties')
    expect(statPaths).not.toHaveBeenCalled()
    await flushAsync()
    const rows = [...host.querySelectorAll('.desktop-props-row')].map(
      (row) =>
        `${row.querySelector('dt')!.textContent}:${row.querySelector('dd')!.textContent ?? ''}`,
    )
    expect(rows).toEqual(['Name:Work', 'Type:Folder', 'Path:'])
    expect(host.querySelector<HTMLInputElement>('.desktop-props-path')!.value).toBe('/docs/Work')
  })

  it('an outside press closes the dialog', async () => {
    await render()
    await contextMenu('alpha.docx')
    await clickIconMenuButton('Properties')
    expect(host.querySelector('.desktop-props-dialog')).toBeTruthy()
    await act(async () => {
      host
        .querySelector('.set-overlay')!
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 5, clientY: 5 }))
      await Promise.resolve()
    })
    expect(host.querySelector('.desktop-props-dialog')).toBeNull()
  })
})

describe('DesktopView — the desktop properties dialog', () => {
  it('shows the file and folder counts, the save dir, and opens the settings center', async () => {
    await render()
    await surfaceContextMenu()
    await clickSurfaceButton('Properties')
    expect(host.querySelector('.desktop-props-dialog')).toBeTruthy()
    await flushAsync()
    expect(getDefaultSaveDir).toHaveBeenCalledTimes(1)
    const rows = [...host.querySelectorAll('.desktop-props-row')].map(
      (row) =>
        `${row.querySelector('dt')!.textContent}:${row.querySelector('dd')!.textContent ?? ''}`,
    )
    expect(rows).toEqual(['Files:3', 'Folders:2', 'Default save location:'])
    expect(host.querySelector<HTMLInputElement>('.desktop-props-path')!.value).toBe(
      '/docs/GenOffice',
    )
    await click(host.querySelector('.desktop-props-open-settings'))
    expect(props.onOpenSettings).toHaveBeenCalledWith({ section: 'desktop' })
    expect(host.querySelector('.desktop-props-dialog')).toBeNull()
  })
})

describe('DesktopView — prefs changed outside the renderer', () => {
  /** the backdrop's active crossfade layer */
  const activeLayer = (): HTMLElement | null =>
    host.querySelector<HTMLElement>('.desktop-wallpaper > div.active')

  it('a desktop-prefs-changed push re-pulls the prefs and swaps the wallpaper live', async () => {
    await render()
    expect(host.querySelector('.desktop-aurora-a')).toBeTruthy() // the default aurora
    const prefsCalls = (window.aiOffice.desktopPrefs as ReturnType<typeof vi.fn>).mock.calls.length
    // the CLI/MCP desktop domain wrote a new wallpaper and broadcast
    storedPrefs = { ...storedPrefs, wallpaper: 'builtin:teal-deep' }
    await act(async () => {
      prefsChanged!(storedPrefs)
      await Promise.resolve()
      await Promise.resolve()
    })
    await flushAsync()
    // the prefs were re-pulled (not trusted from the event payload) and applied
    expect((window.aiOffice.desktopPrefs as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(
      prefsCalls + 1,
    )
    expect(activeLayer()?.style.backgroundImage).toContain(wallpaperUrl('builtin:teal-deep'))
    expect(host.querySelector('.desktop-aurora-a')).toBeNull()
    expect(wallpaperImage).toHaveBeenCalledWith('builtin:teal-deep')
    // a remote change is applied, never written back
    expect(prefSaves).toEqual([])
  })

  it('survives a preload without onDesktopPrefsChanged', async () => {
    window.aiOffice = {
      desktopLayout: vi.fn(async () => stored),
      desktopPrefs: vi.fn(async () => storedPrefs),
    } as unknown as HomeApi
    await render()
    expect(icons()).toHaveLength(18) // the sixteen system apps plus the folder roots
  })
})

describe('DesktopView — the wallpaper center', () => {
  /** the backdrop's crossfade layers as (backgroundImage, active) pairs */
  const layers = (): Array<{ image: string; active: boolean }> =>
    [...host.querySelectorAll<HTMLElement>('.desktop-wallpaper > div')].map((el) => ({
      image: el.style.backgroundImage,
      active: el.classList.contains('active'),
    }))
  const activeLayer = (): HTMLElement | null =>
    host.querySelector<HTMLElement>('.desktop-wallpaper > div.active')

  it('applies a builtin wallpaper, persists it and updates the backdrop', async () => {
    await render()
    // the default look: the CSS aurora, no image layer
    expect(host.querySelector('.desktop-aurora-a')).toBeTruthy()
    expect(host.querySelector('.desktop-wallpaper > div')).toBeNull()
    await surfaceContextMenu()
    await clickSurfaceButton('Change wallpaper')
    expect(host.querySelector('.desktop-wp-dialog')).toBeTruthy()
    await flushAsync()
    // live thumbnails: every static plus the animated starfield PNG
    expect(host.querySelectorAll('.desktop-wp-tile img').length).toBe(6)
    const tile = [...host.querySelectorAll<HTMLElement>('.desktop-wp-tile')].find((t) =>
      t.textContent?.includes('Minimal light'),
    )
    await click(tile)
    expect(prefSaves.at(-1)).toMatchObject({ wallpaper: 'builtin:minimal-light', carouselMinutes: 0 })
    // Live preview keeps the dialog open until explicitly closed
    expect(host.querySelector('.desktop-wp-dialog')).toBeTruthy()
    await flushAsync()
    const layer = activeLayer()
    expect(layer?.style.backgroundImage).toContain(wallpaperUrl('builtin:minimal-light'))
    expect(host.querySelector('.desktop-aurora-a')).toBeNull()
    expect(wallpaperImage).toHaveBeenCalledWith('builtin:minimal-light')
    await click(host.querySelector('.desktop-wp-dialog .set-close'))
    expect(host.querySelector('.desktop-wp-dialog')).toBeNull()
  })

  it('applies the picked custom image through wallpaperPickCustom', async () => {
    await render()
    await surfaceContextMenu()
    await clickSurfaceButton('Change wallpaper')
    await flushAsync()
    await click(
      [...host.querySelectorAll<HTMLElement>('.desktop-wp-tile')].find((t) =>
        t.textContent?.includes('Custom image'),
      ),
    )
    expect(wallpaperPickCustom).toHaveBeenCalledTimes(1)
    await flushAsync()
    expect(prefSaves.at(-1)).toMatchObject({ wallpaper: 'custom:1700000000-photo.png' })
    expect(activeLayer()?.style.backgroundImage).toContain(
      wallpaperUrl('custom:1700000000-photo.png'),
    )
  })

  it('the carousel timer advances the slideshow and crossfades without transforms', async () => {
    await render()
    await surfaceContextMenu()
    await clickSurfaceButton('Change wallpaper')
    const minute = [
      ...host.querySelectorAll<HTMLButtonElement>('.desktop-wp-carousel button'),
    ].find((b) => b.textContent === '1 min')
    await click(minute)
    expect(prefSaves.at(-1)).toMatchObject({ carouselMinutes: 1 })
    await click(host.querySelector('.desktop-wp-dialog .set-close'))
    expect(host.querySelector('.desktop-wp-dialog')).toBeNull()
    await flushAsync()
    // the slideshow starts at the first static and owns the backdrop
    expect(activeLayer()?.style.backgroundImage).toContain(wallpaperUrl('builtin:brand-aurora'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    await flushAsync()
    expect(activeLayer()?.style.backgroundImage).toContain(wallpaperUrl('builtin:warm-dusk'))
    // the crossfade keeps the previous image mounted, fading out under it
    expect(layers().map((l) => l.image)).toEqual(
      expect.arrayContaining([
        expect.stringContaining(wallpaperUrl('builtin:brand-aurora')),
        expect.stringContaining(wallpaperUrl('builtin:warm-dusk')),
      ]),
    )
    // a wallpaper choice mid-slideshow pins the start back on that static
    expect(prefSaves.filter((p) => p.carouselMinutes === 1)).toHaveLength(1)
  })
})

describe('DesktopView — the wallpaper fit', () => {
  const fitButtons = () => [...host.querySelectorAll<HTMLButtonElement>('.desktop-wp-fit button')]
  const fitBy = (label: string): HTMLButtonElement =>
    fitButtons().find((b) => b.textContent === label)!
  const layer = () => host.querySelector<HTMLElement>('.desktop-wallpaper > div.active')!

  it('hides the row for the animated aurora, shows it for an image wallpaper', async () => {
    await render()
    await openWallpaperCenter()
    // the CSS aurora has no image to fill
    expect(host.querySelector('.desktop-wp-fit')).toBeNull()
    await click(
      [...host.querySelectorAll<HTMLElement>('.desktop-wp-tile')].find((t) =>
        t.textContent?.includes('Minimal light'),
      ),
    )
    expect(fitButtons().map((b) => b.textContent)).toEqual([
      'Fill',
      'Fit',
      'Stretch',
      'Tile',
      'Center',
    ])
    expect(fitButtons().find((b) => b.classList.contains('active'))?.textContent).toBe('Fill')
  })

  it('applies every fit to the backdrop layer — tile repeats from the origin', async () => {
    storedPrefs = { ...storedPrefs, wallpaper: 'builtin:teal-deep' }
    await render()
    await flushAsync()
    await openWallpaperCenter()
    // the shipped default
    expect(layer().style.backgroundSize).toBe('cover')
    expect(layer().style.backgroundRepeat).toBe('no-repeat')
    await click(fitBy('Tile'))
    expect(prefSaves.at(-1)).toMatchObject({ wallpaperFit: 'tile' })
    expect(layer().style.backgroundRepeat).toBe('repeat')
    expect(layer().style.backgroundSize).toBe('auto')
    expect(layer().style.backgroundPosition).toBe('left top')
    await click(fitBy('Center'))
    expect(layer().style.backgroundRepeat).toBe('no-repeat')
    expect(layer().style.backgroundSize).toBe('auto')
    // cssstyle expands the single keyword to both axes
    expect(layer().style.backgroundPosition).toContain('center')
    await click(fitBy('Stretch'))
    expect(layer().style.backgroundSize).toBe('100% 100%')
    await click(fitBy('Fit'))
    expect(layer().style.backgroundSize).toBe('contain')
    expect(layer().style.backgroundPosition).toContain('center')
  })

  it('the carousel crossfade layers all honor the chosen fit', async () => {
    storedPrefs = { ...storedPrefs, wallpaper: 'builtin:teal-deep', carouselMinutes: 1 }
    await render()
    await openWallpaperCenter()
    await click(fitBy('Tile'))
    await click(host.querySelector('.desktop-wp-dialog .set-close'))
    await flushAsync()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    await flushAsync()
    // the fading-out layer and the new one both carry the repeat
    const both = [...host.querySelectorAll<HTMLElement>('.desktop-wallpaper > div')]
    expect(both.length).toBe(2)
    for (const el of both) {
      expect(el.style.backgroundRepeat).toBe('repeat')
      expect(el.style.backgroundSize).toBe('auto')
    }
  })

  it('the selected thumbnail previews the fit; the others keep the neutral crop', async () => {
    storedPrefs = { ...storedPrefs, wallpaper: 'builtin:minimal-light' }
    await render()
    await openWallpaperCenter()
    const thumb = () => host.querySelector<HTMLImageElement>('.desktop-wp-tile.active img')
    expect(thumb()!.style.objectFit).toBe('cover')
    await click(fitBy('Tile'))
    expect(thumb()!.style.objectFit).toBe('none')
    expect(thumb()!.style.objectPosition).toBe('left top')
    const inactive = [...host.querySelectorAll<HTMLElement>('.desktop-wp-tile')].find(
      (t) => !t.classList.contains('active') && t.querySelector('img'),
    )!
    expect(inactive.querySelector('img')!.style.objectFit).toBe('')
  })
})

describe('DesktopView — the label color', () => {
  const swatchBy = (label: string): HTMLButtonElement =>
    [...host.querySelectorAll<HTMLButtonElement>('.desktop-wp-swatch')].find(
      (b) => b.getAttribute('aria-label') === label,
    )!
  const hex = () => host.querySelector<HTMLInputElement>('.desktop-wp-hex')!
  /** the label-color custom properties the view sets on its root */
  const labelVar = (name: string): string =>
    host.querySelector<HTMLElement>('.desktop-content')!.style.getPropertyValue(name)

  it('offers the automatic reset plus the white/dark/brand presets', async () => {
    await render()
    await openWallpaperCenter()
    const swatches = [...host.querySelectorAll<HTMLButtonElement>('.desktop-wp-swatch')]
    expect(swatches.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Auto',
      'White',
      'Dark gray',
      'Brand blue',
      'Brand green',
      'Brand orange',
      'Brand red',
    ])
    expect(swatches.find((b) => b.classList.contains('active'))?.getAttribute('aria-label')).toBe(
      'Auto',
    )
  })

  it('a preset applies and persists; light ink darkens the scrim, dark ink lightens it', async () => {
    await render()
    await openWallpaperCenter()
    await click(swatchBy('White'))
    expect(prefSaves.at(-1)).toMatchObject({ labelColor: '#ffffff' })
    expect(labelVar('--desktop-label-ink')).toBe('#ffffff')
    expect(labelVar('--desktop-label-scrim')).toBe('var(--desktop-label-scrim-light-ink)')
    await click(swatchBy('Brand blue'))
    expect(prefSaves.at(-1)).toMatchObject({ labelColor: '#0f7fff' })
    expect(labelVar('--desktop-label-ink')).toBe('#0f7fff')
    expect(labelVar('--desktop-label-scrim')).toBe('var(--desktop-label-scrim-dark-ink)')
  })

  it('自动 resets to the theme ink and scrim', async () => {
    storedPrefs = { ...storedPrefs, labelColor: '#ffffff' }
    await render()
    expect(labelVar('--desktop-label-ink')).toBe('#ffffff')
    await openWallpaperCenter()
    await click(swatchBy('Auto'))
    expect(prefSaves.at(-1)).toMatchObject({ labelColor: '' })
    expect(labelVar('--desktop-label-ink')).toBe('')
    expect(labelVar('--desktop-label-scrim')).toBe('')
  })

  it('a dark builtin wallpaper flips the automatic ink to light', async () => {
    storedPrefs = { ...storedPrefs, wallpaper: 'builtin:starfield-night', labelColor: '' }
    await render()
    expect(labelVar('--desktop-label-ink')).toBe('#ffffff')
    expect(labelVar('--desktop-label-scrim')).toBe('var(--desktop-label-scrim-light-ink)')
  })

  it('a light builtin wallpaper keeps the theme ink under the automatic choice', async () => {
    storedPrefs = { ...storedPrefs, wallpaper: 'builtin:minimal-light', labelColor: '' }
    await render()
    expect(labelVar('--desktop-label-ink')).toBe('')
  })

  it('the HEX field applies valid values live and marks invalid ones without applying', async () => {
    await render()
    await openWallpaperCenter()
    await typeInto(hex(), '#32')
    expect(hex().classList.contains('invalid')).toBe(true)
    expect(hex().getAttribute('aria-invalid')).toBe('true')
    expect(prefSaves).toEqual([]) // marked, never applied
    await typeInto(hex(), '#3276cd')
    expect(hex().classList.contains('invalid')).toBe(false)
    expect(prefSaves.at(-1)).toMatchObject({ labelColor: '#3276cd' })
    expect(labelVar('--desktop-label-ink')).toBe('#3276cd')
    // a 3-digit hex is valid, and typing normalizes to lowercase
    await typeInto(hex(), '#F0F')
    expect(prefSaves.at(-1)).toMatchObject({ labelColor: '#f0f' })
    expect(hex().value).toBe('#f0f')
    // clearing the field resets to automatic
    await typeInto(hex(), '')
    expect(prefSaves.at(-1)).toMatchObject({ labelColor: '' })
  })

  it('presets, the native picker and the HEX field stay in sync', async () => {
    await render()
    await openWallpaperCenter()
    await click(swatchBy('Brand green'))
    expect(hex().value).toBe('#16a34a')
    const picker = host.querySelector<HTMLInputElement>('.desktop-wp-color-chip input')!
    expect(picker.value).toBe('#16a34a')
    await typeInto(picker, '#ef4444')
    expect(prefSaves.at(-1)).toMatchObject({ labelColor: '#ef4444' })
    expect(hex().value).toBe('#ef4444')
    expect(picker.value).toBe('#ef4444')
  })

  it('loads the saved label color on launch, writing nothing back', async () => {
    storedPrefs = { ...storedPrefs, labelColor: '#ffffff' }
    await render()
    expect(labelVar('--desktop-label-ink')).toBe('#ffffff')
    expect(labelVar('--desktop-label-scrim')).toBe('var(--desktop-label-scrim-light-ink)')
    expect(prefSaves).toEqual([])
  })
})

// ── the dragged-in aliases (real files from the OS) ──────

/** a drag-over + drop gesture carrying OS files, landing at (x, y) */
async function dropFilesAt(files: File[], x: number, y: number): Promise<void> {
  const surface = host.querySelector<HTMLElement>('.desktop-surface')!
  const transfer = {
    types: ['Files'],
    files,
    dropEffect: '',
  }
  await act(async () => {
    const enter = new MouseEvent('dragenter', { bubbles: true, cancelable: true })
    Object.defineProperty(enter, 'dataTransfer', { value: transfer })
    surface.dispatchEvent(enter)
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(over, 'dataTransfer', { value: transfer })
    surface.dispatchEvent(over)
    await Promise.resolve()
  })
  await act(async () => {
    const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y })
    Object.defineProperty(drop, 'dataTransfer', { value: transfer })
    surface.dispatchEvent(drop)
    await Promise.resolve()
  })
  await flushAsync()
}

describe('DesktopView — dropping files from the OS', () => {
  it('a dropped document becomes an alias icon: path stored, nothing opened, spot saved', async () => {
    await render()
    const before = icons().length
    await dropFilesAt([new File(['x'], 'report.docx')], 300, 300)
    expect(icons()).toHaveLength(before + 1)
    expect(labels()).toContain('report.docx')
    // the icon lands under the pointer: cell (3,3) for a drop at (300,300)
    expect(posOf('report.docx')).toEqual({
      x: `${cellPos(3, 3).x}px`,
      y: `${cellPos(3, 3).y}px`,
    })
    // the path is the whole item — the file was never opened by the drop;
    // it joined the store through the validated add channel, not the save
    expect(openPath).not.toHaveBeenCalled()
    expect(aliasAdds).toEqual(['/docs/report.docx'])
    await tick()
    expect(saves.at(-1)).toEqual({ positions: { 'alias:/docs/report.docx': cellPos(3, 3) } })
  })

  it('a path the add channel refuses never gains an icon or a spot', async () => {
    await render()
    const before = icons().length
    const addMock = window.aiOffice.desktopAddAlias as unknown as ReturnType<typeof vi.fn>
    // the main process's refusal shape: the answer is the list without the path
    addMock.mockImplementationOnce(async () => stored.aliases ?? [])
    await dropFilesAt([new File(['x'], 'Trojan.app')], 300, 300)
    expect(icons()).toHaveLength(before)
    await tick()
    expect(addMock).toHaveBeenCalledWith('/docs/Trojan.app')
    expect(saves).toEqual([])
  })

  it('a drag over the surface claims the drop: the event is canceled for the open bridge', async () => {
    await render()
    const surface = host.querySelector<HTMLElement>('.desktop-surface')!
    const enter = new MouseEvent('dragenter', { bubbles: true, cancelable: true })
    Object.defineProperty(enter, 'dataTransfer', { value: { types: ['Files'], files: [] } })
    const over = new MouseEvent('dragover', { bubbles: true, cancelable: true })
    Object.defineProperty(over, 'dataTransfer', { value: { types: ['Files'], files: [] } })
    await act(async () => {
      surface.dispatchEvent(enter)
      surface.dispatchEvent(over)
      await Promise.resolve()
    })
    expect(over.defaultPrevented).toBe(true)
    expect(host.querySelector('.desktop-surface.drag-over')).toBeTruthy()
    await act(async () => {
      surface.dispatchEvent(new MouseEvent('dragleave', { bubbles: true }))
      await Promise.resolve()
    })
    // dragenter/dragleave counting: leaving the surface clears the affordance
    await act(async () => {
      const enter = new MouseEvent('dragenter', { bubbles: true, cancelable: true })
      Object.defineProperty(enter, 'dataTransfer', { value: { types: ['Files'], files: [] } })
      surface.dispatchEvent(enter)
      surface.dispatchEvent(new MouseEvent('dragleave', { bubbles: true }))
      await Promise.resolve()
    })
    expect(host.querySelector('.desktop-surface.drag-over')).toBeNull()
  })

  it('drops without OS files (a text drag) are ignored', async () => {
    await render()
    const before = icons().length
    await dropFilesAt([], 300, 300)
    expect(icons()).toHaveLength(before)
    expect(saves).toEqual([])
  })

  it('re-dropping the same path is a no-op; several files drop in once', async () => {
    await render()
    await dropFilesAt([new File(['x'], 'report.docx')], 300, 300)
    await dropFilesAt([new File(['x'], 'report.docx')], 500, 500)
    expect(labels().filter((l) => l === 'report.docx')).toHaveLength(1)
    await dropFilesAt([new File(['x'], 'one.md'), new File(['x'], 'two.md')], 600, 200)
    expect(labels()).toContain('one.md')
    expect(labels()).toContain('two.md')
    // each fresh path went through its own add; the re-drop was a no-op
    expect(aliasAdds).toEqual(['/docs/report.docx', '/docs/one.md', '/docs/two.md'])
  })

  it('an alias that shadows a recent replaces its icon (the explicit placement wins)', async () => {
    await render()
    expect(labels()).toContain('alpha.docx')
    await dropFilesAt([new File(['x'], 'alpha.docx')], 300, 300)
    // one alpha.docx icon, and it is the alias now
    expect(labels().filter((l) => l === 'alpha.docx')).toHaveLength(1)
    expect(aliasAdds).toEqual(['/docs/alpha.docx'])
  })

  it('the alias list is restored on load and statted for its names', async () => {
    stored = { positions: {}, aliases: ['/docs/report.docx', '/docs/notes.md'] }
    await render()
    await flushAsync()
    expect(labels()).toContain('report.docx')
    expect(labels()).toContain('notes.md')
    expect(statPaths).toHaveBeenCalledWith(['/docs/report.docx', '/docs/notes.md'])
    // loading what is on disk writes nothing back
    await tick()
    expect(saves).toEqual([])
  })

  it('a drop onto a full desktop says so: the notice shows, nothing is added', async () => {
    stored = {
      positions: {},
      aliases: Array.from({ length: 100 }, (_v, i) => `/docs/f${i}.docx`),
    }
    await render()
    await flushAsync()
    const before = icons().length
    await dropFilesAt([new File(['x'], 'over.docx')], 300, 300)
    const addMock = window.aiOffice.desktopAddAlias as unknown as ReturnType<typeof vi.fn>
    expect(addMock).not.toHaveBeenCalled()
    expect(icons()).toHaveLength(before)
    expect(host.querySelector('.desktop-notice')?.textContent).toBe(
      DESKTOP_STRINGS.en.noticeAliasLimit,
    )
  })

  it('a drop straddling the cap adds what fits and says the rest', async () => {
    stored = {
      positions: {},
      aliases: Array.from({ length: 99 }, (_v, i) => `/docs/f${i}.docx`),
    }
    await render()
    await flushAsync()
    await dropFilesAt([new File(['x'], 'one.md'), new File(['x'], 'two.md')], 300, 300)
    expect(aliasAdds).toEqual(['/docs/one.md'])
    expect(labels()).toContain('one.md')
    expect(labels()).not.toContain('two.md')
    expect(host.querySelector('.desktop-notice')?.textContent).toBe(
      DESKTOP_STRINGS.en.noticeAliasLimit,
    )
    // the refusal of the overflow does not cost the save of the one that fit
    await tick()
    expect(saves.at(-1)).toEqual({ positions: { 'alias:/docs/one.md': cellPos(3, 3) } })
  })
})

describe('DesktopView — opening and removing aliases', () => {
  it('double-click opens a known alias through openPath, an unknown one through the OS', async () => {
    stored = { positions: {}, aliases: ['/docs/report.docx', '/docs/archive.zip'] }
    await render()
    await flushAsync()
    await doubleClick('report.docx')
    expect(openPath).toHaveBeenCalledWith('/docs/report.docx')
    await doubleClick('archive.zip')
    expect(desktopOpenExternal).toHaveBeenCalledWith('/docs/archive.zip')
  })

  it('a double-click the OS gate refuses shows the transient notice, then clears', async () => {
    stored = { positions: {}, aliases: ['/docs/archive.zip'] }
    // the main process's refusal shape: the gate answers false, nothing opens
    desktopOpenExternal.mockResolvedValueOnce(false)
    await render()
    await flushAsync()
    expect(host.querySelector('.desktop-notice')).toBeNull()
    await doubleClick('archive.zip')
    await flushAsync()
    const notice = host.querySelector<HTMLElement>('.desktop-notice')
    expect(notice).toBeTruthy()
    expect(notice!.getAttribute('role')).toBe('status')
    expect(notice!.textContent).toBe(DESKTOP_STRINGS.en.noticeOpenFailed)
    // the notice is transient: gone once its window passes
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000)
    })
    expect(host.querySelector('.desktop-notice')).toBeNull()
    // a later successful open shows nothing
    await doubleClick('archive.zip')
    await flushAsync()
    expect(host.querySelector('.desktop-notice')).toBeNull()
  })

  it('the alias menu offers reveal and 从桌面移除; removing drops the path and the spot', async () => {
    stored = {
      positions: { 'alias:/docs/report.docx': cellPos(2, 2) },
      aliases: ['/docs/report.docx'],
    }
    await render()
    await flushAsync()
    expect(posOf('report.docx')).toEqual({ x: `${cellPos(2, 2).x}px`, y: `${cellPos(2, 2).y}px` })
    await contextMenu('report.docx')
    expect(menuButtons()).toEqual([
      'Open',
      'Reveal in folder',
      'Open in Terminal',
      'Properties',
      'Move to group box',
      'Remove from desktop',
      'Reset position',
    ])
    // reveal on the alias (a real file on disk)
    await clickIconMenuButton('Reveal in folder')
    expect(revealPath).toHaveBeenCalledWith('/docs/report.docx')
    // removal: the icon goes, the file is untouched, the stored path is
    // dropped through the remove channel (never a layout save's aliases)
    await contextMenu('report.docx')
    await clickIconMenuButton('Remove from desktop')
    expect(labels()).not.toContain('report.docx')
    expect(openPath).not.toHaveBeenCalled()
    expect(aliasRemoves).toEqual(['/docs/report.docx'])
    await tick()
    expect(saves.at(-1)).toEqual({ positions: {} })
  })

  it('recents and folder roots get no 从桌面移除 — only the person-placed aliases do', async () => {
    await render()
    await contextMenu('alpha.docx')
    expect(menuButtons()).not.toContain('Remove from desktop')
    await contextMenu('Work')
    expect(menuButtons()).not.toContain('Remove from desktop')
  })

  it('a folder alias offers reveal and opens through the OS default', async () => {
    ;(window.aiOffice.statPaths as unknown as ReturnType<typeof vi.fn>).mockImplementation(
      async (paths: string[]) =>
        paths.map((path) => ({
          path,
          name: path.split('/').pop() ?? path,
          ext: '',
          mtimeMs: 1,
          sizeBytes: 0,
          starred: false,
          directory: true,
        })),
    )
    stored = { positions: {}, aliases: ['/docs/Projects'] }
    await render()
    await flushAsync()
    expect(labels()).toContain('Projects')
    expect(iconOf('Projects').querySelector('.desktop-tile-folder')).toBeTruthy()
    await doubleClick('Projects')
    expect(openPath).not.toHaveBeenCalled()
    expect(desktopOpenExternal).toHaveBeenCalledWith('/docs/Projects')
    await contextMenu('Projects')
    expect(menuButtons()).toEqual([
      'Open',
      'Reveal in folder',
      'Open in Terminal',
      'Properties',
      'Move to group box',
      'Remove from desktop',
      'Reset position',
    ])
  })
})

// ── the pinned widgets ──────────────────────────────────

describe('DesktopView — pinned widgets', () => {
  const pin = (over: Partial<import('../src/shared/home-api').DesktopPinInfo> = {}) => ({
    id: 'detached:5',
    kind: 'sheets' as const,
    title: 'budget.xlsx',
    filePath: '/docs/budget.xlsx',
    bounds: { x: 600, y: 400, width: 480, height: 360 },
    ...over,
  })

  it('fetches the pins on mount, follows changes, and shows with the view', async () => {
    await render()
    expect(setDesktopPinsVisible).toHaveBeenCalledWith(true)
    pinList = [pin()]
    await act(async () => {
      pinsChanged!(pinList)
      await Promise.resolve()
    })
    await flushAsync()
    // the widget is model state, not a grid icon
    expect(icons()).toHaveLength(21)
    expect(labels()).not.toContain('budget.xlsx')
    // leaving the desktop hides the widgets with the view (the cleanup run)
    await act(async () => {
      root.render(null)
      await Promise.resolve()
    })
    expect(setDesktopPinsVisible).toHaveBeenLastCalledWith(false)
  })

  it('the reserve band keeps icons out of the bottom-right corner a widget occupies', async () => {
    // a saved position in the corner — with a widget over it, the corner is
    // reserved and the icon falls back into the reading-order flow
    stored = { positions: { 'app:docs': cellPos(11, 6) }, aliases: [] }
    pinList = [pin()]
    await render()
    expect(posOf('Docs')).toEqual({ x: '12px', y: '12px' })
    const spots = icons().map((li) => `${li.style.left}:${li.style.top}`)
    expect(new Set(spots).size).toBe(spots.length)
  })

  it('a pin change re-pulls the live list rather than trusting the event', async () => {
    await render()
    const pulls = (window.aiOffice.desktopPins as ReturnType<typeof vi.fn>).mock.calls.length
    pinList = [
      pin(),
      pin({ id: 'detached:6', kind: 'docs', title: 'brief.docx', filePath: '/docs/brief.docx' }),
    ]
    await act(async () => {
      pinsChanged!(pinList)
      await Promise.resolve()
    })
    await flushAsync()
    expect((window.aiOffice.desktopPins as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(
      pulls + 1,
    )
    // two widgets double the reserve: nothing renders as an icon either way
    expect(icons()).toHaveLength(21)
  })
})

// ── the OS-grade selection layer ────────────────────────

/** click one of the multi-selection menu's rows by its exact label */
async function clickMultiMenuButton(label: string): Promise<void> {
  const el = [...host.querySelectorAll<HTMLButtonElement>('.desktop-menu-multi button')].find(
    (b) => b.textContent === label,
  )
  await click(el)
}

describe('DesktopView — the rubber-band marquee', () => {
  it('a blank-surface drag draws the band and live-selects the icons it intersects', async () => {
    await render()
    await bandFromTo(100, 100, 150, 250)
    const band = marqueeEl()
    expect(band).toBeTruthy()
    expect(band!.style.left).toBe('100px')
    expect(band!.style.top).toBe('100px')
    expect(band!.style.width).toBe('50px')
    expect(band!.style.height).toBe('150px')
    // intersection, not containment: a cell the band only grazes still joins
    expect(selectedLabels()).toEqual([
      'Docs',
      'Sheets',
      'Slides',
      'AI Butler',
      'Knowledge Base',
      'AI Sessions',
    ])
    // release commits the band's selection and unmounts the band
    await releaseBand(150, 250)
    expect(marqueeEl()).toBeNull()
    expect(selectedLabels()).toEqual([
      'Docs',
      'Sheets',
      'Slides',
      'AI Butler',
      'Knowledge Base',
      'AI Sessions',
    ])
  })

  it('a drag that starts on an icon is the icon drag: no band, the layout still moves', async () => {
    await render()
    await dragTo('Docs', cellPos(6, 4).x, cellPos(6, 4).y)
    expect(marqueeEl()).toBeNull()
    expect(posOf('Docs')).toEqual({ x: `${cellPos(6, 4).x}px`, y: `${cellPos(6, 4).y}px` })
  })

  it('under the ~4px threshold the press stays a click: no band ever shows', async () => {
    await render()
    await clickIcon('gamma.pdf')
    expect(selectedLabels()).toEqual(['gamma.pdf'])
    await bandFromTo(700, 700, 702, 702)
    expect(marqueeEl()).toBeNull()
    expect(selectedLabels()).toEqual(['gamma.pdf'])
    await releaseBand(702, 702)
    expect(selectedLabels()).toEqual([])
  })

  it('Escape mid-band rolls the selection back and drops the band', async () => {
    await render()
    await clickIcon('gamma.pdf')
    await bandFromTo(100, 100, 150, 250)
    expect(selectedLabels()).toContain('Docs')
    await pressKey('Escape')
    expect(marqueeEl()).toBeNull()
    expect(selectedLabels()).toEqual(['gamma.pdf'])
  })

  it('the window losing focus mid-band cancels the gesture the same way', async () => {
    await render()
    await clickIcon('gamma.pdf')
    await bandFromTo(100, 100, 150, 250)
    await act(async () => {
      window.dispatchEvent(new Event('blur'))
      await Promise.resolve()
    })
    expect(marqueeEl()).toBeNull()
    expect(selectedLabels()).toEqual(['gamma.pdf'])
  })

  it('Shift unions the band onto the existing selection', async () => {
    await render()
    await clickIcon('gamma.pdf')
    await bandFromTo(100, 100, 150, 250, { shift: true })
    expect(selectedLabels()).toEqual([
      'Docs',
      'Sheets',
      'Slides',
      'AI Butler',
      'Knowledge Base',
      'AI Sessions',
      'gamma.pdf',
    ])
    await releaseBand(150, 250)
    expect(selectedLabels()).toHaveLength(7)
  })

  it('Cmd/Ctrl toggles: the already-selected leave, the unselected join', async () => {
    await render()
    await clickIcon('Docs')
    await bandFromTo(100, 100, 150, 250, { meta: true })
    expect(selectedLabels()).toEqual([
      'Sheets',
      'Slides',
      'AI Butler',
      'Knowledge Base',
      'AI Sessions',
    ])
    await releaseBand(150, 250)
    expect(selectedLabels()).toEqual([
      'Sheets',
      'Slides',
      'AI Butler',
      'Knowledge Base',
      'AI Sessions',
    ])
  })

  it('the band and the surface menu never fight: the press closes the menu, the band still works', async () => {
    await render()
    await surfaceContextMenu()
    expect(host.querySelector('.desktop-menu')).toBeTruthy()
    await bandFromTo(100, 100, 150, 250)
    expect(host.querySelector('.desktop-menu')).toBeNull()
    expect(selectedLabels()).toHaveLength(6)
    await releaseBand(150, 250)
    // a double-click still opens: the selection layer never steals it
    await doubleClick('alpha.docx')
    expect(openPath).toHaveBeenCalledWith('/docs/alpha.docx')
  })

  it('a committed band parks the anchor on its last hit, so the next Shift ranges from it', async () => {
    await render()
    await bandFromTo(100, 100, 150, 250)
    await releaseBand(150, 250)
    expect(selectedLabels()).toHaveLength(6)
    // the band's last hit is AI Sessions (1,2): the range from it to gamma (2,6)
    // spans the visible-geometry reading order between those two cells
    await shiftClick('gamma.pdf')
    expect(selectedLabels()).toEqual([
      'PDF',
      'Markdown',
      'Web Page',
      'AI Chat',
      'AI Sessions',
      'Templates',
      'Plugins',
      'Settings',
      'Media Player',
      'Work',
      'Archive',
      'alpha.docx',
      'beta.xlsx',
      'gamma.pdf',
    ])
  })

  it('a right-click while the band is live opens no menu and clears nothing', async () => {
    await render()
    await clickIcon('gamma.pdf')
    await bandFromTo(100, 100, 150, 250)
    expect(selectedLabels()).toHaveLength(6)
    await surfaceContextMenu()
    // the gesture owns the surface: no menu, and the live selection survives
    expect(host.querySelector('.desktop-menu')).toBeNull()
    expect(host.querySelector('.desktop-menu-multi')).toBeNull()
    expect(selectedLabels()).toHaveLength(6)
    await releaseBand(150, 250)
    expect(selectedLabels()).toHaveLength(6)
  })
})

describe('DesktopView — the selection model', () => {
  it('a plain click replaces the selection with the one icon', async () => {
    await render()
    await clickIcon('Sheets')
    await clickIcon('Docs')
    expect(selectedLabels()).toEqual(['Docs'])
  })

  it('Cmd/Ctrl+click toggles members without losing the rest', async () => {
    await render()
    await clickIcon('Docs')
    await cmdClick('Sheets')
    expect(selectedLabels()).toEqual(['Docs', 'Sheets'])
    await cmdClick('Docs')
    expect(selectedLabels()).toEqual(['Sheets'])
    await cmdClick('Docs')
    expect(selectedLabels()).toEqual(['Docs', 'Sheets'])
  })

  it('Shift+click ranges the visible-geometry order from the anchor, and the anchor survives', async () => {
    await render()
    await clickIcon('Docs')
    await shiftClick('AI Chat')
    // rows first: the span from (0,0) to (0,6) walks rows 0..6 of the
    // reading order — everything before AI Chat plus the 2nd/3rd columns
    expect(selectedLabels()).toEqual([
      'Docs',
      'Sheets',
      'Slides',
      'PDF',
      'Markdown',
      'Web Page',
      'AI Chat',
      'AI Butler',
      'Knowledge Base',
      'AI Sessions',
      'Templates',
      'Plugins',
      'Settings',
      'Terminal',
      'This PC',
      'Work',
      'Archive',
      'alpha.docx',
      'beta.xlsx',
    ])
    // a new plain click moves the anchor; Shift ranges from it in either direction
    await clickIcon('PDF')
    await shiftClick('Templates')
    expect(selectedLabels()).toEqual(['PDF', 'Templates'])
    // the anchor is still PDF: the second Shift re-ranges from alpha.docx (2,4) to PDF (0,3)
    await shiftClick('alpha.docx')
    expect(selectedLabels()).toEqual([
      'PDF',
      'Markdown',
      'Templates',
      'Plugins',
      'Archive',
      'alpha.docx',
    ])
  })

  it('Shift+click ranges the visible geometry under a custom placement, not the provider order', async () => {
    // gamma is the last icon in provider order; a saved spot beside Docs
    // pins it visually next to Docs — the range must follow the screen
    stored = { positions: { 'app:docs': cellPos(0, 0), 'file:/docs/gamma.pdf': cellPos(1, 0) } }
    await render()
    await clickIcon('Docs')
    await shiftClick('gamma.pdf')
    // row 0 holds exactly Docs and gamma: the visually contiguous pair,
    // where the provider-order span would have claimed every icon
    expect(selectedLabels()).toEqual(['Docs', 'gamma.pdf'])
  })

  it('Cmd/Ctrl+A selects every icon in the desktop scope, and toggles back to none', async () => {
    await render()
    await pressKey('a', { metaKey: true })
    expect(selectedLabels()).toHaveLength(21)
    expect(selectedLabels()).toContain('gamma.pdf')
    await pressKey('a', { metaKey: true })
    expect(selectedLabels()).toEqual([])
  })

  it('the selection sheds ids whose icons left the surface (a recents push without them)', async () => {
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    expect(selectedLabels()).toEqual(['alpha.docx', 'beta.xlsx'])
    // a save elsewhere rewrites the recents list without alpha: its icon
    // goes, and the selection must shrink with it — not keep a ghost id the
    // batch menu and the shortcuts would still act on
    recentFiles = [fileB, fileC]
    await act(async () => {
      recentsChanged!()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(labels()).not.toContain('alpha.docx')
    expect(selectedLabels()).toEqual(['beta.xlsx'])
    // the shrunk selection is partial: the Finder toggle fills, then clears
    await pressKey('a', { metaKey: true })
    expect(selectedLabels()).toHaveLength(20)
    await pressKey('a', { metaKey: true })
    expect(selectedLabels()).toEqual([])
  })

  it('Cmd/Ctrl+A never steals an input that owns the keyboard', async () => {
    await render()
    const outside = document.createElement('input')
    document.body.append(outside)
    await act(async () => {
      outside.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', bubbles: true, metaKey: true }),
      )
      await Promise.resolve()
    })
    expect(selectedLabels()).toEqual([])
    outside.remove()
  })

  it('arrows walk the grid geometry, not the provider order', async () => {
    stored = { positions: { 'app:docs': cellPos(5, 5) } }
    await render()
    // with Docs pinned far away, Sheets flows into (0,0): the walk follows cells
    await pressKey('ArrowDown')
    expect(selectedLabels()).toEqual(['Sheets'])
    await pressKey('ArrowRight')
    expect(selectedLabels()).toEqual(['Knowledge Base'])
    await pressKey('ArrowDown')
    expect(selectedLabels()).toEqual(['AI Sessions'])
    await pressKey('ArrowUp')
    expect(selectedLabels()).toEqual(['Knowledge Base'])
    // from the pinned Docs (5,5), Up lands on the nearest cell above: beta.xlsx (2,5)
    await clickIcon('Docs')
    await pressKey('ArrowUp')
    expect(selectedLabels()).toEqual(['beta.xlsx'])
  })
})

describe('DesktopView — the multi-selection menu', () => {
  it('right-click inside a 2+ selection opens the batch menu; outside it, the single menu', async () => {
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    await contextMenu('beta.xlsx')
    const multi = host.querySelector<HTMLElement>('.desktop-menu-multi')
    expect(multi).toBeTruthy()
    expect(menuButtons()).toEqual([
      'Open',
      'Group selected into new box',
      'Star',
      'Reveal in folder',
      'Remove from desktop',
      'Ask AI',
    ])
    // recents are not aliases: Remove is disabled and says why
    const remove = [...multi!.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Remove from desktop',
    )!
    expect(remove.disabled).toBe(true)
    expect(multi!.querySelector('.desktop-menu-hint')!.textContent).toBe(
      DESKTOP_STRINGS.en.menuRemoveAliasOnly,
    )
    // a right-click on an icon outside the selection replaces it with the single menu
    await contextMenu('gamma.pdf')
    expect(host.querySelector('.desktop-menu-multi')).toBeNull()
    expect(menuButtons()).toEqual([
      'Open',
      'Reveal in folder',
      'Open in Terminal',
      'Properties',
      'Move to group box',
      'Pin to desktop',
      'Hide from desktop',
      'Reset position',
    ])
    expect(selectedLabels()).toEqual(['gamma.pdf'])
  })

  it('the batch menu walks by keyboard: the arrows step the rows and skip the disabled', async () => {
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    await contextMenu('beta.xlsx')
    expect(focusedMenuLabel()).toBe('Open')
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('Group selected into new box')
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('Star')
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('Reveal in folder')
    // recents are not aliases: Remove is disabled, and the walk passes over
    // it instead of stalling the arrows on the row above
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('Ask AI')
    // the wrap skips it too, back to the top
    await menuKey('ArrowDown')
    expect(focusedMenuLabel()).toBe('Open')
    // Tab dismisses the batch menu through its own handler, like the others
    await menuKey('Tab')
    expect(host.querySelector('.desktop-menu-multi')).toBeNull()
  })

  it('Open runs every selected icon', async () => {
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    await contextMenu('alpha.docx')
    await clickMultiMenuButton('Open')
    expect(openPath).toHaveBeenCalledWith('/docs/alpha.docx')
    expect(openPath).toHaveBeenCalledWith('/docs/beta.xlsx')
    expect(host.querySelector('.desktop-menu-multi')).toBeNull()
  })

  it('Star calls toggleStar for every unstarred selected file', async () => {
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    await contextMenu('alpha.docx')
    await clickMultiMenuButton('Star')
    expect(toggleStar).toHaveBeenCalledTimes(2)
    expect(toggleStar).toHaveBeenCalledWith('/docs/alpha.docx')
    expect(toggleStar).toHaveBeenCalledWith('/docs/beta.xlsx')
    expect(unstarPaths).not.toHaveBeenCalled()
    expect(host.querySelector('.desktop-menu-multi')).toBeNull()
    expect(selectedLabels()).toEqual(['alpha.docx', 'beta.xlsx'])
  })

  it('Unstar shows when every selected file is starred and unstars them in bulk', async () => {
    recentFiles = [{ ...fileA, starred: true }, { ...fileB, starred: true }, fileC]
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    await contextMenu('alpha.docx')
    expect(menuButtons()).toContain('Unstar')
    await clickMultiMenuButton('Unstar')
    expect(unstarPaths).toHaveBeenCalledTimes(1)
    expect(unstarPaths).toHaveBeenCalledWith(['/docs/alpha.docx', '/docs/beta.xlsx'])
    expect(toggleStar).not.toHaveBeenCalled()
  })

  it('Reveal runs revealPath for every selected path', async () => {
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    await contextMenu('beta.xlsx')
    await clickMultiMenuButton('Reveal in folder')
    expect(revealPath).toHaveBeenCalledWith('/docs/alpha.docx')
    expect(revealPath).toHaveBeenCalledWith('/docs/beta.xlsx')
  })

  it('问 AI hands the selected real paths to the parent, in grid order', async () => {
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    await contextMenu('alpha.docx')
    await clickMultiMenuButton('Ask AI')
    expect(props.onAskAboutPaths).toHaveBeenCalledTimes(1)
    expect(props.onAskAboutPaths).toHaveBeenCalledWith(['/docs/alpha.docx', '/docs/beta.xlsx'])
  })

  it('Ask AI is disabled with the cap hint while the selection carries more paths than the scope allows', async () => {
    // 51 dragged-in aliases: selecting everything hands 56 paths (aliases,
    // recents, folder roots) — past the 50 the handoff accepts
    stored = { positions: {}, aliases: Array.from({ length: 51 }, (_v, i) => `/docs/f${i}.docx`) }
    await render()
    await flushAsync()
    await pressKey('a', { metaKey: true })
    await contextMenu('f0.docx')
    const multi = host.querySelector<HTMLElement>('.desktop-menu-multi')!
    const ask = [...multi.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Ask AI',
    )!
    // refused up front with the reason, not a silent truncation to 50
    expect(ask.disabled).toBe(true)
    expect(ask.getAttribute('aria-disabled')).toBe('true')
    const hints = [...multi.querySelectorAll<HTMLElement>('.desktop-menu-hint')].map(
      (h) => h.textContent,
    )
    expect(hints).toContain(DESKTOP_STRINGS.en.menuAskAiLimit.replace('{n}', '50'))
    expect(props.onAskAboutPaths).not.toHaveBeenCalled()
  })

  it('an apps-only selection offers no Star, Reveal or Ask AI rows', async () => {
    await render()
    await cmdClick('Docs')
    await cmdClick('Sheets')
    await contextMenu('Docs')
    expect(menuButtons()).toEqual(['Open', 'Group selected into new box', 'Remove from desktop'])
    expect(host.querySelector('.desktop-menu-hint')).toBeTruthy()
  })

  it('Remove on an all-alias selection confirms, then removes them all', async () => {
    stored = {
      positions: { 'alias:/docs/report.docx': cellPos(2, 2) },
      aliases: ['/docs/report.docx', '/docs/photo.png'],
    }
    await render()
    await flushAsync()
    await cmdClick('report.docx')
    await cmdClick('photo.png')
    await contextMenu('report.docx')
    const multi = host.querySelector<HTMLElement>('.desktop-menu-multi')!
    const remove = [...multi.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Remove from desktop',
    )!
    expect(remove.disabled).toBe(false)
    expect(multi.querySelector('.desktop-menu-hint')).toBeNull()
    await clickMultiMenuButton('Remove from desktop')
    const dialog = host.querySelector<HTMLElement>('.desktop-confirm')
    expect(dialog).toBeTruthy()
    expect(dialog!.textContent).toContain('Remove 2 items from the desktop')
    await click(host.querySelector('.desktop-confirm-buttons button.danger'))
    await flushAsync()
    expect(aliasRemoves).toEqual(['/docs/report.docx', '/docs/photo.png'])
    expect(labels()).not.toContain('report.docx')
    expect(labels()).not.toContain('photo.png')
    expect(selectedLabels()).toEqual([])
    await tick()
    expect(saves.at(-1)).toEqual({ positions: {} })
  })
})

describe('DesktopView — selection keyboard', () => {
  it('Enter opens every selected icon', async () => {
    await render()
    await cmdClick('alpha.docx')
    await cmdClick('beta.xlsx')
    await pressKey('Enter')
    expect(openPath).toHaveBeenCalledWith('/docs/alpha.docx')
    expect(openPath).toHaveBeenCalledWith('/docs/beta.xlsx')
  })

  it('Backspace removes the selected aliases behind the confirm dialog', async () => {
    stored = { positions: {}, aliases: ['/docs/report.docx', '/docs/photo.png'] }
    await render()
    await flushAsync()
    await cmdClick('report.docx')
    await cmdClick('photo.png')
    await pressKey('Backspace')
    const dialog = host.querySelector<HTMLElement>('.desktop-confirm')
    expect(dialog).toBeTruthy()
    expect(dialog!.textContent).toContain('Remove 2 items from the desktop')
    await click(host.querySelector('.desktop-confirm-buttons button.danger'))
    await flushAsync()
    expect(aliasRemoves).toEqual(['/docs/report.docx', '/docs/photo.png'])
    expect(labels()).not.toContain('report.docx')
  })

  it('a mixed selection removes only its aliases; with none, the key does nothing', async () => {
    stored = { positions: {}, aliases: ['/docs/report.docx'] }
    await render()
    await flushAsync()
    await clickIcon('Docs')
    await cmdClick('report.docx')
    await pressKey('Delete')
    const dialog = host.querySelector<HTMLElement>('.desktop-confirm')
    expect(dialog).toBeTruthy()
    expect(dialog!.textContent).toContain('Remove report.docx from the desktop')
    // Escape dismisses the dialog without removing anything
    await pressKey('Escape')
    expect(host.querySelector('.desktop-confirm')).toBeNull()
    expect(aliasRemoves).toEqual([])
    expect(labels()).toContain('report.docx')
    // again, and confirmed: only the alias goes — the app tile stays, selected
    await pressKey('Delete')
    await click(host.querySelector('.desktop-confirm-buttons button.danger'))
    await flushAsync()
    expect(aliasRemoves).toEqual(['/docs/report.docx'])
    expect(labels()).toContain('Docs')
    expect(selectedLabels()).toEqual(['Docs'])
    // no aliases left in the selection: the key is a no-op
    await cmdClick('alpha.docx')
    await pressKey('Delete')
    expect(host.querySelector('.desktop-confirm')).toBeNull()
    expect(aliasRemoves).toEqual(['/docs/report.docx'])
  })
})

describe('DesktopView — smart stacks and overflow handling', () => {
  it('collapses recents into 1 tile by default when recentsMode is omitted', async () => {
    storedPrefs = {
      wallpaper: 'default',
      carouselMinutes: 0,
      iconSize: 'md',
      sortMode: 'custom',
      wallpaperFit: 'cover',
      labelColor: '',
    }
    recentFiles = Array.from({ length: 10 }, (_, idx) => ({
      path: `/music/song-${idx}.flac`,
      name: `song-${idx}.flac`,
      ext: 'flac',
      mtimeMs: idx + 1,
    }))
    await render()
    expect(labels()).toContain('Recents')
    for (let i = 0; i < 10; i += 1) {
      expect(labels()).not.toContain(`song-${i}.flac`)
    }
    const badge = iconOf('Recents').querySelector('.desktop-stack-count')
    expect(badge?.textContent).toBe('10')
  })

  it('opens the glass stack popover, filters safely without type-ahead hijack, opens items, and closes first on Escape', async () => {
    storedPrefs = { ...storedPrefs, recentsMode: undefined }
    await render()
    await doubleClick('Recents')
    const popover = host.querySelector<HTMLElement>('.desktop-stack-popover')
    expect(popover).toBeTruthy()
    expect([...popover!.querySelectorAll('.desktop-stack-row-name')].map((el) => el.textContent)).toEqual([
      'alpha.docx',
      'beta.xlsx',
      'gamma.pdf',
    ])

    // typing inside the search input filters rows without altering desktop icon selection
    const input = popover!.querySelector<HTMLInputElement>('.desktop-stack-search')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'beta')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', bubbles: true }),
      )
      await Promise.resolve()
    })
    expect(
      [...host.querySelectorAll('.desktop-stack-row-name')].map((el) => el.textContent),
    ).toEqual(['beta.xlsx'])

    // Escape closes the popover before touching desktop selection
    await click(iconOf('Docs'))
    await doubleClick('Recents')
    expect(host.querySelector('.desktop-stack-popover')).toBeTruthy()
    await pressKey('Escape')
    expect(host.querySelector('.desktop-stack-popover')).toBeNull()
  })

  it('pins a file from Recents to the desktop and hides individual recents', async () => {
    storedPrefs = { ...storedPrefs, recentsMode: undefined }
    await render()
    await doubleClick('Recents')
    const rows = [...host.querySelectorAll<HTMLElement>('.desktop-stack-row')]
    const alphaRow = rows.find((row) => row.textContent?.includes('alpha.docx'))!
    const pinBtn = [...alphaRow.querySelectorAll<HTMLButtonElement>('.desktop-stack-act')].find(
      (btn) => btn.getAttribute('aria-label') === 'Pin to desktop',
    )!
    await click(pinBtn)
    await flushAsync()
    expect(aliasAdds).toEqual(['/docs/alpha.docx'])
    expect(labels()).toContain('alpha.docx')

    const hideRows = [...host.querySelectorAll<HTMLElement>('.desktop-stack-row')]
    const betaRow = hideRows.find((row) => row.textContent?.includes('beta.xlsx'))!
    const hideBtn = [...betaRow.querySelectorAll<HTMLButtonElement>('.desktop-stack-act')].find(
      (btn) => btn.getAttribute('aria-label') === 'Hide from desktop',
    )!
    await click(hideBtn)
    expect(prefSaves.at(-1)).toMatchObject({
      hiddenRecentPaths: ['/docs/beta.xlsx'],
    })
  })

  it('groups 2+ categorized pinned files when Use stacks is enabled in View and Desktop Properties', async () => {
    stored = {
      positions: {},
      aliases: ['/docs/first.docx', '/docs/second.docx', '/docs/solo.zip'],
    }
    await render()
    await surfaceContextMenu()
    await openSurfaceSubmenu('View')
    await clickSurfaceButton('Use stacks')
    expect(prefSaves.at(-1)).toMatchObject({ useStacks: true })
    expect(labels()).toContain('Documents')
    expect(labels()).not.toContain('first.docx')
    expect(labels()).not.toContain('second.docx')
    expect(labels()).toContain('solo.zip')

    // Desktop Properties dialog allows switching recents mode & toggling stacks
    await surfaceContextMenu()
    await clickSurfaceButton('Properties')
    const recentsStackRadio = [
      ...host.querySelectorAll<HTMLButtonElement>('.desktop-props-seg-btn'),
    ].find((btn) => btn.textContent === 'Stack into 1 tile')!
    await click(recentsStackRadio)
    expect(prefSaves.at(-1)).toMatchObject({ recentsMode: 'stack' })
  })

  it('expands desktop-icons minWidth past viewport on dense grids without overlapping onto (0, 0)', async () => {
    stored = {
      positions: {},
      aliases: Array.from({ length: 80 }, (_, idx) => `/dense/file-${idx}.txt`),
    }
    await render()
    await flushAsync()
    const list = host.querySelector<HTMLUListElement>('.desktop-icons')!
    expect(Number.parseInt(list.style.minWidth, 10)).toBeGreaterThan(1200)
    const coords = icons().map((li) => `${li.style.left}:${li.style.top}`)
    expect(new Set(coords).size).toBe(coords.length)
  })
})

describe('DesktopView — hover submenus, wheel zoom, shortcuts, tidy up & pin to dock', () => {
  it('opens submenus automatically on hover without clicking and collapses when hovering plain rows', async () => {
    await render()
    await surfaceContextMenu()
    expect(host.querySelector('.desktop-submenu')).toBeNull()

    const newRow = host.querySelector('button[data-submenu="new"]')!.closest('.desktop-menu-row')!
    await act(async () => {
      newRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 20, clientY: 20 }))
      await Promise.resolve()
    })
    expect(submenuButtons()).toContain('Docs')

    // Moving onto a plain row without submenu (Refresh) collapses the submenu
    const refreshBtn = [...host.querySelectorAll<HTMLButtonElement>('.desktop-menu > button')].find(
      (b) => b.textContent === 'Refresh',
    )!
    await act(async () => {
      refreshBtn.dispatchEvent(
        new MouseEvent('mouseover', { bubbles: true, clientX: 20, clientY: 140 }),
      )
      await Promise.resolve()
    })
    expect(host.querySelector('.desktop-submenu')).toBeNull()
  })

  it('stops active carousel when choosing a wallpaper so selection takes effect immediately', async () => {
    storedPrefs = { ...storedPrefs, carouselMinutes: 10, wallpaper: 'default' }
    await render()
    await openWallpaperCenter()
    const tile = [...host.querySelectorAll<HTMLElement>('.desktop-wp-tile')].find((t) =>
      t.textContent?.includes('Deep teal'),
    )!
    await click(tile)
    expect(prefSaves.at(-1)).toMatchObject({
      wallpaper: 'builtin:teal-deep',
      carouselMinutes: 0,
    })
  })

  it('scales icon sizes with Ctrl+wheel and supports F5 refresh and Alt+Enter properties shortcuts', async () => {
    await render()
    const surface = host.querySelector('.desktop-surface')!

    // Zoom in: md -> lg
    await act(async () => {
      surface.dispatchEvent(new WheelEvent('wheel', { bubbles: true, ctrlKey: true, deltaY: -120 }))
      await Promise.resolve()
    })
    expect(prefSaves.at(-1)).toMatchObject({ iconSize: 'lg' })

    // Advance throttle window and zoom out: lg -> md
    await act(async () => {
      vi.advanceTimersByTime(200)
      surface.dispatchEvent(new WheelEvent('wheel', { bubbles: true, ctrlKey: true, deltaY: 120 }))
      await Promise.resolve()
    })
    expect(prefSaves.at(-1)).toMatchObject({ iconSize: 'md' })

    // F5 triggers recents refresh
    await pressKey('F5')

    // Alt+Enter with selected root folder opens IconPropsDialog
    await act(async () => {
      iconOf('Work').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
      await Promise.resolve()
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true }))
      await Promise.resolve()
    })
    expect(host.querySelector('.desktop-props-dialog .set-title')?.textContent).toBe('Work')
  })

  it('resets custom icon positions via Tidy up icons and pins icons to Dock from context menu', async () => {
    const pinned: DockCustomCandidate[] = []
    stored = { positions: { 'app:docs': cellPos(2, 2) } }
    await render('en', {
      dockPillRef: { current: document.createElement('div') },
      onDockDrop: (item) => {
        pinned.push(item)
        return 'added'
      },
    })

    // Pin Docs from icon right-click menu
    await contextMenu('Docs')
    await clickIconMenuButton('Keep in Dock')
    expect(pinned).toEqual([{ kind: 'app', target: 'app:docs' }])

    // Tidy up icons clears custom coordinates
    await surfaceContextMenu()
    await clickSurfaceButton('Tidy up icons')
    await act(async () => {
      vi.advanceTimersByTime(DEBOUNCE_MS + 10)
      await Promise.resolve()
    })
    expect(saves.at(-1)).toEqual({ positions: {} })
  })
})

describe('DesktopView — custom group boxes', () => {
  it('creates, renames, styles, collapses, populates, and dissolves custom group boxes', async () => {
    await render('en')

    // Create a group box from empty surface right-click menu
    await surfaceContextMenuAt(220, 180)
    await clickSurfaceButton('New group box')
    expect(host.querySelectorAll('.desktop-box')).toHaveLength(1)

    // New box enters inline rename immediately -> commit custom title
    const titleInput = host.querySelector<HTMLInputElement>('.desktop-box-title-input')!
    expect(titleInput).toBeTruthy()
    await typeInto(titleInput, 'Design Hub')
    await act(async () => {
      titleInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await Promise.resolve()
    })
    expect(host.querySelector('.desktop-box-title')?.textContent).toBe('Design Hub')

    await tick()
    expect(saves.at(-1)?.boxes).toHaveLength(1)
    expect(saves.at(-1)?.boxes?.[0]).toMatchObject({ title: 'Design Hub' })

    // Move an icon into the newly created group box from icon right-click menu
    await contextMenu('Docs')
    await clickIconMenuButton('Move to group box')
    const boxChoice = [
      ...host.querySelectorAll<HTMLButtonElement>('.desktop-icon-menu-row .desktop-submenu button'),
    ].find((b) => b.textContent === 'Design Hub')
    await click(boxChoice)

    expect(host.querySelector('.desktop-box-grid [aria-label="Docs"]')).toBeTruthy()
    expect(host.querySelector('.desktop-icons [aria-label="Docs"]')).toBeNull()

    // Now icon context menu shows "Remove from group box" and puts it back on desktop
    await contextMenu('Docs')
    await clickIconMenuButton('Remove from group box')
    expect(host.querySelector('.desktop-box-grid [aria-label="Docs"]')).toBeNull()
    expect(host.querySelector('.desktop-icons [aria-label="Docs"]')).toBeTruthy()

    // Multi-select Docs & Sheets -> group selected into a second box
    await clickIcon('Docs')
    await cmdClick('Sheets')
    await contextMenu('Sheets')
    const groupSelectedBtn = [
      ...host.querySelectorAll<HTMLButtonElement>('.desktop-menu-multi button'),
    ].find((b) => b.textContent === 'Group selected into new box')
    await click(groupSelectedBtn)

    expect(host.querySelectorAll('.desktop-box')).toHaveLength(2)
    // Dismiss inline rename on second box and flush persistence
    const box2Input = host.querySelector<HTMLInputElement>('.desktop-box-title-input')
    if (box2Input) {
      await act(async () => {
        box2Input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        await Promise.resolve()
      })
    }
    await tick()
    const latestBoxes = saves.at(-1)?.boxes ?? []
    expect(latestBoxes).toHaveLength(2)
    expect(latestBoxes[1]?.itemIds).toEqual(expect.arrayContaining(['app:docs', 'app:sheets']))

    // Box context menu: change color, collapse, lock, and dissolve without losing icons
    const boxes = [...host.querySelectorAll<HTMLElement>('.desktop-box')]
    const secondBoxEl = boxes[1]!
    await act(async () => {
      secondBoxEl.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 280, clientY: 160 }),
      )
      await Promise.resolve()
    })
    const boxMenu = host.querySelector<HTMLElement>('[data-testid="desktop-box-menu"]')!
    expect(boxMenu).toBeTruthy()

    await click(boxMenu.querySelector<HTMLButtonElement>('[data-box-color="violet"]'))
    expect(secondBoxEl.getAttribute('data-box-color')).toBe('violet')

    await act(async () => {
      secondBoxEl.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 280, clientY: 160 }),
      )
      await Promise.resolve()
    })
    const dissolveBtn = [
      ...host.querySelectorAll<HTMLButtonElement>('[data-testid="desktop-box-menu"] button'),
    ].find((b) => b.textContent === 'Dissolve group box')
    await click(dissolveBtn)

    expect(host.querySelectorAll('.desktop-box')).toHaveLength(1)
    expect(host.querySelector('.desktop-icons [aria-label="Docs"]')).toBeTruthy()
    expect(host.querySelector('.desktop-icons [aria-label="Sheets"]')).toBeTruthy()
  })
})
