/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest'

import {
  createVoiceDiagnosticsRunner,
  redactVoiceSecrets,
} from '../src/renderer/src/butler-voice-diagnostics'
import { DEFAULT_BUTLER_VOICE_CONFIG, type ButlerTtsStreamEvent } from '../src/shared/butler-voice-api'

function makeValidWav(sampleCount = 160, sampleRate = 24000): Uint8Array {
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
  return new Uint8Array(buf)
}

describe('redactVoiceSecrets', () => {
  it('redacts raw configured keys, Bearer headers, sk-/gsk- tokens, basic auth, and query params', () => {
    const rawKey = 'my-super-secret-custom-key-9999'
    const input = [
      `Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret`,
      `key=${rawKey}`,
      `OpenAI sk-proj-1234567890abcdef`,
      `Groq gsk_1234567890abcdef`,
      `url https://user:pass123@api.example.com/v1?api_key=abc123&token=xyz789`,
    ].join(' | ')

    const redacted = redactVoiceSecrets(input, [rawKey])
    expect(redacted).not.toContain(rawKey)
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9')
    expect(redacted).not.toContain('sk-proj-1234567890abcdef')
    expect(redacted).not.toContain('pass123')
    expect(redacted).not.toContain('abc123')
    expect(redacted).not.toContain('xyz789')
    expect(redacted).toContain('[REDACTED]')
  })
})

