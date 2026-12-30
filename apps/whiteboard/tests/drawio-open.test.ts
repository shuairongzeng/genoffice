import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { WHITEBOARD_CHANNELS as ipc, type Snapshot } from '../src/shared/api'

const electron = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => unknown
  const handlers = new Map<string, Listener>()
  let nextId = 1
  class WebContentsView {
    webContents = (() => {
      const wc = {
        id: nextId++,
        mainFrame: {},
        gone: false,
        sent: [] as string[],
        closed: () => {},
        on: () => {},
        once: (name: string, listener: () => void) => {
          if (name === 'destroyed') wc.closed = listener
        },
        send: (channel: string) => wc.sent.push(channel),
        isDestroyed: () => wc.gone,
        setWindowOpenHandler: () => {},
        loadURL: async () => {},
        destroy() {
          wc.gone = true
          wc.closed()
        },
      }
      return wc
    })()
  }
  return {
    handlers,
    module: {
      shell: { openExternal: async () => {} },
      clipboard: { writeImage: () => {} },
      nativeImage: { createFromDataURL: (url: string) => url },
      WebContentsView,
      BrowserWindow: {},
      dialog: {},
      ipcMain: {
        handle: (name: string, listener: Listener) => handlers.set(name, listener),
        on: (name: string, listener: Listener) => handlers.set(name, listener),
      },
    },
  }
})

let lang = 'en'
let dir = ''
let configureWhiteboard: typeof import('../src/main/whiteboard-main').configureWhiteboard
let createWhiteboardView: typeof import('../src/main/whiteboard-main').createWhiteboardView
let registerWhiteboardIpc: typeof import('../src/main/whiteboard-main').registerWhiteboardIpc

beforeAll(async () => {
  vi.resetModules()
  vi.doMock('electron', () => electron.module)
  vi.doMock('@genoffice/electron-utils', async () => ({
    ...(await import('../../../packages/electron-utils/src/safe-external-url')),
    atomicWriteFile: async () => {},
    recoveryCopyDiskNewer: () => false,
    rendererUrl: () => 'app://whiteboard/',
  }))
  electron.handlers.clear()
  ;({ configureWhiteboard, createWhiteboardView, registerWhiteboardIpc } =
    await import('../src/main/whiteboard-main'))
  dir = await mkdtemp(join(tmpdir(), 'whiteboard-drawio-open-'))
  configureWhiteboard({
    preloadPath: '',
    language: () => lang,
    theme: () => 'system',
    defaultDir: () => dir,
    recoveryDir: () => join(dir, 'copies'),
  })
  registerWhiteboardIpc()
})

const openAndLoad = (filePath: string) => {
  const wc = createWhiteboardView(filePath).webContents as unknown as {
    id: number
    mainFrame: object
  }
  return electron.handlers.get(ipc.load)!({ sender: wc, senderFrame: wc.mainFrame }) as Promise<Snapshot>
}

describe('draw.io open-as-import in whiteboard main', () => {
  it('opens a valid .drawio file as an unsaved import without binding source path', async () => {
    lang = 'en'
    const file = join(dir, 'service-map.drawio')
    await writeFile(
      file,
      `<mxfile><diagram><mxGraphModel><root>
        <mxCell id="0"/><mxCell id="1" parent="0"/>
        <mxCell id="a" value="Web" vertex="1" parent="1"><mxGeometry x="0" y="0" width="120" height="60" as="geometry"/></mxCell>
        <mxCell id="b" value="DB" vertex="1" parent="1"><mxGeometry x="220" y="0" width="120" height="60" as="geometry"/></mxCell>
        <mxCell id="e" edge="1" source="a" target="b" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell>
      </root></mxGraphModel></diagram></mxfile>`,
    )
    const snap = await openAndLoad(file)
    expect(snap.path).toBeUndefined()
    expect(snap.board.title).toBe('service-map')
    expect(snap.board.pages[0].shapes.length).toBeGreaterThanOrEqual(3)
  })

  it('opens a .dio diagram as an unsaved import', async () => {
    lang = 'en'
    const file = join(dir, 'legacy.dio')
    await writeFile(
      file,
      `<mxGraphModel><root>
        <mxCell id="0"/><mxCell id="1" parent="0"/>
        <mxCell id="a" value="Node" vertex="1" parent="1"><mxGeometry x="10" y="10" width="100" height="50" as="geometry"/></mxCell>
      </root></mxGraphModel>`,
    )
    const snap = await openAndLoad(file)
    expect(snap.path).toBeUndefined()
    expect(snap.board.title).toBe('legacy')
    expect(snap.board.pages[0].shapes).toHaveLength(1)
  })

  it('rejects corrupt, empty, and XXE .drawio files with the dedicated errDrawioInvalid message', async () => {
    lang = 'en'
    const corrupt = join(dir, 'corrupt.drawio')
    const empty = join(dir, 'empty.drawio')
    const xxe = join(dir, 'xxe.drawio')
    await writeFile(corrupt, '<mxfile><broken>')
    await writeFile(empty, '   ')
    await writeFile(
      xxe,
      '<!DOCTYPE mxfile [<!ENTITY x SYSTEM "file:///etc/passwd">]><mxfile>&x;</mxfile>',
    )
    for (const bad of [corrupt, empty, xxe]) {
      await expect(openAndLoad(bad)).rejects.toThrow(/not a valid draw\.io diagram/i)
    }
  })

  it('localizes errDrawioInvalid into Chinese when language is zh', async () => {
    lang = 'zh'
    const bad = join(dir, 'bad-zh.drawio')
    await writeFile(bad, '<not-drawio/>')
    await expect(openAndLoad(bad)).rejects.toThrow('此文件不是有效的 draw.io 图表，或已损坏。')
  })

  it('rejects oversized .drawio files beyond MAX_DIAGRAM_BYTES', async () => {
    lang = 'en'
    const huge = join(dir, 'huge.drawio')
    await writeFile(huge, Buffer.alloc(16 * 1024 * 1024 + 16, 0x20))
    await expect(openAndLoad(huge)).rejects.toThrow(/file size/i)
  })
})
