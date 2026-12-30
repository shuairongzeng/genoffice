import type { WebContents } from 'electron'
import type { TabSummary } from '../shared/tabs-api'

export type TabDocumentAction = 'save' | 'saveAs' | 'print'
export type TabDocumentTarget = { id: string; webContents: WebContents; filePath?: string }

export interface TabDocumentActionDeps {
  tabs: {
    list(): TabSummary[]
    activateTab(id: string): void
    canDetachTab(id: string): boolean
    webContentsForTab(id: string): WebContents | undefined
  }
  savePdf(contents: WebContents): void
  savePdfAs(target: TabDocumentTarget): void
  printPdf(contents: WebContents): void
  saveMarkdown(contents: WebContents, mode: 'save' | 'saveAs'): void
  printMarkdown(contents: WebContents): void
  saveHtml(contents: WebContents, mode: 'save' | 'saveAs'): void
  printHtml(contents: WebContents): void
  saveWhiteboard(contents: WebContents, mode: 'save' | 'saveAs'): void
}

/** Resolve the clicked tab, then use its editor's existing save and print
 *  workflows. Returns whether a workflow ran: a tab mid-close or a dead
 *  renderer answers "not run" so callers (the palette's dispatch) can report
 *  it instead of implying success. */
export function runTabDocumentAction(
  deps: TabDocumentActionDeps,
  id: string,
  action: TabDocumentAction,
): boolean {
  const tab = deps.tabs.list().find((item) => item.id === id)
  const contents = deps.tabs.webContentsForTab(id)
  if (
    !tab ||
    tab.kind === 'home' ||
    tab.kind === 'help' ||
    tab.kind === 'compare' ||
    tab.kind === 'terminal' ||
    // a browser tab hosts no document to save or print
    tab.kind === 'browser' ||
    !deps.tabs.canDetachTab(id) ||
    !contents ||
    contents.isDestroyed()
  )
    return false
  deps.tabs.activateTab(id)
  const command = action === 'saveAs' ? 'save-as' : action
  switch (tab.kind) {
    case 'docs':
      contents.send('menu:command', command)
      break
    case 'sheets':
      contents.send('menu:action', command)
      break
    case 'slides':
      contents.send('slides:menu', command)
      break
    case 'pdf':
      if (action === 'print') deps.printPdf(contents)
      else if (action === 'saveAs')
        deps.savePdfAs({ id, webContents: contents, filePath: tab.filePath })
      else deps.savePdf(contents)
      break
    case 'markdown':
      if (action === 'print') deps.printMarkdown(contents)
      else deps.saveMarkdown(contents, action)
      break
    case 'html':
      if (action === 'print') deps.printHtml(contents)
      else deps.saveHtml(contents, action)
      break
    case 'whiteboard':
      if (action !== 'print') deps.saveWhiteboard(contents, action)
      break
  }
  return true
}
