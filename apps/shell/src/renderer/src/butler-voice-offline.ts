/**
 * Zero-config offline voice fallback controller for Butler HUD.
 *
 * Fallback chains:
 * - TTS: `remote` -> `web-speech` -> `sapi` (Windows PowerShell bridge) -> `text-bubble`
 * - STT: `remote` -> `web-speech` (`SpeechRecognition`) -> `text-bubble`
 *
 * Pure & DOM-optional so Vitest runs every edge case (command injection,
 * Escape/AbortSignal mid-synthesis, idempotent tier switches, "step down"
 * dismiss handling) deterministically without launching audio hardware.
 */

import type {
  ButlerOfflineVoiceStatus,
  ButlerOfflineVoiceTier,
  ButlerSapiSpeakRequest,
  ButlerSapiSpeakResult,
} from '../../shared/butler-voice-hud-api'

const MAX_OFFLINE_SPEECH_CHARS = 1000
const DEFAULT_WEB_SPEECH_TIMEOUT_MS = 18_000
const DEFAULT_SAPI_CLIENT_TIMEOUT_MS = 20_000
const DEFAULT_STT_TIMEOUT_MS = 12_000

// Strip ASCII C0/DEL (keep normal space), bidi override/isolate chars, and BOM.
const OFFLINE_CTRL_BIDI_RE =
  /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g

const STEP_DOWN_DISMISS_EXACT = new Set([
  'step down',
  'stand down',
  'stop listening',
  'end call',
  'end chat',
  'dismiss',
  'quiet',
  'cancel voice',
  'mute',
])

const STEP_DOWN_DISMISS_CJK = new Set([
  '退下',
  '退下吧',
  '先退下',
  '停止倾听',
  '关闭语音',
  '不用听了',
  '休息吧',
  '先这样',
  '挂断',
])

export interface SapiSpawnSpec {
  readonly command: 'powershell.exe'
  readonly args: readonly string[]
  readonly sanitizedText: string
  readonly scriptSource: string
}

export interface OfflineVoiceRunResult {
  readonly ok: boolean
  readonly tier: ButlerOfflineVoiceTier
  readonly cancelled: boolean
  readonly fallbackUsed: boolean
  readonly text?: string
  readonly reason?: string
}

export interface OfflineTtsSpeakOptions {
  readonly signal?: AbortSignal
  readonly langTag?: string
  readonly rate?: number
  readonly voiceName?: string
  readonly muted?: boolean
  readonly forceOffline?: boolean
  readonly remoteSpeak?: (text: string, signal: AbortSignal) => Promise<{ ok: boolean; error?: string }>
}

export interface OfflineSttListenOptions {
  readonly signal?: AbortSignal
  readonly langTag?: string
  readonly timeoutMs?: number
  readonly forceOffline?: boolean
  readonly remoteTranscribe?: (signal: AbortSignal) => Promise<{ ok: boolean; text: string; error?: string }>
}

export interface OfflineVoiceWebSpeechAdapter {
  isAvailable(): boolean
  speak(
    text: string,
    opts: { langTag?: string; rate?: number; voiceName?: string; signal: AbortSignal },
  ): Promise<{ ok: boolean; error?: string }>
  cancel(): void
  isRecognitionAvailable?(): boolean
  listen?(opts: {
    langTag?: string
    timeoutMs: number
    signal: AbortSignal
  }): Promise<{ ok: boolean; text: string; error?: string }>
  cancelListen?(): void
}

export interface OfflineVoiceSapiAdapter {
  speak(req: ButlerSapiSpeakRequest): Promise<ButlerSapiSpeakResult>
  stop(requestId?: string): Promise<void> | void
}

export interface OfflineVoiceFallbackDeps {
  readonly isOnline?: () => boolean
  readonly webSpeech?: OfflineVoiceWebSpeechAdapter
  readonly sapi?: OfflineVoiceSapiAdapter
  readonly onTextBubble?: (text: string, meta: { reason: string | null; channel: 'tts' | 'stt' }) => void
  readonly onStatusChange?: (status: ButlerOfflineVoiceStatus) => void
  readonly now?: () => number
  readonly defaultMuted?: boolean
}

