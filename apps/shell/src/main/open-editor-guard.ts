import { realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * The open-document guard every agent write shares (edit_file, delete_file,
 * write_text_file, move_file, rename_file): a file an app has open is the
 * person's live document — rewriting, moving or renaming the disk copy under
 * the app forks it from what the person is looking at, so the operation is
 * refused and steered to the app's own agent instead.
 *
 * Both sides are canonicalized before the compare (the tab-manager's
 * canonicalPath precedent): `realpathSync.native` resolves symlinks and the
 * on-disk letter case, NFC normalization folds the decomposition macOS hands
 * back — so a path the model spells differently from the tab's own record
 * (/var vs /private/var, a case variant, a composed vs decomposed name)
 * still matches the open document it is, and the guard cannot be sidestepped
 * by a spelling change. An unresolvable path (the file is gone) folds to its
 * normalized raw form — nothing open matches it anyway.
 */

/** one open document as the guard's caller reports it (strip tabs + detached windows) */
export interface OpenDocumentEntry {
  path: string
  kind: string
}

/**
 * Canonicalize one path for identity comparisons: resolves symlinks and Windows
 * 8.3 short names via `realpathSync.native`, unifies separators to `/`, and
 * folds Unicode composition to NFC. When the leaf does not exist (for example,
 * an NFC request against an NFD file on NTFS), walks up to the deepest existing
 * ancestor so parent symlinks and 8.3 aliases still canonicalize consistently.
 */
export function canonicalAgentPath(path: string): string {
  try {
    return realpathSync.native(path).replaceAll('\\', '/').normalize('NFC')
  } catch {
    const tail: string[] = []
    let cursor = path
    while (true) {
      const parent = dirname(cursor)
      if (parent === cursor) {
        return path.replaceAll('\\', '/').normalize('NFC')
      }
      tail.unshift(basename(cursor))
      cursor = parent
      try {
        const base = realpathSync.native(cursor)
        return join(base, ...tail).replaceAll('\\', '/').normalize('NFC')
      } catch {
        // Keep walking up until an existing ancestor is found.
      }
    }
  }
}

/**
 * The app kind that has this path open right now, or null — the canonicalized
 * verdict edit_file and delete_file have always carried, shared with
 * write_text_file, move_file and rename_file since the capability-completion
 * wave.
 */
export function openEditorOf(
  path: string,
  openDocuments: readonly OpenDocumentEntry[],
): string | null {
  const canonical = (p: string): string => canonicalAgentPath(p)
  const wanted = canonical(path)
  for (const entry of openDocuments) {
    if (canonical(entry.path) === wanted) return entry.kind
  }
  return null
}

/** the refusal the guard's answer turns into, steering to the owning app */
export function openDocumentRefusal(path: string, kind: string, verb: string): Error {
  return new Error(
    `"${path.slice(0, 120)}" is open in the ${kind} app right now — ${verb} the file behind ` +
      'the app would fork it from what the person is looking at. Use `document_agent` instead ' +
      '(switch to that tab first with `shell:switch_tab` if it is not active).',
  )
}
