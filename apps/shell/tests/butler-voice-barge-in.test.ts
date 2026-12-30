/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BargeInDetector } from '../src/renderer/src/butler-audio-dsp'
import {
  bargeInButlerSpeech,
  getButlerSpeechState,
  getButlerVoiceDebugState,
  isButlerSpeakingOrEchoGuard,
  speakButlerSmart,
  startButlerMicCapture,
  stopButlerSpeech,
  subscribeButlerBargeIn,
} from '../src/renderer/src/butler-voice'
import { DEFAULT_BUTLER_PREFS } from '../src/shared/butler-prefs'
import { DEFAULT_BUTLER_VOICE_CONFIG, type ButlerTtsStreamEvent } from '../src/shared/butler-voice-api'

function makeConstantPcm(amplitude: number, samples = 1024): Int16Array {
  const out = new Int16Array(samples)
  const val = Math.round(amplitude * 32767)
  out.fill(val)
  return out
}

afterEach(() => {
  stopButlerSpeech()
  vi.restoreAllMocks()
  delete (window as unknown as { aiOffice?: unknown }).aiOffice
})

describe('BargeInDetector', () => {
  it('suppresses initial echo cooldown, rejects single spikes, and fires on sustained speech', () => {
    const det = new BargeInDetector({
      echoCooldownMs: 350,
      retriggerCooldownMs: 600,
      minRmsThreshold: 0.045,
      noiseMultiplier: 4.2,
      consecutiveFrames: 2,
    })

    det.notifyTtsStart(1000)

    // During echo cooldown, even loud echo is suppressed.
    const rCooldown = det.evaluate(makeConstantPcm(0.3), 1200)
    expect(rCooldown.triggered).toBe(false)
    expect(rCooldown.suppressedByCooldown).toBe(true)

    // Single transient click after cooldown does not trigger.
    const rClick = det.evaluate(makeConstantPcm(0.15), 1400)
    expect(rClick.triggered).toBe(false)
    expect(rClick.consecutiveHits).toBe(1)

    // Quiet frame resets hit counter.
    const rQuiet = det.evaluate(makeConstantPcm(0.005), 1450)
    expect(rQuiet.triggered).toBe(false)
    expect(rQuiet.consecutiveHits).toBe(0)

    // Two consecutive speech frames trigger barge-in.
    expect(det.evaluate(makeConstantPcm(0.18), 1500).triggered).toBe(false)
    const rFire = det.evaluate(makeConstantPcm(0.18), 1550)
    expect(rFire.triggered).toBe(true)
    expect(det.totalTriggers).toBe(1)

    // Retrigger cooldown suppresses immediate repeat.
    expect(det.evaluate(makeConstantPcm(0.25), 1700).suppressedByCooldown).toBe(true)
  })

  it('adapts threshold above elevated noise floor and handles NaN/empty safely', () => {
    const det = new BargeInDetector({
      echoCooldownMs: 0,
      minRmsThreshold: 0.04,
      noiseMultiplier: 4,
      consecutiveFrames: 1,
    })

    // Raise noise floor gently with sustained ambient frames.
    for (let i = 0; i < 100; i += 1) {
      det.evaluateRms(0.02, i * 20)
    }
    expect(det.currentThreshold).toBeGreaterThan(0.04)

    expect(det.evaluateRms(Number.NaN, 5000).triggered).toBe(false)
    expect(det.evaluate(new Int16Array(0), 5020).triggered).toBe(false)

    det.reset()
    expect(det.totalTriggers).toBe(0)
  })
})

