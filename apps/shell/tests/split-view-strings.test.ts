import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { SPLIT_VIEW_STRINGS, splitViewStrings } from '../src/renderer/src/split-view-strings'

const EXPECTED_21_LOCALES = [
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
].sort()

const SHELL_RENDERER_DIR = join(__dirname, '..', 'src', 'renderer', 'src')

describe('split-view strings and theme invariants', () => {
  it('ships strictly the 21 supported locales with zero tr/hu and complete keys', () => {
    const keys = Object.keys(SPLIT_VIEW_STRINGS).sort()
    expect(keys).toEqual(EXPECTED_21_LOCALES)
    expect(keys).not.toContain('tr')
    expect(keys).not.toContain('hu')

    const refKeys = Object.keys(SPLIT_VIEW_STRINGS.en).sort()
    for (const lang of keys) {
      const dict = SPLIT_VIEW_STRINGS[lang as keyof typeof SPLIT_VIEW_STRINGS]
      expect(Object.keys(dict).sort()).toEqual(refKeys)
      for (const k of refKeys) {
        const value = dict[k as keyof typeof dict]
        expect(typeof value).toBe('string')
        expect(value.trim().length).toBeGreaterThan(0)
      }
      expect(dict.ratioLabel).toContain('{left}')
      expect(dict.ratioLabel).toContain('{right}')
    }

    expect(splitViewStrings('en').swapPanes).toBe('Swap panes')
    expect(splitViewStrings('zh').swapPanes).toContain('交换')
  })

  it('uses only theme CSS tokens in split-view.css and introduces no tabbar.css', () => {
    const cssPath = join(SHELL_RENDERER_DIR, 'split-view.css')
    const css = readFileSync(cssPath, 'utf8')
    const strippedComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(strippedComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(strippedComments).not.toMatch(/\brgba?\s*\(/i)
    expect(strippedComments).not.toMatch(/\bhsla?\s*\(/i)

    const allFiles = readdirSync(SHELL_RENDERER_DIR)
    expect(allFiles).not.toContain('tabbar.css')
    expect(existsSync(join(SHELL_RENDERER_DIR, 'tabbar.css'))).toBe(false)
  })

  it('guards SplitViewHandle keyboard events against IME composition and binds window pointer fallback', () => {
    const src = readFileSync(join(SHELL_RENDERER_DIR, 'SplitViewHandle.tsx'), 'utf8')
    expect(src).toContain('e.defaultPrevented || e.nativeEvent?.isComposing')
    expect(src).toContain("event.key !== 'Escape' || event.isComposing || event.defaultPrevented")
    expect(src).toContain("window.addEventListener('pointerup', onWindowPointerUp, true)")
    expect(src).toContain("window.addEventListener('pointercancel', onWindowPointerCancel, true)")
  })
})
