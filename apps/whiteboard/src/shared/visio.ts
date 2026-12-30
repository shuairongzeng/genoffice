export const VISIO_EXTENSIONS = ['vsdx', 'vsdm'] as const
export const VISIO_RE = /\.(vsdx|vsdm)$/i
export const DRAWIO_EXTENSIONS = ['drawio', 'dio'] as const
export const DRAWIO_RE = /\.(drawio|dio)$/i
export const LEGACY_VISIO_RE = /\.vsd$/i
export const MAX_VISIO_BYTES = 512 * 1024 * 1024

export const isImportedDiagramPath = (path: string): boolean =>
  VISIO_RE.test(path) || DRAWIO_RE.test(path)

export type VisioNoteKind = 'rotated' | 'pictures' | 'boxes' | 'truncated' | 'pages'

/** Something an import left out or drew differently, and how many times. */
export interface VisioNote {
  kind: VisioNoteKind
  count: number
}
