import { describe, expect, it, vi } from 'vitest'

// app-routing routes through the app registry, which statically imports the
// six app main modules; the fakes below satisfy that import graph (nothing is
// called — routing reads the descriptor table only) and keep this suite node-only.
vi.mock('../../docs/src/main/docs-main', () => ({
  buildDocsMenu: () => {},
  createDocsView: () => ({}),
  docsQueryDirty: () => Promise.resolve(false),
  markDocsNewBlank: () => {},
  queueDocsAiContent: () => {},
  requestDocsClose: () => Promise.resolve(true),
  setActiveDocsResolver: () => {},
  teardownDocsRenderer: () => {},
}))
vi.mock('../../sheets/src/main/sheets-main', () => ({
  createSheetsView: () => ({}),
  installSheetsMenu: () => {},
  nudgeQueuedWorkbook: () => {},
  queueWorkbookForView: () => {},
  requestSheetsClose: () => Promise.resolve(true),
  setActiveSheetsWebContents: () => {},
  setSheetsNewBlank: () => {},
  sheetsPendingEditCount: () => 0,
}))
vi.mock('../../slides/src/main/slides-main', () => ({
  createSlidesView: () => ({}),
  discardSlidesRecovery: () => {},
  installSlidesMenu: () => {},
  requestSlidesClose: () => Promise.resolve(true),
  setActiveSlidesWebContents: () => {},
  slidesIsDirty: () => false,
}))
vi.mock('../../pdf/src/main/pdf-main', () => ({
  clearPdfDirty: () => {},
  createPdfView: () => ({}),
  pdfIsDirty: () => false,
  requestPdfClose: () => Promise.resolve(true),
}))
vi.mock('../../markdown/src/main/markdown-main', () => ({
  createMarkdownView: () => ({}),
  markdownDiscardPendingAssets: () => Promise.resolve(),
  markdownIsDirty: () => false,
  markdownReadText: () => Promise.resolve(''),
  markdownSaveToPath: () => Promise.resolve(),
  requestMarkdownClose: () => Promise.resolve(true),
}))
vi.mock('../../html/src/main/html-main', () => ({
  createHtmlPresentView: () => ({}),
  createHtmlView: () => ({}),
  htmlDiscardPendingAssets: () => Promise.resolve(),
  htmlIsDirty: () => false,
  htmlReadText: () => Promise.resolve(''),
  htmlSaveToPath: () => Promise.resolve(),
  requestHtmlClose: () => Promise.resolve(true),
}))
vi.mock('../../whiteboard/src/main/whiteboard-main', () => ({
  createWhiteboardView: () => ({}),
  whiteboardIsDirty: () => false,
  requestWhiteboardClose: () => Promise.resolve(true),
}))
vi.mock('../src/main/media-main', () => ({
  MEDIA_EXTS: [
    'png',
    'jpg',
    'jpeg',
    'webp',
    'gif',
    'svg',
    'bmp',
    'ico',
    'avif',
    'mp3',
    'wav',
    'm4a',
    'aac',
    'ogg',
    'flac',
    'opus',
    'mp4',
    'webm',
    'mov',
    'm4v',
    'mkv',
  ],
  createMediaView: () => ({}),
  requestMediaClose: () => Promise.resolve(true),
  mediaFilePathForWebContents: () => undefined,
  mediaReadSnapshot: () => Promise.resolve({ text: '' }),
  registerMediaIpc: () => {},
  registerMediaProtocol: () => {},
}))

import { MEDIA_RE, TEXT_RE, appForPath, renameStaysInApp } from '../src/main/app-routing'

describe('appForPath', () => {
  it('routes the markdown app at every extension it opens', () => {
    expect(appForPath('/x/notes.md')).toBe('markdown')
    expect(appForPath('/x/notes.markdown')).toBe('markdown')
    expect(appForPath('/x/notes.txt')).toBe('markdown')
    expect(appForPath('/x/data.json')).toBe('markdown')
    expect(appForPath('/x/config.yaml')).toBe('markdown')
    expect(appForPath('/x/script.py')).toBe('markdown')
    expect(appForPath('/x/index.ts')).toBe('markdown')
    expect(appForPath('/x/query.sql')).toBe('markdown')
  })

  it('leaves the other apps on their own extensions', () => {
    expect(appForPath('/x/a.docx')).toBe('docs')
    // legacy Word 97-2003 and Hancom HWP/HWPX files open through the docs import filters as copies
    expect(appForPath('/x/legacy.doc')).toBe('docs')
    expect(appForPath('/x/TEMPLATE.DOT')).toBe('docs')
    expect(appForPath('/x/report.hwpx')).toBe('docs')
    expect(appForPath('/x/LEGACY.HWP')).toBe('docs')
    expect(appForPath('/x/notes.odt')).toBe('docs')
    expect(appForPath('/x/a.xlsx')).toBe('sheets')
    expect(appForPath('/x/a.pptx')).toBe('slides')
    expect(appForPath('/x/legacy.ppt')).toBe('slides')
    expect(appForPath('/x/a.pdf')).toBe('pdf')
    expect(appForPath('/x/a.html')).toBe('html')
    expect(appForPath('/x/photo.png')).toBe('media')
    expect(appForPath('/x/song.mp3')).toBe('media')
    expect(appForPath('/x/clip.mkv')).toBe('media')
    expect(MEDIA_RE.test('/x/photo.avif')).toBe(true)
    expect(MEDIA_RE.test('/x/notes.docx')).toBe(false)
  })

  it('has no app for an extension nothing opens', () => {
    expect(appForPath('/x/a.xyz')).toBeUndefined()
    expect(appForPath('/x/noextension')).toBeUndefined()
  })

  it('is case-insensitive, because the filesystem is', () => {
    expect(appForPath('/x/NOTES.MD')).toBe('markdown')
    expect(appForPath('/x/DATA.JSON')).toBe('markdown')
  })
})