export interface OfflineVoiceFallbackController {
  getStatus(): ButlerOfflineVoiceStatus
  subscribe(listener: (status: ButlerOfflineVoiceStatus) => void): () => void
  speak(text: string, opts?: OfflineTtsSpeakOptions): Promise<OfflineVoiceRunResult>
  listen(opts?: OfflineSttListenOptions): Promise<OfflineVoiceRunResult>
  stop(reason?: string): void
  handleUserTranscript(transcript: string): { dismissed: boolean }
  dispose(): void
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

/** Encode a JS string as UTF-16LE Base64 (matching PowerShell `-EncodedCommand` / `Unicode`). */
export function encodeUtf16LeBase64(input: string): string {
  const bytes = new Uint8Array(input.length * 2)
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    bytes[i * 2] = code & 0xff
    bytes[i * 2 + 1] = (code >> 8) & 0xff
  }
  return encodeBase64Bytes(bytes)
}

/** Escape arbitrary text safely for inclusion inside a PowerShell single-quoted string literal. */
export function escapePowerShellSingleQuoted(value: string): string {
  return value.replace(/'/g, "''")
}

/** Strip control chars, bidi overrides, and line breaks for safe offline speech synthesis. */
export function sanitizeOfflineSpeechText(raw: unknown, maxChars = MAX_OFFLINE_SPEECH_CHARS): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw
    .replace(OFFLINE_CTRL_BIDI_RE, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return ''
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : MAX_OFFLINE_SPEECH_CHARS
  if (cleaned.length <= limit) return cleaned
  const points = Array.from(cleaned)
  return points.slice(0, limit).join('').trim()
}

/** Convert a normalized playback rate (0.7-1.6) to Windows SAPI integer rate (-10..10). */
function rateToSapiScale(rate: number | undefined): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return 0
  const clamped = Math.min(1.6, Math.max(0.7, rate))
  return Math.max(-10, Math.min(10, Math.round((clamped - 1) * 10)))
}

/**
 * Build a command-injection-proof PowerShell SAPI invocation spec.
 *
 * Neither `text` nor `voiceName` is ever parsed as PowerShell syntax: both are
 * encoded as UTF-16LE Base64 strings and decoded purely as data inside a fixed
 * static script invoked via `-EncodedCommand` with `shell: false`.
 */
export function buildSafeSapiSpawnSpec(
  rawText: string,
  opts?: { readonly rate?: number; readonly voiceName?: string },
): SapiSpawnSpec {
  const sanitizedText = sanitizeOfflineSpeechText(rawText)
  const textB64 = encodeUtf16LeBase64(sanitizedText)
  const safeVoice = sanitizeOfflineSpeechText(opts?.voiceName ?? '', 120)
  const voiceB64 = safeVoice ? encodeUtf16LeBase64(safeVoice) : ''
  const sapiRate = rateToSapiScale(opts?.rate)

  const scriptLines = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Speech',
    '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    `$synth.Rate = ${sapiRate}`,
    `$text = [System.Text.Encoding]::Unicode.GetString([System.Convert]::FromBase64String('${escapePowerShellSingleQuoted(textB64)}'))`,
  ]
  if (voiceB64) {
    scriptLines.push(
      `$voice = [System.Text.Encoding]::Unicode.GetString([System.Convert]::FromBase64String('${escapePowerShellSingleQuoted(voiceB64)}'))`,
      'try { $synth.SelectVoice($voice) } catch {}',
    )
  }
  scriptLines.push('$synth.Speak($text)')
  const scriptSource = scriptLines.join('; ')
  const encodedCommand = encodeUtf16LeBase64(scriptSource)

  return {
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand],
    sanitizedText,
    scriptSource,
  }
}

/**
 * Check whether an utterance requests dismissing the Butler voice session
 * (including `"step down"` and localized equivalents).
 */
