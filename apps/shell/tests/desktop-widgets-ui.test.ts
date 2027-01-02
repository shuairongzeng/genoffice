/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LANGS } from '@genoffice/i18n'
import { widgetReservedCellKeys } from '../src/renderer/src/desktop-items'
import { DESKTOP_WIDGET_STRINGS } from '../src/renderer/src/widgets/desktop-widgets-strings'
import {
  countReservedDesktopWidgets,
  DESKTOP_WIDGETS_PREFS_KEY,
  readWidgetsState,
  toggleWidgetPinned,
  toggleWidgetVisibility,
} from '../src/renderer/src/widgets/desktop-widgets-state'
import { DesktopWidgetsHub } from '../src/renderer/src/widgets/DesktopWidgetsHub'
import { BriefingWidget } from '../src/renderer/src/widgets/BriefingWidget'
import { QuickWorkflowWidget } from '../src/renderer/src/widgets/QuickWorkflowWidget'
import { DropShelfWidget } from '../src/renderer/src/widgets/DropShelfWidget'
import type { DropShelfItem } from '../src/shared/desktop-widgets-api'

const actEnv = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnv.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve()
  })
}

describe('desktop-widgets-strings & state invariants', () => {
  it('defines strictly the 21 @genoffice/i18n locales with zero tr/hu keys', () => {
    const keys = Object.keys(DESKTOP_WIDGET_STRINGS).sort()
    const expected = [...LANGS].sort()
    expect(keys).toHaveLength(21)
    expect(keys).toEqual(expected)
    expect(keys).not.toContain('tr')
    expect(keys).not.toContain('hu')
  })

  it('recovers from corrupt localStorage and keeps widgetReservedCellKeys consistent across toggles', () => {
    localStorage.setItem(DESKTOP_WIDGETS_PREFS_KEY, '{corrupt')
    let state = readWidgetsState()
    expect(countReservedDesktopWidgets(state)).toBe(0)

    const initialCells = widgetReservedCellKeys(countReservedDesktopWidgets(state), 7, 12)
    expect(initialCells.size).toBe(0)

    // Toggle shelf on and off 3 times: reserved cell set stays identical each cycle.
    for (let i = 0; i < 3; i += 1) {
      state = toggleWidgetVisibility(state, 'shelf')
      expect(countReservedDesktopWidgets(state)).toBe(1)
      expect(widgetReservedCellKeys(countReservedDesktopWidgets(state), 7, 12).size).toBe(12)

      state = toggleWidgetPinned(state, 'shelf')
      expect(countReservedDesktopWidgets(state)).toBe(0)
      state = toggleWidgetPinned(state, 'shelf')
      expect(countReservedDesktopWidgets(state)).toBe(1)

      state = toggleWidgetVisibility(state, 'shelf')
      expect(countReservedDesktopWidgets(state)).toBe(0)
      expect(widgetReservedCellKeys(countReservedDesktopWidgets(state), 7, 12).size).toBe(0)
    }
  })
})

describe('DesktopWidgetsHub', () => {
  it('opens popover, toggles widgets, updates reserved count, and closes cleanly on Escape', async () => {
    const onPinnedCountChange = vi.fn()
    window.aiOffice = {
      butlerAutopilotState: vi.fn(async () => null),
      workflowsList: vi.fn(async () => []),
      dropShelfList: vi.fn(async () => []),
    } as unknown as Window['aiOffice']

    await act(async () => {
      root.render(
        createElement(DesktopWidgetsHub, {
          lang: 'en',
          onPinnedCountChange,
        }),
      )
    })
    await flush()

    expect(onPinnedCountChange).toHaveBeenLastCalledWith(0)
    const hubBtn = host.querySelector<HTMLButtonElement>('[data-testid="desktop-widgets-hub-btn"]')!
    await act(async () => hubBtn.click())
    expect(host.querySelector('[data-testid="desktop-widgets-hub-popover"]')).not.toBeNull()

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="hub-toggle-briefing"]')!.click()
    })
    await flush()
    expect(onPinnedCountChange).toHaveBeenLastCalledWith(1)
    expect(host.querySelector('[data-testid="desktop-widget-briefing"]')).not.toBeNull()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(host.querySelector('[data-testid="desktop-widgets-hub-popover"]')).toBeNull()
  })
})

describe('BriefingWidget', () => {
  it('renders latest autopilot summary, waiting count, and open Desk action', async () => {
    const onOpenButler = vi.fn()
    window.aiOffice = {
      butlerAutopilotState: vi.fn(async () => ({
        config: {
          enabled: true,
          morningTime: '09:00',
          periodicIntervalMinutes: 0,
          includeTodos: true,
          includeRecentDocs: true,
          includeMemoryStats: true,
          lastMorningDayKey: '2027-01-02',
          lastPeriodicAt: null,
        },
        running: false,
        activeRunId: null,
        nextMorningAt: null,
        nextPeriodicAt: null,
        history: [
          {
            id: 'ap-1',
            trigger: 'morning',
            status: 'done',
            startedAt: 1,
            finishedAt: 2,
            summaryText: 'Briefing ready: 2 pending decision(s), 3 open todo(s).',
            todoCount: 4,
            openTodoCount: 3,
            recentDocCount: 5,
            memoryCount: 1,
            briefing: {
              dayKey: '2027-01-02',
              partOfDay: 'morning',
              items: [{ kind: 'tasks-waiting', count: 2, refs: [] }],
            },
          },
        ],
      })),
    } as unknown as Window['aiOffice']

    await act(async () => {
      root.render(createElement(BriefingWidget, { lang: 'en', onOpenButler }))
    })
    await flush()

    expect(host.textContent).toContain('2 pending decision(s)')
    expect(host.querySelector('[data-testid="briefing-waiting-badge"]')?.textContent).toContain('2')
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="briefing-open-desk-btn"]')!.click()
    })
    expect(onOpenButler).toHaveBeenCalledTimes(1)
  })
})

