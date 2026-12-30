/**
 * One-click Butler Voice diagnostics runner and secret-redaction helpers.
 *
 * Probes configured STT/TTS endpoint connectivity, latency (ms), HTTP status,
 * content-type, live audio decode check (WAV/PCM16 or MP3/Opus/AAC/FLAC via
 * decodeAudioData), and offline local SpeechSynthesis fallback readiness while
 * guaranteeing API keys are redacted from every error and diagnostic detail.
 */

import {
  TARGET_AUDIO_SAMPLE_RATE,
  createStreamingRawPcm16Parser,
  createStreamingWavParser,
  detectAudioStreamMode,
} from './butler-audio-dsp'
import {
  hasConfiguredSttEndpoint,
  hasConfiguredTtsEndpoint,
  resolveEffectiveSttEndpoint,
  resolveEffectiveTtsEndpoint,
  type ButlerTtsStartRequest,
  type ButlerTtsStartResult,
  type ButlerTtsStreamEvent,
  type ButlerVoiceConfig,
  type ButlerVoiceProbeRequest,
  type ButlerVoiceProbeResult,
} from '../../shared/butler-voice-api'

export type VoiceDiagCheckStatus = 'pass' | 'warn' | 'fail' | 'skip'

export type VoiceDiagDetailCode =
  | 'system-mode'
  | 'endpoint-missing'
  | 'no-remote-tts'
  | 'tts-probe-failed'
  | 'cancelled'
  | 'fallback-ready'
  | 'fallback-no-voices'
  | 'fallback-disabled'
  | 'fallback-unavailable'

export interface VoiceDiagCheckItem {
  readonly id: 'stt' | 'tts' | 'decode' | 'fallback'
  readonly status: VoiceDiagCheckStatus
  readonly latencyMs: number | null
  readonly httpStatus?: number
  readonly contentType?: string
  readonly code?: VoiceDiagDetailCode
  readonly detail: string
}

export interface VoiceDiagnosticsReport {
  readonly ranAt: number
  readonly totalDurationMs: number
  readonly provider: ButlerVoiceConfig['provider']
  readonly overall: 'pass' | 'warn' | 'fail'
  readonly checks: readonly VoiceDiagCheckItem[]
  readonly ttfaMs: number | null
  readonly systemVoiceCount: number
}

export interface VoiceDiagnosticsDeps {
  readonly probe: (req?: ButlerVoiceProbeRequest) => Promise<ButlerVoiceProbeResult>
  readonly startTts?: (req: ButlerTtsStartRequest) => Promise<ButlerTtsStartResult>
  readonly stopTts?: (requestId?: string) => Promise<void> | void
  readonly onTtsEvent?: (handler: (event: ButlerTtsStreamEvent) => void) => () => void
  readonly decodeAudioData?: (data: ArrayBuffer) => Promise<AudioBuffer>
  readonly listSystemVoices?: () => Promise<readonly { readonly name: string; readonly lang: string }[]>
  readonly hasSpeechSynthesis?: () => boolean
  readonly now?: () => number
  readonly ttsSampleTimeoutMs?: number
}

const DEFAULT_TTS_SAMPLE_TIMEOUT_MS = 8000
const TTS_DIAG_SAMPLE_TEXT = 'OK'

/**
 * Redact API keys, Bearer tokens, URL credential/token parameters, and explicit
 * secret values from diagnostic logs and error strings.
 */
export function redactVoiceSecrets(input: string, explicitSecrets: readonly string[] = []): string {
  if (!input) return ''
  let out = input

  for (const rawSecret of explicitSecrets) {
    const secret = rawSecret.trim()
    if (secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]')
    }
  }

  // Redact Authorization Bearer / Token headers and inline tokens.
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
  // Redact common API key prefixes (OpenAI, Groq, SiliconFlow, Anthropic-style).
  out = out.replace(/\b(sk|gsk|pk|key)-[A-Za-z0-9_-]{8,}\b/gi, '$1-[REDACTED]')
  // Redact URL basic-auth credentials.
  out = out.replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@')
  // Redact sensitive query parameters.
  out = out.replace(/([?&](?:api[_-]?key|key|token|access_token|secret)=)[^&\s]+/gi, '$1[REDACTED]')

  return out
}

function collectConfigSecrets(cfg: ButlerVoiceConfig): string[] {
  return [cfg.apiKey, cfg.sttApiKey, cfg.ttsApiKey].filter((k) => k.trim().length > 0)
}

