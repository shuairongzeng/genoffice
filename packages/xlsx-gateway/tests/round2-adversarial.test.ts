import { describe, expect, it } from 'vitest'
import { encodeXlsxEscapes, decodeXmlText } from '../src/gateway/xlsx-escapes'
import { renameSheetInFormula } from '../src/gateway/xlsx-sheets'
import { applyStructuralOps } from '../src/gateway/xlsx-structure'
import { sniffDelimiter } from '../src/gateway/csv-import'

describe('round 2 adversarial & idempotency checks (xlsx-gateway)', () => {
  it('blocks _x005F_ smuggling via lone surrogates and preserves valid astral text', () => {
    const smuggled = '_\uD800x0041_'
    const encoded = encodeXlsxEscapes(smuggled)
    expect(encoded).not.toContain('\uD800')
    expect(encoded).not.toBe('_x0041_')
    expect(encoded).toBe('_x005F_x0041_')

    const valid = 'Hello 🚀 𠀀'
    expect(decodeXmlText(encodeXlsxEscapes(valid))).toBe(valid)
  })

  it('swaps two sheet names atomically while preserving table column headers', () => {
    const byOriginal = new Map([
      ['alpha', 'Beta'],
      ['beta', 'Alpha'],
    ])
    const formula = '=SUM(Alpha!A1:A3,Beta!B1:B3,Sales[Alpha])'
    const swapped = renameSheetInFormula(formula, byOriginal)
    expect(swapped).toBe('=SUM(Beta!A1:A3,Alpha!B1:B3,Sales[Alpha])')
    // Applying the swap a second time returns the exact original formula.
    const roundTripped = renameSheetInFormula(swapped, byOriginal)
    expect(roundTripped).toBe(formula)
  })

  it('preserves well-formed customHeight across repeated row-height edits', () => {
    const initial =
      '<worksheet><sheetData><row r="1" customHeight="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>'
    const once = applyStructuralOps(initial, [{ kind: 'set-row-size', start: 0, end: 0, size: 24 }], 'Sheet1')
    const twice = applyStructuralOps(once, [{ kind: 'set-row-size', start: 0, end: 0, size: 30 }], 'Sheet1')
    expect(once).not.toContain('customHeig ')
    expect(once).toContain('ht="24" customHeight="1"')
    expect(twice).not.toContain('customHeig ')
    expect(twice).toContain('ht="30" customHeight="1"')
  })

  it('detects consistent CSV delimiter even when prose contains stray commas', () => {
    const sample = 'id;note\n1;"hello, world, foo"\n2;"bar, baz, qux"\n3;"one, two, three"'
    expect(sniffDelimiter(sample)).toBe(';')
    // Empty input stays deterministic and never throws.
    expect(sniffDelimiter('')).toBe(',')
  })
})
