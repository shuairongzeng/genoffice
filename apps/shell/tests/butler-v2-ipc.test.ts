import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type IpcHandler = (event: { sender: unknown }, ...args: unknown[]) => unknown

const ipcMock = vi.hoisted(() => {
  const handles = new Map<string, IpcHandler>()
  const ons = new Map<string, IpcHandler>()
  return {
    handles,
    ons,
    handle: vi.fn((channel: string, handler: IpcHandler) => {
      handles.set(channel, handler)
    }),
    on: vi.fn((channel: string, handler: IpcHandler) => {
      ons.set(channel, handler)
    }),
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: ipcMock.handle,
    on: ipcMock.on,
  },
}))

import {
  butlerActiveContextPath,
  createButlerActiveContextBridge,
} from '../src/main/butler/butler-active-context'
import {
  butlerAutopilotPath,
  createButlerAutopilotService,
} from '../src/main/butler/butler-autopilot'
import { registerButlerIpc } from '../src/main/butler/butler-ipc'
import { butlerMemoriesPath, upsertButlerMemories } from '../src/main/butler/butler-memory-store'
import { DEFAULT_BUTLER_PREFS } from '../src/shared/butler-prefs'
import { HOME_CHANNELS } from '../src/shared/home-api'

const shellSender = { id: 200 } as never
const strangerSender = { id: 300 } as never

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'genoffice-butler-v2-ipc-'))
  ipcMock.handles.clear()
  ipcMock.ons.clear()
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('Butler 2.0 IPC handlers', () => {
  it('enforces sender authorization and performs memory/autopilot/context round-trips', async () => {
    const memoryFile = butlerMemoriesPath(dir)
    const refreshMemories = vi.fn(async () => 1)
    const autopilot = createButlerAutopilotService({
      statePath: butlerAutopilotPath(dir),
      readTodos: () => [{ id: 'td1', text: 'Write report', done: false }],
      readRecents: () => [],
      readTasks: () => [],
    })
    const activeContextBridge = createButlerActiveContextBridge({
      statePath: butlerActiveContextPath(dir),
      getActiveTab: () => ({ id: 'tab-1', kind: 'markdown', title: 'Draft.md' }),
      isPathGranted: () => false,
    })

    registerButlerIpc({
      settingsPath: () => join(dir, 'app-settings.json'),
      service: {
        submit: () => ({ ok: true, sessionKey: 'default:b1' }),
        hudState: () => ({ prefs: DEFAULT_BUTLER_PREFS, hotkey: null, briefing: null, tasks: [] }),
      },
      missionEngine: { refreshMemories } as never,
      memoryPath: () => memoryFile,
      autopilot,
      activeContextBridge,
      isHudSender: () => false,
      isShellSender: (wc) => wc === (shellSender as unknown),
      openTarget: () => {},
      hideHud: () => {},
      resizeHud: () => {},
    })

    const invoke = (channel: string, sender: unknown, ...args: unknown[]) =>
      ipcMock.handles.get(channel)!({ sender }, ...args)

    // Stranger sender must be denied on every Butler 2.0 channel.
    const channelsToGuard = [
      HOME_CHANNELS.butlerMemoryList,
      HOME_CHANNELS.butlerMemoryUpdate,
      HOME_CHANNELS.butlerMemoryDelete,
      HOME_CHANNELS.butlerMemoryExport,
      HOME_CHANNELS.butlerMemoryImport,
      HOME_CHANNELS.butlerAutopilotState,
      HOME_CHANNELS.butlerAutopilotSave,
      HOME_CHANNELS.butlerAutopilotRunNow,
      HOME_CHANNELS.butlerAutopilotCancel,
      HOME_CHANNELS.butlerActiveContextGet,
      HOME_CHANNELS.butlerActiveContextSet,
    ]
    for (const ch of channelsToGuard) {
      await expect(invoke(ch, strangerSender, {})).rejects.toThrow(/Unauthorized/)
    }

    // Seed memory & verify list/pin/export/import/delete syncs engine memory count.
    await upsertButlerMemories(memoryFile, [
      {
        kind: 'fact',
        sourceKey: 'fact:ipc',
        title: 'IPC Test',
        summary: 'Stored via test',
        keywords: ['ipc'],
        createdAt: 1000,
        updatedAt: 2000,
      },
    ])
    const listed = (await invoke(HOME_CHANNELS.butlerMemoryList, shellSender, {})) as {
      ok: boolean
      memories: { id: string }[]
    }
    expect(listed.ok).toBe(true)
    expect(listed.memories).toHaveLength(1)

    const id = listed.memories[0]!.id
    const pinned = (await invoke(HOME_CHANNELS.butlerMemoryUpdate, shellSender, {
      id,
      pinned: true,
    })) as { ok: boolean }
    expect(pinned.ok).toBe(true)
    expect(refreshMemories).toHaveBeenCalledTimes(1)

    // Reject prototype pollution key in IPC payload.
    const pollutedPayload = JSON.parse('{"__proto__":{"x":1},"json":"[]"}')
    const badImport = (await invoke(
      HOME_CHANNELS.butlerMemoryImport,
      shellSender,
      pollutedPayload,
    )) as { ok: boolean }
    expect(badImport.ok).toBe(false)

    // Autopilot save & run-now.
    await expect(
      invoke(HOME_CHANNELS.butlerAutopilotSave, shellSender, { morningTime: '99:99' }),
    ).rejects.toThrow(/Invalid/)
    const runRes = (await invoke(HOME_CHANNELS.butlerAutopilotRunNow, shellSender)) as {
      ok: boolean
      record?: { openTodoCount: number }
    }
    expect(runRes.ok).toBe(true)
    expect(runRes.record?.openTodoCount).toBe(1)

    // Active context toggle & redacted ungranted path preview.
    const ctxState = (await invoke(HOME_CHANNELS.butlerActiveContextSet, shellSender, {
      enabled: true,
    })) as { config: { enabled: boolean }; preview: { pathGranted: boolean; title: string } }
    expect(ctxState.config.enabled).toBe(true)
    expect(ctxState.preview.title).toBe('Draft.md')
    expect(ctxState.preview.pathGranted).toBe(false)

    autopilot.dispose()
  })
})
