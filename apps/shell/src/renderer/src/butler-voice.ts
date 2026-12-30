/**
 * Speech synthesis and capture engine for Butler briefings, task completion
 * reports, oMLX streaming TTS playback, wake earcons, and VAD-segmented mic
 * capture.
 *
 * Preserves full backward compatibility with `pickVoice`, `speakButler`, and
 * `listVoices` while adding smart oMLX streaming playback + Echo-Guard + mic
 * capture with graceful degradation to `window.speechSynthesis`.
 */

import type { ButlerPrefs } from '../../shared/butler-prefs'
import {
  hasConfiguredTtsEndpoint,
  mergeButlerVoiceConfig,
  type ButlerVoiceConfig,
} from '../../shared/butler-voice-api'
import type { HomeApi } from '../../shared/home-api'
import {
  AdaptiveVadDetector,
  BargeInDetector,
  TARGET_AUDIO_SAMPLE_RATE,
  downsampleTo24kMono,
  encodePcm16ToWav,
  sanitizeSpeechText,
} from './butler-audio-dsp'
import {
  ButlerStreamingTtsQueue,
  type ButlerTtsStreamMetrics,
} from './butler-voice-stream'

export type { ButlerTtsStreamMetrics } from './butler-voice-stream'

export interface ButlerVoiceCandidate {
  readonly name: string
  readonly lang: string
  readonly localService?: boolean
}

export interface ButlerSpeechState {
  readonly speaking: boolean
  readonly sourceId: string | null
}

export interface ButlerSmartSpeakOptions {
  readonly prefs: ButlerPrefs
  readonly voiceConfig: ButlerVoiceConfig
  readonly langTag: string
  readonly sourceId?: string
  readonly enqueue?: boolean
  readonly prefetchConcurrency?: 1 | 2
  readonly configOverride?: Partial<ButlerVoiceConfig>
}

export type ButlerBargeInReason = 'speech' | 'escape' | 'hangup' | 'manual'

export interface ButlerMicBargeInOptions {
  readonly enabled: boolean
  readonly echoCooldownMs?: number
  readonly retriggerCooldownMs?: number
  readonly minRmsThreshold?: number
  readonly consecutiveFrames?: number
  readonly onBargeIn?: (reason: ButlerBargeInReason) => void
}

export interface ButlerMicCaptureOptions {
  readonly silenceMs: number
  readonly maxDurationMs?: number
  readonly continuous?: boolean
  readonly bandpassHumanVoice?: boolean
  readonly shouldSuppress?: () => boolean
  readonly bargeIn?: ButlerMicBargeInOptions
  readonly onVoiceActivity?: (speaking: boolean) => void
  readonly onLevel?: (level: number) => void
  readonly onSpeechSegment: (wavBytes: Uint8Array) => void
  readonly onError?: (err: string) => void
}

export interface ButlerVoiceDebugState {
  readonly speaking: boolean
  readonly queueBusy: boolean
  readonly queueLength: number
  readonly activeSourceCount: number
  readonly activeStreamRequests: number
  readonly activeMicHandles: number
  readonly hasPlaybackContext: boolean
  readonly echoGuardActive: boolean
  readonly activeSpeechToken: number
}

export interface ButlerMicCaptureHandle {
  stop(flushPending?: boolean): void
}

const VOICES_WAIT_TIMEOUT_MS = 1500
const ECHO_GUARD_TAIL_MS = 180
const BARGE_IN_ECHO_GUARD_MS = 120
const SYSTEM_TTS_POLL_INTERVAL_MS = 200

function getAiOfficeApi(): Partial<HomeApi> | undefined {
  if (typeof window === 'undefined') return undefined
  return window.aiOffice as Partial<HomeApi> | undefined
}

function getAudioContextConstructor(): typeof AudioContext | undefined {
  if (typeof window === 'undefined') return undefined
  const win = window as unknown as {
    AudioContext?: typeof AudioContext
    webkitAudioContext?: typeof AudioContext
  }
  return win.AudioContext ?? win.webkitAudioContext
}

