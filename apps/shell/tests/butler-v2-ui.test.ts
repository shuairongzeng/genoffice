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
import { DEFAULT_BUTLER_AUTOPILOT_CONFIG, type ButlerAutopilotState } from '../src/shared/butler-v2-api'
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
      root.render(createElement(ButlerMemoryPanel, {}))
    })
    await flushTimers()

    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('script')).toBeNull()
    expect(host.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(host.textContent).toContain('<script>window.__xss=1</script>')
    expect((window as { __xss?: unknown }).__xss).toBeUndefined()
  })

  it('prevents double-click Run Now duplicates and lets Escape cancel autopilot before closing drawer', async () => {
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
    const runNowSpy = vi.fn(
      () =>
        new Promise<{
          ok: boolean
          state: ButlerAutopilotState
        }>((resolve) => {
          setTimeout(
            () =>
              resolve({
                ok: true,
                state: {
                  config: DEFAULT_BUTLER_AUTOPILOT_CONFIG,
                  running: false,
                  activeRunId: null,
                  nextMorningAt: null,
                  nextPeriodicAt: null,
                  history: [],
                },
              }),
            50,
          )
        }),
    )

    const runningState: ButlerAutopilotState = {
      config: DEFAULT_BUTLER_AUTOPILOT_CONFIG,
      running: true,
      activeRunId: 'ap-1',
      nextMorningAt: null,
      nextPeriodicAt: null,
      history: [],
    }
    const onClose = vi.fn()

    ;(window as { aiOffice?: Partial<HomeApi> }).aiOffice = {
      butlerAutopilotState: vi.fn(async () => runningState),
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
        createElement(ButlerV2Drawer, { open: true, initialTab: 'autopilot', onClose }),
      )
    })
    await flushTimers(50)

    // First Escape cancels active autopilot run and does NOT close the drawer.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    // Once autopilot transitions to idle, Escape closes the drawer.
    await act(async () => {
      listener?.({ ...runningState, running: false, activeRunId: null })
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    // Double-click Run Now triggers at most one IPC invocation while submitting.
    const runBtn = host.querySelector('[data-testid="bv2-autopilot-run-now"]') as HTMLButtonElement
    await act(async () => {
      runBtn.click()
      runBtn.click()
    })
    expect(runNowSpy).toHaveBeenCalledTimes(1)
  })

  it('toggles active context sharing and displays redacted preview badges', async () => {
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
      root.render(createElement(ButlerActiveContextPanel, {}))
    })
    await flushTimers(50)

    const toggle = host.querySelector('[data-testid="bv2-context-enabled"]') as HTMLInputElement
    await act(async () => {
      toggle.click()
    })
    await flushTimers(50)

    expect(setSpy).toHaveBeenCalledWith({ enabled: true })
    expect(host.textContent).toContain('Path redacted')
    expect(host.textContent).toContain('2 secret(s) redacted')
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
