/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  highlightSegments,
  MAX_QUERY_LENGTH,
  normalizeForSearch,
  parsePaletteQuery,
  rankItems,
  recencyBoost,
  scoreItem,
  scoreMatch,
  shortcutForRow,
  type RankableItem,
} from '../src/renderer/src/command-palette-ranker'
import { COMMAND_PALETTE_STRINGS } from '../src/renderer/src/command-palette-strings'
import { CommandPalette } from '../src/renderer/src/CommandPalette'
import {
  createButlerRouteProvider,
  createHelpTopicsProvider,
  createKbProvider,
  createStarredProvider,
  createTodosProvider,
  createWorkflowsProvider,
  mergePaletteRows,
  type PaletteContext,
  type PaletteProvider,
} from '../src/renderer/src/palette-providers'
import type { HomeApi, RecentEntry, TodoItem } from '../src/shared/home-api'

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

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
] as const

describe('command-palette-strings locales invariant', () => {
  it('defines strictly the 21 supported locales with zero tr/hu and complete keys', () => {
    const keys = Object.keys(COMMAND_PALETTE_STRINGS).sort()
    expect(keys).toEqual([...EXPECTED_21_LOCALES])
    expect(keys).not.toContain('tr')
    expect(keys).not.toContain('hu')

    const enKeys = Object.keys(COMMAND_PALETTE_STRINGS.en).sort()
    for (const lang of EXPECTED_21_LOCALES) {
      expect(Object.keys(COMMAND_PALETTE_STRINGS[lang]).sort()).toEqual(enKeys)
      for (const k of enKeys) {
        const val = COMMAND_PALETTE_STRINGS[lang][k as keyof typeof COMMAND_PALETTE_STRINGS.en]
        expect(typeof val).toBe('string')
        expect(val.trim().length).toBeGreaterThan(0)
      }
    }
  })
})