function primaryLanguageSubtag(tag: string): string {
  return tag.trim().toLowerCase().split(/[-_]/)[0] ?? ''
}

function matchesPrimaryLanguage(voiceLang: string, primary: string): boolean {
  if (!primary) return false
  return primaryLanguageSubtag(voiceLang) === primary
}

/**
 * Pick the best system voice for the user's preference and current UI language:
 * 1) Exact match on `preferredName` when provided,
 * 2) Voice matching the primary language subtag (preferring `localService`),
 * 3) `null` when no match exists (let the OS pick its default).
 */
export function pickVoice<T extends ButlerVoiceCandidate>(
  voices: readonly T[],
  uiLangTag: string,
  preferredName: string,
): T | null {
  if (voices.length === 0) return null

  const trimmedName = preferredName.trim()
  if (trimmedName) {
    const exact = voices.find((voice) => voice.name === trimmedName)
    if (exact) return exact
  }

  const primary = primaryLanguageSubtag(uiLangTag)
  if (!primary) return null

  const matching = voices.filter((voice) => matchesPrimaryLanguage(voice.lang, primary))
  if (matching.length === 0) return null

  const local = matching.find((voice) => voice.localService === true)
  return local ?? matching[0] ?? null
}

/** Speak a butler announcement via `window.speechSynthesis`, cancelling any active utterance first. */
export function speakButler(
  text: string,
  opts: { rate: number; voiceName: string; langTag: string },
): void {
  const clean = text.trim()
  if (!clean) return
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return
  if (typeof SpeechSynthesisUtterance === 'undefined') return

  const synth = window.speechSynthesis
  if (!synth || typeof synth.speak !== 'function') return

  try {
    synth.cancel()
    const utterance = new SpeechSynthesisUtterance(clean)
    const rate = Number.isFinite(opts.rate) ? Math.min(1.6, Math.max(0.7, opts.rate)) : 1
    utterance.rate = rate
    if (opts.langTag) utterance.lang = opts.langTag
    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : []
    const chosen = pickVoice(voices, opts.langTag, opts.voiceName)
    if (chosen) utterance.voice = chosen
    synth.speak(utterance)
  } catch {
    // Voice output is strictly best-effort; never surface TTS errors to callers.
  }
}

/** Resolve available system speech synthesis voices, waiting briefly for async population. */
export function listVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return Promise.resolve([])
  }
  const synth = window.speechSynthesis
  if (!synth || typeof synth.getVoices !== 'function') {
    return Promise.resolve([])
  }

  const initial = synth.getVoices()
  if (initial.length > 0) {
    return Promise.resolve([...initial])
  }

  return new Promise<SpeechSynthesisVoice[]>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      synth.removeEventListener?.('voiceschanged', onChanged)
      try {
        resolve([...synth.getVoices()])
      } catch {
        resolve([])
      }
    }
    const onChanged = (): void => {
      finish()
    }
    const timer = setTimeout(finish, VOICES_WAIT_TIMEOUT_MS)
    synth.addEventListener?.('voiceschanged', onChanged)
  })
}

let sharedPlaybackCtx: AudioContext | null = null
let activeSpeechToken = 0
let activeRequestId: string | null = null
let activeAbortCallback: (() => void) | null = null
let activeStreamQueue: ButlerStreamingTtsQueue | null = null
let lastTtsMetrics: ButlerTtsStreamMetrics | null = null
let activeMicHandleCount = 0
const activeAudioSources = new Set<AudioBufferSourceNode>()
let currentSpeechState: ButlerSpeechState = { speaking: false, sourceId: null }
let echoGuardUntilMs = 0
const speechListeners = new Set<(state: ButlerSpeechState) => void>()
const bargeInListeners = new Set<(reason: ButlerBargeInReason) => void>()
interface QueuedSpeechItem {
  readonly clean: string
  readonly opts: ButlerSmartSpeakOptions
  readonly resolve: () => void
}
const pendingSpeechQueue: QueuedSpeechItem[] = []
let activeQueueToken = 0
let boundGlobalStopApi: Partial<HomeApi> | null = null
let unsubscribeGlobalStop: (() => void) | null = null

