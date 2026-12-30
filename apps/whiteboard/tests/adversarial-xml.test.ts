import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { boardSchema, type ArrowShape, type Shape } from '../src/shared/board'
import { followConnectors } from '../src/renderer/connectors'
import { lineJumps } from '../src/renderer/line-jumps'
import { drawioShapes } from '../src/renderer/import/drawio'
import { importDiagram } from '../src/renderer/import/import-diagram'
import { parseXml } from '../src/renderer/import/xml'
import { onePage } from './one-page'

const makeId = () => {
  let n = 0
  return () => `adv-${++n}`
}

describe('whiteboard adversarial XML, connectors, and stress', () => {
  it('rejects XXE DOCTYPE and standalone ENTITY declarations in draw.io XML', () => {
    expect(
      parseXml('<!DOCTYPE mxfile [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><mxfile>&xxe;</mxfile>'),
    ).toBeUndefined()
    expect(parseXml('<!ENTITY bomb "aaaa"><mxfile/>')).toBeUndefined()
  })

  it('rejects multiple root elements and allows harmless DOCTYPE/ENTITY text inside comments or CDATA', () => {
    expect(parseXml('<mxfile id="1"/><extra id="2"/>')).toBeUndefined()
    expect(parseXml('<!-- <!DOCTYPE foo> --><mxfile id="1"/>')?.name).toBe('mxfile')
    const cdataDoc = parseXml('<mxfile><![CDATA[<!ENTITY x "1">]]></mxfile>')
    expect(cdataDoc?.name).toBe('mxfile')
    expect(cdataDoc?.text).toContain('<!ENTITY x "1">')
  })

  it('rejects compressed draw.io inflate bombs beyond max unpacked bytes', async () => {
    const huge = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${'<!--pad-->'.repeat(2_000_000)}</root></mxGraphModel>`
    const packed = deflateRawSync(Buffer.from(encodeURIComponent(huge), 'utf8')).toString('base64')
    const xml = `<mxfile><diagram>${packed}</diagram></mxfile>`
    const shapes = await drawioShapes(xml, makeId())
    expect(shapes).toBeUndefined()
  })

  it('blocks prototype-pollution attribute names in XML parser', () => {
    const root = parseXml(
      '<mxCell id="2" __proto__="evil" constructor="evil" prototype="evil" value="safe"/>',
    )!
    expect(root.attrs.id).toBe('2')
    expect(Object.prototype.hasOwnProperty.call(root.attrs, '__proto__')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(root.attrs, 'constructor')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(root.attrs, 'prototype')).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('ignores deeply nested XML beyond depth cap', () => {
    const depth = 250
    const xml = `${'<a>'.repeat(depth)}x${'</a>'.repeat(depth)}`
    expect(parseXml(xml)).toBeUndefined()
  })

  it('handles lone surrogates and non-finite coords inside draw.io diagrams', async () => {
    const xml = `<mxfile><diagram><mxGraphModel><root>
      <mxCell id="0"/>
      <mxCell id="1" parent="0"/>
      <mxCell id="2" value="bad&#xD800;text" vertex="1" parent="1">
        <mxGeometry x="NaN" y="Infinity" width="120" height="60" as="geometry"/>
      </mxCell>
      <mxCell id="3" value="huge" vertex="1" parent="1">
        <mxGeometry x="1e308" y="-1e308" width="100" height="50" as="geometry"/>
      </mxCell>
    </root></mxGraphModel></diagram></mxfile>`
    const shapes = (await drawioShapes(xml, makeId())) ?? []
    expect(shapes.length).toBeGreaterThanOrEqual(2)
    for (const s of shapes) {
      expect(Number.isFinite(s.x)).toBe(true)
      expect(Number.isFinite(s.y)).toBe(true)
      expect(Number.isFinite(s.width)).toBe(true)
      expect(Number.isFinite(s.height)).toBe(true)
    }
  })

  it('imports 500+ draw.io nodes with connectors and validates board schema twice', async () => {
    const cells: string[] = ['<mxCell id="0"/>', '<mxCell id="1" parent="0"/>']
    for (let i = 0; i < 520; i++) {
      const x = (i % 20) * 140
      const y = Math.floor(i / 20) * 90
      cells.push(
        `<mxCell id="n${i}" value="N${i}" style="rounded=1;" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="100" height="50" as="geometry"/></mxCell>`,
      )
      if (i > 0 && i % 2 === 0) {
        cells.push(
          `<mxCell id="e${i}" edge="1" source="n${i - 1}" target="n${i}" parent="1"><mxGeometry relative="1" as="geometry"/></mxCell>`,
        )
      }
    }
    const xml = `<mxfile><diagram><mxGraphModel><root>${cells.join('')}</root></mxGraphModel></diagram></mxfile>`
    const first = (await importDiagram(xml, { x: 0, y: 0 }, makeId()))!
    const second = (await importDiagram(xml, { x: 0, y: 0 }, makeId()))!
    expect(first.length).toBeGreaterThanOrEqual(520)
    expect(second.length).toBe(first.length)
    expect(boardSchema.safeParse(onePage(first)).success).toBe(true)
  })

  it('computes line jumps cleanly across crossing connectors and loop connectors', () => {
    const shapes: Shape[] = [
      {
        id: 'a',
        type: 'rectangle',
        x: 100,
        y: 100,
        width: 120,
        height: 60,
        text: 'A',
        color: '#dbeafe',
      },
      {
        id: 'loop1',
        type: 'arrow',
        x: 220,
        y: 100,
        width: 60,
        height: 60,
        points: [
          { x: 0, y: 30 },
          { x: 40, y: 30 },
          { x: 40, y: 0 },
          { x: -60, y: 0 },
        ],
        from: 'a',
        to: 'a',
        route: 'elbow',
        color: '#111111',
      } as ArrowShape,
      {
        id: 'h',
        type: 'arrow',
        x: 0,
        y: 250,
        width: 400,
        height: 1,
        points: [
          { x: 0, y: 0 },
          { x: 400, y: 0 },
        ],
        route: 'straight',
        color: '#111111',
      } as ArrowShape,
      {
        id: 'v',
        type: 'arrow',
        x: 200,
        y: 150,
        width: 1,
        height: 200,
        points: [
          { x: 0, y: 0 },
          { x: 0, y: 200 },
        ],
        route: 'straight',
        color: '#111111',
      } as ArrowShape,
    ]
    const routed = followConnectors(shapes)
    const jumps = lineJumps(routed, { style: 'arc' })
    expect(jumps.size).toBeGreaterThanOrEqual(1)
    expect(boardSchema.safeParse(onePage(routed)).success).toBe(true)
  })
})
