import { describe, expect, it } from 'vitest'

import {
  BUTLER_VOICE_HUD_LOCALES,
  getButlerVoiceHudStrings,
} from '../../renderer/src/butler-voice-hud-strings'

const EXPECTED_21_LOCALES = [
  'zh',
  'en',
  'ja',
  'ko',
  'fr',
  'de',
  'es',
  'th',
  'id',
  'ru',
  'ar',
  'pt',
  'it',
  'pl',
  'cs',
  'nl',
  'ms',
  'he',
  'hi',
  'zh-TW',
  'vi',
].sort()

describe('butler-voice-hud-strings', () => {
  it('defines strictly the 21 supported locales with zero tr or hu keys', () => {
    const keys = Object.keys(BUTLER_VOICE_HUD_LOCALES).sort()
    expect(keys).toHaveLength(21)
    expect(keys).toEqual(EXPECTED_21_LOCALES)
    expect(keys).not.toContain('tr')
    expect(keys).not.toContain('hu')
  })

  it('has complete non-empty entries and preserves persona rules (zero "sir")', () => {
    const enKeys = Object.keys(BUTLER_VOICE_HUD_LOCALES.en).sort()
    for (const [locale, bundle] of Object.entries(BUTLER_VOICE_HUD_LOCALES)) {
      expect(Object.keys(bundle).sort(), `key mismatch in ${locale}`).toEqual(enKeys)
      for (const [k, v] of Object.entries(bundle)) {
        expect(typeof v, `${locale}.${k}`).toBe('string')
        expect(v.trim().length, `${locale}.${k} empty`).toBeGreaterThan(0)
        expect(/\bsir\b/i.test(v), `forbidden honorific in ${locale}.${k}`).toBe(false)
      }
    }
  })

  it('resolves exact tags, regional subtags, and defaults cleanly to English', () => {
    expect(getButlerVoiceHudStrings('zh-TW').clipAttach).toBe('附加剪貼簿')
    expect(getButlerVoiceHudStrings('zh-CN').clipAttach).toBe('附加剪贴板')
    expect(getButlerVoiceHudStrings('tr').clipAttach).toBe(BUTLER_VOICE_HUD_LOCALES.en.clipAttach)
    expect(getButlerVoiceHudStrings(undefined).clipAttach).toBe(BUTLER_VOICE_HUD_LOCALES.en.clipAttach)
  })
})
