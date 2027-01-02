import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

const { mockViews, MockView, MockBrowserWindow } = vi.hoisted(() => {
  const { EventEmitter } = require('node:events') as typeof import('node:events')
  const views: MockViewShape[] = []

  interface MockViewShape {
    webContents: MockWcShape
    bounds: { x: number; y: number; width: number; height: number }
    visible: boolean
    setBounds(rect: { x: number; y: number; width: number; height: number }): void
    getBounds(): { x: number; y: number; width: number; height: number }
    setVisible(v: boolean): void
  }

  interface MockWcShape extends NodeJS.EventEmitter {
    id: number
    destroyed: boolean
    isDestroyed(): boolean
    isCrashed(): boolean
    focus(): void
    close(): void
    send(): void
    setWindowOpenHandler(): void
    loadURL(): Promise<void>
  }

  let nextWcId = 100
  class HoistedWebContents extends EventEmitter {
    readonly id = nextWcId++
    destroyed = false
    isDestroyed() {
      return this.destroyed
    }
    isCrashed() {
      return false
    }
    focus() {}
    close() {
      this.destroyed = true
    }
    send() {}
    setWindowOpenHandler() {}
    loadURL() {
      return Promise.resolve()
    }
  }

  class HoistedView implements MockViewShape {
    readonly webContents = new HoistedWebContents()
    bounds = { x: 0, y: 0, width: 0, height: 0 }
    visible = false
    setBounds(rect: { x: number; y: number; width: number; height: number }) {
      this.bounds = { ...rect }
    }
    getBounds() {
      return { ...this.bounds }
    }
    setVisible(v: boolean) {
      this.visible = v
    }
  }

  class HoistedContentView {
    children: HoistedView[] = []
    addChildView(v: HoistedView) {
      if (!this.children.includes(v)) this.children.push(v)
    }
    removeChildView(v: HoistedView) {
      this.children = this.children.filter((c) => c !== v)
    }
  }

  class HoistedBrowserWindow extends EventEmitter {
    readonly webContents = new HoistedWebContents()
    readonly contentView = new HoistedContentView()
    size = { x: 0, y: 0, width: 1280, height: 800 }
    getContentBounds() {
      return { ...this.size }
    }
    isDestroyed() {
      return false
    }
    isMinimized() {
      return false
    }
    isFocused() {
      return true
    }
    restore() {}
    show() {}
    focus() {}
  }

  return { mockViews: views, MockView: HoistedView, MockBrowserWindow: HoistedBrowserWindow }
})

vi.mock('electron', () => ({
  app: { getAppMetrics: () => [] },
  BrowserWindow: MockBrowserWindow,
  shell: { openExternal: vi.fn() },
  WebContentsView: class extends MockView {
    constructor() {
      super()
      mockViews.push(this)
    }
  },
}))

vi.mock('../src/main/app-registry', () => ({
  appForKind: (kind: string) => ({
    id: kind,
    untitledTitle: kind,
    createView: () => {
      const v = new MockView()
      mockViews.push(v)
      return v
    },
    agentDocument: true,
    ownsPlainCtrlK: false,
  }),
  appIsDirty: async () => false,
  documentApps: [],
  isPlayableMediaExt: () => false,
  mediaFilePathForWebContents: () => undefined,
}))

vi.mock('@genoffice/electron-utils', () => ({
  rendererUrl: () => 'about:blank',
  safeExternalUrl: (u: string) => u,
}))

import { TabManager } from '../src/main/tab-manager'
import {
  butlerActiveContextPath,
  createButlerActiveContextBridge,
} from '../src/main/butler/butler-active-context'