function mergeChunks(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0
  for (const c of chunks) total += c.byteLength
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

function overallStatus(checks: readonly VoiceDiagCheckItem[]): 'pass' | 'warn' | 'fail' {
  if (checks.some((c) => c.status === 'fail')) return 'fail'
  if (checks.some((c) => c.status === 'warn')) return 'warn'
  return 'pass'
}

/**
 * Create a single-flight voice diagnostics runner so rapid double-clicks reuse
 * the active in-flight probe instead of launching duplicate requests.
 */
export function createVoiceDiagnosticsRunner(deps: VoiceDiagnosticsDeps): {
  run(cfg: ButlerVoiceConfig, opts?: { signal?: AbortSignal }): Promise<VoiceDiagnosticsReport>
  isRunning(): boolean
} {
  let inflight: Promise<VoiceDiagnosticsReport> | null = null
  const nowFn = deps.now ?? (() => Date.now())
  const ttsSampleTimeoutMs = deps.ttsSampleTimeoutMs ?? DEFAULT_TTS_SAMPLE_TIMEOUT_MS

  const runTtsDecodeProbe = async (
    cfg: ButlerVoiceConfig,
    secrets: readonly string[],
    signal?: AbortSignal,
  ): Promise<{ check: VoiceDiagCheckItem; ttfaMs: number | null }> => {
    if (!hasConfiguredTtsEndpoint(cfg)) {
      return {
        check: {
          id: 'decode',
          status: 'skip',
          latencyMs: null,
          detail: 'Skipped (using local system voice)',
        },
        ttfaMs: null,
      }
    }
    if (!deps.startTts || !deps.onTtsEvent) {
      return {
        check: {
          id: 'decode',
          status: 'skip',
          latencyMs: null,
          detail: 'TTS synthesis test unavailable',
        },
        ttfaMs: null,
      }
    }

    const reqId = `butler-diag-${nowFn()}-${Math.random().toString(36).slice(2, 8)}`
    const startedAt = nowFn()
    let firstByteAt: number | null = null
    let contentType: string | undefined
    let streamFormat = cfg.ttsFormat
    const chunks: Uint8Array[] = []

    const streamOutcome = await new Promise<{
      ok: boolean
      error?: string
    }>((resolve) => {
      let settled = false
      let unsub: (() => void) | null = null

      const finish = (outcome: { ok: boolean; error?: string }): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        try {
          unsub?.()
        } catch {
          // Ignore teardown errors.
        }
        resolve(outcome)
      }

      const onAbort = (): void => {
        try {
          void deps.stopTts?.(reqId)
        } catch {
          // Best-effort abort.
        }
        finish({ ok: false, error: 'Diagnostics cancelled' })
      }

      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        try {
          void deps.stopTts?.(reqId)
        } catch {
          // Best-effort timeout cancel.
        }
        finish({ ok: false, error: `TTS audio timeout (${ttsSampleTimeoutMs}ms)` })
      }, ttsSampleTimeoutMs)

      unsub = deps.onTtsEvent!((event) => {
        if (event.requestId !== reqId) return
        if (event.type === 'chunk' && event.chunk && event.chunk.byteLength > 0) {
          if (firstByteAt === null) firstByteAt = nowFn()
          if (event.contentType) contentType = event.contentType
          if (event.format) streamFormat = event.format
          chunks.push(new Uint8Array(event.chunk))
          return
        }
        if (event.type === 'done') {
          finish({ ok: true })
          return
        }
        if (event.type === 'error') {
          finish({ ok: false, error: event.error || 'TTS stream error' })
        }
      })

      void deps
        .startTts!({
          requestId: reqId,
          text: TTS_DIAG_SAMPLE_TEXT,
          voice: cfg.ttsVoice,
          speed: 1,
          configOverride: {
            provider: cfg.provider,
            baseUrl: cfg.baseUrl,
            apiKey: cfg.apiKey,
            separateEndpoints: cfg.separateEndpoints,
            sttBaseUrl: cfg.sttBaseUrl,
            sttApiKey: cfg.sttApiKey,
            ttsBaseUrl: cfg.ttsBaseUrl,
            ttsApiKey: cfg.ttsApiKey,
            ttsModel: cfg.ttsModel,
            ttsVoice: cfg.ttsVoice,
            ttsFormat: cfg.ttsFormat,
            ttsInstructions: cfg.ttsInstructions,
          },
        })
        .then((res) => {
          if (!res.ok) {
            finish({ ok: false, error: res.error || 'TTS request rejected' })
          }
        })
        .catch((err: unknown) => {
          finish({ ok: false, error: err instanceof Error ? err.message : String(err) })
        })
    })

    const ttfaMs = firstByteAt !== null ? Math.max(0, firstByteAt - startedAt) : null
    const totalMs = Math.max(0, nowFn() - startedAt)

    if (!streamOutcome.ok) {
      return {
        check: {
          id: 'decode',
          status: 'fail',
          latencyMs: totalMs,
          ...(contentType ? { contentType } : {}),
          detail: redactVoiceSecrets(streamOutcome.error || 'TTS sample failed', secrets),
        },
        ttfaMs,
      }
    }

    const rawBytes = mergeChunks(chunks)
    if (rawBytes.byteLength === 0) {
      return {
        check: {
          id: 'decode',
          status: 'fail',
          latencyMs: totalMs,
          ...(contentType ? { contentType } : {}),
          detail: 'TTS returned empty audio payload',
        },
        ttfaMs,
      }
    }

    const mode = detectAudioStreamMode(rawBytes, contentType, streamFormat)
    try {
      if (mode === 'wav-pcm16') {
        const parser = createStreamingWavParser()
        const decoded = parser.push(rawBytes)
        if (!decoded || decoded.samples.length === 0) {
          throw new Error('Malformed WAV PCM16 stream')
        }
        return {
          check: {
            id: 'decode',
            status: 'pass',
            latencyMs: totalMs,
            ...(contentType ? { contentType } : {}),
            detail: `WAV PCM16 decoded (${decoded.samples.length} samples @ ${decoded.sampleRate}Hz, ${rawBytes.byteLength}B)`,
          },
          ttfaMs,
        }
      }
      if (mode === 'pcm16-raw') {
        const parser = createStreamingRawPcm16Parser(TARGET_AUDIO_SAMPLE_RATE)
        const decoded = parser.push(rawBytes)
        if (!decoded || decoded.samples.length === 0) {
          throw new Error('Malformed raw PCM16 stream')
        }
        return {
          check: {
            id: 'decode',
            status: 'pass',
            latencyMs: totalMs,
            ...(contentType ? { contentType } : {}),
            detail: `Raw PCM16 decoded (${decoded.samples.length} samples, ${rawBytes.byteLength}B)`,
          },
          ttfaMs,
        }
      }

      if (!deps.decodeAudioData) {
        return {
          check: {
            id: 'decode',
            status: 'warn',
            latencyMs: totalMs,
            ...(contentType ? { contentType } : {}),
            detail: `Received ${rawBytes.byteLength}B encoded audio (decodeAudioData unavailable)`,
          },
          ttfaMs,
        }
      }

      const audioBuffer = await deps.decodeAudioData(rawBytes.slice().buffer)
      if (!audioBuffer || audioBuffer.duration <= 0) {
        throw new Error('Decoded audio buffer has zero duration')
      }
      return {
        check: {
          id: 'decode',
          status: 'pass',
          latencyMs: totalMs,
          ...(contentType ? { contentType } : {}),
          detail: `Decoded ${rawBytes.byteLength}B (${audioBuffer.duration.toFixed(2)}s)`,
        },
        ttfaMs,
      }
    } catch (err: unknown) {
      return {
        check: {
          id: 'decode',
          status: 'fail',
          latencyMs: totalMs,
          ...(contentType ? { contentType } : {}),
          detail: redactVoiceSecrets(
            `Decode error: ${err instanceof Error ? err.message : String(err)}`,
            secrets,
          ),
        },
        ttfaMs,
      }
    }
  }

  const execute = async (
    cfg: ButlerVoiceConfig,
    opts?: { signal?: AbortSignal },
  ): Promise<VoiceDiagnosticsReport> => {
    const startedAt = nowFn()
    const secrets = collectConfigSecrets(cfg)
    const checks: VoiceDiagCheckItem[] = []
    let ttfaMs: number | null = null

    const runEndpointCheck = async (target: 'stt' | 'tts'): Promise<VoiceDiagCheckItem> => {
      const configured =
        target === 'stt' ? hasConfiguredSttEndpoint(cfg) : hasConfiguredTtsEndpoint(cfg)
      if (!configured) {
        return {
          id: target,
          status: 'skip',
          latencyMs: null,
          code: cfg.provider === 'system' ? 'system-mode' : 'endpoint-missing',
          detail:
            cfg.provider === 'system'
              ? 'Local system voice mode'
              : 'Endpoint URL not configured',
        }
      }
      const endpoint =
        target === 'stt' ? resolveEffectiveSttEndpoint(cfg) : resolveEffectiveTtsEndpoint(cfg)
      try {
        const res = await deps.probe({
          target,
          provider: cfg.provider,
          baseUrl: endpoint.baseUrl,
          apiKey: endpoint.apiKey,
          ttsModel: cfg.ttsModel,
        })
        if (res.ok) {
          const noteSuffix =
            res.note === 'models_endpoint_unsupported' ? ' (/models 404 tolerated)' : ''
          const countInfo =
            target === 'stt'
              ? `${res.sttModels.length} STT models`
              : `${res.ttsModels.length} TTS models, ${res.voices.length} voices`
          return {
            id: target,
            status: 'pass',
            latencyMs: res.latencyMs,
            ...(res.httpStatus !== undefined ? { httpStatus: res.httpStatus } : {}),
            ...(res.contentType ? { contentType: res.contentType } : {}),
            detail: `${countInfo}${noteSuffix}`,
          }
        }
        return {
          id: target,
          status: 'fail',
          latencyMs: res.latencyMs,
          ...(res.httpStatus !== undefined ? { httpStatus: res.httpStatus } : {}),
          ...(res.contentType ? { contentType: res.contentType } : {}),
          detail: redactVoiceSecrets(res.error || 'Connection failed', secrets),
        }
      } catch (err: unknown) {
        return {
          id: target,
          status: 'fail',
          latencyMs: Math.max(0, nowFn() - startedAt),
          detail: redactVoiceSecrets(err instanceof Error ? err.message : String(err), secrets),
        }
      }
    }

    const sttCheck = await runEndpointCheck('stt')
    checks.push(sttCheck)

    const ttsCheck = await runEndpointCheck('tts')
    checks.push(ttsCheck)

    if (opts?.signal?.aborted) {
      checks.push({
        id: 'decode',
        status: 'skip',
        latencyMs: null,
        code: 'cancelled',
        detail: 'Cancelled',
      })
    } else if (ttsCheck.status === 'pass') {
      const decodeOutcome = await runTtsDecodeProbe(cfg, secrets, opts?.signal)
      checks.push(decodeOutcome.check)
      ttfaMs = decodeOutcome.ttfaMs
    } else {
      checks.push({
        id: 'decode',
        status: 'skip',
        latencyMs: null,
        code: ttsCheck.status === 'skip' ? 'no-remote-tts' : 'tts-probe-failed',
        detail: ttsCheck.status === 'skip' ? 'Skipped (no remote TTS)' : 'Skipped (TTS probe failed)',
      })
    }

    // Check offline system SpeechSynthesis readiness.
    const synthAvailable =
      deps.hasSpeechSynthesis !== undefined
        ? deps.hasSpeechSynthesis()
        : typeof window !== 'undefined' &&
          'speechSynthesis' in window &&
          typeof window.speechSynthesis?.speak === 'function'
    let systemVoiceCount = 0
    if (synthAvailable && deps.listSystemVoices) {
      try {
        const list = await deps.listSystemVoices()
        systemVoiceCount = list.length
      } catch {
        systemVoiceCount = 0
      }
    }

    const fallbackCode: VoiceDiagDetailCode = !synthAvailable
      ? 'fallback-unavailable'
      : cfg.fallbackToSystem || cfg.provider === 'system'
        ? systemVoiceCount > 0
          ? 'fallback-ready'
          : 'fallback-no-voices'
        : 'fallback-disabled'

    checks.push({
      id: 'fallback',
      status: synthAvailable
        ? cfg.fallbackToSystem || cfg.provider === 'system'
          ? systemVoiceCount > 0
            ? 'pass'
            : 'warn'
          : 'warn'
        : 'fail',
      latencyMs: null,
      code: fallbackCode,
      detail: synthAvailable
        ? cfg.fallbackToSystem || cfg.provider === 'system'
          ? systemVoiceCount > 0
            ? `System voice ready (${systemVoiceCount} voices)`
            : 'No system voices detected (0)'
          : `Fallback disabled (${systemVoiceCount} voices available)`
        : 'window.speechSynthesis unavailable',
    })

    return {
      ranAt: nowFn(),
      totalDurationMs: Math.max(0, nowFn() - startedAt),
      provider: cfg.provider,
      overall: overallStatus(checks),
      checks,
      ttfaMs,
      systemVoiceCount,
    }
  }

  return {
    run(cfg: ButlerVoiceConfig, opts?: { signal?: AbortSignal }): Promise<VoiceDiagnosticsReport> {
      if (inflight) return inflight
      inflight = execute(cfg, opts).finally(() => {
        inflight = null
      })
      return inflight
    },
    isRunning(): boolean {
      return inflight !== null
    },
  }
}