function ensureGlobalTtsStopSubscription(): void {
  const api = getAiOfficeApi()
  if (api === boundGlobalStopApi) return
  if (unsubscribeGlobalStop) {
    try {
      unsubscribeGlobalStop()
    } catch {
      // Ignore stale listener cleanup errors.
    }
    unsubscribeGlobalStop = null
  }
  boundGlobalStopApi = api ?? null
  if (!api || typeof api.onButlerVoiceTtsEvent !== 'function') return

  unsubscribeGlobalStop = api.onButlerVoiceTtsEvent((event) => {
    if (event.requestId === '*' && event.type === 'error' && currentSpeechState.speaking) {
      stopSpeechInternal({ applyEchoGuard: true, notifyArbitration: false })
    }
  })
}

function getOrCreatePlaybackAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor()
  if (!Ctor) return null

  if (
    !sharedPlaybackCtx ||
    sharedPlaybackCtx.state === 'closed' ||
    !(sharedPlaybackCtx instanceof Ctor)
  ) {
    try {
      sharedPlaybackCtx = new Ctor()
    } catch {
      return null
    }
  }

  if (sharedPlaybackCtx.state === 'suspended') {
    void sharedPlaybackCtx.resume().catch(() => {})
  }
  return sharedPlaybackCtx
}

function setSpeechState(next: ButlerSpeechState): void {
  if (currentSpeechState.speaking === next.speaking && currentSpeechState.sourceId === next.sourceId) {
    return
  }
  currentSpeechState = next
  for (const listener of [...speechListeners]) {
    try {
      listener(next)
    } catch {
      // Never let a subscriber error break audio state transitions.
    }
  }
}

export function getButlerSpeechState(): ButlerSpeechState {
  return currentSpeechState
}

/** Subscribe to transitions in active butler speech playback state. */
export function subscribeButlerSpeechState(
  listener: (state: ButlerSpeechState) => void,
): () => void {
  speechListeners.add(listener)
  return () => {
    speechListeners.delete(listener)
  }
}

/** Subscribe to barge-in interruptions triggered by speech, Escape, hangup, or manual stop. */
export function subscribeButlerBargeIn(
  listener: (reason: ButlerBargeInReason) => void,
): () => void {
  bargeInListeners.add(listener)
  return () => {
    bargeInListeners.delete(listener)
  }
}

/** Return telemetry metrics (including real TTFA) from the latest streaming TTS utterance. */
export function getLastButlerTtsMetrics(): ButlerTtsStreamMetrics | null {
  return lastTtsMetrics
}

/** Inspect active audio/timer/handle counts for leak diagnostics and tests. */
export function getButlerVoiceDebugState(): ButlerVoiceDebugState {
  return {
    speaking: currentSpeechState.speaking,
    queueBusy: isButlerSpeechQueueBusy(),
    queueLength: pendingSpeechQueue.length,
    activeSourceCount: activeAudioSources.size,
    activeStreamRequests: activeStreamQueue?.getActiveCount() ?? 0,
    activeMicHandles: activeMicHandleCount,
    hasPlaybackContext: sharedPlaybackCtx !== null && sharedPlaybackCtx.state !== 'closed',
    echoGuardActive: Date.now() < echoGuardUntilMs,
    activeSpeechToken,
  }
}

/** True while TTS is actively speaking or within the post-playback Echo-Guard tail. */
export function isButlerSpeakingOrEchoGuard(): boolean {
  return currentSpeechState.speaking || Date.now() < echoGuardUntilMs
}

/** True while TTS is speaking or queued utterances are still pending playback. */
export function isButlerSpeechQueueBusy(): boolean {
  return currentSpeechState.speaking || pendingSpeechQueue.length > 0
}