export function isVoiceHudDismissPhrase(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const cleaned = raw.replace(OFFLINE_CTRL_BIDI_RE, '').trim()
  if (!cleaned) return false
  const en = cleaned
    .toLowerCase()
    .replace(/[^\w\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (STEP_DOWN_DISMISS_EXACT.has(en)) return true
  const cjk = cleaned.replace(/[\s\p{P}\p{S}]+/gu, '')
  return STEP_DOWN_DISMISS_CJK.has(cjk)
}

function createDefaultWebSpeechAdapter(): OfflineVoiceWebSpeechAdapter {
  let activeRecognition: { abort?: () => void } | null = null
  return {
    isAvailable(): boolean {
      return (
        typeof window !== 'undefined' &&
        'speechSynthesis' in window &&
        typeof SpeechSynthesisUtterance !== 'undefined'
      )
    },
    speak(text, opts): Promise<{ ok: boolean; error?: string }> {
      if (!this.isAvailable()) {
        return Promise.resolve({ ok: false, error: 'Web Speech synthesis unavailable' })
      }
      const synth = window.speechSynthesis
      return new Promise((resolve) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | null = null
        const finish = (result: { ok: boolean; error?: string }): void => {
          if (settled) return
          settled = true
          if (timer !== null) clearTimeout(timer)
          opts.signal.removeEventListener('abort', onAbort)
          resolve(result)
        }
        const onAbort = (): void => {
          try {
            synth.cancel()
          } catch {
            // Ignore cancel failure.
          }
          finish({ ok: false, error: 'aborted' })
        }
        opts.signal.addEventListener('abort', onAbort, { once: true })
        try {
          synth.cancel()
          const utterance = new SpeechSynthesisUtterance(text)
          if (opts.langTag) utterance.lang = opts.langTag
          if (typeof opts.rate === 'number' && Number.isFinite(opts.rate)) {
            utterance.rate = Math.min(1.6, Math.max(0.7, opts.rate))
          }
          utterance.onend = () => finish({ ok: true })
          utterance.onerror = (ev) => finish({ ok: false, error: ev?.error || 'Web Speech error' })
          synth.speak(utterance)
          timer = setTimeout(() => {
            try {
              synth.cancel()
            } catch {
              // Ignore timeout cancel failure.
            }
            finish({ ok: false, error: 'Web Speech timeout' })
          }, DEFAULT_WEB_SPEECH_TIMEOUT_MS)
        } catch (err) {
          finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
        }
      })
    },
    cancel(): void {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel()
        } catch {
          // Ignore cancel errors.
        }
      }
    },
    isRecognitionAvailable(): boolean {
      if (typeof window === 'undefined') return false
      const w = window as unknown as {
        SpeechRecognition?: unknown
        webkitSpeechRecognition?: unknown
      }
      return typeof w.SpeechRecognition === 'function' || typeof w.webkitSpeechRecognition === 'function'
    },
    listen(opts): Promise<{ ok: boolean; text: string; error?: string }> {
      if (!this.isRecognitionAvailable?.()) {
        return Promise.resolve({ ok: false, text: '', error: 'Web Speech recognition unavailable' })
      }
      const w = window as unknown as {
        SpeechRecognition?: new () => {
          lang: string
          interimResults: boolean
          maxAlternatives: number
          onresult: ((ev: { results?: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void) | null
          onerror: ((ev: { error?: string }) => void) | null
          onend: (() => void) | null
          start(): void
          abort(): void
        }
        webkitSpeechRecognition?: new () => {
          lang: string
          interimResults: boolean
          maxAlternatives: number
          onresult: ((ev: { results?: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void) | null
          onerror: ((ev: { error?: string }) => void) | null
          onend: (() => void) | null
          start(): void
          abort(): void
        }
      }
      const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition
      if (!Ctor) {
        return Promise.resolve({ ok: false, text: '', error: 'Web Speech recognition unavailable' })
      }
      return new Promise((resolve) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | null = null
        let recog: {
          lang: string
          interimResults: boolean
          maxAlternatives: number
          onresult: ((ev: { results?: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void) | null
          onerror: ((ev: { error?: string }) => void) | null
          onend: (() => void) | null
          start(): void
          abort(): void
        } | null = null
        const finish = (res: { ok: boolean; text: string; error?: string }): void => {
          if (settled) return
          settled = true
          if (timer !== null) clearTimeout(timer)
          opts.signal.removeEventListener('abort', onAbort)
          if (activeRecognition === recog) activeRecognition = null
          resolve(res)
        }
        const onAbort = (): void => {
          try {
            recog?.abort()
          } catch {
            // Ignore abort failure.
          }
          finish({ ok: false, text: '', error: 'aborted' })
        }
        opts.signal.addEventListener('abort', onAbort, { once: true })
        try {
          recog = new Ctor()
          activeRecognition = recog
          recog.lang = opts.langTag || 'en-US'
          recog.interimResults = false
          recog.maxAlternatives = 1
          recog.onresult = (ev) => {
            const first = ev?.results?.[0]?.[0]?.transcript ?? ''
            const text = first.trim()
            finish(text ? { ok: true, text } : { ok: false, text: '', error: 'empty' })
          }
          recog.onerror = (ev) => finish({ ok: false, text: '', error: ev?.error || 'recognition-error' })
          recog.onend = () => finish({ ok: false, text: '', error: 'ended-without-result' })
          recog.start()
          timer = setTimeout(() => {
            try {
              recog?.abort()
            } catch {
              // Ignore timeout abort failure.
            }
            finish({ ok: false, text: '', error: 'timeout' })
          }, opts.timeoutMs)
        } catch (err) {
          finish({ ok: false, text: '', error: err instanceof Error ? err.message : String(err) })
        }
      })
    },
    cancelListen(): void {
      try {
        activeRecognition?.abort?.()
      } catch {
        // Ignore abort failure.
      }
      activeRecognition = null
    },
  }
}

/**
 * Create a resilient offline fallback controller for Butler HUD TTS & STT.
 *
 * Guarantees:
 * - Zero audio hangs: every tier carries an explicit abort/timeout boundary.
 * - Idempotent tier transitions: repeated switches to the same tier never
 *   increment fallback churn or double-trigger teardown.
 * - Clean Escape/AbortSignal cancellation: cancels active Web Speech and SAPI
 *   child requests and releases locks immediately.
 */
export function createOfflineVoiceFallbackController(
  deps: OfflineVoiceFallbackDeps = {},
): OfflineVoiceFallbackController {
  const nowFn = deps.now ?? (() => Date.now())
  const isOnlineFn =
    deps.isOnline ?? (() => (typeof navigator !== 'undefined' ? navigator.onLine !== false : true))
  const webSpeech = deps.webSpeech ?? createDefaultWebSpeechAdapter()
  const listeners = new Set<(status: ButlerOfflineVoiceStatus) => void>()

  let runCounter = 0
  let activeController: AbortController | null = null
  let activeSapiRequestId: string | null = null
  let disposed = false

  let status: ButlerOfflineVoiceStatus = {
    mode: 'idle',
    channel: 'none',
    offline: false,
    speaking: false,
    listening: false,
    activeRunId: 0,
    fallbackSwitches: 0,
    lastReason: null,
    lastTextBubble: null,
    updatedAt: nowFn(),
  }

  const updateStatus = (
    patch: Partial<Omit<ButlerOfflineVoiceStatus, 'updatedAt' | 'fallbackSwitches'>>,
    opts?: { countSwitch?: boolean },
  ): void => {
    const nextMode = patch.mode ?? status.mode
    const isSwitch =
      opts?.countSwitch === true &&
      nextMode !== 'idle' &&
      nextMode !== 'remote' &&
      nextMode !== status.mode
    const next: ButlerOfflineVoiceStatus = {
      ...status,
      ...patch,
      fallbackSwitches: status.fallbackSwitches + (isSwitch ? 1 : 0),
      updatedAt: nowFn(),
    }
    const unchanged =
      next.mode === status.mode &&
      next.channel === status.channel &&
      next.offline === status.offline &&
      next.speaking === status.speaking &&
      next.listening === status.listening &&
      next.activeRunId === status.activeRunId &&
      next.fallbackSwitches === status.fallbackSwitches &&
      next.lastReason === status.lastReason &&
      next.lastTextBubble === status.lastTextBubble
    if (unchanged) return
    status = next
    deps.onStatusChange?.(status)
    for (const listener of [...listeners]) {
      try {
        listener(status)
      } catch {
        // Keep audio state machine isolated from listener errors.
      }
    }
  }

  const cancelActive = (reason = 'cancelled'): void => {
    runCounter += 1
    const controller = activeController
    activeController = null
    if (controller && !controller.signal.aborted) {
      controller.abort()
    }
    const sapiReqId = activeSapiRequestId
    activeSapiRequestId = null
    if (sapiReqId && deps.sapi) {
      try {
        void deps.sapi.stop(sapiReqId)
      } catch {
        // Best-effort SAPI child stop.
      }
    }
    try {
      webSpeech.cancel()
    } catch {
      // Ignore cancel error.
    }
    try {
      webSpeech.cancelListen?.()
    } catch {
      // Ignore listen cancel error.
    }
    if (status.speaking || status.listening || status.activeRunId !== 0) {
      updateStatus({
        mode: 'idle',
        channel: 'none',
        speaking: false,
        listening: false,
        activeRunId: 0,
        lastReason: reason,
      })
    }
  }

  const linkExternalSignal = (external: AbortSignal | undefined, internal: AbortController): (() => void) => {
    if (!external) return () => undefined
    const onAbort = (): void => {
      if (!internal.signal.aborted) {
        cancelActive('aborted')
      }
    }
    if (external.aborted) {
      onAbort()
      return () => undefined
    }
    external.addEventListener('abort', onAbort, { once: true })
    return () => external.removeEventListener('abort', onAbort)
  }

  const speak = async (
    rawText: string,
    opts: OfflineTtsSpeakOptions = {},
  ): Promise<OfflineVoiceRunResult> => {
    if (disposed) {
      return { ok: false, tier: 'text-bubble', cancelled: true, fallbackUsed: false, reason: 'disposed' }
    }
    const text = sanitizeOfflineSpeechText(rawText)
    if (!text) {
      return { ok: true, tier: 'text-bubble', cancelled: false, fallbackUsed: false, reason: 'empty' }
    }

    cancelActive('preempted')
    const runId = ++runCounter
    const internal = new AbortController()
    activeController = internal
    const unlink = linkExternalSignal(opts.signal, internal)
    const muted = Boolean(opts.muted ?? deps.defaultMuted)

    const isStale = (): boolean => disposed || runId !== runCounter || internal.signal.aborted
    let lastReason: string | null = null
    let fallbackUsed = false

    const finish = (res: OfflineVoiceRunResult): OfflineVoiceRunResult => {
      unlink()
      if (activeController === internal) activeController = null
      if (runId === runCounter) {
        updateStatus({
          speaking: false,
          listening: false,
          activeRunId: 0,
          ...(res.cancelled ? { mode: 'idle', channel: 'none', lastReason: res.reason ?? 'cancelled' } : {}),
        })
      }
      return res
    }

    if (isStale()) {
      return finish({ ok: false, tier: 'text-bubble', cancelled: true, fallbackUsed: false, reason: 'aborted' })
    }

    // Tier 1: Remote/LAN streaming TTS when online and configured.
    const canTryRemote = !opts.forceOffline && isOnlineFn() && typeof opts.remoteSpeak === 'function'
    if (canTryRemote) {
      updateStatus({
        mode: 'remote',
        channel: 'tts',
        offline: false,
        speaking: true,
        listening: false,
        activeRunId: runId,
        lastReason: null,
      })
      try {
        const res = await opts.remoteSpeak!(text, internal.signal)
        if (isStale()) {
          return finish({ ok: false, tier: 'remote', cancelled: true, fallbackUsed: false, reason: 'aborted' })
        }
        if (res.ok) {
          return finish({ ok: true, tier: 'remote', cancelled: false, fallbackUsed: false })
        }
        lastReason = res.error || 'remote-tts-failed'
      } catch (err) {
        if (isStale()) {
          return finish({ ok: false, tier: 'remote', cancelled: true, fallbackUsed: false, reason: 'aborted' })
        }
        lastReason = err instanceof Error ? err.message : String(err)
      }
      fallbackUsed = true
    } else {
      fallbackUsed = true
      lastReason = opts.forceOffline ? 'forced-offline' : isOnlineFn() ? 'remote-unconfigured' : 'offline'
    }

    // Tier 2: Local Web Speech synthesis (skipped when muted in automated checks).
    if (!muted && webSpeech.isAvailable()) {
      updateStatus(
        {
          mode: 'web-speech',
          channel: 'tts',
          offline: true,
          speaking: true,
          listening: false,
          activeRunId: runId,
          lastReason,
        },
        { countSwitch: true },
      )
      try {
        const res = await webSpeech.speak(text, {
          langTag: opts.langTag,
          rate: opts.rate,
          voiceName: opts.voiceName,
          signal: internal.signal,
        })
        if (isStale()) {
          return finish({ ok: false, tier: 'web-speech', cancelled: true, fallbackUsed, reason: 'aborted' })
        }
        if (res.ok) {
          return finish({ ok: true, tier: 'web-speech', cancelled: false, fallbackUsed, reason: lastReason ?? undefined })
        }
        lastReason = res.error || 'web-speech-failed'
      } catch (err) {
        if (isStale()) {
          return finish({ ok: false, tier: 'web-speech', cancelled: true, fallbackUsed, reason: 'aborted' })
        }
        lastReason = err instanceof Error ? err.message : String(err)
      }
    }

    // Tier 3: Windows SAPI PowerShell speech bridge (with safe Base64 payload + PID abort).
    // Skip process synthesis when muted so silent/automated runs fall straight to text bubble.
    if (!muted && deps.sapi) {
      const sapiReqId = `sapi-${runId}-${nowFn()}`
      activeSapiRequestId = sapiReqId
      updateStatus(
        {
          mode: 'sapi',
          channel: 'tts',
          offline: true,
          speaking: true,
          listening: false,
          activeRunId: runId,
          lastReason,
        },
        { countSwitch: true },
      )
      try {
        const res = await deps.sapi.speak({
          requestId: sapiReqId,
          text,
          rate: opts.rate,
          voiceName: opts.voiceName,
          timeoutMs: DEFAULT_SAPI_CLIENT_TIMEOUT_MS,
          muted,
        })
        if (activeSapiRequestId === sapiReqId) activeSapiRequestId = null
        if (isStale()) {
          return finish({ ok: false, tier: 'sapi', cancelled: true, fallbackUsed, reason: 'aborted' })
        }
        if (res.ok) {
          return finish({ ok: true, tier: 'sapi', cancelled: false, fallbackUsed, reason: lastReason ?? undefined })
        }
        lastReason = res.error || 'sapi-failed'
      } catch (err) {
        if (activeSapiRequestId === sapiReqId) activeSapiRequestId = null
        if (isStale()) {
          return finish({ ok: false, tier: 'sapi', cancelled: true, fallbackUsed, reason: 'aborted' })
        }
        lastReason = err instanceof Error ? err.message : String(err)
      }
    }

    // Tier 4: Instant text-bubble fallback so users never miss a reply.
    if (isStale()) {
      return finish({ ok: false, tier: 'text-bubble', cancelled: true, fallbackUsed, reason: 'aborted' })
    }
    updateStatus(
      {
        mode: 'text-bubble',
        channel: 'tts',
        offline: true,
        speaking: false,
        listening: false,
        activeRunId: runId,
        lastReason,
        lastTextBubble: text,
      },
      { countSwitch: true },
    )
    deps.onTextBubble?.(text, { reason: lastReason, channel: 'tts' })
    return finish({
      ok: true,
      tier: 'text-bubble',
      cancelled: false,
      fallbackUsed: true,
      text,
      reason: lastReason ?? undefined,
    })
  }

  const listen = async (opts: OfflineSttListenOptions = {}): Promise<OfflineVoiceRunResult> => {
    if (disposed) {
      return { ok: false, tier: 'text-bubble', cancelled: true, fallbackUsed: false, reason: 'disposed' }
    }
    cancelActive('preempted')
    const runId = ++runCounter
    const internal = new AbortController()
    activeController = internal
    const unlink = linkExternalSignal(opts.signal, internal)
    const isStale = (): boolean => disposed || runId !== runCounter || internal.signal.aborted
    let lastReason: string | null = null
    let fallbackUsed = false

    const finish = (res: OfflineVoiceRunResult): OfflineVoiceRunResult => {
      unlink()
      if (activeController === internal) activeController = null
      if (runId === runCounter) {
        updateStatus({
          speaking: false,
          listening: false,
          activeRunId: 0,
          ...(res.cancelled ? { mode: 'idle', channel: 'none', lastReason: res.reason ?? 'cancelled' } : {}),
        })
      }
      return res
    }

    if (isStale()) {
      return finish({ ok: false, tier: 'text-bubble', cancelled: true, fallbackUsed: false, reason: 'aborted' })
    }

    const canTryRemote = !opts.forceOffline && isOnlineFn() && typeof opts.remoteTranscribe === 'function'
    if (canTryRemote) {
      updateStatus({
        mode: 'remote',
        channel: 'stt',
        offline: false,
        speaking: false,
        listening: true,
        activeRunId: runId,
        lastReason: null,
      })
      try {
        const res = await opts.remoteTranscribe!(internal.signal)
        if (isStale()) {
          return finish({ ok: false, tier: 'remote', cancelled: true, fallbackUsed: false, reason: 'aborted' })
        }
        if (res.ok && res.text.trim()) {
          return finish({ ok: true, tier: 'remote', cancelled: false, fallbackUsed: false, text: res.text.trim() })
        }
        lastReason = res.error || 'remote-stt-failed'
      } catch (err) {
        if (isStale()) {
          return finish({ ok: false, tier: 'remote', cancelled: true, fallbackUsed: false, reason: 'aborted' })
        }
        lastReason = err instanceof Error ? err.message : String(err)
      }
      fallbackUsed = true
    } else {
      fallbackUsed = true
      lastReason = opts.forceOffline ? 'forced-offline' : isOnlineFn() ? 'remote-unconfigured' : 'offline'
    }

    if (webSpeech.isRecognitionAvailable?.() && typeof webSpeech.listen === 'function') {
      updateStatus(
        {
          mode: 'web-speech',
          channel: 'stt',
          offline: true,
          speaking: false,
          listening: true,
          activeRunId: runId,
          lastReason,
        },
        { countSwitch: true },
      )
      try {
        const res = await webSpeech.listen({
          langTag: opts.langTag,
          timeoutMs: opts.timeoutMs ?? DEFAULT_STT_TIMEOUT_MS,
          signal: internal.signal,
        })
        if (isStale()) {
          return finish({ ok: false, tier: 'web-speech', cancelled: true, fallbackUsed, reason: 'aborted' })
        }
        if (res.ok && res.text.trim()) {
          return finish({
            ok: true,
            tier: 'web-speech',
            cancelled: false,
            fallbackUsed,
            text: res.text.trim(),
            reason: lastReason ?? undefined,
          })
        }
        lastReason = res.error || 'web-speech-stt-failed'
      } catch (err) {
        if (isStale()) {
          return finish({ ok: false, tier: 'web-speech', cancelled: true, fallbackUsed, reason: 'aborted' })
        }
        lastReason = err instanceof Error ? err.message : String(err)
      }
    }

    if (isStale()) {
      return finish({ ok: false, tier: 'text-bubble', cancelled: true, fallbackUsed, reason: 'aborted' })
    }
    updateStatus(
      {
        mode: 'text-bubble',
        channel: 'stt',
        offline: true,
        speaking: false,
        listening: false,
        activeRunId: runId,
        lastReason,
      },
      { countSwitch: true },
    )
    deps.onTextBubble?.('', { reason: lastReason, channel: 'stt' })
    return finish({
      ok: false,
      tier: 'text-bubble',
      cancelled: false,
      fallbackUsed: true,
      reason: lastReason ?? 'offline-text-fallback',
    })
  }

  return {
    getStatus(): ButlerOfflineVoiceStatus {
      return { ...status }
    },
    subscribe(listener): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    speak,
    listen,
    stop: cancelActive,
    handleUserTranscript(transcript: string): { dismissed: boolean } {
      if (isVoiceHudDismissPhrase(transcript)) {
        cancelActive('step-down')
        return { dismissed: true }
      }
      return { dismissed: false }
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      cancelActive('dispose')
      listeners.clear()
    },
  }
}
