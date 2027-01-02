import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    removeHandler: (channel: string) => {
      handlers.delete(channel)
    },
    handle: (channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) => {
      handlers.set(channel, fn)
    },
  },
}))

import { createAiCheckpointStore } from '../src/main/ai-checkpoints'
import { registerAiCheckpointIpc } from '../src/main/ai-checkpoint-ipc'
import {
  AI_CHECKPOINT_CHANNELS,
  type AiCheckpointChangeEvent,
  type AiCheckpointDiffResult,
  type AiCheckpointListResult,
  type AiCheckpointRollbackResult,
  type AiCheckpointSnapshotResult,
} from '../src/shared/ai-checkpoint-api'

function makeEvent(sender: WebContents): IpcMainInvokeEvent {
  return { sender } as IpcMainInvokeEvent
}

describe('ai-checkpoint-ipc handlers', () => {
  let root: string
  let storeDir: string
  let workDir: string
  const trustedSender = { id: 1, isDestroyed: () => false } as unknown as WebContents
  const untrustedSender = { id: 2, isDestroyed: () => false } as unknown as WebContents

  beforeEach(async () => {
    handlers.clear()
    root = await mkdtemp(join(tmpdir(), 'genoffice-ai-cp-ipc-'))
    storeDir = join(root, 'store')
    workDir = join(root, 'work')
    await mkdir(workDir, { recursive: true })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('rejects untrusted senders across all channels and registers idempotently', () => {
    const store = createAiCheckpointStore({ storeDir })
    const broadcast = vi.fn()
    const deps = {
      store,
      isTrustedSender: (wc: WebContents) => wc === trustedSender,
      broadcast,
    }
    registerAiCheckpointIpc(deps)
    // Calling twice must not throw or leave stale handlers.
    registerAiCheckpointIpc(deps)

    const bad = makeEvent(untrustedSender)
    expect(() => handlers.get(AI_CHECKPOINT_CHANNELS.list)!(bad, {})).toThrow('not callable')
    expect(handlers.get(AI_CHECKPOINT_CHANNELS.cancel)!(bad, 'op-1')).toBe(false)
    return Promise.all([
      expect(handlers.get(AI_CHECKPOINT_CHANNELS.snapshot)!(bad, { filePath: '/a' })).rejects.toThrow('not callable'),
      expect(handlers.get(AI_CHECKPOINT_CHANNELS.diff)!(bad, 'cp-1', {})).rejects.toThrow('not callable'),
      expect(handlers.get(AI_CHECKPOINT_CHANNELS.rollback)!(bad, { checkpointId: 'cp-1' })).rejects.toThrow('not callable'),
      expect(handlers.get(AI_CHECKPOINT_CHANNELS.remove)!(bad, 'cp-1')).rejects.toThrow('not callable'),
    ])
  })

  it('handles full trusted IPC lifecycle and blocks traversal IDs cleanly', async () => {
    const file = join(workDir, 'ipc-doc.md')
    await writeFile(file, '# Heading\ninitial\n', 'utf8')
    const store = createAiCheckpointStore({ storeDir })
    const events: AiCheckpointChangeEvent[] = []
    registerAiCheckpointIpc({
      store,
      isTrustedSender: (wc) => wc === trustedSender,
      broadcast: (_ch, evt) => events.push(evt),
    })

    const ok = makeEvent(trustedSender)
    const badDiff = (await handlers.get(AI_CHECKPOINT_CHANNELS.diff)!(
      ok,
      '../index.json',
      {},
    )) as AiCheckpointDiffResult
    expect(badDiff.ok).toBe(false)
    expect(badDiff.reason).toBe('invalid_id')

    const snap = (await handlers.get(AI_CHECKPOINT_CHANNELS.snapshot)!(ok, {
      filePath: file,
      tabId: 'tab-9',
      turnId: 't-ipc',
      summary: 'IPC test',
    })) as AiCheckpointSnapshotResult
    expect(snap.ok).toBe(true)
    const cpId = snap.checkpoint!.id

    await writeFile(file, '# Heading\nupdated\n', 'utf8')
    const diff = (await handlers.get(AI_CHECKPOINT_CHANNELS.diff)!(ok, cpId, {})) as AiCheckpointDiffResult
    expect(diff.ok).toBe(true)
    expect(diff.unifiedText).toContain('+updated')

    const list = (await handlers.get(AI_CHECKPOINT_CHANNELS.list)!(ok, { tabId: 'tab-9' })) as AiCheckpointListResult
    expect(list.totalCount).toBe(1)

    const rb = (await handlers.get(AI_CHECKPOINT_CHANNELS.rollback)!(ok, {
      checkpointId: cpId,
    })) as AiCheckpointRollbackResult
    expect(rb.ok).toBe(true)
    expect(await readFile(file, 'utf8')).toBe('# Heading\ninitial\n')

    const rmRes = (await handlers.get(AI_CHECKPOINT_CHANNELS.remove)!(ok, cpId)) as { ok: boolean }
    expect(rmRes.ok).toBe(true)
    expect(events.map((e) => e.kind)).toEqual(['snapshot', 'rollback', 'removed'])
  })

  it('cancels in-flight snapshot using sliced >80-char opId without leaving temp files', async () => {
    const file = join(workDir, 'cancel-ipc.md')
    await writeFile(file, 'payload\n', 'utf8')
    let enteredResolve!: () => void
    const entered = new Promise<void>((r) => {
      enteredResolve = r
    })
    let releaseResolve!: () => void
    const gate = new Promise<void>((r) => {
      releaseResolve = r
    })
    const store = createAiCheckpointStore({
      storeDir,
      beforeCommitHook: async (phase) => {
        if (phase === 'snapshot') {
          enteredResolve()
          await gate
        }
      },
    })
    registerAiCheckpointIpc({
      store,
      isTrustedSender: (wc) => wc === trustedSender,
      broadcast: () => {},
    })

    const ok = makeEvent(trustedSender)
    const longOpId = `  ${'x'.repeat(120)}  `
    const snapPromise = handlers.get(AI_CHECKPOINT_CHANNELS.snapshot)!(ok, {
      filePath: file,
      opId: longOpId,
    }) as Promise<AiCheckpointSnapshotResult>

    await entered
    const cancelled = handlers.get(AI_CHECKPOINT_CHANNELS.cancel)!(ok, longOpId)
    expect(cancelled).toBe(true)
    expect(handlers.get(AI_CHECKPOINT_CHANNELS.cancel)!(ok, 'nonexistent-op')).toBe(false)
    releaseResolve()

    const res = await snapPromise
    expect(res.ok).toBe(false)
    expect(res.aborted).toBe(true)
    expect(store.activeLocks()).toEqual([])
  })

  it('keeps distinct >80-char opIds with the same prefix from colliding (#8)', async () => {
    const f1 = join(workDir, 'prefix-a.md')
    const f2 = join(workDir, 'prefix-b.md')
    await writeFile(f1, 'file-a\n', 'utf8')
    await writeFile(f2, 'file-b\n', 'utf8')

    let enteredCount = 0
    let bothEntered!: () => void
    const ready = new Promise<void>((r) => {
      bothEntered = r
    })
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const store = createAiCheckpointStore({
      storeDir,
      beforeCommitHook: async (phase) => {
        if (phase === 'snapshot') {
          enteredCount += 1
          if (enteredCount === 2) bothEntered()
          await gate
        }
      },
    })
    registerAiCheckpointIpc({
      store,
      isTrustedSender: (wc) => wc === trustedSender,
      broadcast: () => {},
    })

    const ok = makeEvent(trustedSender)
    const sharedPrefix = 'p'.repeat(90)
    const opA = `${sharedPrefix}-A`
    const opB = `${sharedPrefix}-B`

    const pA = handlers.get(AI_CHECKPOINT_CHANNELS.snapshot)!(ok, { filePath: f1, opId: opA }) as Promise<AiCheckpointSnapshotResult>
    const pB = handlers.get(AI_CHECKPOINT_CHANNELS.snapshot)!(ok, { filePath: f2, opId: opB }) as Promise<AiCheckpointSnapshotResult>
    await ready

    // Cancelling opA must NOT cancel opB even though their first 80 chars match.
    expect(handlers.get(AI_CHECKPOINT_CHANNELS.cancel)!(ok, opA)).toBe(true)
    release()

    const [rA, rB] = await Promise.all([pA, pB])
    expect(rA.ok).toBe(false)
    expect(rA.aborted).toBe(true)
    expect(rB.ok).toBe(true)
  })
})
