import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sharedPathGrants } from '@genoffice/electron-utils'
import { HOME_CHANNELS } from '../src/shared/home-api'
import type { HomeFileIpcHost } from '../src/main/home-ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  saveDialog: vi.fn(),
  openDialog: vi.fn(),
  userData: '',
  saveDir: '',
  shellWc: { id: 42 },
}))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData, isPackaged: false },
  BrowserWindow: { fromWebContents: () => null },
  dialog: {
    showSaveDialog: (...args: unknown[]) => mocks.saveDialog(...args),
    showOpenDialog: (...args: unknown[]) => mocks.openDialog(...args),
  },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      mocks.handlers.set(channel, handler)
    },
  },
  shell: { openPath: vi.fn(), openExternal: vi.fn(), showItemInFolder: vi.fn(), trashItem: vi.fn() },
}))

vi.mock('../src/main/app-registry', () => ({
  appForPath: () => null,
  appForKind: () => null,
  documentApps: [
    { id: 'docs', extensions: ['docx', 'odt', 'ott'] },
    { id: 'sheets', extensions: ['xlsx', 'xlsm', 'xls', 'csv', 'tsv', 'ods', 'ots'] },
    { id: 'slides', extensions: ['pptx', 'ppt', 'odp', 'otp'] },
    { id: 'pdf', extensions: ['pdf'] },
    { id: 'markdown', extensions: ['md', 'markdown', 'txt'] },
    { id: 'html', extensions: ['html', 'htm'] },
  ],
  defaultSaveDir: () => mocks.saveDir,
  projectFileRenamed: () => {},
  readRecentFiles: () => [],
  readStarredFiles: () => [],
  readStarredGroupMap: () => new Map(),
  readStarredGroups: () => [],
  recordRecentFile: () => {},
  removeRecentFiles: () => {},
  removeStarredFiles: () => {},
  setStarredGroup: () => {},
  toggleStarredFile: () => {},
  uniquePathIn: () => '',
}))

import { registerHomeFileIpc } from '../src/main/home-ipc'

