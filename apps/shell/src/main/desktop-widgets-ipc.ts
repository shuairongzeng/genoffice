/**
 * Main-process IPC handlers for Desktop Widgets 2.0:
 * - Drop Shelf staging CRUD + safe external/document open
 * - Quick Workflow Tiles listing, single-flight execution, and AbortSignal cancel
 */

import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { app, ipcMain, shell } from 'electron'
import {
  sanitizeDropUrl,
  type DropShelfActionResult,
  type DropShelfAddResult,
  type DropShelfClearOptions,
  type DropShelfItem,
  type DropShelfOpenResult,
  type QuickWorkflowCancelResult,
  type QuickWorkflowRunResult,
  type QuickWorkflowSummary,
} from '../shared/desktop-widgets-api'
import { HOME_CHANNELS } from '../shared/home-api'
import { isProgramLaunchPath } from './desktop-ipc'
import { createDropShelfStore, type DropShelfStore } from './drop-shelf-store'
import { isSafeRevealPath } from './reveal-path-guard'
import {
  listBuiltinRecipes,
  runWorkflow,
  type OpenDocSummaryInput,
} from './workflow-engine'

export interface DesktopWidgetsIpcDeps {
  readonly userDataDir?: () => string
  readonly openDocumentPath?: (filePath: string) => boolean
  readonly listOpenDocuments?: () => Promise<readonly OpenDocSummaryInput[]> | readonly OpenDocSummaryInput[]
}

/** Register Drop Shelf and Quick Workflow IPC handlers with strict validation and single-flight locks. */
export function registerDesktopWidgetsIpc(deps: DesktopWidgetsIpcDeps = {}): void {
  const userDataDir = deps.userDataDir ?? (() => app.getPath('userData'))
  let cachedDir = ''
  let cachedStore: DropShelfStore | null = null
  const getStore = (): DropShelfStore => {
    const dir = userDataDir()
    if (!cachedStore || cachedDir !== dir) {
      cachedDir = dir
      cachedStore = createDropShelfStore(dir)
    }
    return cachedStore
  }

  const activeWorkflowRuns = new Map<string, AbortController>()

  ipcMain.handle(HOME_CHANNELS.dropShelfList, (): DropShelfItem[] => getStore().list())

  ipcMain.handle(
    HOME_CHANNELS.dropShelfAdd,
    (_event, rawInput: unknown): Promise<DropShelfAddResult> => getStore().add(rawInput),
  )

  ipcMain.handle(
    HOME_CHANNELS.dropShelfRemove,
    (_event, rawId: unknown): Promise<DropShelfActionResult> => getStore().remove(rawId),
  )

  ipcMain.handle(
    HOME_CHANNELS.dropShelfClear,
    (_event, rawOpts: unknown): Promise<DropShelfActionResult> => {
      const opts: DropShelfClearOptions =
        rawOpts && typeof rawOpts === 'object' && (rawOpts as { expiredOnly?: unknown }).expiredOnly === true
          ? { expiredOnly: true }
          : {}
      return getStore().clear(opts)
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.dropShelfOpen,
    async (_event, rawId: unknown): Promise<DropShelfOpenResult> => {
      if (typeof rawId !== 'string' || !rawId.trim()) {
        return { ok: false, error: 'Invalid Drop Shelf item id.' }
      }
      const item = getStore().get(rawId)
      if (!item) {
        return { ok: false, error: 'Drop Shelf item not found or expired.' }
      }
      if (item.kind === 'url') {
        const safeUrl = sanitizeDropUrl(item.content)
        if (!safeUrl) {
          return { ok: false, error: 'Refused to open unsafe URL.' }
        }
        await shell.openExternal(safeUrl)
        return { ok: true }
      }
      if (item.kind === 'file') {
        if (!isSafeRevealPath(item.content) || !existsSync(item.content)) {
          return { ok: false, error: 'File path is missing or inaccessible.' }
        }
        let realPath: string
        try {
          realPath = realpathSync(item.content)
        } catch {
          return { ok: false, error: 'File path is missing or inaccessible.' }
        }
        if (!isSafeRevealPath(realPath)) {
          return { ok: false, error: 'Refused to open unsafe or network file target.' }
        }
        if (isProgramLaunchPath(item.content) || isProgramLaunchPath(realPath)) {
          return { ok: false, error: 'Refused to launch executable or program bundle.' }
        }
        if (deps.openDocumentPath?.(realPath)) {
          return { ok: true }
        }
        const errText = await shell.openPath(realPath)
        return errText ? { ok: false, error: errText } : { ok: true }
      }
      return { ok: false, error: 'Text snippets cannot be opened directly.' }
    },
  )

  ipcMain.handle(HOME_CHANNELS.workflowsList, (): QuickWorkflowSummary[] =>
    listBuiltinRecipes().map((recipe) => ({
      id: recipe.id,
      name: recipe.name,
      ...(recipe.description ? { description: recipe.description } : {}),
      stepCount: recipe.steps.length,
    })),
  )

  ipcMain.handle(
    HOME_CHANNELS.workflowsRun,
    async (_event, rawRecipeId: unknown): Promise<QuickWorkflowRunResult> => {
      const recipeId = typeof rawRecipeId === 'string' ? rawRecipeId.trim() : ''
      const builtin = listBuiltinRecipes().find((r) => r.id === recipeId)
      if (!builtin) {
        return {
          ok: false,
          recipeId,
          status: 'error',
          durationMs: 0,
          outputCount: 0,
          error: `Unknown built-in workflow: ${recipeId}`,
        }
      }
      if (activeWorkflowRuns.has(recipeId)) {
        return {
          ok: true,
          recipeId,
          status: 'running',
          deduped: true,
          durationMs: 0,
          outputCount: 0,
        }
      }
      const controller = new AbortController()
      activeWorkflowRuns.set(recipeId, controller)
      try {
        const result = await runWorkflow(
          {
            rootDir: join(userDataDir(), 'workflow-runs', recipeId),
            listOpenDocuments: deps.listOpenDocuments,
          },
          {
            recipe: recipeId,
            signal: controller.signal,
          },
        )
        return {
          ok: result.status === 'ok',
          recipeId,
          status:
            result.status === 'ok'
              ? 'ok'
              : result.status === 'cancelled'
                ? 'cancelled'
                : 'error',
          durationMs: result.durationMs,
          outputCount: result.outputs.length,
          ...(result.error ? { error: result.error } : {}),
        }
      } finally {
        if (activeWorkflowRuns.get(recipeId) === controller) {
          activeWorkflowRuns.delete(recipeId)
        }
      }
    },
  )

  ipcMain.handle(
    HOME_CHANNELS.workflowsCancel,
    (_event, rawRecipeId: unknown): QuickWorkflowCancelResult => {
      const recipeId = typeof rawRecipeId === 'string' ? rawRecipeId.trim() : ''
      if (!recipeId) {
        let cancelled = false
        for (const [id, controller] of activeWorkflowRuns.entries()) {
          controller.abort(new Error('Workflow cancelled by user.'))
          activeWorkflowRuns.delete(id)
          cancelled = true
        }
        return { ok: true, recipeId: '*', cancelled }
      }
      const controller = activeWorkflowRuns.get(recipeId)
      if (!controller) {
        return { ok: true, recipeId, cancelled: false }
      }
      controller.abort(new Error('Workflow cancelled by user.'))
      return { ok: true, recipeId, cancelled: true }
    },
  )
}
