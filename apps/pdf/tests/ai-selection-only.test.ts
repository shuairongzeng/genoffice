import { describe, expect, it } from 'vitest'
import {
  SCOPE_OFF_TOOLS,
  scopePageError,
  scopeRefusal,
} from '../src/renderer/ai/selection-scope'
import {
  regionDisplayRect,
  regionNeedsPicture,
  textUnderRect,
} from '../src/renderer/ai/region'
import type { PageEntry } from '../src/renderer/search'
import type { PageGeom } from '../src/renderer/annotations'

describe('PDF AI selection-only & region helpers (#3164)', () => {
  it('detects whether a dragged region needs a vision picture fallback', () => {
    expect(regionNeedsPicture('')).toBe(true)
    expect(regionNeedsPicture('   abc  ')).toBe(true)
    expect(regionNeedsPicture('12345678')).toBe(false)
    expect(regionNeedsPicture('Quarterly revenue report')).toBe(false)
  })

  it('computes display rect and extracts text under a PDF rect', () => {
    const geom: PageGeom = { pw: 612, ph: 792, rot: 0 }
    const display = regionDisplayRect(geom, [100, 200, 300, 260])
    expect(display.width).toBe(200)
    expect(display.height).toBe(60)

    const entry: PageEntry = {
      text: 'Hello PDF world',
      items: [{ x: 100, y: 210, w: 120, h: 12, start: 0, end: 15 }],
    }
    expect(textUnderRect(entry, [100, 200, 220, 230])).toBe('Hello PDF world')
    expect(textUnderRect(entry, [400, 400, 500, 500])).toBe('')
  })

  it('refuses whole-doc tools, missing/NaN/negative/out-of-range/float pages', () => {
    for (const name of ['apply_ops', 'delete_note', 'crop_pages', 'split_pdf', 'merge_pages']) {
      expect(SCOPE_OFF_TOOLS.has(name)).toBe(true)
      expect(scopeRefusal({ id: '1', name, input: { page: 2 } }, 2, 3)?.isError).toBe(true)
    }

    // Read tools are always allowed
    expect(scopeRefusal({ id: 'r1', name: 'read_pages', input: { page: 1 } }, 2, 3)).toBeNull()

    // Page-scoped mutating tools accept only integer pages within first..last
    expect(scopeRefusal({ id: 'w1', name: 'edit_text', input: { page: 2 } }, 2, 3)).toBeNull()
    expect(scopeRefusal({ id: 'w2', name: 'edit_text', input: { page: 3 } }, 2, 3)).toBeNull()

    for (const badPage of [1, 4, 0, -1, 2.5, Number.NaN, 'abc', undefined, 999999]) {
      const res = scopeRefusal({ id: 'b', name: 'edit_text', input: { page: badPage } }, 2, 3)
      expect(res?.isError).toBe(true)
      expect(res?.output).toBe(scopePageError(2, 3))
    }
  })
})
