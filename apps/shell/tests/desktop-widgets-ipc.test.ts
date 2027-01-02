import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const openExternalMock = vi.fn(async () => undefined)
const openPathMock = vi.fn(async () => '')

vi.mock('electron', () => ({
  app: { getPath: () => process.cwd() },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    },
  },
  shell: {
    openExternal: (...args: unknown[]) => openExternalMock(...args),
    openPath: (...args: unknown[]) => openPathMock(...args),
  },
}))

import { HOME_CHANNELS } from '../src/shared/home-api'
import { registerDesktopWidgetsIpc } from '../src/main/desktop-widgets-ipc'
import type {
  DropShelfAddResult,
  DropShelfOpenResult,
  QuickWorkflowRunResult,
  QuickWorkflowSummary,
} from '../src/shared/desktop-widgets-api'

let dir: string
let openedDocs: string[]

beforeEach(() => {
  handlers.clear()
  openExternalMock.mockClear()
  openPathMock.mockClear()
  openedDocs = []
  dir = mkdtempSync(join(tmpdir(), 'genoffice-dw-ipc-'))
  registerDesktopWidgetsIpc({
    userDataDir: () => dir,
    openDocumentPath: (p) => {
      openedDocs.push(p)
      return true
    },
    listOpenDocuments: () => [
      { id: 't1', kind: 'docs', title: 'Draft.docx', filePath: join(dir, 'Draft.docx'), dirty: false },
    ],
  })
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('desktop-widgets-ipc', () => {
  it('supports drop shelf CRUD and blocks unsafe external launches', async () => {
    const add = handlers.get(HOME_CHANNELS.dropShelfAdd)!
    const open = handlers.get(HOME_CHANNELS.dropShelfOpen)!
    const remove = handlers.get(HOME_CHANNELS.dropShelfRemove)!

    const badUrl = (await add({}, { content: 'javascript:alert(1)' })) as DropShelfAddResult
    expect(badUrl.ok).toBe(false)
    expect(openExternalMock).not.toHaveBeenCalled()

    const goodUrl = (await add({}, { content: 'https://example.org/notes' })) as DropShelfAddResult
    expect(goodUrl.ok).toBe(true)
    const openUrl = (await open({}, goodUrl.item!.id)) as DropShelfOpenResult
    expect(openUrl.ok).toBe(true)
    expect(openExternalMock).toHaveBeenCalledWith('https://example.org/notes')

    const exePath = join(dir, 'evil.exe')
    writeFileSync(exePath, 'MZ', 'utf8')
    const exeAdd = (await add({}, { kind: 'file', content: exePath })) as DropShelfAddResult
    expect(exeAdd.ok).toBe(true)
    const exeOpen = (await open({}, exeAdd.item!.id)) as DropShelfOpenResult
    expect(exeOpen.ok).toBe(false)
    expect(openPathMock).not.toHaveBeenCalled()
    expect(openedDocs).toEqual([])

    // Symlink disguised as .md pointing to an executable must be refused after realpath resolution.
    const symlinkMd = join(dir, 'disguised.md')
    let symlinkCreated = false
    try {
      symlinkSync(exePath, symlinkMd, 'file')
      symlinkCreated = true
    } catch {
      // Unprivileged Windows environments may forbid file symlinks.
    }
    if (symlinkCreated) {
      const symAdd = (await add({}, { kind: 'file', content: symlinkMd })) as DropShelfAddResult
      expect(symAdd.ok).toBe(true)
      const symOpen = (await open({}, symAdd.item!.id)) as DropShelfOpenResult
      expect(symOpen.ok).toBe(false)
      expect(openPathMock).not.toHaveBeenCalled()
      expect(openedDocs).toEqual([])
    }

    const docPath = join(dir, 'note.md')
    writeFileSync(docPath, '# note', 'utf8')
    const docAdd = (await add({}, { kind: 'file', content: docPath })) as DropShelfAddResult
    expect(docAdd.ok).toBe(true)
    const docOpen = (await open({}, docAdd.item!.id)) as DropShelfOpenResult
    expect(docOpen.ok).toBe(true)
    expect(openedDocs).toEqual([realpathSync(docPath)])

    rmSync(docPath)
    const missingOpen = (await open({}, docAdd.item!.id)) as DropShelfOpenResult
    expect(missingOpen.ok).toBe(false)

    await remove({}, docAdd.item!.id)
  })

  it('lists built-in workflows, deduplicates concurrent runs, and supports cancel', async () => {
    const list = handlers.get(HOME_CHANNELS.workflowsList)!
    const run = handlers.get(HOME_CHANNELS.workflowsRun)!
    const cancel = handlers.get(HOME_CHANNELS.workflowsCancel)!

    const workflows = list({}) as QuickWorkflowSummary[]
    expect(workflows.map((w) => w.id)).toContain('open-docs-summary')

    const unknown = (await run({}, 'non-existent-recipe')) as QuickWorkflowRunResult
    expect(unknown.ok).toBe(false)
    expect(unknown.status).toBe('error')

    // Start two concurrent runs of the same workflow: second must dedupe cleanly.
    const [r1, r2] = (await Promise.all([
      run({}, 'open-docs-summary'),
      run({}, 'open-docs-summary'),
    ])) as [QuickWorkflowRunResult, QuickWorkflowRunResult]
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(r1.deduped || r2.deduped).toBe(true)

    const idleCancel = cancel({}, 'open-docs-summary') as { cancelled: boolean }
    expect(idleCancel.cancelled).toBe(false)
  })
})
