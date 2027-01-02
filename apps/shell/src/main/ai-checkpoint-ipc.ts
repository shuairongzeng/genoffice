import { createHash } from 'node:crypto'
import { ipcMain, type WebContents } from 'electron'
import {
  AI_CHECKPOINT_CHANNELS,
  isValidCheckpointId,
  type AiCheckpointChangeEvent,
  type AiCheckpointRollbackRequest,
  type AiCheckpointSnapshotRequest,
} from '../shared/ai-checkpoint-api'
import { createAiCheckpointStore, type AiCheckpointStore } from './ai-checkpoints'

export interface RegisterAiCheckpointIpcDeps {
  readonly store: AiCheckpointStore
  readonly isTrustedSender: (sender: WebContents) => boolean
  readonly broadcast: (channel: string, event: AiCheckpointChangeEvent) => void
}

export interface DocumentAgentCheckpointHooks {
  onBeforeRun(ctx: {
    tabId: string
    kind: string
    title: string
    task: string
  }): Promise<{ checkpointId?: string } | void>
  onAfterRun(ctx: {
    tabId: string
    checkpointId?: string
    ok: boolean
    summary?: string
  }): Promise<void>
}

function asPlainObject(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null
}

/**
 * Create automatic pre-AI-edit snapshot and post-edit finalization hooks
 * wired thinly into document-agent.ts. Failures never block document editing.
 */
export function createDocumentAgentCheckpointHooks(
  store: AiCheckpointStore,
  resolveTabFilePath: (tabId: string) => Promise<string | undefined> | string | undefined,
  broadcast: (event: AiCheckpointChangeEvent) => void,
): DocumentAgentCheckpointHooks {
  return {
    async onBeforeRun(ctx) {
      try {
        const filePath = await resolveTabFilePath(ctx.tabId)
        if (!filePath) return
        const res = await store.snapshot({
          filePath,
          tabId: ctx.tabId,
          kind: ctx.kind,
          summary: ctx.task.slice(0, 120),
        })
        if (res.ok && res.checkpoint) {
          broadcast({ kind: 'snapshot', checkpointId: res.checkpoint.id, tabId: ctx.tabId })
          return { checkpointId: res.checkpoint.id }
        }
      } catch {
        // Snapshot safety net must never break AI delegation flow.
      }
      return
    },

    async onAfterRun(ctx) {
      if (!ctx.checkpointId) return
      try {
        const res = await store.finalize(ctx.checkpointId, { summary: ctx.summary })
        if (res.ok && res.checkpoint) {
          broadcast({ kind: 'finalized', checkpointId: res.checkpoint.id, tabId: ctx.tabId })
        }
      } catch {
        // Finalization errors leave the pre-edit snapshot intact for manual recovery.
      }
    },
  }
}

export function installAiCheckpoints(deps: {
  readonly storeDir: string
  readonly isTrustedSender: (sender: WebContents) => boolean
  readonly resolveTabFilePath: (tabId: string) => Promise<string | undefined> | string | undefined
  readonly broadcastTargets: () => readonly WebContents[]
}): DocumentAgentCheckpointHooks {
  const store = createAiCheckpointStore({ storeDir: deps.storeDir })
  const broadcast = (channel: string, event: AiCheckpointChangeEvent): void => {
    for (const wc of deps.broadcastTargets()) {
      if (!wc.isDestroyed()) wc.send(channel, event)
    }
  }
  registerAiCheckpointIpc({ store, isTrustedSender: deps.isTrustedSender, broadcast })
  return createDocumentAgentCheckpointHooks(store, deps.resolveTabFilePath, (event) =>
    broadcast(AI_CHECKPOINT_CHANNELS.changed, event),
  )
}

/**
 * Register IPC handlers for listing, snapshotting, diffing, rolling back,
 * deleting, and cancelling AI checkpoints. Re-registration is idempotent.
 */