describe('command-palette-ranker core & adversarial inputs', () => {
  it('parses > prefix directly into AI Butler mode and clamps 10,000-char payloads', () => {
    expect(parsePaletteQuery('> summarize Q3')).toMatchObject({
      mode: 'butler',
      text: 'summarize Q3',
      truncated: false,
    })
    expect(parsePaletteQuery('   >')).toMatchObject({
      mode: 'butler',
      text: '',
    })

    const huge = `> ${'a'.repeat(10_000)}`
    const parsed = parsePaletteQuery(huge)
    expect(parsed.mode).toBe('butler')
    expect(parsed.truncated).toBe(true)
    expect(parsed.text.length).toBe(MAX_QUERY_LENGTH)
  })

  it('treats all regex metacharacters as safe literals without throwing', () => {
    const nasty = '.*+?^${}()|[]\\test'
    const item: RankableItem = { id: '1', title: `file ${nasty} end` }
    const hit = scoreItem(nasty, item)
    expect(hit).not.toBeNull()
    expect(['substring', 'word-prefix']).toContain(hit!.matchKind)
    expect(() => scoreMatch('((((', 'abc')).not.toThrow()
    expect(scoreMatch('[unclosed', 'abc')).toBeNull()
  })

  it('handles emoji, RTL, null bytes, combining diacritics, and CJK safely', () => {
    expect(normalizeForSearch('Cafe\u0301\u0000\u200F')).toBe('cafe')
    expect(scoreItem('🚀', { id: 'e', title: 'Launch 🚀 Plan' })).not.toBeNull()
    expect(scoreItem('بحث', { id: 'r', title: 'بحث الملفات' })).not.toBeNull()
    expect(scoreItem('表格', { id: 'c', title: '新建表格', detail: 'AI Sheets · xlsx' })).not.toBeNull()
    expect(scoreItem('表格', { id: 'm', title: '新建文档', detail: 'AI Docs · docx' })).toBeNull()
    // Pinyin alias support for Chinese suite actions
    expect(scoreItem('wendang', { id: 'p1', title: '新建文档' })?.matchKind).toBe('pinyin')
    expect(scoreItem('biaoge', { id: 'p2', title: '新建表格' })?.matchKind).toBe('pinyin')
    expect(scoreItem('baiban', { id: 'p3', title: '新建白板' })?.matchKind).toBe('pinyin')
    expect(scoreItem('zsk', { id: 'p4', title: '知识库' })?.matchKind).toBe('pinyin')
  })

  it('tolerates bounded typos on Latin queries without matching unrelated strings', () => {
    const docItem: RankableItem = { id: '1', title: 'New spreadsheet' }
    expect(['subsequence', 'typo']).toContain(scoreItem('spredsheet', docItem)?.matchKind)
    expect(scoreItem('spreadhseet', docItem)?.matchKind).toBe('typo')
    expect(scoreItem('zzzzzzzz', docItem)).toBeNull()
  })

  it('applies logarithmic recency boost and resolves shortcut hints safely', () => {
    const now = 1_700_000_000_000
    const recent = recencyBoost(now - 60_000, now)
    const old = recencyBoost(now - 30 * 24 * 3_600_000, now)
    expect(recent).toBeGreaterThan(old)
    expect(recencyBoost(undefined, now)).toBe(0)
    expect(shortcutForRow('command:docs:save')).toBe('Ctrl+S')
    expect(shortcutForRow('create:terminal')).toBe('Ctrl+`')
    // Prototype property guard (constructor / __proto__ / toString must never leak).
    expect(shortcutForRow('constructor')).toBe('')
    expect(shortcutForRow('__proto__')).toBe('')
    expect(shortcutForRow('toString')).toBe('')
    expect(shortcutForRow('command:constructor')).toBe('')
  })

  it('splits safe JSX highlight segments with merged ranges', () => {
    expect(highlightSegments('spreadsheet', [[0, 3], [2, 6]])).toEqual([
      { text: 'spread', match: true },
      { text: 'sheet', match: false },
    ])
    expect(highlightSegments('abc', [[-5, 99]])).toEqual([{ text: 'abc', match: true }])
  })

  it('rejects wildly sparse subsequences in long URL-like filenames', () => {
    const noisy: RankableItem = {
      id: 'noisy',
      title: 'src=http___ci.xiaohongshu.com_82aef955-6bf7-0e86-5b7e-495a02fd6f52_imageView2_2_w_1080_format_jpg.webp',
    }
    expect(scoreItem('sheet', noisy)).toBeNull()
    expect(scoreItem('nssh', { id: 'ok', title: 'New spreadsheet' })).not.toBeNull()
  })

  it('ranks a 5,000-item catalog within 16ms p95 latency budget', () => {
    const now = 1_700_000_000_000
    const catalog: RankableItem[] = Array.from({ length: 5000 }, (_, i) => ({
      id: `item:${i}`,
      title: `Quarterly Report ${i} ${i % 7 === 0 ? 'Budget' : 'Summary'}.docx`,
      detail: `C:\\Workspace\\Project-${i % 40}\\Archive`,
      keywords: ['docx', 'report', i % 5 === 0 ? 'finance' : 'ops'],
      recencyMs: now - i * 60_000,
    }))

    // Warm-up pass
    rankItems('budget', catalog, { limit: 50, nowMs: now })

    const samples: number[] = []
    for (let r = 0; r < 20; r++) {
      const t0 = performance.now()
      const res = rankItems(r % 2 === 0 ? 'budget' : 'budgte', catalog, { limit: 50, nowMs: now })
      const elapsed = performance.now() - t0
      samples.push(elapsed)
      expect(res.length).toBeGreaterThan(0)
      expect(res.length).toBeLessThanOrEqual(50)
    }
    samples.sort((a, b) => a - b)
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!
    expect(p95).toBeLessThan(16)
  })
})