function stopActiveSources(): void {
  for (const source of [...activeAudioSources]) {
    try {
      source.onended = null
      source.stop()
      source.disconnect()
    } catch {
      // Ignore nodes that have already stopped or disconnected.
    }
  }
  activeAudioSources.clear()
}

function drainSpeechQueue(): void {
  while (pendingSpeechQueue.length > 0) {
    const item = pendingSpeechQueue.shift()
    try {
      item?.resolve()
    } catch {
      // Ignore promise resolution errors.
    }
  }
}

function stopSpeechInternal(options: {
  applyEchoGuard: boolean
  clearEchoGuard?: boolean
  notifyArbitration: boolean
}): void {
  activeSpeechToken += 1
  activeQueueToken = 0
  drainSpeechQueue()

  if (activeStreamQueue) {
    try {
      activeStreamQueue.cancel()
    } catch {
      // Ignore stream queue cancel errors.
    }
  }

  const reqId = activeRequestId
  activeRequestId = null
  if (reqId) {
    try {
      void getAiOfficeApi()?.butlerVoiceTtsStop?.(reqId)
    } catch {
      // Best-effort cancellation.
    }
  }

  const abortCb = activeAbortCallback
  activeAbortCallback = null
  if (abortCb) {
    try {
      abortCb()
    } catch {
      // Ignore waiter teardown errors.
    }
  }

  stopActiveSources()

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis?.cancel?.()
    } catch {
      // Ignore synthesis cancel errors.
    }
  }

  const wasSpeaking = currentSpeechState.speaking
  if (options.clearEchoGuard) {
    echoGuardUntilMs = 0
  } else if (wasSpeaking && options.applyEchoGuard) {
    echoGuardUntilMs = Math.max(echoGuardUntilMs, Date.now() + BARGE_IN_ECHO_GUARD_MS)
  }
  setSpeechState({ speaking: false, sourceId: null })

  if (wasSpeaking && options.notifyArbitration) {
    try {
      getAiOfficeApi()?.reportButlerVoiceArbitration?.({ ttsSpeaking: false })
    } catch {
      // Best-effort IPC broadcast.
    }
  }
}

/**
 * Interrupt active TTS immediately for user barge-in (speech spike, Escape,
 * hangup, or manual stop). Clears the echo-guard window on speech barge-in so
 * microphone frames immediately flow into STT without clipping opening syllables.
 */
export function bargeInButlerSpeech(reason: ButlerBargeInReason = 'speech'): boolean {
  ensureGlobalTtsStopSubscription()
  const wasBusy =
    currentSpeechState.speaking ||
    pendingSpeechQueue.length > 0 ||
    (activeStreamQueue?.getActiveCount() ?? 0) > 0 ||
    activeRequestId !== null
  stopSpeechInternal({
    applyEchoGuard: reason !== 'speech',
    clearEchoGuard: reason === 'speech',
    notifyArbitration: true,
  })
  try {
    void getAiOfficeApi()?.butlerVoiceTtsStop?.()
  } catch {
    // Best-effort cross-window stop.
  }
  if (wasBusy) {
    for (const listener of [...bargeInListeners]) {
      try {
        listener(reason)
      } catch {
        // Never let a subscriber error break barge-in recovery.
      }
    }
  }
  return wasBusy
}

/**
 * Stop any active streaming or system TTS playback immediately and clear speech
 * state while applying a brief Echo-Guard tail when interrupting active speech.
 * Also notifies main when stopping playback initiated by another renderer window.
 */
export function stopButlerSpeech(): void {
  ensureGlobalTtsStopSubscription()
  const hadActiveReq = activeRequestId !== null || (activeStreamQueue?.getActiveCount() ?? 0) > 0
  stopSpeechInternal({ applyEchoGuard: true, notifyArbitration: true })
  if (!hadActiveReq) {
    try {
      void getAiOfficeApi()?.butlerVoiceTtsStop?.()
    } catch {
      // Best-effort cross-window stop.
    }
  }
}

function clampVoiceRate(rate: number): number {
  return Number.isFinite(rate) ? Math.min(1.6, Math.max(0.7, rate)) : 1
}

