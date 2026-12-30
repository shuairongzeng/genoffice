/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ButlerStreamingTtsQueue,
  sanitizeSurrogates,
  splitStreamingTtsSentences,
  stripCodeAndMarkdownForSpeech,
  type ButlerTtsStreamMetrics,
} from '../src/renderer/src/butler-voice-stream'
import type {
  ButlerTtsStartRequest,
  ButlerTtsStreamEvent,
} from '../src/shared/butler-voice-api'

function makeFakePcmWav(sampleCount = 240, sampleRate = 24000): Uint8Array {
  const buf = new ArrayBuffer(44 + sampleCount * 2)
  const view = new DataView(buf)
  const writeAscii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + sampleCount * 2, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, sampleCount * 2, true)
  for (let i = 0; i < sampleCount; i += 1) {
    view.setInt16(44 + i * 2, 1000, true)
  }
  return new Uint8Array(buf)
}

function makeMockAudioContext() {
  const startedSources: Array<{ startAt: number; duration: number }> = []
  const ctx = {
    currentTime: 0,
    state: 'running',
    sampleRate: 24000,
    destination: {},
    createBuffer(_ch: number, len: number, sr: number) {
      const data = new Float32Array(len)
      return {
        duration: len / sr,
        getChannelData: () => data,
      }
    },
    decodeAudioData: vi.fn(async () => ({
      duration: 0.005,
      getChannelData: () => new Float32Array(0),
    })),
    createBufferSource() {
      const src = {
        buffer: null as { duration: number } | null,
        onended: null as (() => void) | null,
        connect: vi.fn(),
        start: vi.fn((when = 0) => {
          startedSources.push({ startAt: when, duration: src.buffer?.duration ?? 0 })
        }),
        stop: vi.fn(),
        disconnect: vi.fn(),
      }
      return src
    },
    resume: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  }
  return { ctx: ctx as unknown as AudioContext, startedSources, rawCtx: ctx }
}