describe('unified palette providers & stale cancellation', () => {
  const baseCtx = (over: Partial<PaletteContext> = {}): PaletteContext => ({
    strings: COMMAND_PALETTE_STRINGS.en,
    lang: 'en',
    recents: [],
    starred: [],
    todos: [],
    skills: [],
    plugins: [],
    onAskAi: () => {},
    openSettings: () => {},
    ...over,
  })

  it('routes > prefix directly to AI Butler callback', () => {
    const asked: string[] = []
    const rows = createButlerRouteProvider().getRows(
      '> prepare Q4 brief',
      baseCtx({ onAskButler: (q) => asked.push(q) }),
    ) as { title: string; run: () => void }[]
    expect(rows).toHaveLength(1)
    expect(rows[0]!.title).toBe('Ask AI Butler: prepare Q4 brief')
    rows[0]!.run()
    expect(asked).toEqual(['prepare Q4 brief'])
  })

  it('supports starred files, desktop todos toggle, and built-in workflows', () => {
    const entry: RecentEntry = {
      path: 'C:\\Work\\star.xlsx',
      name: 'star.xlsx',
      ext: 'xlsx',
      mtimeMs: Date.now(),
      sizeBytes: 123,
      starred: true,
    }
    expect(createStarredProvider().getRows('star', baseCtx({ starred: [entry] }))).toHaveLength(1)

    const toggled: string[] = []
    const todo: TodoItem = { id: 't1', text: 'Send invoice', done: false }
    const todoRows = createTodosProvider().getRows(
      'invoice',
      baseCtx({ todos: [todo], onToggleTodo: (id) => toggled.push(id) }),
    ) as { run: () => void }[]
    expect(todoRows).toHaveLength(1)
    todoRows[0]!.run()
    expect(toggled).toEqual(['t1'])

    const workflows: string[] = []
    const wfRows = createWorkflowsProvider().getRows(
      'sanitize',
      baseCtx({ onOpenWorkflow: (id) => workflows.push(id) }),
    ) as { id: string; run: () => void }[]
    expect(wfRows.some((r) => r.id === 'workflow:batch-doc-sanitize')).toBe(true)
    wfRows[0]!.run()
    expect(workflows).toEqual(['batch-doc-sanitize'])
  })

  it('handles failed/missing KB source and cancels stale async KB queries', async () => {
    vi.useFakeTimers()
    try {
      const failingKb = createKbProvider({
        debounceMs: 50,
        search: async () => {
          throw new Error('KB offline')
        },
      })
      const pFail = failingKb.getRows('alpha', baseCtx())
      await vi.advanceTimersByTimeAsync(60)
      await expect(pFail).resolves.toEqual([])

      const resolvers: Array<(hits: { path: string; name: string; ext: string; snippet: string }[]) => void> = []
      const kb = createKbProvider({
        debounceMs: 20,
        search: () =>
          new Promise((resolve) => {
            resolvers.push(resolve)
          }),
      })
      const p1 = kb.getRows('old', baseCtx())
      await vi.advanceTimersByTimeAsync(25)
      const p2 = kb.getRows('new', baseCtx())
      await vi.advanceTimersByTimeAsync(25)
      expect(resolvers).toHaveLength(2)
      resolvers[1]!([{ path: 'C:\\KB\\new.md', name: 'new.md', ext: 'md', snippet: 'fresh' }])
      resolvers[0]!([{ path: 'C:\\KB\\old.md', name: 'old.md', ext: 'md', snippet: 'stale' }])
      await expect(p1).resolves.toEqual([])
      const fresh = await p2
      expect(fresh.map((r) => r.id)).toEqual(['kb:C:\\KB\\new.md'])
      kb.dispose?.()

      // Remounting with the same query after dispose() must re-query cleanly.
      let kbCalls = 0
      const kbRemount = createKbProvider({
        debounceMs: 10,
        search: async () => {
          kbCalls += 1
          return [{ path: 'C:\\KB\\alpha.md', name: 'alpha.md', ext: 'md', snippet: 'fresh' }]
        },
      })
      const firstAfter = kbRemount.getRows('alpha', baseCtx())
      kbRemount.dispose?.()
      await expect(firstAfter).resolves.toEqual([])
      const secondAfter = kbRemount.getRows('alpha', baseCtx())
      await vi.advanceTimersByTimeAsync(20)
      const remounted = await secondAfter
      expect(kbCalls).toBe(1)
      expect(remounted.map((r) => r.id)).toEqual(['kb:C:\\KB\\alpha.md'])
      kbRemount.dispose?.()
    } finally {
      vi.useRealTimers()
    }
  })

  it('dedupes Windows paths case- and separator-insensitively and clamps help query tokens', async () => {
    const merged = mergePaletteRows([
      {
        priority: 20,
        rows: [
          {
            id: 'r1',
            group: 'recent',
            title: 'A.docx',
            detail: 'C:\\Docs',
            icon: { kind: 'file', ext: 'docx' },
            missing: false,
            chip: '',
            path: 'C:\\Docs\\A.docx',
            run: () => {},
          },
        ],
      },
      {
        priority: 30,
        rows: [
          {
            id: 'f1',
            group: 'files',
            title: 'a.docx',
            detail: 'c:/docs',
            icon: { kind: 'file', ext: 'docx' },
            missing: false,
            chip: '',
            path: 'c:/docs//a.docx',
            run: () => {},
          },
        ],
      },
    ])
    expect(merged.map((r) => r.id)).toEqual(['f1'])

    const hugeTokens = 'a '.repeat(5000)
    const helpRows = await createHelpTopicsProvider().getRows(hugeTokens, baseCtx())
    expect(Array.isArray(helpRows)).toBe(true)
  })
})

