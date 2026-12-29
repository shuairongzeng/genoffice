import { describe, expect, it } from 'vitest'
import JSZip from 'jszip'
import type { ChatMessage } from '@genoffice/project-store'
import {
  buildConversationExport,
  buildConversationsZip,
  safeExportBase,
  timestampStamp,
  type ExportIndex,
} from '../src/main/kb-export'

const ts = '2026-12-27T10:00:00.000Z'

function message(seq: number, role: 'user' | 'assistant', text: string): ChatMessage {
  return { seq, ts, role, text }
}

describe('knowledge-base conversation export', () => {
  it('sanitizes a first question into a safe file base', () => {
    expect(safeExportBase('  what / is: this?  ', 'kb-ask')).toBe('what is this')
    expect(safeExportBase('///', 'kb-ask-123')).toBe('kb-ask-123')
    expect(safeExportBase('CON', 'fallback')).toBe('_CON')
    expect(safeExportBase('x'.repeat(120), 'fallback').length).toBeLessThanOrEqual(60)
  })

  it('stamps an ISO date as YYYYMMDD-HHmm', () => {
    expect(timestampStamp(ts)).toMatch(/^\d{8}-\d{4}$/)
    expect(timestampStamp('not-a-date')).toBe('export')
  })

  it('builds a versioned single-conversation JSON export', () => {
    const exported = buildConversationExport({
      projectId: 'default',
      chatId: 'kb-ask-1',
      title: 'Q1 Report',
      updatedAt: ts,
      messages: [message(0, 'user', 'Summary?'), message(1, 'assistant', 'Looks good.')],
      exportedAt: ts,
    })
    expect(exported.app).toBe('GenOffice')
    expect(exported.type).toBe('knowledge-base-conversation')
    expect(exported.version).toBe(1)
    expect(exported.messageCount).toBe(2)
    expect(exported.messages.map((m) => m.text)).toEqual(['Summary?', 'Looks good.'])
  })

  it('builds a DeepSeek-style ZIP with deduplicated conversation files, index, and README', async () => {
    const buf = await buildConversationsZip({
      projectId: 'default',
      exportedAt: ts,
      conversations: [
        {
          chatId: 'c1',
          title: 'Budget Review',
          updatedAt: ts,
          messages: [message(0, 'user', 'Total?')],
        },
        {
          chatId: 'c2',
          title: 'Budget Review',
          updatedAt: ts,
          messages: [message(0, 'user', 'Variance?')],
        },
      ],
    })
    const zip = await JSZip.loadAsync(buf)
    const names = Object.keys(zip.files).sort()
    expect(names).toContain('README.md')
    expect(names).toContain('index.json')
    expect(names).toContain('conversations/001-Budget Review.json')
    expect(names).toContain('conversations/002-Budget Review-2.json')

    const index = JSON.parse(await zip.file('index.json')!.async('string')) as ExportIndex
    expect(index.count).toBe(2)
    expect(index.conversations.map((c) => c.chatId)).toEqual(['c1', 'c2'])
  })

  it('produces a valid empty archive when there are no conversations', async () => {
    const buf = await buildConversationsZip({
      projectId: 'default',
      exportedAt: ts,
      conversations: [],
    })
    const zip = await JSZip.loadAsync(buf)
    const index = JSON.parse(await zip.file('index.json')!.async('string')) as ExportIndex
    expect(index.count).toBe(0)
    expect(index.conversations).toEqual([])
  })
})
