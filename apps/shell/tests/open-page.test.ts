import { describe, expect, it, vi } from 'vitest'
import { gotoTabTarget, parseOpenPage } from '../src/main/control-handlers'
import type { WebContents } from 'electron'

describe('parseOpenPage & gotoTabTarget (#3228)', () => {
  it('accepts only positive safe integers and rejects malformed page payloads', () => {
    expect(parseOpenPage({ page: 1 })).toBe(1)
    expect(parseOpenPage({ page: 42 })).toBe(42)
    expect(parseOpenPage({ page: 0 })).toBeUndefined()
    expect(parseOpenPage({ page: -3 })).toBeUndefined()
    expect(parseOpenPage({ page: 1.5 })).toBeUndefined()
    expect(parseOpenPage({ page: Number.NaN })).toBeUndefined()
    expect(parseOpenPage({ page: Number.POSITIVE_INFINITY })).toBeUndefined()
    expect(parseOpenPage({ page: Number.MAX_SAFE_INTEGER + 1 })).toBeUndefined()
    expect(parseOpenPage({ page: '3' })).toBeUndefined()
    expect(parseOpenPage(null)).toBeUndefined()
    expect(parseOpenPage('some text')).toBeUndefined()
  })

  it('aborts promptly when the target WebContents is destroyed before ready', async () => {
    const wc = {
      isDestroyed: vi.fn(() => true),
      isLoading: vi.fn(() => false),
      executeJavaScript: vi.fn(),
    } as unknown as WebContents
    const reply = await gotoTabTarget(wc, { kind: 'page', page: 3 }, 5000)
    expect(reply.ok).toBe(false)
    if (!reply.ok) expect(reply.error.reason).toBe('app_unavailable')
    expect(wc.executeJavaScript).not.toHaveBeenCalled()
  })

  it('supports repeated jump-to-page calls on an already-open PDF tab', async () => {
    const calls: string[] = []
    const wc = {
      isDestroyed: vi.fn(() => false),
      isLoading: vi.fn(() => false),
      executeJavaScript: vi.fn(async (script: string) => {
        calls.push(script)
        return { status: 'ok', result: { page: calls.length } }
      }),
    } as unknown as WebContents
    const r1 = await gotoTabTarget(wc, { kind: 'page', page: 2 }, 1000)
    const r2 = await gotoTabTarget(wc, { kind: 'page', page: 5 }, 1000)
    const r3 = await gotoTabTarget(wc, { kind: 'page', page: 2 }, 1000)
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(r3.ok).toBe(true)
    expect(calls).toHaveLength(3)
    expect(calls[0]).toContain('"page":2')
    expect(calls[1]).toContain('"page":5')
    expect(calls[2]).toContain('"page":2')
  })
})
