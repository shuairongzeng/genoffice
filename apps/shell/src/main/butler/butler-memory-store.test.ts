import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  butlerMemoriesPath,
  readButlerMemories,
  searchButlerMemories,
  summarizeConversationForMemory,
  summarizeMissionForMemory,
  upsertButlerMemories,
} from './butler-memory-store'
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
})