function speakWithSystemAsync(
  text: string,
  opts: { rate: number; voiceName: string; langTag: string },
  token: number,
): Promise<void> {
  const clean = text.trim()
  if (!clean || token !== activeSpeechToken) return Promise.resolve()
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return Promise.resolve()
  if (typeof SpeechSynthesisUtterance === 'undefined') return Promise.resolve()

  const synth = window.speechSynthesis
  if (!synth || typeof synth.speak !== 'function') return Promise.resolve()

  return new Promise<void>((resolve) => {
    let settled = false
    let pollTimer: ReturnType<typeof setInterval> | null = null
    let maxTimer: ReturnType<typeof setTimeout> | null = null

    const finish = (): void => {
      if (settled) return
      settled = true
      if (pollTimer !== null) clearInterval(pollTimer)
      if (maxTimer !== null) clearTimeout(maxTimer)
      if (activeAbortCallback === finish) activeAbortCallback = null
      resolve()
    }

    activeAbortCallback = finish

    try {
      synth.cancel()
      const utterance = new SpeechSynthesisUtterance(clean)
      utterance.rate = clampVoiceRate(opts.rate)
      if (opts.langTag) utterance.lang = opts.langTag
      const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : []
      const chosen = pickVoice(voices, opts.langTag, opts.voiceName)
      if (chosen) utterance.voice = chosen

      utterance.onend = () => finish()
      utterance.onerror = () => finish()
      synth.speak(utterance)

      // Guard against mocked or headless speechSynthesis engines that never emit `onend`.
      const maxWaitMs = Math.min(30000, Math.max(2500, clean.length * 350))
      maxTimer = setTimeout(finish, maxWaitMs)
      pollTimer = setInterval(() => {
        if (token !== activeSpeechToken) {
          finish()
          return
        }
        if (!synth.speaking && !synth.pending) {
          finish()
        }
      }, SYSTEM_TTS_POLL_INTERVAL_MS)
    } catch {
      finish()
    }
  })
}

async function playSingleUtterance(
  clean: string,
  opts: ButlerSmartSpeakOptions,
  myToken: number,
): Promise<boolean> {
  if (myToken !== activeSpeechToken) return false

  const effectiveConfig = opts.configOverride
    ? mergeButlerVoiceConfig(opts.voiceConfig, opts.configOverride)
    : opts.voiceConfig

  const api = getAiOfficeApi()

  const canUseRemoteTts =
    hasConfiguredTtsEndpoint(effectiveConfig) &&
    typeof api?.butlerVoiceTtsStart === 'function' &&
    typeof api?.onButlerVoiceTtsEvent === 'function'

  if (!canUseRemoteTts) {
    const startAt = Date.now()
    await speakWithSystemAsync(
      clean,
      {
        rate: opts.prefs.voiceRate,
        voiceName: opts.prefs.voiceName,
        langTag: opts.langTag,
      },
      myToken,
    )
    lastTtsMetrics = {
      generation: myToken,
      startAtMs: startAt,
      firstChunkAtMs: null,
      firstAudioAtMs: Date.now(),
      completedAtMs: myToken === activeSpeechToken ? Date.now() : null,
      ttfaMs: Math.max(0, Date.now() - startAt),
      firstChunkLatencyMs: null,
      sentenceCount: 1,
      prefetchedCount: 0,
      remoteSentencesSucceeded: 0,
      fallbackTriggered: false,
      aborted: myToken !== activeSpeechToken,
      mode: 'system',
      sentences: [clean],
    }
    return myToken === activeSpeechToken
  }

  const rate = clampVoiceRate(opts.prefs.voiceRate)
  const queue = new ButlerStreamingTtsQueue({
    startTts: (req) => api!.butlerVoiceTtsStart!(req),
    stopTts: (requestId) => api!.butlerVoiceTtsStop?.(requestId),
    onTtsEvent: (handler) => api!.onButlerVoiceTtsEvent!(handler),
    getAudioContext: () => getOrCreatePlaybackAudioContext(),
    speakSystemFallback: (text, isCurrentGen) => {
      if (!isCurrentGen() || myToken !== activeSpeechToken) return Promise.resolve()
      return speakWithSystemAsync(
        text,
        {
          rate: opts.prefs.voiceRate,
          voiceName: opts.prefs.voiceName,
          langTag: opts.langTag,
        },
        myToken,
      )
    },
    onAudioSourceCreated: (source) => {
      activeAudioSources.add(source)
    },
    onAudioSourceEnded: (source) => {
      activeAudioSources.delete(source)
    },
    onMetrics: (metrics) => {
      lastTtsMetrics = metrics
    },
  })
  activeStreamQueue?.cancel()
  activeStreamQueue = queue

  const result = await queue.run({
    text: clean,
    voice: effectiveConfig.ttsVoice,
    speed: rate,
    instructions: effectiveConfig.ttsInstructions || undefined,
    ttsFormat: effectiveConfig.ttsFormat,
    configOverride: opts.configOverride,
    fallbackToSystem: effectiveConfig.fallbackToSystem,
    prefetchConcurrency: opts.prefetchConcurrency ?? 2,
    isStale: () => myToken !== activeSpeechToken,
  })

  if (activeStreamQueue === queue) {
    activeStreamQueue = null
  }
  return result.completed && myToken === activeSpeechToken
}

