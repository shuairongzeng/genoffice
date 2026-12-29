import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBlankPptx, openPptx, savePptxToFile, addElement } from '../src/index'
import { pruneDanglingContentTypeOverrides } from '../src/resource-cleanup'
import { hasDefaultFor } from '../src/xml-utils'

describe('round 2 adversarial & idempotency checks (pptx-engine)', () => {
  it('savePptxToFile produces zero bit-3 data descriptors across 2 consecutive saves', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-r2-'))
    try {
      const opened = await openPptx(await createBlankPptx())
      addElement(opened.deck.slides[0]!, {
        kind: 'textbox',
        offset: { x: 914400, y: 914400, cx: 3657600, cy: 914400 },
        paragraphs: [{ runs: [{ text: 'Idempotent Save' }] }],
      })
      const p1 = join(dir, 'save1.pptx')
      const p2 = join(dir, 'save2.pptx')
      await savePptxToFile(opened, p1)
      const reopened = await openPptx(readFileSync(p1))
      await savePptxToFile(reopened, p2)

      for (const path of [p1, p2]) {
        const buf = readFileSync(path)
        const eocd = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
        expect(eocd).toBeGreaterThanOrEqual(0)
        let at = buf.readUInt32LE(eocd + 16)
        const count = buf.readUInt16LE(eocd + 10)
        for (let i = 0; i < count; i++) {
          const flags = buf.readUInt16LE(at + 8)
          expect(flags & 0x8).toBe(0)
          const nameLen = buf.readUInt16LE(at + 28)
          const extraLen = buf.readUInt16LE(at + 30)
          const commentLen = buf.readUInt16LE(at + 32)
          at += 46 + nameLen + extraLen + commentLen
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('pruneDanglingContentTypeOverrides preserves percent-encoded parts and is 2x idempotent', async () => {
    const opened = await openPptx(await createBlankPptx())
    opened.archive.entries.set('ppt/media/my image.png', Buffer.from([1, 2, 3]))
    const ct =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Override PartName="/ppt/media/my%20image.png" ContentType="image/png"/>' +
      '<Override PartName="/ppt/media/missing.png" ContentType="image/png"/>' +
      '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
      '<Override PartName="/PPT/SLIDES/SLIDE1.XML" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>' +
      '</Types>'
    opened.archive.entries.set('[Content_Types].xml', Buffer.from(ct, 'utf8'))

    pruneDanglingContentTypeOverrides(opened.archive)
    const once = opened.archive.readText('[Content_Types].xml')!
    expect(once).toContain('/ppt/media/my%20image.png')
    expect(once).not.toContain('/ppt/media/missing.png')
    expect(once.match(/slide1\.xml/gi)).toHaveLength(1)

    pruneDanglingContentTypeOverrides(opened.archive)
    expect(opened.archive.readText('[Content_Types].xml')).toBe(once)
  })

  it('hasDefaultFor compares regex-special extensions literally', () => {
    const ct = '<Types><Default Extension="a+b" ContentType="x/y"/></Types>'
    expect(hasDefaultFor(ct, 'a+b')).toBe(true)
    expect(hasDefaultFor(ct, 'ab')).toBe(false)
    expect(hasDefaultFor(ct, 'aab')).toBe(false)
  })
})
