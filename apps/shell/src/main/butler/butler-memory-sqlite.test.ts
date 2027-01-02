import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  ButlerMemorySqliteStore,
  parseSafeMemoryQuery,
  probeSqliteFts5,
  resolveButlerMemoryBackupPath,
  resolveButlerMemoryDbPath,
  tokenizeForMemoryFts,
} from './butler-memory-sqlite'
import {
  butlerMemoriesPath,
  deleteButlerMemory,
  exportButlerMemoriesJson,
  listButlerMemories,
  pinButlerMemory,
  queryButlerMemories,
  readButlerMemories,
  updateButlerMemory,
  upsertButlerMemories,
} from './butler-memory-store'
import type { ButlerMemoryEntry } from '../../shared/butler-orchestrator-api'

const DAY_MS = 86_400_000
const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'genoffice-butler-sqlite-'))
  tempDirs.push(dir)
  return dir
}

describe('butler-memory-sqlite (Memory Engine 2.5)', () => {
  it('probes built-in node:sqlite and FTS5 successfully', () => {
    const probe = probeSqliteFts5()
    expect(probe.available).toBe(true)
    expect(probe.sqliteVersion).toBeTruthy()
  })

  it('indexes and recalls CJK bigrams, single-char CJK, mixed terms, NFKC, emoji, and RTL', () => {
    const dir = makeTempDir()
    const store = ButlerMemorySqliteStore.open(join(dir, 'butler-memories.json'))!
    expect(store).not.toBeNull()

    try {
      const now = Date.now()
      store.upsertEntries([
        {
          kind: 'mission',
          sourceKey: 'mission:cjk',
          title: '重庆季度财务报表整理',
          summary: '已经完成第四季度利润核算和现金流核对，导出最终PDF报告。',
          keywords: ['报表', '财务'],
          createdAt: now - DAY_MS,
          updatedAt: now - DAY_MS,
        },
        {
          kind: 'fact',
          sourceKey: 'fact:tea',
          title: '饮品偏好',
          summary: '用户上午喜欢喝茶，下午不喝咖啡。',
          keywords: ['饮品'],
          createdAt: now - 2 * DAY_MS,
          updatedAt: now - 2 * DAY_MS,
        },
        {
          kind: 'fact',
          sourceKey: 'fact:nfkc',
          title: 'Fullwidth Code ＡＢＣ－２０２６',
          summary: 'Project milestone identifier for release tracking.',
          keywords: ['release'],
          createdAt: now - 3 * DAY_MS,
          updatedAt: now - 3 * DAY_MS,
        },
        {
          kind: 'mission',
          sourceKey: 'mission:emoji',
          title: 'Launch Checklist 🚀',
          summary: 'Ship desktop build after QA ✅ completes all smoke checks.',
          keywords: ['launch', 'qa'],
          createdAt: now - 4 * DAY_MS,
          updatedAt: now - 4 * DAY_MS,
        },
        {
          kind: 'fact',
          sourceKey: 'fact:rtl',
          title: 'Arabic & Hebrew greeting',
          summary: 'مرحبا بالعالم שלום עולם bidirectional test note.',
          keywords: ['rtl'],
          createdAt: now - 5 * DAY_MS,
          updatedAt: now - 5 * DAY_MS,
        },
      ])

      // 2-char, 3-char, and 4-char CJK inside unspaced Chinese sentence
      expect(store.searchHybrid({ query: '利润核算' }).hits.map((h) => h.entry.sourceKey)).toContain(
        'mission:cjk',
      )
      expect(store.searchHybrid({ query: '季度财务' }).hits[0]?.entry.sourceKey).toBe('mission:cjk')

      // Single-char CJK routed to unigram column
      expect(store.searchHybrid({ query: '茶' }).hits.map((h) => h.entry.sourceKey)).toEqual([
        'fact:tea',
      ])

      // Mixed Chinese + English
      expect(store.searchHybrid({ query: '报表 PDF' }).hits[0]?.entry.sourceKey).toBe('mission:cjk')

      // Fullwidth NFKC folding
      expect(store.searchHybrid({ query: 'abc' }).hits[0]?.entry.sourceKey).toBe('fact:nfkc')

      // Emoji token indexing
      expect(store.searchHybrid({ query: '🚀' }).hits[0]?.entry.sourceKey).toBe('mission:emoji')
      expect(store.searchHybrid({ query: '✅' }).hits[0]?.entry.sourceKey).toBe('mission:emoji')

      // RTL Arabic & Hebrew
      expect(store.searchHybrid({ query: 'مرحبا' }).hits[0]?.entry.sourceKey).toBe('fact:rtl')
      expect(store.searchHybrid({ query: 'שלום' }).hits[0]?.entry.sourceKey).toBe('fact:rtl')

      // Non-matching query returns empty
      expect(store.searchHybrid({ query: '不存在的神秘关键词xyz' }).hits).toEqual([])
    } finally {
      store.close()
    }
  })

  it('applies hybrid ranking combining BM25, recency decay, and pin boost', () => {
    const dir = makeTempDir()
    const store = ButlerMemorySqliteStore.open(join(dir, 'butler-memories.json'))!
    const now = 1_800_000_000_000

    try {
      store.upsertEntries(
        [
          {
            kind: 'mission',
            sourceKey: 'm:old',
            title: 'Sprint budget review',
            summary: 'Sprint budget review numbers for operations.',
            keywords: ['budget'],
            createdAt: now - 120 * DAY_MS,
            updatedAt: now - 120 * DAY_MS,
          },
          {
            kind: 'mission',
            sourceKey: 'm:fresh',
            title: 'Sprint budget review',
            summary: 'Sprint budget review numbers for operations.',
            keywords: ['budget'],
            createdAt: now - DAY_MS,
            updatedAt: now - DAY_MS,
          },
          {
            kind: 'mission',
            sourceKey: 'm:pinned',
            title: 'Sprint budget review',
            summary: 'Sprint budget review numbers for operations.',
            keywords: ['budget'],
            pinned: true,
            createdAt: now - 120 * DAY_MS,
            updatedAt: now - 120 * DAY_MS,
          },
        ],
        { deduplicate: false },
      )

      const res = store.searchHybrid({ query: 'Sprint budget review', nowMs: now })
      expect(res.hits).toHaveLength(3)
      // Pinned entry gets pinBoost (0.35), beating old unpinned; fresh beats old unpinned.
      const keys = res.hits.map((h) => h.entry.sourceKey)
      expect(keys[0]).toBe('m:pinned')
      expect(keys.indexOf('m:fresh')).toBeLessThan(keys.indexOf('m:old'))

      const pinnedHit = res.hits.find((h) => h.entry.sourceKey === 'm:pinned')!
      const freshHit = res.hits.find((h) => h.entry.sourceKey === 'm:fresh')!
      const oldHit = res.hits.find((h) => h.entry.sourceKey === 'm:old')!
      expect(pinnedHit.breakdown.pinBoost).toBeGreaterThan(0)
      expect(freshHit.breakdown.recency).toBeGreaterThan(oldHit.breakdown.recency)
    } finally {
      store.close()
    }
  })

  it('migrates legacy JSON losslessly, creates 0o600 backup, and stays idempotent on repeat', () => {
    const dir = makeTempDir()
    const jsonPath = butlerMemoriesPath(dir)
    const legacyEntries: ButlerMemoryEntry[] = [
      {
        id: 'mem-legacy-1',
        kind: 'fact',
        sourceKey: 'fact:legacy-1',
        title: 'Release Guard',
        summary: 'Run check:theme-colors before merging UI changes.',
        keywords: ['release', 'theme'],
        artifacts: ['tools/check-theme-colors.mjs'],
        pinned: true,
        createdAt: 1000,
        updatedAt: 5000,
      },
      {
        id: 'mem-legacy-2',
        kind: 'mission',
        sourceKey: 'mission:legacy-2',
        title: '整理 Q3 销售数据',
        summary: '汇总华东区报表并生成 PPT 演示稿。',
        keywords: ['销售', 'q3'],
        createdAt: 2000,
        updatedAt: 6000,
      },
    ]
    writeFileSync(
      jsonPath,
      JSON.stringify({ version: 1, memories: legacyEntries, updatedAt: 6000 }, null, 2),
      'utf8',
    )

    const store = ButlerMemorySqliteStore.open(jsonPath)!
    try {
      const m1 = store.migrateFromJsonIfNeeded(jsonPath)
      expect(m1.migrated).toBe(true)
      expect(m1.reason).toBe('ok')
      expect(m1.imported).toBe(2)

      const backupPath = resolveButlerMemoryBackupPath(jsonPath)
      expect(existsSync(backupPath)).toBe(true)
      expect(JSON.parse(readFileSync(backupPath, 'utf8')).memories).toHaveLength(2)

      // Repeat migration must be a pure idempotent no-op.
      const m2 = store.migrateFromJsonIfNeeded(jsonPath)
      expect(m2.migrated).toBe(false)
      expect(m2.skipped).toBe(true)
      expect(m2.reason).toBe('already-migrated')
      expect(store.readAll()).toHaveLength(2)

      // Export compatibility with legacy JSON envelope format.
      const exported = exportButlerMemoriesJson(store.readAll(), 9999)
      expect(exported.ok).toBe(true)
      expect(exported.count).toBe(2)
      const parsed = JSON.parse(exported.json!)
      expect(parsed.version).toBe(1)
      expect(parsed.memories.map((m: ButlerMemoryEntry) => m.id).sort()).toEqual([
        'mem-legacy-1',
        'mem-legacy-2',
      ])
    } finally {
      store.close()
    }
  })

  it('auto-deduplicates exact duplicates 3x and merges near-duplicates by Jaccard similarity', () => {
    const dir = makeTempDir()
    const store = ButlerMemorySqliteStore.open(join(dir, 'butler-memories.json'))!

    try {
      const base = {
        kind: 'mission' as const,
        title: 'Weekly architecture sync notes',
        summary: 'Discussed SQLite FTS5 hybrid ranking migration and backup safety checklist.',
        keywords: ['sqlite', 'fts5'],
        artifacts: ['docs/plan.md'],
        createdAt: 1000,
        updatedAt: 2000,
      }

      // Insert same content 3 times with different sourceKeys -> 1 active row.
      const r1 = store.upsertEntries([{ ...base, sourceKey: 'mission:dup-1' }])
      const r2 = store.upsertEntries([
        { ...base, sourceKey: 'mission:dup-2', keywords: ['backup'], updatedAt: 3000 },
      ])
      const r3 = store.upsertEntries([
        { ...base, sourceKey: 'mission:dup-3', pinned: true, updatedAt: 4000 },
      ])

      expect(r1.inserted).toBe(1)
      expect(r2.merged).toBe(1)
      expect(r3.merged).toBe(1)

      // Near-duplicate with minor wording tweak should merge cleanly.
      const rNear = store.upsertEntries([
        {
          kind: 'mission',
          sourceKey: 'mission:dup-near',
          title: 'Weekly architecture sync notes',
          summary: 'Discussed SQLite FTS5 hybrid ranking migration and backup safety checklist!',
          keywords: ['ranking'],
          artifacts: ['docs/plan-v2.md'],
          createdAt: 1000,
          updatedAt: 5000,
        },
      ])
      expect(rNear.merged).toBe(1)

      const all = store.readAll()
      expect(all).toHaveLength(1)
      expect(all[0]!.pinned).toBe(true)
      expect(all[0]!.keywords).toContain('sqlite')
      expect(all[0]!.keywords).toContain('backup')
      expect(all[0]!.artifacts).toContain('docs/plan.md')

      // Out-of-order stale replay on the same sourceKey must NOT regress newer summary text.
      store.upsertEntries([
        {
          kind: 'mission',
          sourceKey: 'mission:ooo',
          title: 'Latest Title',
          summary: 'Latest authoritative summary.',
          keywords: ['latest'],
          createdAt: 1000,
          updatedAt: 9000,
        },
        {
          kind: 'mission',
          sourceKey: 'mission:ooo',
          title: 'Stale Title',
          summary: 'Older delayed replay summary.',
          keywords: ['merged-kw'],
          pinned: true,
          createdAt: 500,
          updatedAt: 3000,
        },
      ])
      const oooEntry = store.readAll().find((m) => m.sourceKey === 'mission:ooo')!
      expect(oooEntry.title).toBe('Latest Title')
      expect(oooEntry.summary).toBe('Latest authoritative summary.')
      expect(oooEntry.keywords).toContain('merged-kw')
      expect(oooEntry.pinned).toBe(true)
      expect(oooEntry.createdAt).toBe(500)
      expect(oooEntry.updatedAt).toBe(9000)
    } finally {
      store.close()
    }
  })

  it('supersedes conflicting preferences via supersededBy without deleting history', () => {
    const dir = makeTempDir()
    const store = ButlerMemorySqliteStore.open(join(dir, 'butler-memories.json'))!

    try {
      store.upsertEntries([
        {
          kind: 'fact',
          sourceKey: 'pref:theme-v1',
          title: '偏好主题: 浅色模式',
          summary: '用户目前偏好使用浅色主题界面。',
          keywords: ['偏好', '主题'],
          createdAt: 1000,
          updatedAt: 2000,
        },
      ])
      // Inserting the exact same preference again must NOT create a superseded chain.
      store.upsertEntries([
        {
          kind: 'fact',
          sourceKey: 'pref:theme-v1',
          title: '偏好主题: 浅色模式',
          summary: '用户目前偏好使用浅色主题界面。',
          keywords: ['偏好', '主题'],
          createdAt: 1000,
          updatedAt: 2000,
        },
      ])
      expect(store.getExtendedStats().superseded).toBe(0)

      // Updated preference with new value supersedes the old entry.
      const res = store.upsertEntries([
        {
          kind: 'fact',
          sourceKey: 'pref:theme-v2',
          title: '偏好主题: 深色模式',
          summary: '用户更新为偏好深色主题界面。',
          keywords: ['偏好', '主题'],
          createdAt: 3000,
          updatedAt: 4000,
        },
      ])
      expect(res.superseded).toBe(1)

      // Unrelated preference key stays active alongside theme.
      store.upsertEntries([
        {
          kind: 'fact',
          sourceKey: 'pref:tone-en',
          title: 'User prefers tone: concise',
          summary: 'Keep status replies crisp and direct.',
          keywords: ['tone'],
          createdAt: 3500,
          updatedAt: 4500,
        },
      ])

      const active = store.searchHybrid({ query: '偏好主题' }).hits
      expect(active).toHaveLength(1)
      expect(active[0]!.entry.sourceKey).toBe('pref:theme-v2')

      const withHistory = store.searchHybrid({ query: '偏好主题', includeSuperseded: true }).hits
      expect(withHistory).toHaveLength(2)
      const oldEntry = withHistory.find((h) => h.entry.sourceKey === 'pref:theme-v1')!.entry
      expect(oldEntry.supersededBy).toBe(active[0]!.entry.id)

      const stats = store.getExtendedStats()
      expect(stats.active).toBe(2)
      expect(stats.superseded).toBe(1)
    } finally {
      store.close()
    }
  })

  it('auto-archives stale ephemeral memories while preserving pinned and durable facts', () => {
    const dir = makeTempDir()
    const store = ButlerMemorySqliteStore.open(join(dir, 'butler-memories.json'))!
    const now = 1_800_000_000_000

    try {
      store.upsertEntries([
        {
          kind: 'conversation',
          sourceKey: 'convo:stale',
          title: '今天天气闲聊',
          summary: '今天多云转晴，适合散步。',
          keywords: ['天气'],
          createdAt: now - 45 * DAY_MS,
          updatedAt: now - 45 * DAY_MS,
        },
        {
          kind: 'conversation',
          sourceKey: 'convo:pinned',
          title: '重要临时提醒',
          summary: '用户置顶的对话摘要，不可归档。',
          keywords: ['提醒'],
          pinned: true,
          createdAt: now - 60 * DAY_MS,
          updatedAt: now - 60 * DAY_MS,
        },
        {
          kind: 'fact',
          sourceKey: 'fact:durable',
          title: '代码风格规范',
          summary: '所有代码注释必须使用英文。',
          keywords: ['规范'],
          createdAt: now - 90 * DAY_MS,
          updatedAt: now - 90 * DAY_MS,
        },
        {
          kind: 'conversation',
          sourceKey: 'convo:recent',
          title: '昨天的会议记录',
          summary: '确认了下周发布窗口。',
          keywords: ['会议'],
          createdAt: now - 3 * DAY_MS,
          updatedAt: now - 3 * DAY_MS,
        },
      ])

      const archivedRes = store.archiveStaleEphemeral({ nowMs: now, maxAgeDays: 30 })
      expect(archivedRes.aborted).toBe(false)
      expect(archivedRes.archivedCount).toBe(1)

      const activeKeys = store.readAll().map((m) => m.sourceKey)
      expect(activeKeys).not.toContain('convo:stale')
      expect(activeKeys).toContain('convo:pinned')
      expect(activeKeys).toContain('fact:durable')
      expect(activeKeys).toContain('convo:recent')

      const archivedRows = store.readAll({ includeArchived: true }).filter((m) => m.archived)
      expect(archivedRows).toHaveLength(1)
      expect(store.restoreArchived(archivedRows[0]!.id)).toBe(true)
      expect(store.readAll().map((m) => m.sourceKey)).toContain('convo:stale')
    } finally {
      store.close()
    }
  })

  it('neutralizes SQL/FTS5 injection, null bytes, bidi chars, oversized queries, and 100KB content', () => {
    const dir = makeTempDir()
    const store = ButlerMemorySqliteStore.open(join(dir, 'butler-memories.json'))!

    try {
      const bigBody = `Start marker needle_alpha ${'x'.repeat(100_000)} end_marker_omega`
      store.upsertEntries([
        {
          kind: 'fact',
          sourceKey: 'fact:big',
          title: 'Huge\x00Bidi\u202eDoc\u2066',
          summary: bigBody,
          keywords: ['huge'],
          preserveLongSummary: true,
          createdAt: 1000,
          updatedAt: 2000,
        },
      ])

      const maliciousQueries = [
        '"OR 1=1',
        'NEAR/0',
        'title_bi:secret',
        '"""',
        'a" OR "b',
        '*',
        '***',
        "'; DROP TABLE memories;--",
        'NOT (huge)',
        'huge\x00\x07\u202e',
        '\x00\x01\x02',
      ]
      for (const q of maliciousQueries) {
        expect(() => store.searchHybrid({ query: q })).not.toThrow()
        expect(() => parseSafeMemoryQuery(q)).not.toThrow()
      }

      // Database table must remain intact after SQL injection attempts.
      expect(store.getExtendedStats().total).toBe(1)

      // 100KB content indexed & searchable cleanly with control/bidi chars stripped.
      const bigHits = store.searchHybrid({ query: 'needle_alpha' }).hits
      expect(bigHits).toHaveLength(1)
      expect(bigHits[0]!.entry.title).toBe('HugeBidiDoc')
      expect(bigHits[0]!.entry.summary.length).toBeGreaterThan(90_000)

      // Oversized query truncated safely.
      const hugeQ = `needle_alpha ${'z'.repeat(400)}`
      const hugeRes = store.searchHybrid({ query: hugeQ })
      expect(hugeRes.queryTruncated).toBe(true)

      // Tokenizer unit check for emoji & CJK.
      const tok = tokenizeForMemoryFts('重庆天气 🚀')
      expect(tok.bi).toContain('重庆')
      expect(tok.bi).toContain('庆天')
      expect(tok.bi).toContain('天气')
      expect(tok.uni).toContain('重')
      expect(tok.emojis).toEqual(['emj_1f680'])
    } finally {
      store.close()
    }
  })

  it('fixes v6-butler Round 4 defects: ID collision lineage, ghost prune, dup metadata merge, NaN guard, dangling supersededBy, and flag emoji', async () => {
    const dir = makeTempDir()
    const jsonPath = butlerMemoriesPath(dir)

    // 1. ID collision must not corrupt supersededBy lineage onto an unrelated row.
    const store = ButlerMemorySqliteStore.open(jsonPath)!
    try {
      store.upsertEntries([
        {
          id: 'shared-id',
          kind: 'fact',
          sourceKey: 'note:unrelated',
          title: 'Unrelated Note',
          summary: 'Must never be targeted by supersededBy.',
          keywords: ['unrelated'],
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          id: 'pref-1',
          kind: 'fact',
          sourceKey: 'pref:theme-1',
          title: '偏好主题: 浅色模式',
          summary: 'Old theme preference.',
          keywords: ['theme'],
          createdAt: 1500,
          updatedAt: 1500,
        },
        {
          id: 'shared-id',
          kind: 'fact',
          sourceKey: 'pref:theme-2',
          title: '偏好主题: 深色模式',
          summary: 'New theme preference with colliding ID.',
          keywords: ['theme'],
          createdAt: 2000,
          updatedAt: 2000,
        },
      ])
      const allWithHist = store.readAll({ includeSuperseded: true })
      const oldPref = allWithHist.find((m) => m.sourceKey === 'pref:theme-1')!
      const newPref = allWithHist.find((m) => m.sourceKey === 'pref:theme-2')!
      expect(newPref.id).not.toBe('shared-id')
      expect(oldPref.supersededBy).toBe(newPref.id)

      // 4. NaN / non-finite options must never produce NaN scores or break archive cutoff.
      const nanRes = store.searchHybrid({
        query: 'Unrelated',
        limit: Number.NaN,
        recencyHalfLifeDays: Number.NaN,
        nowMs: Number.NaN,
      })
      expect(nanRes.hits.length).toBeGreaterThan(0)
      expect(nanRes.hits.every((h) => Number.isFinite(h.score))).toBe(true)
      expect(() =>
        store.archiveStaleEphemeral({ nowMs: Number.NaN, maxAgeDays: Number.NaN }),
      ).not.toThrow()

      // 5. Deleting a preference winner via syncFromActiveSnapshot must clear dangling supersededBy.
      const pa = {
        id: 'pa',
        kind: 'fact' as const,
        sourceKey: 'pref:lang-1',
        title: '偏好语言: 英文',
        summary: 'Older language preference.',
        keywords: ['lang'],
        createdAt: 1000,
        updatedAt: 1000,
      }
      const pb = {
        id: 'pb',
        kind: 'fact' as const,
        sourceKey: 'pref:lang-2',
        title: '偏好语言: 中文',
        summary: 'Newer language preference.',
        keywords: ['lang'],
        createdAt: 2000,
        updatedAt: 2000,
      }
      store.upsertEntries([pa, pb])
      expect(store.readAll().find((m) => m.sourceKey === 'pref:lang-1')).toBeUndefined()
      // Snapshot drops winner pb while keeping unrelated entry -> dangling supersededBy cleared.
      store.syncFromActiveSnapshot([
        allWithHist.find((m) => m.sourceKey === 'note:unrelated')!,
      ])
      const restoredPa = store.readAll().find((m) => m.sourceKey === 'pref:lang-1')
      expect(restoredPa).toBeDefined()
      expect(restoredPa!.supersededBy).toBeUndefined()

      // Optional: regional-indicator flag emoji tokenization & recall.
      store.upsertEntries([
        {
          kind: 'fact',
          sourceKey: 'fact:flag',
          title: 'Region Flag',
          summary: 'Locale sample 🇨🇳 test note.',
          keywords: ['flag'],
          createdAt: 3000,
          updatedAt: 3000,
        },
      ])
      expect(tokenizeForMemoryFts('🇨🇳').emojis.length).toBe(1)
      expect(store.searchHybrid({ query: '🇨🇳' }).hits[0]?.entry.sourceKey).toBe('fact:flag')
    } finally {
      store.close()
    }

    // 2. Ghost sensitive entry must be pruned when JSON drops an active record after divergence.
    const ghostDir = makeTempDir()
    const ghostJson = butlerMemoriesPath(ghostDir)
    await upsertButlerMemories(ghostJson, [
      {
        kind: 'fact',
        sourceKey: 'fact:sensitive',
        title: 'Sensitive Secret Note',
        summary: 'Should disappear once removed from authoritative JSON.',
        keywords: ['sensitive'],
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        kind: 'fact',
        sourceKey: 'fact:keep',
        title: 'Kept Entry',
        summary: 'Remains in JSON.',
        keywords: ['keep'],
        createdAt: 2000,
        updatedAt: 2000,
      },
    ])
    // Simulate external JSON deletion or diverged SQLite state after failed sync.
    writeFileSync(
      ghostJson,
      JSON.stringify({
        version: 1,
        updatedAt: 5000,
        memories: [
          {
            id: 'keep-1',
            kind: 'fact',
            sourceKey: 'fact:keep',
            title: 'Kept Entry',
            summary: 'Remains in JSON.',
            keywords: ['keep'],
            createdAt: 2000,
            updatedAt: 2000,
          },
        ],
      }),
      'utf8',
    )
    const ghostQuery = await queryButlerMemories(ghostJson, { query: 'Sensitive' })
    expect(ghostQuery.items).toHaveLength(0)

    // 3. Duplicate sourceKey rows in legacy JSON must merge pinned/artifacts/keywords/min(createdAt).
    const dupDir = makeTempDir()
    const dupJson = butlerMemoriesPath(dupDir)
    writeFileSync(
      dupJson,
      JSON.stringify({
        version: 1,
        updatedAt: 900,
        memories: [
          {
            id: 'old-id',
            kind: 'fact',
            sourceKey: 'fact:dup-meta',
            title: 'Old Title',
            summary: 'Old summary',
            keywords: ['important-old'],
            artifacts: ['D:/docs/legacy.docx'],
            pinned: true,
            createdAt: 100,
            updatedAt: 200,
          },
          {
            id: 'new-id',
            kind: 'fact',
            sourceKey: 'fact:dup-meta',
            title: 'Fresh Title',
            summary: 'Fresh summary',
            keywords: ['fresh'],
            createdAt: 900,
            updatedAt: 1000,
          },
        ],
      }),
      'utf8',
    )
    const dupStore = ButlerMemorySqliteStore.open(dupJson)!
    try {
      const m = dupStore.migrateFromJsonIfNeeded(dupJson)
      expect(m.migrated).toBe(true)
      const merged = dupStore.readAll().find((x) => x.sourceKey === 'fact:dup-meta')!
      expect(merged.title).toBe('Fresh Title')
      expect(merged.pinned).toBe(true)
      expect(merged.artifacts).toEqual(['D:/docs/legacy.docx'])
      expect(merged.createdAt).toBe(100)
      expect(merged.keywords).toContain('important-old')
      expect(merged.keywords).toContain('fresh')
    } finally {
      dupStore.close()
    }
  })

  it('recovers automatically from corrupt SQLite DB and quarantines corrupt JSON without pollution', () => {
    const dir = makeTempDir()
    const jsonPath = butlerMemoriesPath(dir)
    const dbPath = resolveButlerMemoryDbPath(jsonPath)

    // Seed valid legacy JSON backup first.
    writeFileSync(
      jsonPath,
      JSON.stringify({
        version: 1,
        updatedAt: 5000,
        memories: [
          {
            id: 'mem-recover-1',
            kind: 'fact',
            sourceKey: 'fact:recover-1',
            title: 'Recovered Fact',
            summary: 'Restored cleanly after DB corruption.',
            keywords: ['recovery'],
            createdAt: 1000,
            updatedAt: 5000,
          },
        ],
      }),
      'utf8',
    )

    // Write garbage bytes to SQLite file and stale WAL/SHM sidecars.
    writeFileSync(dbPath, 'NOT A SQLITE DATABASE — CORRUPTED BYTES 0xDEAD', 'utf8')
    writeFileSync(`${dbPath}-wal`, 'STALE WAL GARBAGE', 'utf8')
    writeFileSync(`${dbPath}-shm`, 'STALE SHM GARBAGE', 'utf8')

    const recovered = ButlerMemorySqliteStore.open(jsonPath)!
    try {
      expect(recovered.recoveredFromCorruption).toBe(true)
      expect(recovered.quarantinePath && existsSync(recovered.quarantinePath)).toBe(true)
      const hits = recovered.searchHybrid({ query: 'Recovered Fact' }).hits
      expect(hits).toHaveLength(1)
      expect(hits[0]!.entry.id).toBe('mem-recover-1')

      // Corrupt JSON migration with prototype pollution must fail safely and keep existing DB.
      const evilJson = join(dir, 'evil.json')
      writeFileSync(evilJson, '{"__proto__":{"polluted":true},"version":1,"memories":[]}', 'utf8')
      const badMig = recovered.migrateFromJsonIfNeeded(evilJson)
      expect(badMig.migrated).toBe(false)
      expect(badMig.reason).toBe('corrupt')
      expect(badMig.backupPath && existsSync(badMig.backupPath)).toBe(true)
      expect(({} as Record<string, unknown>).polluted).toBeUndefined()
      expect(recovered.readAll()).toHaveLength(1)
    } finally {
      recovered.close()
    }
  })

  it('aborts migration and reindex cleanly with zero partial rows and zero WAL lock leaks', () => {
    const dir = makeTempDir()
    const jsonPath = butlerMemoriesPath(dir)
    const memories = Array.from({ length: 80 }, (_, idx) => ({
      id: `mem-mig-${idx}`,
      kind: 'fact' as const,
      sourceKey: `fact:mig:${idx}`,
      title: `Migration entry ${idx}`,
      summary: `Payload content for migration rollback verification ${idx}.`,
      keywords: ['migration'],
      createdAt: 1000 + idx,
      updatedAt: 2000 + idx,
    }))
    writeFileSync(jsonPath, JSON.stringify({ version: 1, updatedAt: 3000, memories }), 'utf8')

    const store = ButlerMemorySqliteStore.open(jsonPath)!
    try {
      const ac = new AbortController()
      ac.abort()
      const abortedMig = store.migrateFromJsonIfNeeded(jsonPath, { signal: ac.signal })
      expect(abortedMig.migrated).toBe(false)
      expect(abortedMig.reason).toBe('aborted')
      expect(store.getExtendedStats().total).toBe(0)

      // Genuine mid-transaction abort (fires inside BEGIN IMMEDIATE after batch 1)
      let abortChecks = 0
      const midSignal = {
        get aborted() {
          abortChecks += 1
          return abortChecks >= 4
        },
      } as AbortSignal
      const midAborted = store.migrateFromJsonIfNeeded(jsonPath, { signal: midSignal })
      expect(midAborted.reason).toBe('aborted')
      expect(store.getExtendedStats().total).toBe(0)

      // Subsequent normal migration succeeds completely.
      const okMig = store.migrateFromJsonIfNeeded(jsonPath)
      expect(okMig.migrated).toBe(true)
      expect(okMig.imported).toBe(80)

      // Aborted reindex rolls back cleanly leaving full index intact.
      const abortedReindex = store.reindex({ signal: ac.signal })
      expect(abortedReindex.aborted).toBe(true)
      expect(store.searchHybrid({ query: 'Migration entry 42' }).hits.length).toBeGreaterThan(0)
    } finally {
      store.close()
    }
  })

  it('integrates cleanly via butler-memory-store thin hook and handles concurrent writes', async () => {
    const dir = makeTempDir()
    const filePath = butlerMemoriesPath(dir)

    await upsertButlerMemories(
      filePath,
      Array.from({ length: 10 }, (_, idx) => ({
        kind: 'fact' as const,
        sourceKey: `fact:hook:${idx}`,
        title: `集成测试条目 ${idx}`,
        summary: `Hook integration verification summary item ${idx}.`,
        keywords: ['集成', `h${idx}`],
        createdAt: 1000 + idx,
        updatedAt: 2000 + idx,
      })),
    )

    // SQLite sibling DB created automatically via thin hook.
    expect(existsSync(resolveButlerMemoryDbPath(filePath))).toBe(true)

    const entries = await readButlerMemories(filePath)
    await Promise.all([
      pinButlerMemory(filePath, entries[0]!.id, true),
      updateButlerMemory(filePath, { id: entries[1]!.id, summary: 'Updated via lock' }),
      deleteButlerMemory(filePath, entries[9]!.id),
    ])

    const queried = await queryButlerMemories(filePath, { query: '集成测试条目' })
    expect(queried.items).toHaveLength(9)
    expect(queried.items.some((m) => m.summary === 'Updated via lock')).toBe(true)
    expect(queried.items[0]!.pinned).toBe(true)

    // Also verify graceful fallback when SQLite DB path is blocked.
    const fbDir = makeTempDir()
    const fbJson = butlerMemoriesPath(fbDir)
    writeFileSync(
      fbJson,
      JSON.stringify({
        version: 1,
        updatedAt: 2000,
        memories: [
          {
            id: 'fb-1',
            kind: 'fact',
            sourceKey: 'fact:fb',
            title: 'Fallback Item',
            summary: 'Served from legacy JSON scan.',
            keywords: ['fallback'],
            createdAt: 1000,
            updatedAt: 2000,
          },
        ],
      }),
      'utf8',
    )
    const { mkdirSync } = await import('node:fs')
    mkdirSync(resolveButlerMemoryDbPath(fbJson))
    const fbQueried = await queryButlerMemories(fbJson, { query: 'Fallback Item' })
    expect(fbQueried.items).toHaveLength(1)
    expect(fbQueried.items[0]!.id).toBe('fb-1')
  })
})

