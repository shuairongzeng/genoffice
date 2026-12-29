/**
 * Per-view path grant ledger for renderer-facing file read and open channels.
 *
 * Handlers that read an attachment path or open a path named by the renderer
 * verify that the main process actually saw the user hand that path over
 * (dialog pick, OS file drop, or clipboard file paste), or that it sits beside
 * the view's own open document.
 */
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** Maximum granted paths retained per WebContents (FIFO eviction). */
const MAX_GRANTS_PER_VIEW = 200

export interface PathGrants {
  grant(wcId: number, paths: readonly string[]): void
  has(wcId: number, path: string): boolean
  release(wcId: number): void
}

/** Shared across bundled copies of electron-utils in the same main process. */
const SHARED = Symbol.for('genoffice.shared-path-grants')

/** Process-wide grant ledger shared by drop bridge, dialogs, and read handlers. */
export function sharedPathGrants(): PathGrants {
  const holder = globalThis as Record<symbol, PathGrants | undefined>
  holder[SHARED] ??= createPathGrants()
  return holder[SHARED]!
}

export function createPathGrants(): PathGrants {
  const byView = new Map<number, Set<string>>()
  return {
    grant(wcId, paths) {
      if (!Number.isInteger(wcId) || wcId < 0) return
      let set = byView.get(wcId)
      if (!set) {
        set = new Set()
        byView.set(wcId, set)
      }
      for (const raw of paths) {
        if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) continue
        if (raw.includes('\0')) continue
        const resolved = resolve(raw)
        if (set.has(resolved)) continue
        if (set.size >= MAX_GRANTS_PER_VIEW) set.delete(set.values().next().value!)
        set.add(resolved)
      }
    },
    has(wcId, path) {
      if (typeof path !== 'string' || path.length === 0 || path.length > 4096) return false
      if (path.includes('\0')) return false
      const set = byView.get(wcId)
      return set !== undefined && set.has(resolve(path))
    },
    release(wcId) {
      byView.delete(wcId)
    },
  }
}

/**
 * Returns true when `filePath` sits inside the directory tree of `docPath`.
 * Rejects the directory itself and anything escaping via `..` or absolute paths.
 */
export function isBesideDocument(docPath: string | undefined, filePath: string): boolean {
  if (!docPath || !filePath || docPath.includes('\0') || filePath.includes('\0')) return false
  const rel = relative(dirname(resolve(docPath)), resolve(filePath))
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
