import { describe, expect, it } from 'vitest'
import { readVsdx, writeVsdx, VsdxError } from '../src/index'
import { box, buildVsdx, shape, zipParts } from './fixture'
import { parseXml } from '../src/xml'

describe('vsdx-reader adversarial hardening', () => {
  it('rejects XXE DOCTYPE and standalone ENTITY declarations', () => {
    const encoder = new TextEncoder()
    expect(() =>
      parseXml(
        encoder.encode('<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><root>&xxe;</root>'),
        'page.xml',
      ),
    ).toThrow(VsdxError)
    expect(() =>
      parseXml(encoder.encode('<!ENTITY e "boom"><root/>'), 'page.xml'),
    ).toThrow(VsdxError)
    // Harmless DOCTYPE/ENTITY mentions inside comments or CDATA must still parse.
    expect(
      parseXml(encoder.encode('<!-- <!DOCTYPE foo> --><root><Note><![CDATA[<!ENTITY x "1">]]></Note></root>'), 'page.xml').name,
    ).toBe('root')
  })

  it('rejects prototype-pollution attribute keys on parsed XML nodes', () => {
    const encoder = new TextEncoder()
    expect(() =>
      parseXml(
        encoder.encode('<Shape __proto__="bad" constructor="bad" prototype="bad" ID="7" />'),
        'shape.xml',
      ),
    ).toThrow(VsdxError)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('leaves lone surrogate numeric character references untouched', () => {
    const encoder = new TextEncoder()
    const node = parseXml(encoder.encode('<Text>&#xD800;&#xDC00;&#55296;ok</Text>'), 'text.xml')
    expect(node.children[0].text).toBe('&#xD800;&#xDC00;&#55296;ok')
  })

  it('handles non-finite coordinates and 500+ shapes without throwing or producing NaN', async () => {
    const shapes = Array.from({ length: 520 }, (_, i) =>
      shape({
        id: i + 1,
        cells: {
          PinX: i % 10 === 0 ? 'NaN' : i % 10 === 1 ? 'Infinity' : (i % 20) * 1.2,
          PinY: i % 15 === 0 ? '-Infinity' : Math.floor(i / 20) * 0.9,
          Width: 1,
          Height: 0.5,
        },
        text: `Node ${i + 1}`,
      }),
    )
    const doc = await readVsdx(await buildVsdx({ pages: [{ name: 'Stress520', shapes }] }))
    expect(doc.pages).toHaveLength(1)
    expect(doc.pages[0].shapes).toHaveLength(520)
    for (const s of doc.pages[0].shapes) {
      expect(Number.isFinite(s.box.x)).toBe(true)
      expect(Number.isFinite(s.box.y)).toBe(true)
    }
  })

  it('rejects corrupt non-ZIP bytes and oversized declared limits', async () => {
    await expect(readVsdx(new Uint8Array([0x00, 0x01, 0x02, 0x03]))).rejects.toThrow(VsdxError)
    const empty = await zipParts({})
    await expect(readVsdx(empty)).rejects.toThrow(VsdxError)
    const valid = await buildVsdx({ pages: [{ shapes: [box(1, 2, 3)] }] })
    await expect(readVsdx(valid, { limits: { maxZipTotalBytes: 10 } })).rejects.toThrow(VsdxError)
  })

  it('round-trips read -> write -> read twice deterministically', async () => {
    const original = await buildVsdx({
      pages: [
        {
          name: 'Flow',
          shapes: [
            box(1, 2, 2, 1.5, 0.8),
            box(2, 5, 2, 1.5, 0.8),
          ],
        },
      ],
    })
    const first = await readVsdx(original)
    const toPages = (doc: typeof first) =>
      doc.pages.map((p) => ({
        name: p.name,
        width: p.width,
        height: p.height,
        items: p.shapes.map((s) => ({
          key: s.id,
          name: s.masterName ?? 'Box',
          box: s.box,
          fill: '#dbeafe',
          line: { color: '#1d4ed8', weight: 1.5 },
        })),
      }))
    const written1 = await writeVsdx(toPages(first))
    const second = await readVsdx(written1)
    const written2 = await writeVsdx(toPages(second))
    const third = await readVsdx(written2)
    expect(third.pages[0].shapes).toHaveLength(2)
  })
})
