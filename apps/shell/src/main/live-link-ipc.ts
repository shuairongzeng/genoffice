/**
 * Idempotent Electron IPC bindings for `LiveLinkService`.
 * Follows the same `removeHandler` + `handle` pattern as `compare-ipc.ts`.
 */
import { realpathSync } from 'node:fs'
import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  isLiveLinkHostKind,
  isLiveLinkTargetType,
  sharedPathGrants,
  type LiveLinkHostKind,
  type LiveLinkManifest,
} from '@genoffice/electron-utils'
import {
  LIVE_LINK_CHANNELS,
  type LiveLinkChangedEvent,
  type LiveLinkRegisterRequest,
} from '../shared/live-link-api'
import { summarizeLiveLinkStates } from '@genoffice/electron-utils/live-link-manifest'
import type { LiveLinkService } from './live-link-service'

export interface LiveLinkIpcDeps {
  readonly service: LiveLinkService
  readonly resolveDocumentPath?: (documentKey: string) => string | undefined
}

function registerIdempotentHandler(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
): void {
  ipcMain.removeHandler(channel)
  ipcMain.handle(channel, handler)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asDocKey(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new Error('Invalid documentKey')
  }
  return raw.trim()
}

function asHostKind(raw: unknown): LiveLinkHostKind {
  return isLiveLinkHostKind(raw) ? raw : 'docs'
}

export function toLiveLinkChangedEvent(manifest: LiveLinkManifest): LiveLinkChangedEvent {
  return {
    documentKey: manifest.documentKey,
    hostKind: manifest.hostKind,
    links: manifest.links,
    summary: summarizeLiveLinkStates(manifest.links),
    updatedAt: manifest.updatedAt,
  }
}

export function registerLiveLinkIpc(deps: LiveLinkIpcDeps): void {
  registerIdempotentHandler(LIVE_LINK_CHANNELS.list, (_event, rawDocKey, rawHostKind) => {
    const documentKey = asDocKey(rawDocKey)
    return deps.service.list(documentKey, asHostKind(rawHostKind))
  })

  registerIdempotentHandler(LIVE_LINK_CHANNELS.register, async (event, rawPayload) => {
    if (!isPlainRecord(rawPayload)) {
      throw new Error('Invalid live-link register payload')
    }
    const documentKey = asDocKey(rawPayload.documentKey)
    const hostKind = asHostKind(rawPayload.hostKind)
    const targetType = isLiveLinkTargetType(rawPayload.targetType) ? rawPayload.targetType : 'range'
    const req: LiveLinkRegisterRequest = {
      documentKey,
      hostKind,
      // Always derive documentPath from trusted main-process tab state, never from renderer input.
      documentPath: deps.resolveDocumentPath?.(documentKey),
      label: typeof rawPayload.label === 'string' ? rawPayload.label : undefined,
      sourcePath: typeof rawPayload.sourcePath === 'string' ? rawPayload.sourcePath : '',
      sheetName: typeof rawPayload.sheetName === 'string' ? rawPayload.sheetName : '',
      targetType,
      range: typeof rawPayload.range === 'string' ? rawPayload.range : undefined,
      chartId: typeof rawPayload.chartId === 'string' ? rawPayload.chartId : undefined,
    }
    return deps.service.register(req, { wcId: event.sender.id })
  })

  registerIdempotentHandler(LIVE_LINK_CHANNELS.remove, (_event, rawDocKey, rawLinkId) => {
    const documentKey = asDocKey(rawDocKey)
    if (typeof rawLinkId !== 'string' || rawLinkId.trim().length === 0) {
      throw new Error('Invalid linkId')
    }
    return deps.service.remove(documentKey, rawLinkId.trim())
  })

  registerIdempotentHandler(LIVE_LINK_CHANNELS.pickSource, async (event) => {
    const picked = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Excel Workbooks', extensions: ['xlsx', 'xlsm'] }],
    })
    if (picked.canceled || picked.filePaths.length === 0) return null
    const filePath = picked.filePaths[0]!
    const grants = [filePath]
    try {
      const canonical = realpathSync.native(filePath)
      if (canonical !== filePath) grants.push(canonical)
    } catch {
      // ignore if path disappears between dialog return and realpath
    }
    sharedPathGrants().grant(event.sender.id, grants)
    return filePath
  })

  registerIdempotentHandler(LIVE_LINK_CHANNELS.checkAll, async (event, rawDocKey) => {
    const documentKey = asDocKey(rawDocKey)
    return deps.service.checkAll(documentKey, {
      wcId: event.sender.id,
      documentPath: deps.resolveDocumentPath?.(documentKey),
    })
  })

  registerIdempotentHandler(LIVE_LINK_CHANNELS.refreshOne, async (event, rawDocKey, rawLinkId) => {
    const documentKey = asDocKey(rawDocKey)
    if (typeof rawLinkId !== 'string' || rawLinkId.trim().length === 0) {
      throw new Error('Invalid linkId')
    }
    return deps.service.refreshOne(documentKey, rawLinkId.trim(), {
      wcId: event.sender.id,
      documentPath: deps.resolveDocumentPath?.(documentKey),
    })
  })

  registerIdempotentHandler(LIVE_LINK_CHANNELS.refreshAll, async (event, rawDocKey) => {
    const documentKey = asDocKey(rawDocKey)
    return deps.service.refreshAll(documentKey, {
      wcId: event.sender.id,
      documentPath: deps.resolveDocumentPath?.(documentKey),
    })
  })

  registerIdempotentHandler(LIVE_LINK_CHANNELS.cancel, (_event, rawDocKey) => {
    const documentKey = asDocKey(rawDocKey)
    return { cancelled: deps.service.cancel(documentKey) }
  })
}