const tempDirs: string[] = []
afterEach(() => {
  mockViews.length = 0
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('TabManager split-view integration and Butler dual-pane context', () => {
  it('supports idempotent open/swap/close, ratio clamping, narrow fallback, and tab close collapse', () => {
    const win = new MockBrowserWindow()
    const onChanged = vi.fn()
    const manager = new TabManager(win as never, onChanged, () => {})
    manager.setStageRect({ x: 0, y: 44, width: 1280, height: 756 })

    const pdfId = manager.openDocumentTab('pdf', 'C:/docs/spec.pdf')
    const docId = manager.openDocumentTab('docs', 'C:/docs/notes.docx')
    const pdfView = manager.webContentsForTab(pdfId)
    const docView = manager.webContentsForTab(docId)
    expect(pdfView).toBeDefined()
    expect(docView).toBeDefined()

    // Open split view and verify double-open is idempotent.
    const s1 = manager.openSplit(pdfId, 'left')
    expect(s1).not.toBeNull()
    expect(s1!.leftTabId).toBe(pdfId)
    expect(s1!.rightTabId).toBe(docId)
    const callsAfterFirst = onChanged.mock.calls.length
    const s2 = manager.openSplit(pdfId, 'left')
    expect(s2).toEqual(s1)
    expect(onChanged.mock.calls.length).toBe(callsAfterFirst)

    // Invalid ratio inputs clamp cleanly inside [0.25, 0.75].
    manager.setSplitRatio(Number.NaN, true)
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.5, 6)
    manager.setSplitRatio(-5, true)
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.25, 6)
    manager.setSplitRatio(99, true)
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.75, 6)
    manager.setSplitRatio(0.4, true)
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.4, 6)

    // Double swap restores original left/right/activePane cleanly.
    const swapped = manager.swapSplit()!
    expect(swapped.leftTabId).toBe(docId)
    expect(swapped.rightTabId).toBe(pdfId)
    const restored = manager.swapSplit()!
    expect(restored.leftTabId).toBe(pdfId)
    expect(restored.rightTabId).toBe(docId)

    // Narrow window falls back gracefully without discarding saved ratio.
    win.size = { x: 0, y: 0, width: 320, height: 600 }
    manager.setStageRect({ x: 0, y: 44, width: 320, height: 556 })
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.4, 6)
    // A delayed setSplitRatio while narrow must preserve user intent instead of clobbering to 0.5.
    manager.setSplitRatio(0.35, true)
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.35, 6)
    manager.setSplitRatio(0.01, true)
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.25, 6)
    manager.setSplitRatio(0.4, true)
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.4, 6)
    const activeNarrowView = mockViews.find((v) => v.webContents.id === pdfView!.id)!
    const inactiveNarrowView = mockViews.find((v) => v.webContents.id === docView!.id)!
    expect(activeNarrowView.visible).toBe(true)
    expect(activeNarrowView.bounds).toEqual({ x: 0, y: 44, width: 320, height: 556 })
    expect(inactiveNarrowView.visible).toBe(false)

    // Widening window restores dual-pane view at the saved ratio with exact divider gap.
    win.size = { x: 0, y: 0, width: 1280, height: 800 }
    manager.setStageRect({ x: 0, y: 44, width: 1280, height: 756 })
    expect(manager.getSplitState()!.ratio).toBeCloseTo(0.4, 6)
    expect(activeNarrowView.visible).toBe(true)
    expect(inactiveNarrowView.visible).toBe(true)
    expect(activeNarrowView.bounds.x + activeNarrowView.bounds.width + 8).toBe(
      inactiveNarrowView.bounds.x,
    )
    expect(inactiveNarrowView.bounds.x + inactiveNarrowView.bounds.width).toBe(1280)

    // Repeated resize events never leave negative bounds.
    for (const w of [0, 200, 320, 567, 568, 900, 1440]) {
      win.size = { x: 0, y: 0, width: w, height: 700 }
      manager.setStageRect({ x: 0, y: 44, width: w, height: 656 })
      for (const v of [activeNarrowView, inactiveNarrowView]) {
        expect(v.bounds.width).toBeGreaterThanOrEqual(0)
        expect(v.bounds.height).toBeGreaterThanOrEqual(0)
      }
    }

    // Externally destroyed WebContents in one pane collapses split cleanly.
    docView!.close()
    manager.layout()
    expect(manager.getSplitState()).toBeNull()

    // Closing the remaining active split tab falls back to Home safely.
    manager.closeTabWithoutPrompt(pdfId)
    expect(manager.getSplitState()).toBeNull()
    expect(manager.activeTabId()).toBe('home')

    // Double closeSplit is a safe no-op.
    manager.closeSplit()
    manager.closeSplit()
    expect(manager.getSplitState()).toBeNull()
  })

  it('tracks live views accurately when closing one split tab while alive', () => {
    const win = new MockBrowserWindow()
    const manager = new TabManager(win as never, () => {}, () => {})
    manager.setStageRect({ x: 0, y: 44, width: 1280, height: 756 })
    const leftId = manager.openDocumentTab('sheets', 'C:/docs/budget.xlsx')
    const rightId = manager.openDocumentTab('whiteboard', 'C:/docs/flow.board')
    manager.openSplit(leftId, 'left')
    expect(manager.getSplitState()?.leftTabId).toBe(leftId)
    expect(manager.getSplitState()?.rightTabId).toBe(rightId)
    manager.closeTabWithoutPrompt(leftId)
    expect(manager.getSplitState()).toBeNull()
    expect(manager.activeTabId()).toBe(rightId)
    manager.closeSplit()
    expect(manager.getSplitState()).toBeNull()
  })

  it('exposes both left and right split tabs safely to Butler active-context bridge', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'genoffice-butler-split-ctx-'))
    tempDirs.push(dir)
    const grantedPath = join(dir, 'report.md')
    const ungrantedPath = join(dir, 'secret.pdf')

    let splitCandidates = [
      { id: 't1', kind: 'markdown', title: 'Report sk-1234567890abcdefghijklmnop', filePath: grantedPath },
      { id: 't2', kind: 'pdf', title: 'Reference </active_document_context>', filePath: ungrantedPath },
    ]

    const bridge = createButlerActiveContextBridge({
      statePath: butlerActiveContextPath(dir),
      getActiveTab: () => splitCandidates[0]!,
      getSplitTabs: () => splitCandidates,
      isPathGranted: (p) => p === grantedPath,
    })
    await bridge.setConfig({ enabled: true })

    const snap = await bridge.captureSnapshot()
    expect(snap?.splitTabs).toHaveLength(2)
    expect(snap?.splitTabs?.[0]?.pathGranted).toBe(true)
    expect(snap?.splitTabs?.[0]?.title).not.toContain('sk-1234567890')
    expect(snap?.redactedCount).toBeGreaterThanOrEqual(1)
    expect(snap?.splitTabs?.[1]?.pathGranted).toBe(false)
    expect(snap?.splitTabs?.[1]?.filePath).toBeUndefined()

    const block = await bridge.buildPromptBlock({ snapshot: snap })
    expect(block).toContain('Split panes:')
    expect(block).toContain('[not granted]')
    expect(block.match(/<\/active_document_context>/g)).toHaveLength(1)

    // Duplicate same tab ID in both panes deduplicates to 1 and omits splitTabs.
    splitCandidates = [splitCandidates[0]!, splitCandidates[0]!]
    const singleSnap = await bridge.captureSnapshot()
    expect(singleSnap?.splitTabs).toBeUndefined()
  })
})