async function runSpeechQueueLoop(myToken: number): Promise<void> {
  const api = getAiOfficeApi()
  try {
    api?.reportButlerVoiceArbitration?.({ ttsSpeaking: true })
  } catch {
    // Best-effort arbitration update.
  }

  let completedNaturally = false

  try {
    while (myToken === activeSpeechToken && pendingSpeechQueue.length > 0) {
      const item = pendingSpeechQueue.shift()!
      setSpeechState({ speaking: true, sourceId: item.opts.sourceId ?? null })
      let utteranceNatural = false
      try {
        utteranceNatural = await playSingleUtterance(item.clean, item.opts, myToken)
      } finally {
        try {
          item.resolve()
        } catch {
          // Ignore promise resolution errors.
        }
      }
      if (!utteranceNatural || myToken !== activeSpeechToken) {
        completedNaturally = false
        return
      }
      completedNaturally = true
    }
  } finally {
    if (myToken === activeSpeechToken) {
      if (activeQueueToken === myToken) {
        activeQueueToken = 0
      }
      activeRequestId = null
      activeAbortCallback = null
      drainSpeechQueue()
      if (completedNaturally) {
        echoGuardUntilMs = Math.max(echoGuardUntilMs, Date.now() + ECHO_GUARD_TAIL_MS)
      }
      setSpeechState({ speaking: false, sourceId: null })
      try {
        api?.reportButlerVoiceArbitration?.({ ttsSpeaking: false })
      } catch {
        // Best-effort arbitration clear.
      }
    }
  }
}

/**
 * Speak text using oMLX streaming WAV TTS with gapless Web Audio scheduling
 * when available, falling back cleanly to system speech synthesis on provider
 * opt-out or stream failures. Supports queued sequential playback (`enqueue`)
 * as well as immediate preemption.
 */
export function speakButlerSmart(text: string, opts: ButlerSmartSpeakOptions): Promise<void> {
  const clean = sanitizeSpeechText(text)
  if (!clean) return Promise.resolve()

  ensureGlobalTtsStopSubscription()

  if (opts.enqueue && activeQueueToken !== 0 && activeQueueToken === activeSpeechToken) {
    return new Promise<void>((resolve) => {
      pendingSpeechQueue.push({ clean, opts, resolve })
    })
  }

  // Preempt any prior active speech and start a fresh playback queue loop.
  stopSpeechInternal({ applyEchoGuard: false, notifyArbitration: false })
  const myToken = ++activeSpeechToken
  activeQueueToken = myToken

  return new Promise<void>((resolve) => {
    pendingSpeechQueue.push({ clean, opts, resolve })
    setSpeechState({ speaking: true, sourceId: opts.sourceId ?? null })
    void runSpeechQueueLoop(myToken)
  })
}