function createHarness(
  handler: (
    req: ButlerTtsStartRequest,
    emit: (ev: ButlerTtsStreamEvent) => void,
  ) => Promise<{ ok: boolean; fallbackSystem?: boolean; error?: string }>,
) {
  const listeners = new Set<(ev: ButlerTtsStreamEvent) => void>()
  const started: ButlerTtsStartRequest[] = []
  const stopped: Array<string | undefined> = []
  const fallbackTexts: string[] = []
  const metricsLog: ButlerTtsStreamMetrics[] = []
  const audio = makeMockAudioContext()
  let activeSources = 0

  const emit = (ev: ButlerTtsStreamEvent): void => {
    for (const cb of [...listeners]) cb(ev)
  }

  const queue = new ButlerStreamingTtsQueue({
    startTts: async (req) => {
      started.push(req)
      const res = await handler(req, emit)
      return { ...res, requestId: req.requestId }
    },
    stopTts: (requestId) => {
      stopped.push(requestId)
    },
    onTtsEvent: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    getAudioContext: () => audio.ctx,
    speakSystemFallback: async (text) => {
      fallbackTexts.push(text)
    },
    onAudioSourceCreated: () => {
      activeSources += 1
    },
    onAudioSourceEnded: () => {
      activeSources = Math.max(0, activeSources - 1)
    },
    onMetrics: (m) => metricsLog.push(m),
  })

  return {
    queue,
    started,
    stopped,
    fallbackTexts,
    metricsLog,
    audio,
    emit,
    listenerCount: () => listeners.size,
    getActiveSources: () => activeSources,
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('splitStreamingTtsSentences & sanitization', () => {
  it('returns empty array for empty, whitespace, punctuation, and emoji-only inputs', () => {
    expect(splitStreamingTtsSentences('')).toEqual([])
    expect(splitStreamingTtsSentences('   \n\t  ')).toEqual([])
    expect(splitStreamingTtsSentences('...!!!？？？---')).toEqual([])
    expect(splitStreamingTtsSentences('😀🎉🚀🔥')).toEqual([])
    expect(splitStreamingTtsSentences('```ts\nconst x = 1;\n```')).toEqual([])
  })

  it('strips lone UTF-16 surrogates while preserving valid emoji pairs', () => {
    const withLone = `Hello \uD83D world \uDE00 ok 😀 done`
    const cleaned = sanitizeSurrogates(withLone)
    expect(cleaned).toBe('Hello  world  ok 😀 done')
    const parts = splitStreamingTtsSentences(`First sentence 😀 is ready. Second sentence 🚀 follows!`)
    expect(parts.length).toBe(2)
    for (const part of parts) {
      for (let i = 0; i < part.length; i += 1) {
        const c = part.charCodeAt(i)
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = part.charCodeAt(i + 1)
          expect(next >= 0xdc00 && next <= 0xdfff).toBe(true)
          i += 1
        } else {
          expect(c >= 0xdc00 && c <= 0xdfff).toBe(false)
        }
      }
    }
  })

  it('respects abbreviations, decimals, URLs, code blocks, and CJK punctuation', () => {
    const sample = [
      'Dr. Smith measured 3.14 grams at 9 a.m. in the U.S. lab, e.g. via https://example.com/v1.2/api.',
      'Then check the report: ```js\nconsole.log("secret. ignored.");\n```',
      '接下来看结果！今天营收增长了 12.5%。第二部分已完成？是的。',
    ].join(' ')
    const stripped = stripCodeAndMarkdownForSpeech(sample)
    expect(stripped).not.toContain('console.log')
    expect(stripped).not.toContain('https://example.com')

    const parts = splitStreamingTtsSentences(sample, { minFirstSentenceChars: 6, minChunkChars: 8 })
    expect(parts[0]).toContain('Dr. Smith')
    expect(parts[0]).toContain('3.14')
    expect(parts[0]).toContain('a.m.')
    expect(parts[0]).toContain('U.S.')
    expect(parts.some((p) => p.includes('12.5%'))).toBe(true)
  })

  it('drops unclosed fenced code blocks safely', () => {
    const input = 'Summary is ready. ```python\nprint("never close")'
    const parts = splitStreamingTtsSentences(input)
    expect(parts).toEqual(['Summary is ready.'])
  })

  it('handles giant 50k-character replies quickly with bounded chunks and zero broken surrogates', () => {
    const sentence = '这是一段包含 emoji 😀 和数字 3.14159 的长回复句子，用于压测分句性能。'
    const giant = sentence.repeat(Math.ceil(50_000 / sentence.length))
    expect(giant.length).toBeGreaterThanOrEqual(50_000)

    const t0 = performance.now()
    const parts = splitStreamingTtsSentences(giant, { maxChunkChars: 200, maxChunks: 60 })
    const elapsedMs = performance.now() - t0

    expect(elapsedMs).toBeLessThan(150)
    expect(parts.length).toBeGreaterThan(0)
    expect(parts.length).toBeLessThanOrEqual(60)
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(200)
      const last = part.charCodeAt(part.length - 1)
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
    }
  })
})