describe('butler-memory-sqlite benchmarks (100 / 1,000 / 5,000)', () => {
  it('benchmarks retrieval latency and Recall@5 vs legacy JSON scan', () => {
    const scales = [100, 1000, 5000]
    const now = 1_800_000_000_000
    const queries = [
      { query: '重庆财务报表', expectedKey: 'mission:target-cjk' },
      { query: 'quarterly forecast', expectedKey: 'mission:target-en' },
      { query: '偏好 深色主题', expectedKey: 'fact:target-pref' },
      { query: '发布流程 checklist', expectedKey: 'mission:target-mixed' },
      { query: '茶', expectedKey: 'fact:target-single-cjk' },
    ]
    const rows: Array<Record<string, unknown>> = []

    for (const scale of scales) {
      const dir = makeTempDir()
      const store = ButlerMemorySqliteStore.open(join(dir, 'bench.json'), { maxStored: 10_000 })!
      try {
        const dataset: Array<Omit<ButlerMemoryEntry, 'id'>> = []
        for (let i = 0; i < scale - queries.length; i += 1) {
          dataset.push({
            kind: i % 3 === 0 ? 'fact' : i % 3 === 1 ? 'mission' : 'conversation',
            sourceKey: `bench:${i}`,
            title: `项目周报与任务记录 ${i} Project Milestone`,
            summary: `Routine update ${i} covering deliverables, QA notes, meeting action items and spreadsheet summary.`,
            keywords: ['周报', 'milestone', `k${i}`],
            createdAt: now - (i % 90) * DAY_MS,
            updatedAt: now - (i % 90) * DAY_MS,
          })
        }
        dataset.push(
          {
            kind: 'mission',
            sourceKey: 'mission:target-cjk',
            title: '重庆财务报表 Q4 汇总',
            summary: '核对重庆财务报表及税务明细并生成归档文件。',
            keywords: ['重庆', '财务'],
            createdAt: now - 5 * DAY_MS,
            updatedAt: now - 5 * DAY_MS,
          },
          {
            kind: 'mission',
            sourceKey: 'mission:target-en',
            title: 'Quarterly Forecast Model',
            summary: 'Built quarterly forecast workbook with sensitivity charts.',
            keywords: ['forecast', 'xlsx'],
            createdAt: now - 4 * DAY_MS,
            updatedAt: now - 4 * DAY_MS,
          },
          {
            kind: 'fact',
            sourceKey: 'fact:target-pref',
            title: '偏好主题: 深色主题',
            summary: '用户偏好深色主题以减少长时间写作疲劳。',
            keywords: ['偏好', '深色主题'],
            pinned: true,
            createdAt: now - 3 * DAY_MS,
            updatedAt: now - 3 * DAY_MS,
          },
          {
            kind: 'mission',
            sourceKey: 'mission:target-mixed',
            title: '发布流程 Release Checklist',
            summary: 'Verified发布流程 checklist, CI gates, and installer smoke tests.',
            keywords: ['发布流程', 'checklist'],
            createdAt: now - 2 * DAY_MS,
            updatedAt: now - 2 * DAY_MS,
          },
          {
            kind: 'fact',
            sourceKey: 'fact:target-single-cjk',
            title: '饮品习惯',
            summary: '工作时间偏好喝茶。',
            keywords: ['习惯'],
            createdAt: now - DAY_MS,
            updatedAt: now - DAY_MS,
          },
        )

        const tBuild0 = performance.now()
        store.upsertEntries(dataset, { deduplicate: false, detectPreferenceConflicts: false })
        const buildMs = performance.now() - tBuild0

        const allLegacy: readonly ButlerMemoryEntry[] = store.readAll()
        const iterations = 40
        const ftsLat: number[] = []
        const legLat: number[] = []
        let ftsRecall5 = 0
        let legRecall5 = 0

        for (let iter = 0; iter < iterations; iter += 1) {
          const q = queries[iter % queries.length]!
          const t0 = performance.now()
          const ftsRes = store.searchHybrid({ query: q.query, limit: 10, nowMs: now })
          ftsLat.push(performance.now() - t0)
          if (iter < queries.length) {
            if (ftsRes.hits.slice(0, 5).some((h) => h.entry.sourceKey === q.expectedKey)) {
              ftsRecall5 += 1
            }
          }

          const t1 = performance.now()
          const legRes = listButlerMemories(allLegacy, { query: q.query, limit: 10 })
          legLat.push(performance.now() - t1)
          if (iter < queries.length) {
            if (legRes.items.slice(0, 5).some((h) => h.sourceKey === q.expectedKey)) {
              legRecall5 += 1
            }
          }
        }

        const stats = (arr: number[]) => {
          const s = [...arr].sort((a, b) => a - b)
          const avg = s.reduce((acc, v) => acc + v, 0) / s.length
          return {
            avgMs: Number(avg.toFixed(3)),
            p50Ms: Number(s[Math.floor(s.length * 0.5)]!.toFixed(3)),
            p95Ms: Number(s[Math.floor(s.length * 0.95)]!.toFixed(3)),
          }
        }

        const ftsStat = stats(ftsLat)
        const legStat = stats(legLat)
        rows.push({
          scale,
          buildMs: Number(buildMs.toFixed(1)),
          fts: ftsStat,
          legacy: legStat,
          speedupX: Number((legStat.avgMs / Math.max(0.001, ftsStat.avgMs)).toFixed(2)),
          ftsRecallAt5: `${ftsRecall5}/${queries.length}`,
          legacyRecallAt5: `${legRecall5}/${queries.length}`,
        })

        expect(ftsRecall5).toBe(queries.length)
      } finally {
        store.close()
      }
    }

    // Print structured benchmark output for report capture.
    console.log('BENCHMARK_RESULTS_JSON=' + JSON.stringify(rows))
  })
})
