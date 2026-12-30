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
    expect(safeExportBase('COM1.backup', 'id3')).toBe('_COM1.backup')
    expect(safeExportBase('nul.txt', 'id4')).toBe('_nul.txt')
    expect(safeExportBase('LPT9.json', 'id5')).toBe('_LPT9.json')
    expect(safeExportBase('a\u0000b\u001fc', 'id6')).toBe('a b c')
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

  it('handles large multi-conversation exports with reserved names and repeated invocations', async () => {
    const conversations = Array.from({ length: 50 }, (_, i) => ({
      chatId: `chat-${i}`,
      title: i % 5 === 0 ? 'COM1.backup' : `Thread #${i}: Q/A?`,
      updatedAt: ts,
      messages: Array.from({ length: 20 }, (__, m) =>
        message(m, m % 2 === 0 ? 'user' : 'assistant', `msg-${i}-${m}`),
      ),
    }))
    const buf1 = await buildConversationsZip({ projectId: 'default', exportedAt: ts, conversations })
    const buf2 = await buildConversationsZip({ projectId: 'default', exportedAt: ts, conversations })
    const zip1 = await JSZip.loadAsync(buf1)
    const zip2 = await JSZip.loadAsync(buf2)
    const index1 = JSON.parse(await zip1.file('index.json')!.async('string')) as ExportIndex
    const index2 = JSON.parse(await zip2.file('index.json')!.async('string')) as ExportIndex
    expect(index1.count).toBe(50)
    expect(index2.count).toBe(50)
    expect(index1.conversations.map((c) => c.file)).toEqual(index2.conversations.map((c) => c.file))
    expect(index1.conversations.every((c) => !/\/(\d+-)?(com[1-9]|con|prn|aux|nul|lpt[1-9])(\.|$)/i.test(c.file))).toBe(true)
  })
})
