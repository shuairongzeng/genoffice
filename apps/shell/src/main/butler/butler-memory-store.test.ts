import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  butlerMemoriesPath,
  computeButlerMemoryStats,
  deleteButlerMemory,
  exportButlerMemoriesJson,
  importButlerMemoriesJson,
  listButlerMemories,
  pinButlerMemory,
  readButlerMemories,
  sanitizeMemoryQuery,
  searchButlerMemories,
  summarizeConversationForMemory,
  summarizeMissionForMemory,
  updateButlerMemory,
  upsertButlerMemories,
} from './butler-memory-store'
import {
  BUTLER_MEMORY_MAX_IMPORT_BYTES,
  BUTLER_MEMORY_MAX_QUERY_LEN,
} from '../../shared/butler-v2-api'
import type { ButlerConversationEntry, ButlerMission, ButlerSubTask } from '../../shared/butler-orchestrator-api'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'genoffice-butler-mem-'))
  tempDirs.push(dir)
  return dir
}

describe('butler-memory-store', () => {
  it('summarizes missions while stripping legacy sir honorifics and preserving artifacts', () => {
    const mission: ButlerMission = {
      id: 'm-1',
      title: 'Weekly report, sir',
      goal: 'Create Q4 weekly summary in workspace',
      status: 'done',
      createdAt: 1000,
      updatedAt: 2000,
      finishedAt: 2500,
      taskIds: ['t-1'],
      report: {
        headline: 'Done, sir',
        summary: '好的，sir，周报已经整理完毕并保存到桌面。',
        artifacts: [{ path: 'D:/docs/weekly-q4.docx', label: 'weekly-q4.docx', existsOnDisk: true }],
        risks: [],
        generatedAt: 2500,
      },
    }
    const tasks: ButlerSubTask[] = [
      {
        id: 't-1',
        missionId: 'm-1',
        title: 'Write docx',
        brief: 'Generate report',
        role: 'docs',
        dependsOn: [],
        sessionKey: 'default:butler-worker-t-1',
        status: 'done',
        step: null,
        outputSummary: 'Wrote summary',
        artifacts: [{ path: 'D:/docs/weekly-q4.docx', label: 'weekly-q4.docx', existsOnDisk: true }],
        createdAt: 1100,
        finishedAt: 2400,
      },
    ]

    const entry = summarizeMissionForMemory(mission, tasks)
    expect(entry.kind).toBe('mission')
    expect(entry.sourceKey).toBe('mission:m-1')
    expect(entry.title).toBe('Weekly report')
    expect(entry.summary.toLowerCase()).not.toContain('sir')
    expect(entry.summary).toContain('周报已经整理完毕')
    expect(entry.artifacts).toEqual(['D:/docs/weekly-q4.docx'])
  })

  it('skips dismiss-only chatter when summarizing conversations and preserves substantive Q&A', () => {
    const dismissOnly: ButlerConversationEntry[] = [
      { id: 'e1', role: 'user', text: '嗯，不用了，退下吧。', createdAt: 100 },
      { id: 'e2', role: 'butler', text: '好的，sir，我退下待命。', createdAt: 200 },
    ]
    expect(summarizeConversationForMemory(dismissOnly)).toBeNull()

    const substantive: ButlerConversationEntry[] = [
      { id: 'e3', role: 'user', text: '帮我查一下重庆明天天气怎么样', createdAt: 300 },
      { id: 'e4', role: 'butler', text: '好的，sir，重庆明天多云转晴，16到23度。', createdAt: 400 },
      { id: 'e5', role: 'user', text: '不用了，退下吧', createdAt: 500 },
    ]
    const summary = summarizeConversationForMemory(substantive)
    expect(summary).not.toBeNull()
    expect(summary!.kind).toBe('conversation')
    expect(summary!.sourceKey).toBe('convo:e3:e4')
    expect(summary!.summary).toContain('重庆明天多云转晴')
    expect(summary!.summary.toLowerCase()).not.toContain('sir')
  })

  it('upserts idempotently by sourceKey and ranks Chinese/English search queries', async () => {
    const dir = makeTempDir()
    const filePath = butlerMemoriesPath(dir)

    await upsertButlerMemories(filePath, [
      {
        kind: 'mission',
        sourceKey: 'mission:todo',
        title: '创建待办清单',
        summary: '[done] 结果: 写入 TODO.md，明天 07:00 起床和煮饭',
        keywords: ['待办', 'todo.md', '起床'],
        artifacts: ['C:/Docs/TODO.md'],
        createdAt: 1000,
        updatedAt: 2000,
      },
      {
        kind: 'mission',
        sourceKey: 'mission:weather',
        title: '重庆天气查询',
        summary: '[done] 结果: 本周气温 15 到 22 度',
        keywords: ['重庆', '天气'],
        createdAt: 1500,
        updatedAt: 3000,
      },
    ])

    // Upsert same sourceKey updates in place without creating duplicates.
    const afterUpdate = await upsertButlerMemories(filePath, [
      {
        kind: 'mission',
        sourceKey: 'mission:todo',
        title: '创建待办清单',
        summary: '[done] 结果: 更新 TODO.md 为 07:30 起床',
        keywords: ['待办', 'todo.md'],
        createdAt: 1000,
        updatedAt: 4000,
      },
    ])

    expect(afterUpdate).toHaveLength(2)
    const loaded = await readButlerMemories(filePath)
    expect(loaded).toHaveLength(2)
    expect(loaded[0]!.sourceKey).toBe('mission:todo')
    expect(loaded[0]!.summary).toContain('07:30')

    const todoHits = searchButlerMemories(loaded, { query: '待办 TODO' })
    expect(todoHits).toHaveLength(1)
    expect(todoHits[0]!.sourceKey).toBe('mission:todo')

    const weatherHits = searchButlerMemories(loaded, { query: '重庆天气' })
    expect(weatherHits).toHaveLength(1)
    expect(weatherHits[0]!.sourceKey).toBe('mission:weather')

    expect(searchButlerMemories(loaded, { query: '不存在的关键词' })).toEqual([])
  })

  it('supports pin, edit, delete, stats, and pinned priority filtering', async () => {
    const dir = makeTempDir()
    const filePath = butlerMemoriesPath(dir)

    await upsertButlerMemories(filePath, [
      {
        kind: 'fact',
        sourceKey: 'fact:1',
        title: 'Release Checklist',
        summary: 'Always verify theme colors before merge.',
        keywords: ['release', 'theme'],
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        kind: 'mission',
        sourceKey: 'mission:2',
        title: 'Quarterly Deck',
        summary: 'Drafted Q1 slides.',
        keywords: ['q1', 'slides'],
        createdAt: 2000,
        updatedAt: 2000,
      },
    ])

    const initial = await readButlerMemories(filePath)
    expect(initial[0]!.sourceKey).toBe('mission:2')
    const factEntry = initial.find((m) => m.sourceKey === 'fact:1')!

    const pinnedRes = await pinButlerMemory(filePath, factEntry.id, true)
    expect(pinnedRes.ok).toBe(true)
    expect(pinnedRes.entry?.pinned).toBe(true)
    expect(pinnedRes.stats.pinned).toBe(1)

    const afterPin = await readButlerMemories(filePath)
    expect(afterPin[0]!.id).toBe(factEntry.id)

    const editRes = await updateButlerMemory(filePath, {
      id: factEntry.id,
      title: 'Release Checklist, sir',
      summary: 'Verify theme colors and 21 locales, sir.',
      keywords: ['release', 'locales'],
    })
    expect(editRes.ok).toBe(true)
    expect(editRes.entry?.title.toLowerCase()).not.toContain('sir')
    expect(editRes.entry?.summary.toLowerCase()).not.toContain('sir')
    expect(editRes.entry?.pinned).toBe(true)

    const onlyPinned = listButlerMemories(await readButlerMemories(filePath), { pinnedOnly: true })
    expect(onlyPinned.items).toHaveLength(1)
    expect(onlyPinned.items[0]!.id).toBe(factEntry.id)

    const delRes = await deleteButlerMemory(filePath, factEntry.id)
    expect(delRes.ok).toBe(true)
    expect(delRes.deleted).toBe(true)
    expect(delRes.stats.total).toBe(1)
    expect(computeButlerMemoryStats(await readButlerMemories(filePath)).pinned).toBe(0)
  })

  it('survives rapid concurrent pin/edit/delete operations without lost updates', async () => {
    const dir = makeTempDir()
    const filePath = butlerMemoriesPath(dir)

    await upsertButlerMemories(
      filePath,
      Array.from({ length: 12 }, (_, idx) => ({
        kind: 'fact' as const,
        sourceKey: `fact:race:${idx}`,
        title: `Item ${idx}`,
        summary: `Summary ${idx}`,
        keywords: [`item${idx}`],
        createdAt: 1000 + idx,
        updatedAt: 1000 + idx,
      })),
    )

    const entries = await readButlerMemories(filePath)
    const ops = [
      ...entries.slice(0, 4).map((entry) => pinButlerMemory(filePath, entry.id, true)),
      ...entries.slice(4, 8).map((entry, i) =>
        updateButlerMemory(filePath, { id: entry.id, summary: `Edited ${i}` }),
      ),
      ...entries.slice(8, 12).map((entry) => deleteButlerMemory(filePath, entry.id)),
    ]

    const results = await Promise.all(ops)
    expect(results.every((r) => r.ok)).toBe(true)

    const finalEntries = await readButlerMemories(filePath)
    expect(finalEntries).toHaveLength(8)
    expect(finalEntries.filter((m) => m.pinned)).toHaveLength(4)
    expect(finalEntries.filter((m) => m.summary.startsWith('Edited ')).length).toBe(4)
  })

  it('exports and imports versioned JSON with deduplication and adversarial hardening', async () => {
    const dir = makeTempDir()
    const filePath = butlerMemoriesPath(dir)

    await upsertButlerMemories(filePath, [
      {
        kind: 'fact',
        sourceKey: 'fact:base',
        title: 'Base Memory',
        summary: 'Original text',
        keywords: ['base'],
        createdAt: 1000,
        updatedAt: 5000,
      },
    ])

    // Reject empty, corrupt, and oversized JSON payloads.
    expect((await importButlerMemoriesJson(filePath, '')).ok).toBe(false)
    expect((await importButlerMemoriesJson(filePath, '{not json')).ok).toBe(false)
    const huge = `{"version":1,"memories":[],"pad":"${'a'.repeat(BUTLER_MEMORY_MAX_IMPORT_BYTES + 32)}"}`
    expect((await importButlerMemoriesJson(filePath, huge)).ok).toBe(false)

    // Reject prototype-pollution keys at root and nested levels.
    const protoRoot = '{"__proto__":{"polluted":true},"version":1,"memories":[]}'
    expect((await importButlerMemoriesJson(filePath, protoRoot)).ok).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    const protoNested = JSON.stringify({
      version: 1,
      memories: [
        {
          kind: 'fact',
          sourceKey: 'fact:evil',
          title: 'Evil',
          summary: 'Bad',
          keywords: [],
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
    }).replace('"keywords":[]', '"constructor":{"prototype":{"polluted":1}},"keywords":[]')
    expect((await importButlerMemoriesJson(filePath, protoNested)).ok).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    // Reject >500 entries envelope.
    const tooMany = JSON.stringify({
      version: 1,
      memories: Array.from({ length: 501 }, (_, i) => ({
        kind: 'fact',
        sourceKey: `fact:m:${i}`,
        title: `T${i}`,
        summary: `S${i}`,
        keywords: [],
        createdAt: 1,
        updatedAt: 1,
      })),
    })
    expect((await importButlerMemoriesJson(filePath, tooMany)).ok).toBe(false)

    // Valid import mixed with duplicate sourceKey, invalid entry, and XSS text preserved literally.
    const mixed = JSON.stringify({
      version: 1,
      memories: [
        {
          id: 'dup-old',
          kind: 'fact',
          sourceKey: 'fact:base',
          title: 'Older Base',
          summary: 'Should be skipped when not overwrite',
          keywords: ['base'],
          createdAt: 1000,
          updatedAt: 3000,
        },
        {
          kind: 'fact',
          sourceKey: 'fact:xss',
          title: '<img src=x onerror=alert(1)>',
          summary: '<script>alert("xss")</script> safe literal text',
          keywords: ['security'],
          createdAt: 2000,
          updatedAt: 6000,
          pinned: true,
        },
        {
          kind: 'invalid_kind',
          sourceKey: 'bad:1',
          title: 'Invalid',
          summary: 'Dropped',
          createdAt: 1,
          updatedAt: 1,
        },
        {
          kind: 'fact',
          sourceKey: 'bad:nan',
          title: 'NaN',
          summary: 'Dropped',
          createdAt: Number.NaN,
          updatedAt: 1,
        },
      ],
    })

    const importRes = await importButlerMemoriesJson(filePath, mixed)
    expect(importRes.ok).toBe(true)
    expect(importRes.imported).toBe(1)
    expect(importRes.skipped).toBe(1)
    expect(importRes.rejected).toBe(2)
    expect(importRes.total).toBe(2)

    // Oversized search query is safely capped.
    const hugeQuery = 'a'.repeat(BUTLER_MEMORY_MAX_QUERY_LEN + 150)
    const sanitized = sanitizeMemoryQuery(hugeQuery)
    expect(sanitized.truncated).toBe(true)
    expect(sanitized.query.length).toBe(BUTLER_MEMORY_MAX_QUERY_LEN)

    const loaded = await readButlerMemories(filePath)
    const listRes = listButlerMemories(loaded, { query: hugeQuery })
    expect(listRes.queryTruncated).toBe(true)

    const exported = exportButlerMemoriesJson(loaded, 9999)
    expect(exported.ok).toBe(true)
    expect(exported.count).toBe(2)
    const parsedExport = JSON.parse(exported.json!)
    expect(parsedExport.version).toBe(1)
    expect(parsedExport.exportedAt).toBe(9999)
  })

  it('rejects pure-sir text without fallback leaks and counts incoming duplicate imports accurately', async () => {
    const dir = makeTempDir()
    const filePath = butlerMemoriesPath(dir)

    await upsertButlerMemories(filePath, [
      {
        kind: 'fact',
        sourceKey: 'fact:pure-sir',
        title: 'sir',
        summary: 'Sir,',
        keywords: [],
        createdAt: 1000,
        updatedAt: 1000,
      },
      {
        kind: 'fact',
        sourceKey: 'fact:keep',
        title: 'Valid entry',
        summary: 'Valid summary',
        keywords: ['valid'],
        createdAt: 1000,
        updatedAt: 2000,
      },
    ])
    const afterUpsert = await readButlerMemories(filePath)
    expect(afterUpsert).toHaveLength(1)
    expect(afterUpsert[0]!.sourceKey).toBe('fact:keep')

    // Reject pure-sir edit.
    const badEdit = await updateButlerMemory(filePath, {
      id: afterUpsert[0]!.id,
      title: 'sir',
    })
    expect(badEdit.ok).toBe(false)

    // Exact incoming duplicate accounting: newer duplicate replaces older within batch.
    const batch = JSON.stringify({
      version: 1,
      memories: [
        {
          kind: 'fact',
          sourceKey: 'fact:dup',
          title: 'Old Duplicate',
          summary: 'Older text',
          keywords: [],
          createdAt: 1000,
          updatedAt: 2000,
          pinned: true,
        },
        {
          kind: 'fact',
          sourceKey: 'fact:dup',
          title: 'New Duplicate',
          summary: 'Newer text',
          keywords: [],
          createdAt: 1000,
          updatedAt: 4000,
        },
        {
          kind: 'fact',
          sourceKey: 'fact:only-sir',
          title: 'Sir',
          summary: 'Valid body',
          keywords: [],
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
    })
    const res = await importButlerMemoriesJson(filePath, batch)
    expect(res.ok).toBe(true)
    expect(res.imported).toBe(1)
    expect(res.updated).toBe(0)
    expect(res.skipped).toBe(1)
    expect(res.rejected).toBe(1)
    expect(res.imported + res.updated + res.skipped + res.rejected).toBe(3)

    const loaded = await readButlerMemories(filePath)
    const dup = loaded.find((m) => m.sourceKey === 'fact:dup')!
    expect(dup.title).toBe('New Duplicate')
    expect(dup.pinned).toBe(true)
  })

  it('strips Unicode bidi override chars and searches 200 memories fast', async () => {
    const dir = makeTempDir()
    const filePath = butlerMemoriesPath(dir)

    await upsertButlerMemories(filePath, [
      {
        kind: 'fact',
        sourceKey: 'fact:bidi',
        title: 'Safe\u202eSpoof\u2066Title\u2069',
        summary: 'Clean\u202dbody\u202ctext',
        keywords: ['bidi'],
        createdAt: 1000,
        updatedAt: 2000,
      },
      ...Array.from({ length: 199 }, (_, idx) => ({
        kind: (idx % 2 === 0 ? 'mission' : 'conversation') as 'mission' | 'conversation',
        sourceKey: `perf:${idx}`,
        title: `Project Report ${idx} 项目周报`,
        summary: `Milestone ${idx} summary with deliverables and KPI tracking.`,
        keywords: ['report', `m${idx}`, '周报'],
        createdAt: 1000 + idx,
        updatedAt: 1000 + idx,
      })),
    ])

    const all = await readButlerMemories(filePath)
    expect(all).toHaveLength(200)
    const bidiEntry = all.find((m) => m.sourceKey === 'fact:bidi')!
    expect(bidiEntry.title).toBe('SafeSpoofTitle')
    expect(bidiEntry.summary).toBe('Cleanbodytext')

    const t0 = performance.now()
    for (let i = 0; i < 200; i += 1) {
      const res = listButlerMemories(all, { query: i % 2 === 0 ? '项目周报 report' : 'Milestone 12' })
      expect(res.items.length).toBeGreaterThan(0)
    }
    const elapsedMs = performance.now() - t0
    expect(elapsedMs).toBeLessThan(2000)
  })
})