describe('CommandPalette IME, focus trap, focus restoration, and idempotency', () => {
  let host: HTMLDivElement
  let root: Root
  let triggerBtn: HTMLButtonElement

  beforeEach(() => {
    host = document.createElement('div')
    triggerBtn = document.createElement('button')
    triggerBtn.textContent = 'Open'
    document.body.append(triggerBtn, host)
    triggerBtn.focus()
    root = createRoot(host)
    ;(window as { aiOffice?: HomeApi }).aiOffice = {
      recents: async () => ({ entries: [], total: 0, totalAll: 0 }),
      starred: async () => ({ entries: [], total: 0, totalAll: 0 }),
      todosList: async () => [],
      skillsList: async () => [],
      pluginsList: async () => [],
    } as unknown as HomeApi
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
    triggerBtn.remove()
  })

  it('guards Enter and Escape during IME composition and respects defaultPrevented', async () => {
    const runs: string[] = []
    let closes = 0
    const provider: PaletteProvider = {
      id: 'test',
      priority: 1,
      getRows: () => [
        {
          id: 'test:1',
          group: 'create',
          title: 'Action 1',
          detail: '',
          icon: { kind: 'command' },
          missing: false,
          chip: '',
          run: () => runs.push('one'),
        },
      ],
    }

    await act(async () => {
      root.render(
        createElement(CommandPalette, {
          lang: 'en',
          providers: [provider],
          onClose: () => {
            closes += 1
          },
        }),
      )
    })

    const inputEl = host.querySelector<HTMLInputElement>('.cmd-input')!
    await act(async () => {
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
      const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      prevented.preventDefault()
      inputEl.dispatchEvent(prevented)
    })
    expect(runs).toEqual([])
    expect(closes).toBe(0)
  })

  it('guarantees double-Enter launches only once and restores focus on close', async () => {
    const runs: string[] = []
    let closes = 0
    const provider: PaletteProvider = {
      id: 'test',
      priority: 1,
      getRows: () => [
        {
          id: 'test:1',
          group: 'create',
          title: 'Launch Once',
          detail: '',
          icon: { kind: 'command' },
          missing: false,
          chip: '',
          run: () => runs.push('launched'),
        },
      ],
    }

    await act(async () => {
      root.render(
        createElement(CommandPalette, {
          lang: 'en',
          providers: [provider],
          onClose: () => {
            closes += 1
          },
        }),
      )
    })

    const inputEl = host.querySelector<HTMLInputElement>('.cmd-input')!
    expect(document.activeElement).toBe(inputEl)

    await act(async () => {
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      inputEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(runs).toEqual(['launched'])
    expect(closes).toBe(1)

    await act(async () => {
      root.unmount()
    })
    expect(document.activeElement).toBe(triggerBtn)
  })
})