describe('ButlerStreamingTtsQueue', () => {
  it('plays sentence 1 immediately while prefetching sentence 2 with concurrency capped at 2', async () => {
    let inflight = 0
    let maxInflight = 0
    const pendingResolvers = new Map<string, () => void>()

    const h = createHarness(async (req, emit) => {
      inflight += 1
      maxInflight = Math.max(maxInflight, inflight)
      queueMicrotask(() => {
        pendingResolvers.set(req.requestId, () => {
          inflight -= 1
          emit({
            requestId: req.requestId,
            type: 'chunk',
            chunk: makeFakePcmWav(120),
            contentType: 'audio/wav',
            format: 'wav',
          })
          emit({ requestId: req.requestId, type: 'done' })
        })
      })
      return { ok: true }
    })

    const runPromise = h.queue.run({
      text: 'Sentence one is here. Sentence two follows now. Sentence three comes next. Sentence four finishes.',
      voice: 'serena',
      speed: 1,
      ttsFormat: 'wav',
      fallbackToSystem: true,
      prefetchConcurrency: 2,
    })

    await vi.waitFor(() => {
      expect(h.started.length).toBe(2)
      expect(pendingResolvers.size).toBe(2)
    })
    expect(maxInflight).toBe(2)
    expect(h.started[0]!.allowConcurrent).toBe(true)
    expect(h.started[1]!.allowConcurrent).toBe(true)

    // Complete sentence 0 -> sentence 2 should start prefetching immediately.
    pendingResolvers.get(h.started[0]!.requestId)!()
    await vi.waitFor(() => {
      expect(h.started.length).toBe(3)
      expect(pendingResolvers.size).toBe(3)
    })
    expect(maxInflight).toBe(2)

    pendingResolvers.get(h.started[1]!.requestId)!()
    await vi.waitFor(() => {
      expect(h.started.length).toBe(4)
      expect(pendingResolvers.size).toBe(4)
    })
    expect(maxInflight).toBe(2)

    pendingResolvers.get(h.started[2]!.requestId)!()
    pendingResolvers.get(h.started[3]!.requestId)!()

    const result = await runPromise
    expect(result.completed).toBe(true)
    expect(result.aborted).toBe(false)
    expect(result.metrics.sentenceCount).toBe(4)
    expect(result.metrics.remoteSentencesSucceeded).toBe(4)
    expect(result.metrics.prefetchedCount).toBeGreaterThanOrEqual(2)
    expect(result.metrics.ttfaMs).not.toBeNull()
    expect(h.listenerCount()).toBe(0)
    expect(h.queue.getActiveCount()).toBe(0)
  })

  it('reduces TTFA substantially vs whole-reply synthesis under simulated latency', async () => {
    const reply =
      'First sentence plays immediately. Second sentence is longer with much more detail to synthesize. Third sentence adds extra concluding remarks for the user.'
    const makeDelayHarness = () =>
      createHarness(async (req, emit) => {
        const delayMs = Math.max(15, Math.round(req.text.length * 0.8))
        setTimeout(() => {
          emit({
            requestId: req.requestId,
            type: 'chunk',
            chunk: makeFakePcmWav(120),
            contentType: 'audio/wav',
            format: 'wav',
          })
          emit({ requestId: req.requestId, type: 'done' })
        }, delayMs)
        return { ok: true }
      })

    // Baseline: whole reply in a single chunk.
    const baseline = makeDelayHarness()
    const baseRes = await baseline.queue.run({
      text: reply,
      voice: 'alloy',
      speed: 1,
      ttsFormat: 'wav',
      fallbackToSystem: false,
      prefetchConcurrency: 1,
      splitOptions: { maxChunkChars: 500, minChunkChars: 500, minFirstSentenceChars: 500 },
    })

    // Streaming: sentence-level split with prefetch concurrency 2.
    const streaming = makeDelayHarness()
    const streamRes = await streaming.queue.run({
      text: reply,
      voice: 'alloy',
      speed: 1,
      ttsFormat: 'wav',
      fallbackToSystem: false,
      prefetchConcurrency: 2,
    })

    expect(baseRes.completed).toBe(true)
    expect(streamRes.completed).toBe(true)
    expect(baseRes.metrics.sentenceCount).toBe(1)
    expect(streamRes.metrics.sentenceCount).toBe(3)
    expect(streamRes.metrics.ttfaMs!).toBeLessThan(baseRes.metrics.ttfaMs!)
  })

  it('prevents ghost audio from stale generation after cancel or preemption', async () => {
    const lateEmitters: Array<() => void> = []
    const h = createHarness(async (req, emit) => {
      lateEmitters.push(() => {
        emit({
          requestId: req.requestId,
          type: 'chunk',
          chunk: makeFakePcmWav(120),
          contentType: 'audio/wav',
          format: 'wav',
        })
        emit({ requestId: req.requestId, type: 'done' })
      })
      return { ok: true }
    })

    const p1 = h.queue.run({
      text: 'Old reply sentence one. Old reply sentence two.',
      voice: 'serena',
      speed: 1,
      ttsFormat: 'wav',
      fallbackToSystem: true,
      prefetchConcurrency: 2,
    })
    await vi.waitFor(() => expect(lateEmitters.length).toBe(2))

    // Cancel generation 1, then fire stale chunks -> zero audio may be scheduled.
    h.queue.cancel()
    const r1 = await p1
    expect(r1.aborted).toBe(true)
    expect(h.stopped.length).toBeGreaterThanOrEqual(2)

    lateEmitters[0]!()
    lateEmitters[1]!()
    await Promise.resolve()

    expect(h.audio.startedSources.length).toBe(0)
    expect(h.fallbackTexts).toEqual([])
    expect(h.listenerCount()).toBe(0)
  })

  it.each([401, 429, 500])(
    'falls back gracefully to system SpeechSynthesis on mid-stream HTTP %i',
    async (statusCode) => {
      const h = createHarness(async (req, emit) => {
        if (req.text.includes('First')) {
          queueMicrotask(() => {
            emit({
              requestId: req.requestId,
              type: 'chunk',
              chunk: makeFakePcmWav(120),
              contentType: 'audio/wav',
              format: 'wav',
            })
            emit({ requestId: req.requestId, type: 'done' })
          })
          return { ok: true }
        }
        if (req.text.includes('Second')) {
          queueMicrotask(() => {
            emit({
              requestId: req.requestId,
              type: 'error',
              fallbackSystem: true,
              error: `HTTP ${statusCode}: remote failure`,
            })
          })
          return { ok: true }
        }
        // Third sentence prefetched should be cancelled cleanly when sentence 2 falls back.
        return { ok: true }
      })

      const res = await h.queue.run({
        text: 'First sentence works. Second sentence hits error. Third sentence stays in fallback.',
        voice: 'alloy',
        speed: 1,
        ttsFormat: 'wav',
        fallbackToSystem: true,
        prefetchConcurrency: 2,
      })

      expect(res.completed).toBe(true)
      expect(res.fallbackTriggered).toBe(true)
      expect(res.metrics.mode).toBe('mixed-fallback')
      expect(h.audio.startedSources.length).toBe(1)
      expect(h.fallbackTexts).toHaveLength(1)
      expect(h.fallbackTexts[0]).toContain('Second sentence')
      expect(h.fallbackTexts[0]).toContain('Third sentence')
      expect(h.listenerCount()).toBe(0)
      expect(h.queue.getActiveCount()).toBe(0)
    },
  )

  it('falls back to system voice when decodeAudioData rejects malformed encoded bytes', async () => {
    const h = createHarness(async (req, emit) => {
      queueMicrotask(() => {
        emit({
          requestId: req.requestId,
          type: 'chunk',
          chunk: new Uint8Array([0x49, 0x44, 0x33, 0xff, 0xde, 0xad]),
          contentType: 'audio/mpeg',
          format: 'mp3',
        })
        emit({ requestId: req.requestId, type: 'done' })
      })
      return { ok: true }
    })

    ;(h.audio.rawCtx.decodeAudioData as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Unable to decode audio data'),
    )

    const res = await h.queue.run({
      text: 'Malformed audio fallback test.',
      voice: 'alloy',
      speed: 1,
      ttsFormat: 'mp3',
      fallbackToSystem: true,
    })

    expect(res.completed).toBe(true)
    expect(res.fallbackTriggered).toBe(true)
    expect(res.metrics.mode).toBe('system')
    expect(h.fallbackTexts).toEqual(['Malformed audio fallback test.'])
    expect(h.listenerCount()).toBe(0)
  })

  it('supports repeated 2x play/stop cycles with zero leaked listeners or active requests', async () => {
    const h = createHarness(async () => ({ ok: true }))

    for (let cycle = 0; cycle < 2; cycle += 1) {
      const ac = new AbortController()
      const promise = h.queue.run({
        text: `Cycle ${cycle} part one. Cycle ${cycle} part two.`,
        voice: 'serena',
        speed: 1,
        ttsFormat: 'wav',
        fallbackToSystem: true,
        signal: ac.signal,
      })
      await vi.waitFor(() => expect(h.queue.getActiveCount()).toBe(2))
      ac.abort()
      const res = await promise
      expect(res.aborted).toBe(true)
      expect(h.queue.getActiveCount()).toBe(0)
      expect(h.listenerCount()).toBe(0)
    }
  })

  it.each([
    ['empty 0-byte 200 OK', new Uint8Array(0)],
    ['truncated 16-byte RIFF header', new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20])],
    ['header-only 44-byte WAV (0 PCM samples)', makeFakePcmWav(0)],
  ])('falls back to system voice on %s', async (_label, payload) => {
    const h = createHarness(async (req, emit) => {
      queueMicrotask(() => {
        if (payload.byteLength > 0) {
          emit({
            requestId: req.requestId,
            type: 'chunk',
            chunk: payload,
            contentType: 'audio/wav',
            format: 'wav',
          })
        }
        emit({ requestId: req.requestId, type: 'done' })
      })
      return { ok: true }
    })

    const res = await h.queue.run({
      text: 'Empty or truncated audio must trigger fallback.',
      voice: 'serena',
      speed: 1,
      ttsFormat: 'wav',
      fallbackToSystem: true,
    })

    expect(res.completed).toBe(true)
    expect(res.fallbackTriggered).toBe(true)
    expect(res.metrics.mode).toBe('system')
    expect(h.fallbackTexts).toEqual(['Empty or truncated audio must trigger fallback.'])
    expect(h.audio.startedSources).toHaveLength(0)
  })
})