describe('createVoiceDiagnosticsRunner', () => {
  const configuredCfg = {
    ...DEFAULT_BUTLER_VOICE_CONFIG,
    provider: 'openai' as const,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test-secret-key-12345678',
    ttsFormat: 'wav' as const,
    fallbackToSystem: true,
  }

  it('passes full STT, TTS, WAV decode, and local fallback checks', async () => {
    const listeners = new Set<(ev: ButlerTtsStreamEvent) => void>()
    const startTtsSpy = vi.fn(async (req) => {
      queueMicrotask(() => {
        for (const cb of [...listeners]) {
          cb({
            requestId: req.requestId,
            type: 'chunk',
            chunk: makeValidWav(200),
            contentType: 'audio/wav',
            format: 'wav',
          })
          cb({ requestId: req.requestId, type: 'done' })
        }
      })
      return { ok: true, requestId: req.requestId }
    })
    const runner = createVoiceDiagnosticsRunner({
      probe: vi.fn(async (req) => ({
        ok: true,
        latencyMs: req?.target === 'stt' ? 42 : 55,
        httpStatus: 200,
        contentType: 'application/json',
        sttModels: ['whisper-1'],
        ttsModels: ['tts-1'],
        voices: ['alloy', 'nova'],
      })),
      startTts: startTtsSpy,
      onTtsEvent: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      hasSpeechSynthesis: () => true,
      listSystemVoices: async () => [{ name: 'Microsoft David', lang: 'en-US' }],
    })

    const report = await runner.run(configuredCfg)
    expect(report.overall).toBe('pass')
    expect(startTtsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        configOverride: expect.objectContaining({
          baseUrl: configuredCfg.baseUrl,
          apiKey: configuredCfg.apiKey,
          ttsFormat: 'wav',
        }),
      }),
    )
    expect(report.ttfaMs).not.toBeNull()
    expect(report.systemVoiceCount).toBe(1)
    expect(report.checks.map((c) => [c.id, c.status])).toEqual([
      ['stt', 'pass'],
      ['tts', 'pass'],
      ['decode', 'pass'],
      ['fallback', 'pass'],
    ])
    expect(listeners.size).toBe(0)
  })

  it('redacts API keys in HTTP 401/429/500 failure details', async () => {
    const runner = createVoiceDiagnosticsRunner({
      probe: vi.fn(async (req) => ({
        ok: false,
        latencyMs: 30,
        httpStatus: req?.target === 'stt' ? 401 : 500,
        contentType: 'application/json',
        sttModels: [],
        ttsModels: [],
        voices: [],
        error: `HTTP 401: invalid Bearer ${configuredCfg.apiKey}`,
      })),
      hasSpeechSynthesis: () => true,
      listSystemVoices: async () => [{ name: 'Local Voice', lang: 'en-US' }],
    })

    const report = await runner.run(configuredCfg)
    expect(report.overall).toBe('fail')
    for (const check of report.checks) {
      expect(check.detail).not.toContain(configuredCfg.apiKey)
    }
    expect(report.checks.find((c) => c.id === 'decode')?.status).toBe('skip')
    expect(report.checks.find((c) => c.id === 'fallback')?.status).toBe('pass')
  })

  it('reports decode failure on malformed audio bytes without crashing', async () => {
    const listeners = new Set<(ev: ButlerTtsStreamEvent) => void>()
    const runner = createVoiceDiagnosticsRunner({
      probe: vi.fn(async () => ({
        ok: true,
        latencyMs: 20,
        httpStatus: 200,
        contentType: 'application/json',
        sttModels: ['whisper-1'],
        ttsModels: ['tts-1'],
        voices: ['alloy'],
      })),
      startTts: vi.fn(async (req) => {
        queueMicrotask(() => {
          for (const cb of [...listeners]) {
            cb({
              requestId: req.requestId,
              type: 'chunk',
              chunk: new Uint8Array([0x00, 0x01, 0x02, 0x03]),
              contentType: 'audio/mpeg',
              format: 'mp3',
            })
            cb({ requestId: req.requestId, type: 'done' })
          }
        })
        return { ok: true, requestId: req.requestId }
      }),
      onTtsEvent: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      decodeAudioData: vi.fn().mockRejectedValue(new Error('Corrupt MP3 frame')),
      hasSpeechSynthesis: () => true,
      listSystemVoices: async () => [{ name: 'Voice', lang: 'en-US' }],
    })

    const report = await runner.run({ ...configuredCfg, ttsFormat: 'mp3' })
    const decodeCheck = report.checks.find((c) => c.id === 'decode')
    expect(decodeCheck?.status).toBe('fail')
    expect(decodeCheck?.detail).toContain('Corrupt MP3 frame')
  })

  it('enforces single-flight guard on double-click and stays deterministic across 2x runs', async () => {
    let probeCalls = 0
    const runner = createVoiceDiagnosticsRunner({
      probe: vi.fn(async () => {
        probeCalls += 1
        await new Promise((r) => setTimeout(r, 20))
        return {
          ok: true,
          latencyMs: 18,
          httpStatus: 200,
          contentType: 'application/json',
          sttModels: ['whisper-1'],
          ttsModels: ['tts-1'],
          voices: ['alloy'],
        }
      }),
      hasSpeechSynthesis: () => true,
      listSystemVoices: async () => [{ name: 'Voice', lang: 'en-US' }],
    })

    // Triple rapid click -> shares single in-flight probe (2 calls: stt + tts).
    const [r1, r2, r3] = await Promise.all([
      runner.run(configuredCfg),
      runner.run(configuredCfg),
      runner.run(configuredCfg),
    ])
    expect(r1).toBe(r2)
    expect(r2).toBe(r3)
    expect(probeCalls).toBe(2)
    expect(runner.isRunning()).toBe(false)

    // Second sequential run works cleanly.
    const r4 = await runner.run(configuredCfg)
    expect(probeCalls).toBe(4)
    expect(r4.overall).toBe(r1.overall)
    expect(runner.isRunning()).toBe(false)
  })

  it('cancels pending TTS sample probe cleanly via AbortSignal', async () => {
    const listeners = new Set<(ev: ButlerTtsStreamEvent) => void>()
    const stopSpy = vi.fn()
    const runner = createVoiceDiagnosticsRunner({
      probe: vi.fn(async () => ({
        ok: true,
        latencyMs: 10,
        httpStatus: 200,
        contentType: 'application/json',
        sttModels: [],
        ttsModels: [],
        voices: [],
      })),
      startTts: vi.fn(async (req) => ({ ok: true, requestId: req.requestId })),
      stopTts: stopSpy,
      onTtsEvent: (cb) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      hasSpeechSynthesis: () => true,
      listSystemVoices: async () => [],
      ttsSampleTimeoutMs: 5000,
    })

    const ac = new AbortController()
    const promise = runner.run(configuredCfg, { signal: ac.signal })
    await vi.waitFor(() => expect(listeners.size).toBe(1))
    ac.abort()
    const report = await promise
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(listeners.size).toBe(0)
    expect(report.checks.find((c) => c.id === 'decode')?.status).toBe('fail')
    expect(runner.isRunning()).toBe(false)
  })
})
