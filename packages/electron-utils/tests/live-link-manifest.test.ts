import { describe, expect, it } from 'vitest'
import {
  LIVE_LINK_MAX_CELLS,
  LIVE_LINK_SCHEMA_VERSION,
  canonicalizeSnapshotRows,
  hasLiveLinkPathTraversal,
  isValidChartId,
  parseA1CellRef,
  summarizeLiveLinkStates,
  validateLiveLinkEntry,
  validateLiveLinkManifest,
  validateLiveLinkRange,
} from '../src/live-link-manifest'

const SAMPLE_HASH = 'a'.repeat(64)
const SAMPLE_TS = '2026-01-01T00:00:00.000Z'

describe('live-link-manifest', () => {
  it('normalizes valid A1 ranges and rejects malformed or reversed-negative ranges', () => {
    expect(validateLiveLinkRange('C5:A1')).toEqual({
      ok: true,
      value: {
        startRow: 0,
        startCol: 0,
        endRow: 4,
        endCol: 2,
        rowCount: 5,
        colCount: 3,
        cellCount: 15,
        normalized: 'A1:C5',
      },
    })
    expect(validateLiveLinkRange('$B$3')).toEqual({
      ok: true,
      value: {
        startRow: 2,
        startCol: 1,
        endRow: 2,
        endCol: 1,
        rowCount: 1,
        colCount: 1,
        cellCount: 1,
        normalized: 'B3',
      },
    })

    expect(parseA1CellRef('a1').ok).toBe(false)
    expect(parseA1CellRef('A0').ok).toBe(false)
    expect(parseA1CellRef('A-1').ok).toBe(false)
    expect(validateLiveLinkRange('Z99999:A-1').ok).toBe(false)
    expect(validateLiveLinkRange('Sheet1!A1:B2').ok).toBe(false)
    expect(validateLiveLinkRange('A1:B2:C3').ok).toBe(false)
    expect(validateLiveLinkRange('').ok).toBe(false)
    expect(validateLiveLinkRange('XFE1').ok).toBe(false)
    expect(validateLiveLinkRange('A1048577').ok).toBe(false)
  })

  it('enforces the 50,000-cell range cap', () => {
    expect(validateLiveLinkRange('A1:E10000')).toMatchObject({
      ok: true,
      value: { cellCount: LIVE_LINK_MAX_CELLS },
    })
    const tooBig = validateLiveLinkRange('A1:E10001')
    expect(tooBig.ok).toBe(false)
    if (!tooBig.ok) {
      expect(tooBig.code).toBe('RANGE_TOO_LARGE')
    }
  })

  it('detects path traversal, null bytes, Windows reserved device names, and URI schemes', () => {
    expect(hasLiveLinkPathTraversal('../secret.xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('C:\\work\\..\\secret.xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('C:\\work\\data\0.xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('file:///C:/work/data.xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('https://example.com/book.xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('C:\\tmp\\CON.xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('C:\\tmp\\CON .xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('C:\\tmp\\com0.xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('C:\\tmp\\lpt1 .xlsm')).toBe(true)
    expect(hasLiveLinkPathTraversal('C:\\tmp\\NUL.xlsx')).toBe(true)
    expect(hasLiveLinkPathTraversal('C:\\work\\budget.xlsx')).toBe(false)
    expect(hasLiveLinkPathTraversal('/tmp/budget.xlsx')).toBe(false)
  })

  it('validates chart IDs strictly', () => {
    expect(isValidChartId('chart1')).toBe(true)
    expect(isValidChartId('sales_q1.chart-2')).toBe(true)
    expect(isValidChartId('../chart1')).toBe(false)
    expect(isValidChartId('charts/chart1')).toBe(false)
    expect(isValidChartId('')).toBe(false)
  })

  it('validates manifests and rejects duplicate ids or bad hashes', () => {
    const entry = {
      id: 'link-1',
      hostKind: 'docs',
      label: 'Q1 Revenue',
      sourcePath: 'C:\\work\\financials.xlsx',
      sheetName: 'Summary',
      targetType: 'range',
      range: 'B2:A1',
      contentHash: SAMPLE_HASH,
      rows: [
        ['Region', 'Revenue'],
        ['North', '100'],
      ],
      updatedAt: SAMPLE_TS,
      status: 'stale',
      formulaRiskCount: 1,
    }
    const manifestResult = validateLiveLinkManifest({
      schemaVersion: LIVE_LINK_SCHEMA_VERSION,
      documentKey: 'doc-1',
      hostKind: 'docs',
      updatedAt: SAMPLE_TS,
      links: [entry],
    })
    expect(manifestResult.ok).toBe(true)
    if (manifestResult.ok) {
      expect(manifestResult.value.links[0]?.range).toBe('A1:B2')
    }

    const dup = validateLiveLinkManifest({
      schemaVersion: LIVE_LINK_SCHEMA_VERSION,
      documentKey: 'doc-1',
      hostKind: 'docs',
      updatedAt: SAMPLE_TS,
      links: [entry, entry],
    })
    expect(dup.ok).toBe(false)

    expect(validateLiveLinkEntry({ ...entry, contentHash: 'not-a-hash' }).ok).toBe(false)
    expect(validateLiveLinkEntry({ ...entry, sourcePath: 'C:\\work\\notes.docx' }).ok).toBe(false)
    expect(validateLiveLinkEntry({ ...entry, sourcePath: 'C:\\tmp\\CON.xlsx' }).ok).toBe(false)
    expect(validateLiveLinkEntry({ ...entry, lastErrorMessage: 'E'.repeat(100_000) }).ok).toBe(false)
    expect(validateLiveLinkEntry({ ...entry, range: 'Z99999:A-1' }).ok).toBe(false)
  })

  it('canonicalizes rows unambiguously and summarizes link states', () => {
    expect(canonicalizeSnapshotRows([['a', '']])).not.toBe(canonicalizeSnapshotRows([['a'], ['']]))
    const summary = summarizeLiveLinkStates([
      {
        id: '1',
        hostKind: 'docs',
        sourcePath: 'C:\\a.xlsx',
        sheetName: 'Sheet1',
        targetType: 'range',
        range: 'A1:B2',
        contentHash: SAMPLE_HASH,
        rows: [['x']],
        updatedAt: SAMPLE_TS,
        status: 'fresh',
      },
      {
        id: '2',
        hostKind: 'slides',
        sourcePath: 'C:\\a.xlsx',
        sheetName: 'Sheet1',
        targetType: 'range',
        range: 'C1:D2',
        contentHash: SAMPLE_HASH,
        rows: [['y']],
        updatedAt: SAMPLE_TS,
        status: 'stale',
        formulaRiskCount: 2,
      },
      {
        id: '3',
        hostKind: 'whiteboard',
        sourcePath: 'C:\\gone.xlsx',
        sheetName: 'Sheet1',
        targetType: 'range',
        range: 'A1',
        contentHash: SAMPLE_HASH,
        rows: [['z']],
        updatedAt: SAMPLE_TS,
        status: 'missing',
      },
    ])
    expect(summary).toEqual({
      total: 3,
      fresh: 1,
      stale: 1,
      missing: 1,
      invalid: 0,
      error: 0,
      refreshing: 0,
      hasFormulaRisks: true,
      formulaRiskCount: 2,
    })
  })
})
