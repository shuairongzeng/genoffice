import { describe, expect, it } from 'vitest'
import { tabKeyAction, type TabKeyInput } from '../src/main/tab-keys'

function key(code: string, over: Partial<TabKeyInput> = {}): TabKeyInput {
  return {
    type: 'keyDown',
    key: code,
    code,
    control: false,
    meta: false,
    shift: false,
    alt: false,
    ...over,
  }
}

describe('tabKeyAction', () => {
  it('moves between tabs with Shift+Cmd+] / Shift+Cmd+[ on macOS', () => {
    expect(tabKeyAction(key('BracketRight', { meta: true, shift: true }), true)).toBe('next')
    expect(tabKeyAction(key('BracketLeft', { meta: true, shift: true }), true)).toBe('previous')
    expect(tabKeyAction(key('BracketRight', { meta: true }), true)).toBeNull()
  })

  it('leaves Ctrl+Tab and Ctrl+F4 on macOS to documents', () => {
    expect(tabKeyAction(key('Tab', { control: true }), true)).toBeNull()
    expect(tabKeyAction(key('F4', { control: true }), true)).toBeNull()
  })

  it('uses Ctrl+Tab, Ctrl+Shift+Tab, and Ctrl+F4 on Windows and Linux', () => {
    expect(tabKeyAction(key('Tab', { control: true }), false)).toBe('next')
    expect(tabKeyAction(key('Tab', { control: true, shift: true }), false)).toBe('previous')
    expect(tabKeyAction(key('F4', { control: true }), false)).toBe('close')
    expect(tabKeyAction(key('BracketRight', { control: true, shift: true }), false)).toBeNull()
    expect(tabKeyAction(key('F4', { alt: true }), false)).toBeNull()
    expect(tabKeyAction(key('F4', { control: true, shift: true }), false)).toBeNull()
  })

  it('acts on keyDown only, and ignores Win/Super or AltGr chords', () => {
    expect(tabKeyAction(key('Tab', { control: true, type: 'keyUp' }), false)).toBeNull()
    expect(tabKeyAction(key('Tab', { control: true, meta: true }), false)).toBeNull()
    expect(tabKeyAction(key('Tab', { control: true, alt: true }), false)).toBeNull()
  })
})