export function registerAiCheckpointIpc(deps: RegisterAiCheckpointIpcDeps): void {
  const activeOps = new Map<string, AbortController>()

  const normalizeOpKey = (raw: unknown): string | null => {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!trimmed) return null
    return trimmed.length <= 80
      ? trimmed
      : `sha256:${createHash('sha256').update(trimmed).digest('hex')}`
  }

  const trackOp = (opId: unknown): { key: string; controller: AbortController } => {
    const key =
      normalizeOpKey(opId) ?? `op-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const prev = activeOps.get(key)
    if (prev) prev.abort(new Error('Superseded by newer request'))
    const controller = new AbortController()
    activeOps.set(key, controller)
    return { key, controller }
  }

  const registerHandle = (
    channel: string,
    handler: (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): void => {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, handler)
  }

  registerHandle(AI_CHECKPOINT_CHANNELS.list, (event, rawFilter: unknown) => {
    if (!deps.isTrustedSender(event.sender)) {
      throw new Error('ai-checkpoint:list is not callable from this sender')
    }
    const obj = asPlainObject(rawFilter)
    const filter = obj
      ? {
          ...(typeof obj.tabId === 'string' ? { tabId: obj.tabId } : {}),
          ...(typeof obj.filePath === 'string' ? { filePath: obj.filePath } : {}),
        }
      : undefined
    return deps.store.list(filter)
  })

  registerHandle(AI_CHECKPOINT_CHANNELS.snapshot, async (event, rawReq: unknown) => {
    if (!deps.isTrustedSender(event.sender)) {
      throw new Error('ai-checkpoint:snapshot is not callable from this sender')
    }
    const obj = asPlainObject(rawReq)
    if (!obj || typeof obj.filePath !== 'string') {
      return { ok: false, reason: 'invalid_path', error: 'Invalid snapshot request' }
    }
    const req: AiCheckpointSnapshotRequest = {
      filePath: obj.filePath,
      ...(typeof obj.tabId === 'string' ? { tabId: obj.tabId } : {}),
      ...(typeof obj.kind === 'string' ? { kind: obj.kind } : {}),
      ...(typeof obj.turnId === 'string' ? { turnId: obj.turnId } : {}),
      ...(typeof obj.summary === 'string' ? { summary: obj.summary } : {}),
      ...(typeof obj.deduplicate === 'boolean' ? { deduplicate: obj.deduplicate } : {}),
    }
    const { key, controller } = trackOp(obj.opId)
    try {
      const res = await deps.store.snapshot({ ...req, signal: controller.signal })
      if (res.ok && res.checkpoint) {
        deps.broadcast(AI_CHECKPOINT_CHANNELS.changed, {
          kind: 'snapshot',
          checkpointId: res.checkpoint.id,
          ...(res.checkpoint.tabId ? { tabId: res.checkpoint.tabId } : {}),
        })
      }
      return res
    } finally {
      if (activeOps.get(key) === controller) activeOps.delete(key)
    }
  })

  registerHandle(AI_CHECKPOINT_CHANNELS.diff, async (event, checkpointId: unknown, rawOpts: unknown) => {
    if (!deps.isTrustedSender(event.sender)) {
      throw new Error('ai-checkpoint:diff is not callable from this sender')
    }
    if (!isValidCheckpointId(checkpointId)) {
      return { ok: false, checkpointId: '', filePath: '', unifiedText: '', hunks: [], stats: { bytesBefore: 0, bytesAfter: 0, bytesDelta: 0, linesAdded: 0, linesRemoved: 0, linesChanged: 0, sectionsChanged: 0, isBinary: false, truncated: false }, externalChangeDetected: false, source: 'before_only', reason: 'invalid_id', error: 'Invalid checkpoint ID' }
    }
    const obj = asPlainObject(rawOpts)
    const { key, controller } = trackOp(obj?.opId)
    try {
      return await deps.store.diff(checkpointId, {
        ...(typeof obj?.contextLines === 'number' ? { contextLines: obj.contextLines } : {}),
        ...(typeof obj?.maxLines === 'number' ? { maxLines: obj.maxLines } : {}),
        signal: controller.signal,
      })
    } finally {
      if (activeOps.get(key) === controller) activeOps.delete(key)
    }
  })

  registerHandle(AI_CHECKPOINT_CHANNELS.rollback, async (event, rawReq: unknown) => {
    if (!deps.isTrustedSender(event.sender)) {
      throw new Error('ai-checkpoint:rollback is not callable from this sender')
    }
    const obj = asPlainObject(rawReq)
    if (!obj || !isValidCheckpointId(obj.checkpointId)) {
      return { ok: false, reason: 'invalid_id', error: 'Invalid rollback request' }
    }
    const req: AiCheckpointRollbackRequest = {
      checkpointId: obj.checkpointId,
      ...(obj.createSafetyBackup === true ? { createSafetyBackup: true } : {}),
      ...(obj.force === true ? { force: true } : {}),
    }
    const { key, controller } = trackOp(obj.opId)
    try {
      const res = await deps.store.rollback({ ...req, signal: controller.signal })
      if (res.ok && res.checkpoint) {
        deps.broadcast(AI_CHECKPOINT_CHANNELS.changed, {
          kind: 'rollback',
          checkpointId: res.checkpoint.id,
          ...(res.checkpoint.tabId ? { tabId: res.checkpoint.tabId } : {}),
        })
      }
      return res
    } finally {
      if (activeOps.get(key) === controller) activeOps.delete(key)
    }
  })

  registerHandle(AI_CHECKPOINT_CHANNELS.remove, async (event, checkpointId: unknown) => {
    if (!deps.isTrustedSender(event.sender)) {
      throw new Error('ai-checkpoint:remove is not callable from this sender')
    }
    const res = await deps.store.remove(typeof checkpointId === 'string' ? checkpointId : '')
    if (res.ok && isValidCheckpointId(checkpointId)) {
      deps.broadcast(AI_CHECKPOINT_CHANNELS.changed, { kind: 'removed', checkpointId })
    }
    return res
  })

  registerHandle(AI_CHECKPOINT_CHANNELS.cancel, (event, opId: unknown) => {
    if (!deps.isTrustedSender(event.sender)) return false
    if (typeof opId === 'string' && opId.trim()) {
      const key = normalizeOpKey(opId)
      if (!key) return false
      const ctrl = activeOps.get(key)
      if (!ctrl) return false
      ctrl.abort(new Error('Cancelled by user'))
      activeOps.delete(key)
      return true
    }
    let cancelled = false
    for (const [key, ctrl] of [...activeOps]) {
      ctrl.abort(new Error('Cancelled by user'))
      activeOps.delete(key)
      cancelled = true
    }
    return cancelled
  })
}
