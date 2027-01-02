/**
 * Standalone IPC registration for Custom Sub-Agent Playbooks so `butler-ipc.ts`
 * only requires a minimal delegation hook.
 */

import { ipcMain } from 'electron'
import type { WebContents } from 'electron'

import {
  isButlerPlaybookImportRequest,
  isPlainObject,
  type ButlerPlaybookExportResult,
  type ButlerPlaybookImportResult,
  type ButlerPlaybookListResult,
  type ButlerPlaybookMatchQuery,
  type ButlerPlaybookMatchResult,
  type ButlerPlaybookMutationResult,
} from '../../shared/butler-playbook-api'
import type { ButlerWorkerRole } from '../../shared/butler-orchestrator-api'
import { HOME_CHANNELS } from '../../shared/home-api'
import {
  deleteButlerPlaybook,
  exportButlerPlaybooksJson,
  importButlerPlaybooksJson,
  matchButlerPlaybooks,
  readButlerPlaybooks,
  saveButlerPlaybook,
} from './butler-playbook-store'

export interface ButlerPlaybookIpcDeps {
  readonly playbookPath?: () => string
  readonly isAuthorizedSender: (wc: WebContents) => boolean
  readonly onChanged?: () => void
}

/** Register playbook roster CRUD, import/export, and test-match IPC handlers. */
export function registerButlerPlaybookIpc(deps: ButlerPlaybookIpcDeps): void {
  const resolvePath = (): string | null => (deps.playbookPath ? deps.playbookPath() : null)

  ipcMain.handle(
    HOME_CHANNELS.butlerPlaybookList,
    async (event): Promise<ButlerPlaybookListResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler playbook list request')
      }
      const filePath = resolvePath()
      if (!filePath) {
        return { ok: false, playbooks: [], error: 'Butler playbook store is unavailable' }
      }
      const playbooks = await readButlerPlaybooks(filePath)
      return { ok: true, playbooks }
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.butlerPlaybookSave,
    async (event, rawInput: unknown): Promise<ButlerPlaybookMutationResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler playbook save request')
      }
      const filePath = resolvePath()
      if (!filePath) {
        return { ok: false, playbooks: [], error: 'Butler playbook store is unavailable' }
      }
      const result = await saveButlerPlaybook(filePath, rawInput)
      if (result.ok) deps.onChanged?.()
      return result
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.butlerPlaybookDelete,
    async (event, rawId: unknown): Promise<ButlerPlaybookMutationResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler playbook delete request')
      }
      const filePath = resolvePath()
      if (!filePath) {
        return { ok: false, playbooks: [], error: 'Butler playbook store is unavailable' }
      }
      if (typeof rawId !== 'string' || !rawId.trim()) {
        const playbooks = await readButlerPlaybooks(filePath)
        return { ok: false, playbooks, error: 'Playbook id is required' }
      }
      const result = await deleteButlerPlaybook(filePath, rawId.trim())
      if (result.ok) deps.onChanged?.()
      return result
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.butlerPlaybookExport,
    async (event): Promise<ButlerPlaybookExportResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler playbook export request')
      }
      const filePath = resolvePath()
      if (!filePath) {
        return { ok: false, count: 0, byteLength: 0, error: 'Butler playbook store is unavailable' }
      }
      const playbooks = await readButlerPlaybooks(filePath)
      return exportButlerPlaybooksJson(playbooks)
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.butlerPlaybookImport,
    async (event, rawReq: unknown): Promise<ButlerPlaybookImportResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler playbook import request')
      }
      const filePath = resolvePath()
      if (!filePath) {
        return {
          ok: false,
          imported: 0,
          updated: 0,
          skipped: 0,
          rejected: 0,
          total: 0,
          playbooks: [],
          error: 'Butler playbook store is unavailable',
        }
      }
      if (!isButlerPlaybookImportRequest(rawReq)) {
        const playbooks = await readButlerPlaybooks(filePath)
        return {
          ok: false,
          imported: 0,
          updated: 0,
          skipped: 0,
          rejected: 1,
          total: playbooks.length,
          playbooks,
          error: 'Invalid playbook import request',
        }
      }
      const result = await importButlerPlaybooksJson(filePath, rawReq.json, {
        overwrite: rawReq.overwrite,
      })
      if (result.ok && (result.imported > 0 || result.updated > 0)) deps.onChanged?.()
      return result
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.butlerPlaybookMatch,
    async (event, rawQuery: unknown): Promise<ButlerPlaybookMatchResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler playbook match request')
      }
      const filePath = resolvePath()
      if (!filePath) {
        return { ok: false, best: null, candidates: [], error: 'Butler playbook store is unavailable' }
      }
      if (!isPlainObject(rawQuery) || typeof rawQuery.brief !== 'string') {
        return { ok: false, best: null, candidates: [], error: 'Invalid playbook match query' }
      }
      const query: ButlerPlaybookMatchQuery = {
        brief: rawQuery.brief,
        ...(typeof rawQuery.title === 'string' ? { title: rawQuery.title } : {}),
        ...(typeof rawQuery.role === 'string' ? { role: rawQuery.role as ButlerWorkerRole } : {}),
        ...(typeof rawQuery.limit === 'number' && Number.isFinite(rawQuery.limit)
          ? { limit: rawQuery.limit }
          : {}),
      }
      return matchButlerPlaybooks(filePath, query)
    },
  )
}