describe('home-ipc path grants and KB export', () => {
  let root: string
  let openedPaths: string[]
  let indexHasCalls: string[]
  const win = { isDestroyed: () => false, webContents: mocks.shellWc }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'genoffice-home-ipc-r2-'))
    mocks.userData = root
    mocks.saveDir = join(root, 'save')
    mocks.handlers.clear()
    mocks.saveDialog.mockReset()
    mocks.openDialog.mockReset()
    openedPaths = []
    indexHasCalls = []
    sharedPathGrants().release(mocks.shellWc.id)
    sharedPathGrants().release(99)
    writeFileSync(join(root, 'app-settings.json'), JSON.stringify({ folderRoots: [] }), 'utf8')

    const fakeStore = {
      loadChat: (_projectId: string, chatId: string) => [
        { seq: 0, ts: '2026-12-29T10:00:00.000Z', role: 'user' as const, text: `hi ${chatId}` },
      ],
      listChats: () => [
        {
          chatId: 'c1',
          title: 'COM1.backup',
          updatedAt: '2026-12-29T10:00:00.000Z',
          messageCount: 1,
        },
        {
          chatId: 'c2',
          title: 'Q4 Summary',
          updatedAt: '2026-12-29T10:05:00.000Z',
          messageCount: 1,
        },
      ],
    }

    const host = {
      translate: (k: string) => k,
      appSettingsPath: () => join(root, 'app-settings.json'),
      getShellWindow: () => win,
      getTabManager: () => null,
      ensureFileIndexer: () => null,
      indexStore: () => ({
        has: async (p: string) => {
          indexHasCalls.push(p)
          return false
        },
      }),
      refreshIndexer: () => {},
      indexNow: async () => {},
      readFileSearchSettings: () => ({}),
      ensureSearchReranker: () => null,
      openDocumentPath: (p: string) => {
        openedPaths.push(p)
        return true
      },
      openDocumentAtText: () => {},
      rememberPendingDir: () => {},
      newDocTab: () => {},
      newSheetTab: () => {},
      newSlideTab: () => {},
      newMarkdownTab: () => {},
      newHtmlTab: () => {},
      newBrowserTab: () => {},
      newPdfTab: () => {},
      afterFileMoved: () => {},
      afterFolderMoved: () => {},
      trackedFilesUnder: () => [],
      fileTargetSources: () => ({}),
      statMaybeFile: () => null,
      openDocumentPaths: () => [],
      extraFolderRoots: () => [],
      insideAnyRoot: () => false,
      isAnyRoot: () => false,
      desktopAliases: () => [],
      getProjectStore: () => fakeStore,
      ensureFolderWatchers: () => {},
      droppedFilesDeps: () => ({}),
      cliRunner: () => ({}),
      fetchGithubStars: async () => null,
      openDialogExtensions: [],
      runEditorCommand: () => {},
    } as unknown as HomeFileIpcHost

    registerHomeFileIpc(host)
  })

  afterEach(() => {
    sharedPathGrants().release(mocks.shellWc.id)
    sharedPathGrants().release(99)
    rmSync(root, { recursive: true, force: true })
  })

  it('blocks ungranted UNC and NUL-bearing openPath requests while allowing granted or local paths', async () => {
    const openPath = mocks.handlers.get(HOME_CHANNELS.openPath)!
    const unc = String.raw`\\offline-share.invalid\docs\secret.docx`
    await openPath({ sender: mocks.shellWc }, unc)
    await openPath({ sender: mocks.shellWc }, join(root, 'bad\0.docx'))
    expect(openedPaths).toEqual([])

    const local = join(root, 'ok.docx')
    await openPath({ sender: mocks.shellWc }, local)
    expect(openedPaths).toEqual([local])

    sharedPathGrants().grant(mocks.shellWc.id, [unc])
    await openPath({ sender: mocks.shellWc }, unc)
    expect(openedPaths).toEqual([local, unc])
  })

  it('blocks ungranted UNC paths in kb:read before touching indexStore', async () => {
    const kbRead = mocks.handlers.get('kb:read')!
    const unc = String.raw`\\offline-share.invalid\docs\secret.md`
    await expect(kbRead({ sender: { id: 99 } }, { path: unc, offset: 0 })).rejects.toThrow(
      /knowledge base/i,
    )
    expect(indexHasCalls).toEqual([])
  })

  it('exports single KB chat JSON safely and refuses unauthorized or traversal IDs', async () => {
    const exportChat = mocks.handlers.get(HOME_CHANNELS.kbExportChat)!
    expect(await exportChat({ sender: { id: 99 } }, { projectId: 'default', chatId: 'c1' })).toEqual({
      ok: false,
      error: 'unauthorized',
    })
    expect(
      await exportChat({ sender: mocks.shellWc }, { projectId: '../bad', chatId: 'c1' }),
    ).toEqual({ ok: false, error: 'invalid-args' })
    expect(
      await exportChat({ sender: mocks.shellWc }, { projectId: 'default', chatId: 'a\0b' }),
    ).toEqual({ ok: false, error: 'invalid-args' })

    const outJson = join(root, 'single.json')
    mocks.saveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' })
    expect(
      await exportChat({ sender: mocks.shellWc }, { projectId: 'default', chatId: 'c1' }),
    ).toEqual({ ok: false, canceled: true })

    mocks.saveDialog.mockResolvedValueOnce({ canceled: false, filePath: outJson })
    const res = (await exportChat(
      { sender: mocks.shellWc },
      { projectId: 'default', chatId: 'c1' },
    )) as { ok: boolean; path?: string }
    expect(res).toEqual({ ok: true, path: outJson })
    expect(sharedPathGrants().has(mocks.shellWc.id, outJson)).toBe(true)
    const parsed = JSON.parse(readFileSync(outJson, 'utf8'))
    expect(parsed.type).toBe('knowledge-base-conversation')
    expect(parsed.messageCount).toBe(1)
  })

  it('exports all KB chats as ZIP with reserved-name sanitization across repeated calls', async () => {
    const exportAll = mocks.handlers.get(HOME_CHANNELS.kbExportAllChats)!
    const outZip = join(root, 'all.zip')
    mocks.saveDialog.mockResolvedValue({ canceled: false, filePath: outZip })

    const r1 = await exportAll({ sender: mocks.shellWc }, { projectId: 'default' })
    const r2 = await exportAll({ sender: mocks.shellWc }, { projectId: 'default' })
    expect(r1).toEqual({ ok: true, path: outZip, count: 2 })
    expect(r2).toEqual({ ok: true, path: outZip, count: 2 })

    const zip = await JSZip.loadAsync(readFileSync(outZip))
    const names = Object.keys(zip.files)
    expect(names).toContain('conversations/001-_COM1.backup.json')
    expect(names).toContain('conversations/002-Q4 Summary.json')
    expect(names).toContain('index.json')
    expect(names).toContain('README.md')
  })
})