/**
 * The open route keys on TEXT_RE, and a mismatch between the two is exactly the
 * bug this file was written for: the open dialog listed .txt/.json and the route
 * still tested a markdown-only pattern, so a picked file fell through to the
 * unsupported-file notice. Pinning the regex the route uses keeps the offered
 * extensions and the routed extensions from drifting apart again.
 */
describe("the open route's text-app pattern", () => {
  it('claims every extension the open dialog offers for the text app', () => {
    for (const ext of [
      'md',
      'markdown',
      'txt',
      'json',
      'log',
      'yaml',
      'yml',
      'xml',
      'ini',
      'toml',
    ]) {
      expect(TEXT_RE.test(`/x/notes.${ext}`)).toBe(true)
    }
  })

  it('claims nothing else, so an unknown file still gets the unsupported notice', () => {
    for (const ext of ['docx', 'xlsx', 'pptx', 'pdf', 'html', 'xyz']) {
      expect(TEXT_RE.test(`/x/notes.${ext}`)).toBe(false)
    }
    expect(TEXT_RE.test('/x/noextension')).toBe(false)
  })
})

describe('renameStaysInApp', () => {
  it('refuses a legal name in an extension no app routes to', () => {
    // the character rules accept this: it is the extension that turns an
    // openable file into an unopenable one
    expect(renameStaysInApp('/x/notes.md', 'notes.md')).toBe(true)
    expect(renameStaysInApp('/x/notes.md', 'notes.xyz')).toBe(false)
  })

  it('allows a rename that stays inside the text app', () => {
    expect(renameStaysInApp('/x/notes.md', 'notes.markdown')).toBe(true)
    expect(renameStaysInApp('/x/notes.txt', 'notes.md')).toBe(true)
    expect(renameStaysInApp('/x/data.json', 'data.txt')).toBe(true)
  })

  it('keeps a rename inside every other app too', () => {
    expect(renameStaysInApp('/x/a.docx', 'a.docx')).toBe(true)
    expect(renameStaysInApp('/x/a.docx', 'a.pdf')).toBe(false)
    // .doc/.dot/.hwpx/.hwp stay in docs: both directions are a docs rename
    expect(renameStaysInApp('/x/legacy.doc', 'legacy.docx')).toBe(true)
    expect(renameStaysInApp('/x/a.docx', 'a.doc')).toBe(true)
    expect(renameStaysInApp('/x/template.dot', 'template.docx')).toBe(true)
    expect(renameStaysInApp('/x/report.hwpx', 'report.docx')).toBe(true)
    expect(renameStaysInApp('/x/legacy.hwp', 'legacy.docx')).toBe(true)
    expect(renameStaysInApp('/x/legacy.doc', 'legacy.pdf')).toBe(false)
    expect(renameStaysInApp('/x/a.xlsx', 'a.csv')).toBe(true)
    expect(renameStaysInApp('/x/a.png', 'a.png')).toBe(true)
    expect(appForPath('/x/map.board')).toBe('whiteboard')
    expect(appForPath('/x/map.whiteboard')).toBe('whiteboard')
    expect(appForPath('/x/diagram.vsdx')).toBe('whiteboard')
    expect(appForPath('/x/diagram.vsdm')).toBe('whiteboard')
    expect(appForPath('/x/flow.drawio')).toBe('whiteboard')
    expect(appForPath('/x/flow.dio')).toBe('whiteboard')
    expect(renameStaysInApp('/x/map.board', 'map.whiteboard')).toBe(true)
    expect(renameStaysInApp('/x/diagram.vsdx', 'diagram.vsdm')).toBe(true)
    expect(renameStaysInApp('/x/diagram.vsdx', 'diagram.drawio')).toBe(true)
    expect(renameStaysInApp('/x/flow.drawio', 'flow.board')).toBe(false)
    expect(renameStaysInApp('/x/diagram.vsdx', 'diagram.board')).toBe(false)
    expect(renameStaysInApp('/x/map.board', 'map.vsdx')).toBe(false)
  })

  it('stays put when the file was never openable to begin with', () => {
    // no app to stay in, so this gate is not what blocks it
    expect(renameStaysInApp('/x/a.xyz', 'a.anything')).toBe(true)
  })
})
