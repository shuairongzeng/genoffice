import { describe, expect, it } from 'vitest'
import { LANGS } from '@genoffice/i18n'
import {
  AI_REPLY_STYLES,
  DEFAULT_AI_PANEL_PREFS,
  isAiReplyStyle,
  normalizeAiPanelPrefs,
  toneDirective,
} from '../src/ai-panel-prefs'
import { AI_REPLY_STYLE_LABELS } from '../src/ai-reply-style'
import {
  aiReplyStyleSuffix,
  applyAiPanelPrefs,
  registerAiPanelPrefsWriter,
  setAiPanelReplyStyle,
  useAiPanelPrefs,
} from '../src/ai-panel-prefs-store'

describe('AI reply style preference', () => {
  it('defaults to default and rejects malformed values', () => {
    expect(DEFAULT_AI_PANEL_PREFS.replyStyle).toBe('default')
    expect(normalizeAiPanelPrefs({}).replyStyle).toBe('default')
    expect(normalizeAiPanelPrefs({ replyStyle: 'sarcastic' }).replyStyle).toBe('default')
    expect(normalizeAiPanelPrefs({ replyStyle: null }).replyStyle).toBe('default')
    expect(normalizeAiPanelPrefs({ replyStyle: 123 }).replyStyle).toBe('default')
    expect(normalizeAiPanelPrefs({ replyStyle: 'humorous' }).replyStyle).toBe('humorous')
    expect(normalizeAiPanelPrefs({ replyStyle: 'professional' }).replyStyle).toBe('professional')
    expect(isAiReplyStyle('humorous')).toBe(true)
    expect(isAiReplyStyle('sarcastic')).toBe(false)
    expect(AI_REPLY_STYLES).toEqual(['default', 'humorous', 'professional'])
  })

  it('only adds a suffix for non-default styles and guards tool output', () => {
    expect(toneDirective('default')).toBe('')
    for (const style of ['humorous', 'professional'] as const) {
      const directive = toneDirective(style)
      expect(directive).toContain('Only the reply’s voice changes')
      expect(directive).toContain('never alter tool calls, document edits')
    }
    expect(toneDirective('humorous')).toContain('witty')
    expect(toneDirective('professional')).toContain('formal')
  })

  it('appends the active style to a base systemSuffix', () => {
    applyAiPanelPrefs({ replyStyle: 'default' })
    expect(aiReplyStyleSuffix(() => 'LANG')).toBe('LANG')
    applyAiPanelPrefs({ replyStyle: 'professional' })
    expect(aiReplyStyleSuffix(() => 'LANG')).toBe(`LANG${toneDirective('professional')}`)
    applyAiPanelPrefs({ replyStyle: 'default' })
  })

  it('keeps the newest choice across rapid reply-style switches with out-of-order responses', async () => {
    const resolvers: Array<(value: unknown) => void> = []
    registerAiPanelPrefsWriter(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    applyAiPanelPrefs({ replyStyle: 'default' })
    const p1 = setAiPanelReplyStyle('humorous')
    const p2 = setAiPanelReplyStyle('professional')
    // Older in-flight response arrives after newer choice
    resolvers[0]?.({ replyStyle: 'humorous' })
    await p1
    expect(aiReplyStyleSuffix(() => '')).toBe(toneDirective('professional'))
    resolvers[1]?.({ replyStyle: 'professional' })
    await p2
    expect(aiReplyStyleSuffix(() => '')).toBe(toneDirective('professional'))
    expect(typeof useAiPanelPrefs).toBe('function')
    // Reset cleanly
    registerAiPanelPrefsWriter(async () => ({ replyStyle: 'default' }))
    applyAiPanelPrefs({ replyStyle: 'default' })
  })

  it('reverts on latest write failure without letting stale failure revert newer choice', async () => {
    const rejectors: Array<(err: Error) => void> = []
    registerAiPanelPrefsWriter(
      () =>
        new Promise((_resolve, reject) => {
          rejectors.push(reject)
        }),
    )
    applyAiPanelPrefs({ replyStyle: 'default' })
    const p1 = setAiPanelReplyStyle('humorous')
    const p2 = setAiPanelReplyStyle('professional')
    rejectors[0]?.(new Error('stale failure'))
    await p1
    expect(aiReplyStyleSuffix(() => '')).toBe(toneDirective('professional'))
    rejectors[1]?.(new Error('latest failure'))
    await p2
    expect(aiReplyStyleSuffix(() => '')).toBe(toneDirective('humorous'))
    applyAiPanelPrefs({ replyStyle: 'default' })
  })

  it('has compact labels for exactly the 21 supported UI languages (no tr/hu)', () => {
    expect(Object.keys(AI_REPLY_STYLE_LABELS).sort()).toEqual([...LANGS].sort())
    expect(LANGS).toHaveLength(21)
    expect(Object.hasOwn(AI_REPLY_STYLE_LABELS, 'tr')).toBe(false)
    expect(Object.hasOwn(AI_REPLY_STYLE_LABELS, 'hu')).toBe(false)
    for (const lang of LANGS) {
      const labels = AI_REPLY_STYLE_LABELS[lang]
      expect(labels.title.length).toBeGreaterThan(0)
      for (const style of AI_REPLY_STYLES) expect(labels[style].length).toBeGreaterThan(0)
    }
  })
})
