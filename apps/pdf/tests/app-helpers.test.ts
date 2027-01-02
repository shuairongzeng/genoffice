import { describe, expect, it } from 'vitest'
import { computeArrangedBoxes, liveFieldNames, type CssBox } from '../src/renderer/app-helpers'
import type { FormCatalog } from '../src/renderer/form-catalog'
import type { FormWidgetEditInput } from '../src/shared/ipc'

describe('computeArrangedBoxes', () => {
  const sample: CssBox[] = [
    { left: 10, top: 20, width: 40, height: 10 },
    { left: 100, top: 50, width: 20, height: 30 },
    { left: 40, top: 10, width: 30, height: 20 },
  ]

  it('does not mutate inputs and returns clones when fewer than 2 boxes', () => {
    const one = [{ left: 5, top: 6, width: 7, height: 8 }]
    const out = computeArrangedBoxes(one, 'left')
    expect(out).toEqual(one)
    expect(out[0]).not.toBe(one[0])
    expect(computeArrangedBoxes([], 'centerH')).toEqual([])
  })

  it('aligns left, right, top, bottom, centerH, centerV accurately', () => {
    expect(computeArrangedBoxes(sample, 'left').map((b) => b.left)).toEqual([10, 10, 10])
    expect(computeArrangedBoxes(sample, 'right').map((b) => b.left + b.width)).toEqual([
      120, 120, 120,
    ])
    expect(computeArrangedBoxes(sample, 'top').map((b) => b.top)).toEqual([10, 10, 10])
    expect(computeArrangedBoxes(sample, 'bottom').map((b) => b.top + b.height)).toEqual([80, 80, 80])
    expect(computeArrangedBoxes(sample, 'centerH').map((b) => b.left + b.width / 2)).toEqual([
      65, 65, 65,
    ])
    expect(computeArrangedBoxes(sample, 'centerV').map((b) => b.top + b.height / 2)).toEqual([
      45, 45, 45,
    ])
  })

  it('matches width, height, and size to anchor (index 0)', () => {
    expect(computeArrangedBoxes(sample, 'sameWidth').map((b) => b.width)).toEqual([40, 40, 40])
    expect(computeArrangedBoxes(sample, 'sameHeight').map((b) => b.height)).toEqual([10, 10, 10])
    expect(computeArrangedBoxes(sample, 'sameSize').map((b) => [b.width, b.height])).toEqual([
      [40, 10],
      [40, 10],
      [40, 10],
    ])
  })

  it('distributes horizontally and vertically preserving outer edges', () => {
    const h = computeArrangedBoxes(sample, 'distributeH')
    // Total widths = 40+30+20 = 90, span = 120-10 = 110, gap = 10
    expect(h[0]!.left).toBe(10)
    expect(h[2]!.left).toBe(60)
    expect(h[1]!.left).toBe(100)

    const v = computeArrangedBoxes(sample, 'distributeV')
    // Total heights = 20+10+30 = 60, span = 80-10 = 70, gap = 5
    expect(v[2]!.top).toBe(10)
    expect(v[0]!.top).toBe(35)
    expect(v[1]!.top).toBe(50)

    // Fewer than 3 boxes leaves distribute as a no-op
    expect(computeArrangedBoxes(sample.slice(0, 2), 'distributeH')).toEqual(sample.slice(0, 2))
  })
})

describe('liveFieldNames', () => {
  it('returns empty for null catalog', () => {
    expect(liveFieldNames(null, new Map())).toEqual([])
  })

  it('drops fully removed fields and includes dotted ancestor groups', () => {
    const catalog = {
      widgets: [
        { id: 'w1', fieldName: 'person.name' },
        { id: 'w2', fieldName: 'temp' },
      ],
      fields: new Map([
        ['person.name', {}],
        ['temp', {}],
      ]),
      otherFieldNames: ['addr.city.zip'],
    } as unknown as FormCatalog
    const edits = new Map<string, FormWidgetEditInput>([['w2', { remove: true }]])
    const names = liveFieldNames(catalog, edits)
    expect(names).toContain('person.name')
    expect(names).toContain('person')
    expect(names).toContain('addr.city.zip')
    expect(names).toContain('addr.city')
    expect(names).toContain('addr')
    expect(names).not.toContain('temp')
  })
})