/** Play a subtle Web Audio earcon chime (`wake`, `done`, or `cancel`). */
export function playWakeEarcon(kind: 'wake' | 'done' | 'cancel' = 'wake'): void {
  const audioCtx = getOrCreatePlaybackAudioContext()
  if (!audioCtx) return

  try {
    const notes: readonly [number, number][] =
      kind === 'cancel'
        ? [
            [520, 0.06],
            [360, 0.08],
          ]
        : kind === 'done'
          ? [
              [587.33, 0.06],
              [880, 0.09],
            ]
          : [
              [523.25, 0.06],
              [783.99, 0.09],
            ]

    let cursor = audioCtx.currentTime + 0.005
    for (const [freq, dur] of notes) {
      const osc = audioCtx.createOscillator()
      const gain = audioCtx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, cursor)

      gain.gain.setValueAtTime(0.0001, cursor)
      gain.gain.exponentialRampToValueAtTime(0.055, cursor + 0.012)
      gain.gain.exponentialRampToValueAtTime(0.0001, cursor + dur)

      osc.connect(gain)
      gain.connect(audioCtx.destination)
      osc.start(cursor)
      osc.stop(cursor + dur + 0.01)
      cursor += dur * 0.9
    }
  } catch {
    // Earcon playback is purely cosmetic; swallow Web Audio errors silently.
  }
}

/**
 * Capture mono microphone audio, resample to 24 kHz PCM16, run adaptive VAD,
 * and emit WAV-encoded speech segments in either single-turn or continuous
 * wake-sentinel mode.
 */