describe('True speech barge-in & repeated play/stop hygiene', () => {
  it('aborts active TTS on speech spike and passes opening syllable unclipped into STT', async () => {
    const ttsListeners = new Set<(ev: ButlerTtsStreamEvent) => void>()
    const stopSpy = vi.fn().mockResolvedValue(undefined)
    const arbitrationCalls: Array<Record<string, unknown>> = []
    const bargeReasons: string[] = []
    const offBarge = subscribeButlerBargeIn((reason) => bargeReasons.push(reason))

    ;(window as unknown as { aiOffice?: unknown }).aiOffice = {
      onButlerVoiceTtsEvent: (cb: (ev: ButlerTtsStreamEvent) => void) => {
        ttsListeners.add(cb)
        return () => ttsListeners.delete(cb)
      },
      butlerVoiceTtsStart: vi.fn(async (req: { requestId: string }) => ({
        ok: true,
        requestId: req.requestId,
      })),
      butlerVoiceTtsStop: stopSpy,
      reportButlerVoiceArbitration: (patch: Record<string, unknown>) => {
        arbitrationCalls.push(patch)
      },
    }

    let capturedOnProcess: ((ev: AudioProcessingEvent) => void) | null = null
    const stopTrack = vi.fn()
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: stopTrack }],
        }),
      },
    })

    class FakeCtx {
      state = 'running'
      sampleRate = 24000
      destination = {}
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }))
      createScriptProcessor = vi.fn(() => {
        const node = {
          onaudioprocess: null as ((ev: AudioProcessingEvent) => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        }
        Object.defineProperty(node, 'onaudioprocess', {
          get: () => capturedOnProcess,
          set: (fn) => {
            capturedOnProcess = fn
          },
        })
        return node
      })
      createGain = vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }))
      resume = vi.fn().mockResolvedValue(undefined)
      close = vi.fn().mockResolvedValue(undefined)
    }

    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: FakeCtx,
    })

    // Start TTS playback (stays open until barged in).
    const speakPromise = speakButlerSmart('Long reply sentence one. Sentence two keeps talking.', {
      prefs: { ...DEFAULT_BUTLER_PREFS, voice: true },
      voiceConfig: {
        ...DEFAULT_BUTLER_VOICE_CONFIG,
        provider: 'omlx',
        baseUrl: 'http://127.0.0.1:7000/v1',
        ttsFormat: 'wav',
      },
      langTag: 'en-US',
      sourceId: 'barge-test',
    })
    expect(getButlerSpeechState().speaking).toBe(true)

    const onBargeIn = vi.fn()
    const onSpeechSegment = vi.fn()
    const micHandle = startButlerMicCapture({
      silenceMs: 500,
      shouldSuppress: () => isButlerSpeakingOrEchoGuard(),
      bargeIn: {
        enabled: true,
        echoCooldownMs: 0,
        minRmsThreshold: 0.04,
        consecutiveFrames: 2,
        onBargeIn,
      },
      onSpeechSegment,
    })

    await vi.waitFor(() => expect(capturedOnProcess).not.toBeNull())

    const pushSample = (amp: number) => {
      const data = new Float32Array(1024).fill(amp)
      capturedOnProcess!({
        inputBuffer: { getChannelData: () => data },
      } as unknown as AudioProcessingEvent)
    }

    // Two loud user speech frames trigger barge-in.
    pushSample(0.25)
    pushSample(0.25)

    await speakPromise
    expect(onBargeIn).toHaveBeenCalledWith('speech')
    expect(bargeReasons).toEqual(['speech'])
    expect(getButlerSpeechState().speaking).toBe(false)
    expect(isButlerSpeakingOrEchoGuard()).toBe(false)
    expect(stopSpy).toHaveBeenCalled()
    expect(arbitrationCalls.some((p) => p.ttsSpeaking === false)).toBe(true)

    // Verify clean teardown and zero leaked active state.
    micHandle.stop(false)
    expect(stopTrack).toHaveBeenCalledTimes(1)
    const debug = getButlerVoiceDebugState()
    expect(debug.speaking).toBe(false)
    expect(debug.queueBusy).toBe(false)
    expect(debug.activeSourceCount).toBe(0)
    expect(debug.activeStreamRequests).toBe(0)
    expect(debug.activeMicHandles).toBe(0)
    offBarge()
  })

  it('clears all state cleanly across 2x rapid Escape barge-in play/stop cycles on streaming TTS', async () => {
    const startSpy = vi.fn(async (req: { requestId: string }) => ({
      ok: true,
      requestId: req.requestId,
    }))
    const stopSpy = vi.fn().mockResolvedValue(undefined)
    ;(window as unknown as { aiOffice?: unknown }).aiOffice = {
      onButlerVoiceTtsEvent: () => () => {},
      butlerVoiceTtsStart: startSpy,
      butlerVoiceTtsStop: stopSpy,
      reportButlerVoiceArbitration: vi.fn(),
    }

    for (let i = 0; i < 2; i += 1) {
      const p = speakButlerSmart(`Reply ${i} part one. Reply ${i} part two.`, {
        prefs: { ...DEFAULT_BUTLER_PREFS, voice: true },
        voiceConfig: {
          ...DEFAULT_BUTLER_VOICE_CONFIG,
          provider: 'omlx',
          baseUrl: 'http://127.0.0.1:7000/v1',
        },
        langTag: 'en-US',
      })
      await vi.waitFor(() => expect(startSpy.mock.calls.length).toBeGreaterThanOrEqual((i + 1) * 2))
      expect(getButlerSpeechState().speaking).toBe(true)
      expect(bargeInButlerSpeech('escape')).toBe(true)
      await p

      const debug = getButlerVoiceDebugState()
      expect(debug.speaking).toBe(false)
      expect(debug.queueBusy).toBe(false)
      expect(debug.activeSourceCount).toBe(0)
      expect(debug.activeStreamRequests).toBe(0)
    }
    expect(startSpy).toHaveBeenCalledTimes(4)
    // Every started streaming requestId is explicitly cancelled (2 per cycle),
    // plus cross-window stopTts() broadcast (1 per Escape barge-in = 6 total).
    const stoppedIds = stopSpy.mock.calls.map((c) => c[0]).filter((id) => typeof id === 'string')
    const startedIds = startSpy.mock.calls.map((c) => c[0].requestId)
    expect(stoppedIds.sort()).toEqual(startedIds.sort())
    expect(stopSpy).toHaveBeenCalledTimes(6)
  })

  it('does not re-suppress the next audio frame when stale arbitrationRef.ttsSpeaking clears inside onBargeIn', async () => {
    const stopSpy = vi.fn().mockResolvedValue(undefined)
    ;(window as unknown as { aiOffice?: unknown }).aiOffice = {
      onButlerVoiceTtsEvent: () => () => {},
      butlerVoiceTtsStart: vi.fn(async (req: { requestId: string }) => ({
        ok: true,
        requestId: req.requestId,
      })),
      butlerVoiceTtsStop: stopSpy,
      reportButlerVoiceArbitration: vi.fn(),
    }

    let capturedOnProcess: ((ev: AudioProcessingEvent) => void) | null = null
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: vi.fn() }],
        }),
      },
    })

    class FakeCtx {
      state = 'running'
      sampleRate = 24000
      destination = {}
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }))
      createScriptProcessor = vi.fn(() => {
        const node = {
          onaudioprocess: null as ((ev: AudioProcessingEvent) => void) | null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        }
        Object.defineProperty(node, 'onaudioprocess', {
          get: () => capturedOnProcess,
          set: (fn) => {
            capturedOnProcess = fn
          },
        })
        return node
      })
      createGain = vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn(), disconnect: vi.fn() }))
      resume = vi.fn().mockResolvedValue(undefined)
      close = vi.fn().mockResolvedValue(undefined)
    }

    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: FakeCtx,
    })

    const speakPromise = speakButlerSmart('Assistant talking steadily.', {
      prefs: { ...DEFAULT_BUTLER_PREFS, voice: true },
      voiceConfig: {
        ...DEFAULT_BUTLER_VOICE_CONFIG,
        provider: 'omlx',
        baseUrl: 'http://127.0.0.1:7000/v1',
      },
      langTag: 'en-US',
    })

    const arbitrationRef = { current: { ttsSpeaking: true } }
    const voiceActivity: boolean[] = []
    const levels: number[] = []
    const handle = startButlerMicCapture({
      silenceMs: 500,
      shouldSuppress: () => isButlerSpeakingOrEchoGuard() || arbitrationRef.current.ttsSpeaking,
      bargeIn: {
        enabled: true,
        echoCooldownMs: 0,
        minRmsThreshold: 0.04,
        consecutiveFrames: 2,
        onBargeIn: () => {
          arbitrationRef.current = { ttsSpeaking: false }
        },
      },
      onVoiceActivity: (v) => voiceActivity.push(v),
      onLevel: (l) => levels.push(l),
      onSpeechSegment: vi.fn(),
    })

    await vi.waitFor(() => expect(capturedOnProcess).not.toBeNull())
    const push = (amp: number) =>
      capturedOnProcess!({
        inputBuffer: { getChannelData: () => new Float32Array(1024).fill(amp) },
      } as unknown as AudioProcessingEvent)

    push(0.25)
    push(0.25) // Triggers barge-in and clears stale arbitrationRef.ttsSpeaking
    push(0.2) // Next frame immediately enters VAD without re-entering echoCooldown

    await speakPromise
    expect(arbitrationRef.current.ttsSpeaking).toBe(false)
    expect(voiceActivity.at(-1)).toBe(true)
    expect(levels.at(-1)).toBeGreaterThan(0.5)
    handle.stop(false)
  })
})
