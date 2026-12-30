/**
 * Keys that move between the shell's tabs and close one, per platform.
 *
 * - macOS: Cmd+Shift+] / Cmd+Shift+[ for the next / previous tab.
 *   Ctrl+Tab stays with documents (table tab character).
 * - Windows and Linux: Ctrl+Tab / Ctrl+Shift+Tab to switch tabs, and Ctrl+F4
 *   to close the focused tab or detached editor window.
 */

export type TabKeyAction = 'next' | 'previous' | 'close'

/** Subset of Electron's `Input` the decision reads. */
export interface TabKeyInput {
  readonly type: string
  readonly key: string
  readonly code: string
  readonly control: boolean
  readonly meta: boolean
  readonly shift: boolean
  readonly alt: boolean
}

export function tabKeyAction(input: TabKeyInput, isMac: boolean): TabKeyAction | null {
  if (input.type !== 'keyDown' || input.alt) return null
  if (isMac) {
    if (!input.meta || !input.shift || input.control) return null
    if (input.code === 'BracketRight') return 'next'
    if (input.code === 'BracketLeft') return 'previous'
    return null
  }
  if (!input.control || input.meta) return null
  if (input.code === 'Tab') return input.shift ? 'previous' : 'next'
  if (input.code === 'F4' && !input.shift) return 'close'
  return null
}