export function startButlerMicCapture(opts: ButlerMicCaptureOptions): ButlerMicCaptureHandle {
  const hasGetUserMedia =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  const AudioCtxCtor = getAudioContextConstructor()

  if (!hasGetUserMedia || !AudioCtxCtor) {
    opts.onError?.('Microphone audio capture is unavailable in this environment')
    return {
      stop(): void {
        // No-op when capture could not start.
      },
    }
  }

  let stopped = false
  let cleaned = false
  let stream: MediaStream | null = null
  let captureCtx: AudioContext | null = null
  let sourceNode: MediaStreamAudioSourceNode | null = null
  let highpassNode: BiquadFilterNode | null = null
  let lowpassNode: BiquadFilterNode | null = null
  let processorNode: ScriptProcessorNode | null = null
  let silentGainNode: GainNode | null = null
  let vad: AdaptiveVadDetector | null = null
  let wasSuppressed = false
  const bargeInDetector = opts.bargeIn?.enabled
    ? new BargeInDetector({
        echoCooldownMs: opts.bargeIn.echoCooldownMs,
        retriggerCooldownMs: opts.bargeIn.retriggerCooldownMs,
        minRmsThreshold: opts.bargeIn.minRmsThreshold,
        consecutiveFrames: opts.bargeIn.consecutiveFrames,
      })
    : null
  activeMicHandleCount += 1

  const cleanup = (): void => {
    if (cleaned) return
    cleaned = true
    stopped = true
    activeMicHandleCount = Math.max(0, activeMicHandleCount - 1)
    bargeInDetector?.reset()
    if (processorNode) {
      try {
        processorNode.onaudioprocess = null
        processorNode.disconnect()
      } catch {
        // Ignore disconnect errors.
      }
      processorNode = null
    }
    for (const node of [highpassNode, lowpassNode, sourceNode, silentGainNode]) {
      if (node) {
        try {
          node.disconnect()
        } catch {
          // Ignore disconnect errors.
        }
      }
    }
    highpassNode = null
    lowpassNode = null
    sourceNode = null
    silentGainNode = null

    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop()
        } catch {
          // Ignore track stop errors.
        }
      }
      stream = null
    }

    if (captureCtx) {
      const ctx = captureCtx
      captureCtx = null
      void ctx.close().catch(() => {})
    }
  }

  void navigator.mediaDevices
    .getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    })
    .then(async (mediaStream) => {
      if (stopped) {
        for (const track of mediaStream.getTracks()) {
          track.stop()
        }
        return
      }

      stream = mediaStream
      captureCtx = new AudioCtxCtor()
      if (captureCtx.state === 'suspended') {
        await captureCtx.resume().catch(() => {})
      }
      if (stopped) {
        cleanup()
        return
      }

      vad = new AdaptiveVadDetector({
        sampleRate: TARGET_AUDIO_SAMPLE_RATE,
        silenceMs: opts.silenceMs,
        maxSegmentMs: opts.maxDurationMs ?? (opts.continuous ? 6000 : 10000),
      })

      sourceNode = captureCtx.createMediaStreamSource(mediaStream)
      processorNode = captureCtx.createScriptProcessor(4096, 1, 1)
      silentGainNode = captureCtx.createGain()
      silentGainNode.gain.value = 0

      if (opts.bandpassHumanVoice) {
        highpassNode = captureCtx.createBiquadFilter()
        highpassNode.type = 'highpass'
        highpassNode.frequency.value = 280
        highpassNode.Q.value = 0.707

        lowpassNode = captureCtx.createBiquadFilter()
        lowpassNode.type = 'lowpass'
        lowpassNode.frequency.value = 3500
        lowpassNode.Q.value = 0.707

        sourceNode.connect(highpassNode)
        highpassNode.connect(lowpassNode)
        lowpassNode.connect(processorNode)
      } else {
        sourceNode.connect(processorNode)
      }

      processorNode.connect(silentGainNode)
      silentGainNode.connect(captureCtx.destination)

      const inputSampleRate = captureCtx.sampleRate || TARGET_AUDIO_SAMPLE_RATE

      processorNode.onaudioprocess = (event: AudioProcessingEvent) => {
        if (stopped || !vad) return
        const channelData = event.inputBuffer.getChannelData(0)
        const pcm24k = downsampleTo24kMono(channelData, inputSampleRate)
        const suppressed = opts.shouldSuppress?.() === true

        if (suppressed) {
          if (!wasSuppressed) {
            wasSuppressed = true
            bargeInDetector?.notifyTtsStart(Date.now())
          }
          if (bargeInDetector) {
            const evalRes = bargeInDetector.evaluate(pcm24k, Date.now())
            if (evalRes.triggered) {
              wasSuppressed = false
              bargeInDetector.notifyTtsStop()
              bargeInButlerSpeech('speech')
              opts.bargeIn?.onBargeIn?.('speech')
              // Fall through immediately so the opening syllable enters VAD unclipped.
            } else {
              vad.pauseAndClear()
              opts.onLevel?.(0)
              opts.onVoiceActivity?.(false)
              return
            }
          } else {
            vad.pauseAndClear()
            opts.onLevel?.(0)
            opts.onVoiceActivity?.(false)
            return
          }
        } else if (wasSuppressed) {
          wasSuppressed = false
          bargeInDetector?.notifyTtsStop()
        }

        const res = vad.pushFrame(pcm24k)
        opts.onVoiceActivity?.(res.speaking)
        opts.onLevel?.(Math.min(1, Math.max(0, res.rms * 5)))

        if (res.completedSegment) {
          const wavBytes = encodePcm16ToWav(res.completedSegment, TARGET_AUDIO_SAMPLE_RATE)
          if (!opts.continuous) {
            cleanup()
          }
          opts.onSpeechSegment(wavBytes)
        }
      }
    })
    .catch((err: unknown) => {
      if (stopped) return
      cleanup()
      opts.onError?.(err instanceof Error ? err.message : String(err))
    })

  return {
    stop(flushPending = false): void {
      if (stopped) return
      const pending = flushPending && vad ? vad.flush() : null
      cleanup()
      if (pending) {
        opts.onSpeechSegment(encodePcm16ToWav(pending, TARGET_AUDIO_SAMPLE_RATE))
      }
    },
  }
}
