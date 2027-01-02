import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

import { createButlerSapiBridge, type ButlerSapiSpawnedProcess } from './butler-sapi-bridge'
import {
  buildSafeSapiSpawnSpec,
  createOfflineVoiceFallbackController,
  isVoiceHudDismissPhrase,
  sanitizeOfflineSpeechText,
  type OfflineVoiceWebSpeechAdapter,
} from '../../renderer/src/butler-voice-offline'

class FakeChildProcess extends EventEmitter implements ButlerSapiSpawnedProcess {
  readonly pid: number
  killedWith: Array<NodeJS.Signals | number | undefined> = []

  constructor(pid: number) {
    super()
    this.pid = pid
  }

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killedWith.push(signal)
    return true
  }
}

describe('butler-sapi-bridge & butler-voice-offline', () => {
  it('encodes injection payloads strictly as UTF-16LE Base64 data with shell: false', () => {
    const injection = `Hello'); Remove-Item -Recurse C:\\tmp; $(calc.exe) | \`whoami\` & echo "pwn"\r\n\x00\u202e`
    const spec = buildSafeSapiSpawnSpec(injection, { rate: 1.2, voiceName: "Test'); calc #" })

    expect(spec.command).toBe('powershell.exe')
    expect(spec.args).toContain('-NoProfile')
    expect(spec.args).toContain('-NonInteractive')
    expect(spec.args).toContain('-EncodedCommand')
    expect(spec.scriptSource).not.toContain('Remove-Item')
    expect(spec.scriptSource).not.toContain('whoami')
    expect(spec.scriptSource).not.toContain('calc.exe')
    expect(spec.sanitizedText).not.toMatch(/[\x00\u202e\r\n]/)

    // Verify EncodedCommand decodes back to valid PowerShell using FromBase64String.
    const encodedIdx = spec.args.indexOf('-EncodedCommand')
    const decoded = Buffer.from(spec.args[encodedIdx + 1]!, 'base64').toString('utf16le')
    expect(decoded).toContain('FromBase64String')
    expect(decoded).not.toContain('Remove-Item')
  })

  it('kills only the spawned child PID tree on cancel or timeout with zero leftover locks', async () => {
    const spawned: FakeChildProcess[] = []
    const killedPids: number[] = []
    let lastOpts: { shell: false; windowsHide: true; stdio: 'ignore' } | null = null

    const bridge = createButlerSapiBridge({
      platform: 'win32',
      spawnImpl: (_cmd, _args, opts) => {
        lastOpts = opts
        const child = new FakeChildProcess(4242 + spawned.length)
        spawned.push(child)
        return child
      },
      killTreeImpl: (pid) => {
        killedPids.push(pid)
      },
    })

    const speakPromise = bridge.speak({
      requestId: 'req-1',
      text: 'Offline fallback active.',
      timeoutMs: 10_000,
    })
    expect(lastOpts).toEqual({ shell: false, windowsHide: true, stdio: 'ignore' })
    expect(bridge.isActive()).toBe(true)
    expect(bridge.getActivePid()).toBe(4242)

    expect(bridge.stop('req-1')).toBe(true)
    const result = await speakPromise
    expect(result.ok).toBe(false)
    expect(result.cancelled).toBe(true)
    expect(killedPids).toEqual([4242])
    expect(spawned[0]!.killedWith).toContain('SIGKILL')
    expect(bridge.isActive()).toBe(false)
    expect(bridge.getActivePid()).toBeNull()

    // Test timeout kills the child tree cleanly.
    vi.useFakeTimers()
    try {
      const timedPromise = bridge.speak({
        requestId: 'req-timeout',
        text: 'Long synthesis',
        timeoutMs: 2_000,
      })
      expect(bridge.getActivePid()).toBe(4243)
      vi.advanceTimersByTime(2_100)
      const timedRes = await timedPromise
      expect(timedRes.ok).toBe(false)
      expect(timedRes.timedOut).toBe(true)
      expect(killedPids).toEqual([4242, 4243])
      expect(bridge.isActive()).toBe(false)
    } finally {
      vi.useRealTimers()
    }

    bridge.dispose()
  })

  it('supports muted mode without spawning PowerShell', async () => {
    const spawnSpy = vi.fn()
    const bridge = createButlerSapiBridge({
      platform: 'win32',
      spawnImpl: spawnSpy,
    })
    const res = await bridge.speak({ requestId: 'muted-1', text: 'Quiet test', muted: true })
    expect(res.ok).toBe(true)
    expect(res.muted).toBe(true)
    expect(spawnSpy).not.toHaveBeenCalled()
  })

  it('degrades smoothly remote -> web-speech -> sapi -> text-bubble and stays idempotent', async () => {
    const bubbles: string[] = []
    const webSpeech: OfflineVoiceWebSpeechAdapter = {
      isAvailable: () => true,
      speak: vi.fn(async () => ({ ok: false, error: 'speechSynthesis blocked' })),
      cancel: vi.fn(),
    }
    const sapi = {
      speak: vi.fn(async () => ({ ok: false, requestId: 's', error: 'no voices' })),
      stop: vi.fn(),
    }

    const ctrl = createOfflineVoiceFallbackController({
      isOnline: () => true,
      webSpeech,
      sapi,
      onTextBubble: (text) => bubbles.push(text),
    })

    const r1 = await ctrl.speak('First fallback message', {
      remoteSpeak: async () => ({ ok: false, error: 'ECONNREFUSED' }),
    })
    expect(r1.ok).toBe(true)
    expect(r1.tier).toBe('text-bubble')
    expect(r1.fallbackUsed).toBe(true)
    expect(bubbles).toEqual(['First fallback message'])
    expect(ctrl.getStatus().offline).toBe(true)
    expect(ctrl.getStatus().mode).toBe('text-bubble')

    // Repeated fallback to text-bubble while muted is idempotent (no duplicate switch churn).
    const switchesBefore = ctrl.getStatus().fallbackSwitches
    const r2 = await ctrl.speak('Second message', {
      muted: true,
      forceOffline: true,
    })
    expect(r2.tier).toBe('text-bubble')
    expect(bubbles).toHaveLength(2)
    expect(ctrl.getStatus().fallbackSwitches).toBe(switchesBefore)

    ctrl.dispose()
  })

  it('aborts active offline synthesis on Escape / AbortSignal and recognizes step down dismiss', async () => {
    const sapiStop = vi.fn()
    let resolveSapi!: (val: { ok: boolean; requestId: string }) => void
    const ctrl = createOfflineVoiceFallbackController({
      isOnline: () => false,
      webSpeech: { isAvailable: () => false, speak: vi.fn(), cancel: vi.fn() },
      sapi: {
        speak: () =>
          new Promise((resolve) => {
            resolveSapi = resolve
          }),
        stop: sapiStop,
      },
    })

    const abort = new AbortController()
    const run = ctrl.speak('Speaking offline now', { signal: abort.signal })
    await Promise.resolve()
    expect(ctrl.getStatus().mode).toBe('sapi')
    expect(ctrl.getStatus().speaking).toBe(true)

    abort.abort()
    resolveSapi({ ok: true, requestId: 'late' })
    const res = await run
    expect(res.cancelled).toBe(true)
    expect(sapiStop).toHaveBeenCalledTimes(1)
    expect(ctrl.getStatus().speaking).toBe(false)
    expect(ctrl.getStatus().mode).toBe('idle')

    // Persona rule: "step down" and localized dismiss stop active voice cleanly.
    expect(isVoiceHudDismissPhrase('step down')).toBe(true)
    expect(isVoiceHudDismissPhrase('Stand down.')).toBe(true)
    expect(isVoiceHudDismissPhrase('退下吧')).toBe(true)
    expect(isVoiceHudDismissPhrase('open quarterly report')).toBe(false)

    const dismissed = ctrl.handleUserTranscript('Step down')
    expect(dismissed.dismissed).toBe(true)

    // Sanitizes oversized & control-heavy text safely.
    expect(sanitizeOfflineSpeechText('x'.repeat(2500)).length).toBe(1000)
    expect(sanitizeOfflineSpeechText(null)).toBe('')
    expect(sanitizeOfflineSpeechText(undefined)).toBe('')
    expect(isVoiceHudDismissPhrase(null)).toBe(false)
    ctrl.dispose()
  })

  it('falls back STT remote -> web-speech -> text-bubble and handles AbortSignal & control-only speech', async () => {
    const bubbles: Array<{ text: string; channel: 'tts' | 'stt' }> = []
    const cancelListen = vi.fn()
    const ctrl = createOfflineVoiceFallbackController({
      isOnline: () => true,
      webSpeech: {
        isAvailable: () => false,
        speak: vi.fn(),
        cancel: vi.fn(),
        isRecognitionAvailable: () => true,
        listen: vi.fn(async () => ({ ok: false, text: '', error: 'mic denied' })),
        cancelListen,
      },
      onTextBubble: (text, meta) => bubbles.push({ text, channel: meta.channel }),
    })

    const sttRes = await ctrl.listen({
      remoteTranscribe: async () => ({ ok: true, text: '   ' }),
    })
    expect(sttRes.ok).toBe(false)
    expect(sttRes.tier).toBe('text-bubble')
    expect(sttRes.fallbackUsed).toBe(true)
    expect(bubbles).toEqual([{ text: '', channel: 'stt' }])

    // Control-only payload short-circuits cleanly without spawning SAPI.
    const spawnSpy = vi.fn()
    const bridge = createButlerSapiBridge({ platform: 'win32', spawnImpl: spawnSpy })
    const ctrlOnly = await bridge.speak({ requestId: 'ctrl-only', text: '\x00\u202e\r\n   ' })
    expect(ctrlOnly.ok).toBe(true)
    expect(ctrlOnly.muted).toBe(true)
    expect(spawnSpy).not.toHaveBeenCalled()

    // Dismiss phrase during active state releases locks cleanly.
    const activeAbort = new AbortController()
    const pendingSpeak = ctrl.speak('Hello', { signal: activeAbort.signal })
    ctrl.handleUserTranscript('step down')
    const afterDismiss = await pendingSpeak
    expect(afterDismiss.cancelled || afterDismiss.tier === 'text-bubble').toBe(true)
    expect(ctrl.getStatus().speaking).toBe(false)
    expect(ctrl.getStatus().listening).toBe(false)

    ctrl.dispose()
    bridge.dispose()
  })
})
