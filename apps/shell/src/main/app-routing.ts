import { basename, extname } from 'node:path'
import { isImportedDiagramPath } from '../../../whiteboard/src/shared/visio'
import { appForPath, documentApps } from './app-registry'
import type { DocumentTabKind } from '../shared/tabs-api'

/** the routing pattern for one app's extensions, built from the registry's
 *  extension list so the regexes and the table cannot drift */
const extensionRe = (id: DocumentTabKind): RegExp => {
  const extensions = documentApps.find((app) => app.id === id)?.extensions ?? []
  return extensions.length > 0 ? new RegExp(`\\.(${extensions.join('|')})$`, 'i') : /(?!)/
}

// shared by the open route, the open-dialog filter and the rename gate so they cannot drift
// .odt/.odp (and the .ott/.ots/.otp templates) open through the docs/slides/sheets
// import filters (converted copies)
const DOCX_RE = extensionRe('docs')
const XLSX_RE = extensionRe('sheets')
const PPTX_RE = extensionRe('slides')
const PDF_RE = extensionRe('pdf')
const TEXT_RE = extensionRe('markdown')
const HTML_RE = extensionRe('html')
const WHITEBOARD_RE = extensionRe('whiteboard')
const MEDIA_RE = extensionRe('media')

export { DOCX_RE, XLSX_RE, PPTX_RE, PDF_RE, HTML_RE, WHITEBOARD_RE, MEDIA_RE, TEXT_RE }

/** the app that owns files with this path's extension; the registry is the source of truth */
export { appForPath }

// an imported Visio or draw.io drawing is not the tab's own file, so its extension stays out of the title
export function fileTitle(path: string): string {
  return isImportedDiagramPath(path) ? basename(path, extname(path)) : basename(path)
}

/** A legal name in an extension no app routes to would turn an openable file into an unopenable one. */
export function renameStaysInApp(from: string, newName: string): boolean {
  const current = appForPath(from)
  if (!current) return true
  // an imported drawing under a board's name (or the reverse) is routed but cannot be read
  return (
    appForPath(newName) === current && isImportedDiagramPath(from) === isImportedDiagramPath(newName)
  )
}
