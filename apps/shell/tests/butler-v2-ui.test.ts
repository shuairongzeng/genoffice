/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ButlerActiveContextPanel,
  ButlerAutopilotPanel,
  ButlerMemoryPanel,
  ButlerV2Drawer,
} from '../src/renderer/src/ButlerMemoryPanel'
import { LocaleProvider } from '../src/renderer/src/locale'
import {
  BUTLER_MEMORY_MAX_IMPORT_BYTES,
  DEFAULT_BUTLER_AUTOPILOT_CONFIG,
  type ButlerAutopilotState,
  type ButlerMemoryListResult,
} from '../src/shared/butler-v2-api'
import type { HomeApi } from '../src/shared/home-api'

const actEnv = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnv.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  host.remove()
  delete (window as { aiOffice?: unknown }).aiOffice
})

async function flushTimers(ms = 200): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

function wrapEn(node: React.ReactElement): React.ReactElement {
  return createElement(LocaleProvider, { initial: 'en', children: node })
}

describe('Butler 2.0 UI components', () => {
  it('renders XSS payloads in memory text strictly as literal escaped text nodes', async () => {
    const api: Partial<HomeApi> = {
      butlerMemoryList: vi.fn(async () => ({
        ok: true,
        memories: [
          {
            id: 'mem-xss',
            kind: 'fact',
            sourceKey: 'fact:xss',
            title: '<img src=x onerror=alert(1)>',
            summary: '<script>window.__xss=1</script> literal text',
            keywords: ['xss'],
            createdAt: 1000,
            updatedAt: 2000,
          },
        ],
        stats: { total: 1, pinned: 0, mission: 0, conversation: 0, fact: 1 },
      })),
    }
    ;(window as { aiOffice?: Partial<HomeApi> }).aiOffice = api

    await act(async () => {
      root.render(wrapEn(createElement(ButlerMemoryPanel, {})))
    })
    await flushTimers()

    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('script')).toBeNull()
    expect(host.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(host.textContent).toContain('<script>window.__xss=1</script>')
    expect((window as { __xss?: unknown }).__xss).toBeUndefined()
  })

  it('guards against oversized import file.text() and stale search responses', async () => {
    const resolvers: Array<(res: ButlerMemoryListResult) => void> = []
    const listMock = vi.fn(
      () =>
        new Promise<ButlerMemoryListResult>((resolve) => {
          resolvers.push(resolve)
        }),
    )
    ;(window as { aiOffice?: Partial<HomeApi> }).aiOffice = {
      butlerMemoryList: listMock,
    }

    await act(async () => {
      root.render(wrapEn(createElement(ButlerMemoryPanel, {})))
    })
    await flushTimers(160)

    // Trigger second query before first resolves.
    const search = host.querySelector('[data-testid="bv2-memory-search"]') as HTMLInputElement
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      valueSetter.call(search, 'fresh')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flushTimers(160)
    expect(resolvers.length).toBeGreaterThanOrEqual(2)

    // Resolve newer query first, then stale query second.
    await act(async () => {
      resolvers[1]!({
        ok: true,
        memories: [
          {
            id: 'fresh-1',
            kind: 'fact',
            sourceKey: 'fact:fresh',
            title: 'Fresh Result',
            summary: 'Must remain visible',
            keywords: [],
            createdAt: 1,
            updatedAt: 2,
          },
        ],
        stats: { total: 1, pinned: 0, mission: 0, conversation: 0, fact: 1 },
      })
    })
    await act(async () => {
      resolvers[0]!({
        ok: true,
        memories: [
          {
            id: 'stale-1',
            kind: 'fact',
            sourceKey: 'fact:stale',
            title: 'Stale Result',
            summary: 'Must be ignored',
            keywords: [],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        stats: { total: 1, pinned: 0, mission: 0, conversation: 0, fact: 1 },
      })
    })
    expect(host.textContent).toContain('Fresh Result')
    expect(host.textContent).not.toContain('Stale Result')

    // Reject oversized file before reading file.text() into RAM.
    const textSpy = vi.fn(async () => '{}')
    const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement
    const hugeFile = { size: BUTLER_MEMORY_MAX_IMPORT_BYTES + 10, text: textSpy }
    Object.defineProperty(fileInput, 'files', { value: [hugeFile], configurable: true })
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(textSpy).not.toHaveBeenCalled()
    expect(host.textContent).toContain('2 MiB')
  })

  it('prevents double-click Run Now duplicates, lets Escape cancel before running push, and guards corrupt refs', async () => {
    let listener: ((next: ButlerAutopilotState) => void) | undefined
    const cancelSpy = vi.fn(async () => ({
      ok: true,
      cancelled: true,
      state: {
        config: DEFAULT_BUTLER_AUTOPILOT_CONFIG,
        running: false,
        activeRunId: null,
        nextMorningAt: null,
        nextPeriodicAt: null,
        history: [],
      },
    }))
    let resolveRun!: (v: { ok: boolean; state: ButlerAutopilotState }) => void
    const runNowSpy = vi.fn(
      () =>
        new Promise<{ ok: boolean; state: ButlerAutopilotState }>((resolve) => {
          resolveRun = resolve
        }),
    )

    const initialState: ButlerAutopilotState = {
      config: DEFAULT_BUTLER_AUTOPILOT_CONFIG,
      running: false,
      activeRunId: null,
      nextMorningAt: null,
      nextPeriodicAt: null,
      history: [
        {
          id: 'h-bad-ref',
          trigger: 'manual',
          status: 'done',
          startedAt: 1000,
          finishedAt: 2000,
          summaryText: 'Corrupt ref survived',
          todoCount: 0,
          openTodoCount: 0,
          recentDocCount: 0,
          memoryCount: 0,
          briefing: {
            dayKey: '2026-12-30',
            partOfDay: 'morning',
            items: [
              // Deliberately malformed item without refs array to verify defensive rendering.
              { kind: 'todos-open', count: 1 } as never,
            ],
          },
        },
      ],
    }
    const onClose = vi.fn()

    ;(window as { aiOffice?: Partial<HomeApi> }).aiOffice = {
      butlerAutopilotState: vi.fn(async () => initialState),
      onButlerAutopilotUpdated: vi.fn((cb) => {
        listener = cb
        return () => {
          listener = undefined
        }
      }),
      butlerAutopilotRunNow: runNowSpy,
      butlerAutopilotCancel: cancelSpy,
    }

    await act(async () => {
      root.render(
        wrapEn(createElement(ButlerV2Drawer, { open: true, initialTab: 'autopilot', onClose })),
      )
    })
    await flushTimers(50)
    expect(host.textContent).toContain('Corrupt ref survived')

    // Double-click Run Now triggers at most one IPC invocation while submitting.
    const runBtn = host.querySelector('[data-testid="bv2-autopilot-run-now"]') as HTMLButtonElement
    await act(async () => {
      runBtn.click()
      runBtn.click()
    })
    expect(runNowSpy).toHaveBeenCalledTimes(1)

    // Escape during submittingRef window (even before state.running push) cancels run without closing drawer.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      resolveRun({ ok: true, state: { ...initialState, running: false } })
      listener?.({ ...initialState, running: false, activeRunId: null })
    })
    await flushTimers(20)

    // Once idle, Escape closes the drawer.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('toggles active context sharing, notifies header dot callback, and shows localized zh labels', async () => {
    const onCtxChanged = vi.fn()
    const setSpy = vi.fn(async () => ({
      config: { enabled: true, includeExcerpt: true, maxExcerptChars: 1200 },
      preview: {
        captureId: 'ctx-1',
        capturedAt: Date.now(),
        tabId: 'tab-1',
        kind: 'markdown',
        title: 'Secret.md',
        pathGranted: false,
        excerptTruncated: false,
        redactedCount: 2,
        stale: false,
      },
    }))

    ;(window as { aiOffice?: Partial<HomeApi> }).aiOffice = {
      butlerActiveContextGet: vi.fn(async () => ({
        config: { enabled: false, includeExcerpt: true, maxExcerptChars: 1200 },
        preview: null,
      })),
      butlerActiveContextSet: setSpy,
    }

    await act(async () => {
      root.render(
        wrapEn(createElement(ButlerActiveContextPanel, { onContextEnabledChanged: onCtxChanged })),
      )
    })
    await flushTimers(50)

    const toggle = host.querySelector('[data-testid="bv2-context-enabled"]') as HTMLInputElement
    await act(async () => {
      toggle.click()
    })
    await flushTimers(50)

    expect(setSpy).toHaveBeenCalledWith({ enabled: true })
    expect(onCtxChanged).toHaveBeenLastCalledWith(true)
    expect(host.textContent).toContain('Path redacted')
    expect(host.textContent).toContain('2 secret(s) redacted')

    // Default zh locale renders localized Chinese labels, trigger/status badges, and briefing summary.
    await act(async () => {
      root.render(
        createElement(ButlerAutopilotPanel, { onOpenFile: () => {} }),
      )
    })
    await flushTimers(20)
    expect(host.textContent).toContain('立即执行')

    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    ;(window as { aiOffice?: Partial<HomeApi> }).aiOffice = {
      butlerAutopilotState: vi.fn(async () => ({
        config: DEFAULT_BUTLER_AUTOPILOT_CONFIG,
        running: false,
        activeRunId: null,
        nextMorningAt: null,
        nextPeriodicAt: null,
        history: [
          {
            id: 'h-zh-dup',
            trigger: 'manual',
            status: 'done',
            startedAt: 1000,
            finishedAt: 2000,
            summaryText: 'Briefing ready: 2 open todo(s), 1 recent doc(s), 3 stored memor(ies).',
            todoCount: 3,
            openTodoCount: 2,
            recentDocCount: 1,
            memoryCount: 3,
            briefing: {
              dayKey: '2026-12-30',
              partOfDay: 'morning',
              items: [
                {
                  kind: 'todos-open',
                  count: 2,
                  refs: [
                    { type: 'todo', id: 'a', label: 'SameLabel' },
                    { type: 'todo', id: 'b', label: 'SameLabel' },
                  ],
                },
              ],
            },
          },
        ],
      })),
    }
    await act(async () => {
      root.render(createElement(ButlerAutopilotPanel, { key: 'zh-dup' }))
    })
    await flushTimers(50)
    expect(host.textContent).toContain('简报就绪：2 项待办')
    expect(host.textContent).toContain('已完成')
    expect(host.textContent).toContain('手动')
    expect(consoleErrSpy.mock.calls.some((args) => String(args[0]).includes('same key'))).toBe(false)
    consoleErrSpy.mockRestore()
  })

  it('contains zero HTML injection sinks and zero Han comments in ButlerMemoryPanel.tsx', () => {
    const src = readFileSync(
      join(__dirname, '../src/renderer/src/ButlerMemoryPanel.tsx'),
      'utf8',
    )
    expect(src).not.toContain('dangerouslySetInnerHTML')
    expect(src).not.toContain('innerHTML')
    expect(src).not.toContain('outerHTML')
    expect(src).not.toContain('document.write')
    expect(src).not.toMatch(/[\u4e00-\u9fff]/)
  })
})
