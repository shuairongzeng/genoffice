// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { defaultAiSettings } from '@genoffice/ai-provider'
import { Home } from '../src/renderer/src/Home'
import { LocaleProvider } from '../src/renderer/src/locale'
import type { RecentEntry } from '../src/shared/home-api'

/**
 * The Home shell around the desktop view: the Desktop nav item sits on top of
 * the chrome, the desktop is the view Home opens by default, and the last
 * top-level nav the person chose is what the next launch opens.
 */

let root: Root
let container: HTMLDivElement
const files: RecentEntry[] = [
  {
    path: '/fixtures/brief.docx',
    name: 'brief.docx',
    ext: 'docx',
    mtimeMs: 1,
    sizeBytes: 10,
    starred: true,
  },
  {
    path: '/fixtures/budget.xlsx',
    name: 'budget.xlsx',
    ext: 'xlsx',
    mtimeMs: 2,
    sizeBytes: 20,
    starred: false,
  },
]
const page = () =>
  vi.fn(async (query: { ext?: string; limit?: number }) => ({
    entries: query.limit === 0 ? [] : files,
    total: files.length,
    totalAll: files.length,
  }))

beforeEach(async () => {
  HTMLElement.prototype.scrollTo = vi.fn()
  localStorage.clear()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No network in desktop navigation tests')
    }),
  )
  window.aiOffice = {
    folderRoots: async () => [],
    onFolderChanged: () => () => {},
    recents: page(),
    starred: page(),
    starredGroups: async () => [],
    accountStatus: async () => ({ loggedIn: false }),
    onOpenSettings: () => () => {},
    onAccountLogin: () => () => {},
    kbList: async () => [],
    aiGetSettings: async () => defaultAiSettings(),
    aiGskStatus: async () => ({ loggedIn: false }),
    onAiSettingsChanged: () => () => {},
    desktopLayout: async () => ({ positions: {} }),
    desktopLayoutSave: vi.fn(async () => undefined),
    onRecentsChanged: () => () => {},
  } as unknown as Window['aiOffice']
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root.render(createElement(LocaleProvider, { initial: 'en', children: createElement(Home) })),
  )
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
})

/** the dock item carrying this label — the nav items migrated there */
function nav(label: string): HTMLButtonElement {
  return [...container.querySelectorAll<HTMLButtonElement>('.dock-item')].find(
    (button) => button.getAttribute('aria-label') === label,
  )!
}

async function click(button: HTMLButtonElement) {
  expect(button).toBeTruthy()
  await act(async () => button.click())
}

function selected(): string[] {
  return [...container.querySelectorAll('.dock-item[aria-current="true"]')].map((item) =>
    (item as HTMLElement).getAttribute('aria-label')!,
  )
}