describe('QuickWorkflowWidget', () => {
  it('prevents duplicate run on rapid double-click and cancels cleanly on Escape/cancel', async () => {
    let resolveRun!: (value: unknown) => void
    const workflowsRun = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveRun = resolve
        }),
    )
    const workflowsCancel = vi.fn(async () => ({ ok: true, recipeId: 'open-docs-summary', cancelled: true }))

    window.aiOffice = {
      workflowsList: vi.fn(async () => [
        { id: 'open-docs-summary', name: 'Open Documents Summary', stepCount: 2 },
      ]),
      workflowsRun,
      workflowsCancel,
    } as unknown as Window['aiOffice']

    await act(async () => {
      root.render(createElement(QuickWorkflowWidget, { lang: 'en' }))
    })
    await flush()

    const runBtn = host.querySelector<HTMLButtonElement>('[data-testid="workflow-run-open-docs-summary"]')!
    // Fire two clicks synchronously before React re-renders.
    await act(async () => {
      runBtn.click()
      runBtn.click()
    })
    expect(workflowsRun).toHaveBeenCalledTimes(1)
    expect(
      host.querySelector('[data-testid="workflow-tile-open-docs-summary"]')?.getAttribute('data-status'),
    ).toBe('running')

    // Escape cancels the focused running tile cleanly.
    await act(async () => {
      runBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await flush()
    expect(workflowsCancel).toHaveBeenCalledWith('open-docs-summary')
    expect(
      host.querySelector('[data-testid="workflow-tile-open-docs-summary"]')?.getAttribute('data-status'),
    ).toBe('cancelled')

    // Late resolution after cancel must not flip status back to ok.
    await act(async () => {
      resolveRun({ ok: true, recipeId: 'open-docs-summary', status: 'ok', durationMs: 12, outputCount: 1 })
    })
    await flush()
    expect(
      host.querySelector('[data-testid="workflow-tile-open-docs-summary"]')?.getAttribute('data-status'),
    ).toBe('cancelled')
  })
})

describe('DropShelfWidget', () => {
  it('renders XSS strings strictly as text nodes, rejects javascript: URLs, and scrolls 50+ items', async () => {
    const xssPayload = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>'
    const seeded: DropShelfItem[] = [
      {
        id: 'xss-1',
        kind: 'text',
        content: xssPayload,
        label: xssPayload,
        hash: 'a'.repeat(64),
        bytes: xssPayload.length,
        createdAt: 1,
        expiresAt: Date.now() + 60_000,
      },
      ...Array.from({ length: 52 }, (_, i) => ({
        id: `item-${i}`,
        kind: 'text' as const,
        content: `Snippet ${i}`,
        label: `Snippet ${i}`,
        hash: i.toString(16).padStart(64, '0'),
        bytes: 10,
        createdAt: 1,
        expiresAt: Date.now() + 60_000,
      })),
    ]

    window.aiOffice = {
      dropShelfList: vi.fn(async () => seeded),
      dropShelfAdd: vi.fn(async () => ({
        ok: false,
        code: 'unsafe_url',
        items: seeded,
        error: 'Blocked unsafe URL scheme.',
      })),
    } as unknown as Window['aiOffice']

    await act(async () => {
      root.render(createElement(DropShelfWidget, { lang: 'en' }))
    })
    await flush()

    expect(host.querySelectorAll('[data-testid="shelf-item"]')).toHaveLength(53)
    expect(host.querySelector('script')).toBeNull()
    expect(host.querySelector('img')).toBeNull()
    expect((window as unknown as Record<string, unknown>).__xss).toBeUndefined()

    const input = host.querySelector<HTMLInputElement>('[data-testid="shelf-input"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'javascript:alert(1)')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="shelf-add-btn"]')!.click()
    })
    await flush()
    expect(host.querySelector('[data-testid="shelf-banner"]')?.className).toContain('is-error')
  })

  it('cancels drag-over state on Escape and ignores defaultPrevented Escape events', async () => {
    window.aiOffice = {
      dropShelfList: vi.fn(async () => []),
      dropShelfAdd: vi.fn(async () => ({ ok: true, items: [] })),
    } as unknown as Window['aiOffice']

    await act(async () => {
      root.render(createElement(DropShelfWidget, { lang: 'en' }))
    })
    await flush()

    const shelf = host.querySelector<HTMLElement>('[data-testid="desktop-widget-shelf"]')!
    await act(async () => {
      shelf.dispatchEvent(new Event('dragenter', { bubbles: true, cancelable: true }))
    })
    expect(shelf.className).toContain('drag-over')

    // A pre-canceled Escape (owned by an outer modal/menu) must not clear shelf drag state.
    const canceledEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    canceledEsc.preventDefault()
    await act(async () => {
      window.dispatchEvent(canceledEsc)
    })
    expect(shelf.className).toContain('drag-over')

    // A fresh Escape cleanly clears the drag highlight.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(shelf.className).not.toContain('drag-over')
  })
})
