import { describe, expect, it } from 'vitest'
import { LIVE_LINK_LOCALES, getLiveLinkStrings } from './live-link-strings'

const EXPECTED_21 = [
  'ar',
  'cs',
  'de',
  'en',
  'es',
  'fr',
  'he',
  'hi',
  'id',
  'it',
  'ja',
  'ko',
  'ms',
  'nl',
  'pl',
  'pt',
  'ru',
  'th',
  'vi',
  'zh',
  'zh-TW',
]

describe('live-link-strings', () => {
  it('supports strictly the 21 GenOffice locales with zero tr or hu', () => {
    const sorted = [...LIVE_LINK_LOCALES].sort()
    expect(sorted).toEqual(EXPECTED_21)
    expect(sorted).not.toContain('tr')
    expect(sorted).not.toContain('hu')
  })

  it('provides non-empty labels and formatted counts for every locale', () => {
    for (const lang of LIVE_LINK_LOCALES) {
      const s = getLiveLinkStrings(lang)
      expect(s.bannerTitle.length).toBeGreaterThan(0)
      expect(s.refreshAll.length).toBeGreaterThan(0)
      expect(s.cancelEsc.length).toBeGreaterThan(0)
      expect(s.snapshotPreserved.length).toBeGreaterThan(0)
      expect(s.staleSummary(2)).toContain('2')
      expect(s.missingSummary(1)).toContain('1')
      expect(s.freshSummary(3)).toContain('3')
      expect(s.formulaRiskBadge(4)).toContain('4')
      expect(s.rowsCount(10)).toContain('10')
      expect(s.actionRefreshed(2)).toContain('2')
    }
  })
})