describe('Home opens on the desktop', () => {
  it('the Desktop dock item sits first in the dock and is active on launch', () => {
    const labels = [...container.querySelectorAll('.dock-item')].map((item) =>
      (item as HTMLElement).getAttribute('aria-label'),
    )
    expect(labels).toEqual([
      'Desktop',
      'Recent',
      'Starred',
      'Settings',
      'Templates',
      'Plugins',
      'Ask AI',
    ])
    // separators between the nav, launcher and ask groups
    expect(container.querySelectorAll('.dock-separator')).toHaveLength(2)
    expect(selected()).toEqual(['Desktop'])
    expect(nav('Desktop').getAttribute('aria-current')).toBe('true')
    // the content area is the desktop, not the recents list
    expect(container.querySelector('.desktop-surface')).toBeTruthy()
    expect(container.querySelector('.desktop-icons')).toBeTruthy()
    expect(container.querySelector('.recent-table')).toBeNull()
    // the workbench chrome wraps it: the embedded strip (desktop item first)
    // and the always-mounted AI drawer over the content
    const strip = [...container.querySelectorAll('.work-tab-title')].map(
      (label) => label.textContent,
    )
    expect(strip[0]).toBe('Desktop')
    expect(container.querySelector('.ai-drawer')!.className).toContain('open')
    expect(container.querySelector('.kb-ask')).not.toBeNull()
  })

  it('the wallpaper backdrop is lifted to the Home root, the whole window on it', () => {
    expect(container.querySelector('.home')!.className).toContain('desktop-mode')
    // the host Home mounts at its root carries the desktop's backdrop (aurora
    // behind the default look) — the sidebar that wore its own glass pane is
    // retired, so the wallpaper IS the window's whole look now
    expect(container.querySelector('.home-desktop-backdrop')).toBeTruthy()
    expect(container.querySelector('.sidebar-glass')).toBeNull()
    expect(container.querySelector('.sidebar')).toBeNull()
    expect(container.querySelector('.home-desktop-backdrop .desktop-backdrop')).toBeTruthy()
    expect(container.querySelector('.home-desktop-backdrop .desktop-aurora-a')).toBeTruthy()
    // the surface itself carries no backdrop of its own anymore
    expect(container.querySelector('.desktop-surface .desktop-backdrop')).toBeNull()
  })

  it('leaving the desktop returns the window to the plain list-view look', async () => {
    await click(nav('Recent'))
    expect(container.querySelector('.home')!.className).not.toContain('desktop-mode')
    // the lifted wallpaper and its host unmount with the desktop view
    expect(container.querySelector('.home-desktop-backdrop')).toBeNull()
    expect(container.querySelector('.desktop-backdrop')).toBeNull()
    expect(container.querySelector('.desktop-surface')).toBeNull()
    expect(container.querySelector('.recent-table')).toBeTruthy()
    await click(nav('Desktop'))
    expect(container.querySelector('.home-desktop-backdrop .desktop-backdrop')).toBeTruthy()
  })

  it('the desktop shows the icon set: apps and the newest recents', () => {
    const labels = [...container.querySelectorAll('.desktop-icon-label')].map((l) => l.textContent)
    expect(labels).toEqual(
      expect.arrayContaining([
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
        'Recents',
      ]),
    )
  })

  it('switching away and back keeps the desktop a first-class view', async () => {
    await click(nav('Recent'))
    expect(selected()).toEqual(['Recent'])
    expect(container.querySelector('.desktop-surface')).toBeNull()
    expect(container.querySelector('.recent-table')).toBeTruthy()
    // the ask drawer is present on every surface — it is the workbench,
    // not one of them
    expect(container.querySelector('.ai-drawer')!.className).toContain('open')
    expect(container.querySelector('.kb-ask')).not.toBeNull()
    await click(nav('Desktop'))
    expect(selected()).toEqual(['Desktop'])
    expect(container.querySelector('.desktop-surface')).toBeTruthy()
    // focusing the AI panel leaves the desktop mounted underneath it
    await click(nav('Ask AI'))
    expect(selected()).toEqual(['Desktop'])
    expect(container.querySelector('.kb-ask')).toBeTruthy()
    expect(container.querySelector('.desktop-surface')).toBeTruthy()
    expect(document.activeElement).toBe(container.querySelector('.kb-ask textarea'))
    await click(nav('Desktop'))
    expect(container.querySelector('.desktop-surface')).toBeTruthy()
  })
})

describe('the launch view persists', () => {
  it('the last top-level nav wins on the next mount', async () => {
    await click(nav('Starred'))
    expect(localStorage.getItem('home.view')).toBe('starred')
    await act(async () => root.unmount())
    container.remove()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () =>
      root.render(createElement(LocaleProvider, { initial: 'en', children: createElement(Home) })),
    )
    expect(selected()).toEqual(['Starred'])
    expect(container.querySelector('.recent-table')).toBeTruthy()
    expect(container.querySelector('.desktop-surface')).toBeNull()
  })

  it('the default with no stored preference (or a corrupt one) is the desktop', async () => {
    localStorage.setItem('home.view', 'nonsense')
    await act(async () => root.unmount())
    container.remove()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () =>
      root.render(createElement(LocaleProvider, { initial: 'en', children: createElement(Home) })),
    )
    expect(selected()).toEqual(['Desktop'])
    expect(container.querySelector('.desktop-surface')).toBeTruthy()
  })

  it('a folder root icon takes over the content area from the desktop', async () => {
    // the retired tree's way in, restated: the root's own desktop icon
    // opens the folder view (double-click or the menu's Open)
    window.aiOffice = {
      ...window.aiOffice,
      folderRoots: async () => [
        { path: '/docs', name: 'Docs', usable: true, readable: true, removable: false },
      ],
      listFolder: async () => ({ dir: '/docs', folders: [], files }),
    } as unknown as Window['aiOffice']
    await act(async () => root.unmount())
    container.remove()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () =>
      root.render(createElement(LocaleProvider, { initial: 'en', children: createElement(Home) })),
    )
    await act(async () => {
      // wait for the async folderRoots() load to paint the folder icon
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })
    await act(async () => {
      // the FOLDER root icon, not the Docs app tile that shares the label:
      // the folder's title carries its path
      const icon = [...container.querySelectorAll<HTMLElement>('.desktop-icon-item')].find(
        (el) => el.getAttribute('title') === '/docs',
      )
      expect(icon).toBeTruthy()
      icon!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })
    // Desktop OS compositor keeps the desktop mounted and opens the folder in a floating window
    expect(container.querySelector('.desktop-surface')).toBeTruthy()
    expect(container.querySelector('.desktop-window .recent-table')).toBeTruthy()
    expect(container.querySelector('.desktop-window-title')?.textContent).toBe('Docs')
  })
})
