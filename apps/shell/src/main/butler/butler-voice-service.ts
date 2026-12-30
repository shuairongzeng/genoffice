import { existsSync, mkdirSync, readFileSync, watch, type FSWatcher } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { readAppSettings, writeAppSetting } from '../app-settings'
import { atomicWriteFile } from '../atomic-write'
import {
  BUTLER_VOICE_SETTINGS_KEY,
  DEFAULT_OMLX_STT_MODEL,
  DEFAULT_OMLX_TTS_MODEL,
  DEFAULT_OMLX_TTS_VOICE,
  DEFAULT_OPENAI_STT_MODEL,
  DEFAULT_OPENAI_TTS_MODEL,
  DEFAULT_OPENAI_TTS_VOICE,
  PRESET_OMLX_VOICES,
  mergeButlerVoiceConfig,
  normalizeButlerVoiceConfig,
  resolveEffectiveSttEndpoint,
  resolveEffectiveTtsEndpoint,
  sameButlerVoiceConfig,
  type ButlerSttTranscribeRequest,
  type ButlerSttTranscribeResult,
  type ButlerTtsFormat,
  type ButlerTtsStartRequest,
  type ButlerTtsStartResult,
  type ButlerTtsStreamEvent,
  type ButlerVoiceCloneState,
  type ButlerVoiceCloneUploadRequest,
  type ButlerVoiceConfig,
  type ButlerVoiceProbeRequest,
  type ButlerVoiceProbeResult,
} from '../../shared/butler-voice-api'

const WATCH_DEBOUNCE_MS = 100
const CLONE_STORE_FILENAME = 'butler-voice-clone.json'
const MAX_CLONE_AUDIO_BYTES = 10 * 1024 * 1024
const CLONE_FILE_NAME_MAX = 160
const PROBE_TIMEOUT_MS = 5000
const STT_TIMEOUT_MS = 20000
const TTS_FIRST_BYTE_TIMEOUT_MS = 15000
const TTS_TOTAL_TIMEOUT_MS = 45000
const MAX_CONCURRENT_TTS_RUNS = 2

interface CloneAudioRecord {
  readonly audioBase64: string
  readonly fileName: string
  readonly byteLength: number
  readonly updatedAt: number
}

interface QueuedSttJob {
  readonly req: ButlerSttTranscribeRequest
  readonly purpose: 'command' | 'wake'
  readonly resolve: (result: ButlerSttTranscribeResult) => void
}

interface ActiveTtsRun {
  readonly requestId: string
  readonly controller: AbortController
  abortReason: 'caller' | 'first-byte-timeout' | 'total-timeout' | null
}

function isTtsCallerAborted(run: ActiveTtsRun): boolean {
  return run.abortReason === 'caller'
}

export interface ButlerVoiceServiceDeps {
  settingsPath: () => string
  cloneStorePath: () => string
  fetchImpl?: typeof fetch
  now?: () => number
}

export interface ButlerVoiceService {
  getConfig(): ButlerVoiceConfig
  setConfig(patch: unknown): ButlerVoiceConfig
  getCloneState(): ButlerVoiceCloneState
  setCloneAudio(req: ButlerVoiceCloneUploadRequest): Promise<ButlerVoiceConfig>
  clearCloneAudio(): Promise<ButlerVoiceConfig>
  probe(req?: ButlerVoiceProbeRequest): Promise<ButlerVoiceProbeResult>
  transcribe(req: ButlerSttTranscribeRequest): Promise<ButlerSttTranscribeResult>
  startTts(
    req: ButlerTtsStartRequest,
    emitEvent: (event: ButlerTtsStreamEvent) => void,
  ): Promise<ButlerTtsStartResult>
  stopTts(requestId?: string): void
  dispose(): void
}

/** Resolve the dedicated reference-voice clone JSON store path inside `userDataDir`. */
export function butlerVoiceClonePath(userDataDir: string): string {
  return join(userDataDir, CLONE_STORE_FILENAME)
}

/** Read normalized `butlerVoice` config from `app-settings.json`. */
export function readButlerVoiceConfig(settingsPath: string): ButlerVoiceConfig {
  return normalizeButlerVoiceConfig(readAppSettings(settingsPath)[BUTLER_VOICE_SETTINGS_KEY])
}

/** Merge a partial patch into stored `butlerVoice` config, persist, and return normalized config. */
export function writeButlerVoiceConfig(settingsPath: string, patch: unknown): ButlerVoiceConfig {
  mkdirSync(dirname(settingsPath), { recursive: true })
  const current = readButlerVoiceConfig(settingsPath)
  const next = mergeButlerVoiceConfig(current, patch)
  writeAppSetting(settingsPath, BUTLER_VOICE_SETTINGS_KEY, next)
  return next
}

/**
 * Watch `app-settings.json` for `butlerVoice` changes and invoke `onChange` only
 * when the normalized configuration actually differs from the previous snapshot.
 */
export function watchButlerVoiceConfig(
  settingsPath: string,
  onChange: (config: ButlerVoiceConfig) => void,
): () => void {
  let last = readButlerVoiceConfig(settingsPath)
  let timer: ReturnType<typeof setTimeout> | null = null
  let watcher: FSWatcher | null = null

  const close = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    watcher?.close()
    watcher = null
  }

  const changed = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      const next = readButlerVoiceConfig(settingsPath)
      if (sameButlerVoiceConfig(next, last)) return
      last = next
      onChange(next)
    }, WATCH_DEBOUNCE_MS)
  }

  try {
    watcher = watch(dirname(settingsPath), { persistent: false }, (_event, filename) => {
      const name = filename?.toString() ?? ''
      if (name === '' || name.startsWith(basename(settingsPath))) changed()
    })
    watcher.on('error', () => close())
  } catch {
    watcher = null
  }

  return close
}

function stripDataUriPrefix(raw: string): string {
  return raw.replace(/^data:[^,]*;base64,/i, '').replace(/\s+/g, '')
}

function hasValidRiffWaveHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false
  return (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  )
}

function decodeAndValidateWavBase64(rawBase64: string): { audioBase64: string; bytes: Buffer } {
  const stripped = stripDataUriPrefix(rawBase64)
  if (!stripped || stripped.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)) {
    throw new Error('Invalid base64 encoding in reference audio')
  }
  const bytes = Buffer.from(stripped, 'base64')
  if (bytes.byteLength === 0) {
    throw new Error('Reference audio cannot be empty')
  }
  if (bytes.byteLength > MAX_CLONE_AUDIO_BYTES) {
    throw new Error('Reference audio exceeds 10MB limit')
  }
  if (!hasValidRiffWaveHeader(bytes)) {
    throw new Error('Reference audio must be a valid RIFF/WAVE file')
  }
  return {
    audioBase64: bytes.toString('base64'),
    bytes,
  }
}

function sanitizeCloneFileName(fileName: string): string {
  const base = basename(fileName.trim())
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, CLONE_FILE_NAME_MAX)
  return base || 'reference.wav'
}

function readCloneRecord(cloneStorePath: string): CloneAudioRecord | null {
  if (!existsSync(cloneStorePath)) return null
  try {
    const raw = JSON.parse(readFileSync(cloneStorePath, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const rec = raw as Record<string, unknown>
    if (typeof rec.audioBase64 !== 'string' || rec.audioBase64.trim().length === 0) return null
    const decoded = decodeAndValidateWavBase64(rec.audioBase64)
    const fileName =
      typeof rec.fileName === 'string' ? sanitizeCloneFileName(rec.fileName) : 'reference.wav'
    const updatedAt =
      typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : 0
    return {
      audioBase64: decoded.audioBase64,
      fileName,
      byteLength: decoded.bytes.byteLength,
      updatedAt,
    }
  } catch {
    return null
  }
}

function redactApiKeyText(input: string, apiKey?: string): string {
  if (!input) return ''
  let out = input
  const trimmed = apiKey?.trim() ?? ''
  if (trimmed.length >= 4) {
    out = out.split(trimmed).join('[REDACTED]')
  }
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
  out = out.replace(/\b(sk|gsk|pk|key)-[A-Za-z0-9_-]{8,}\b/gi, '$1-[REDACTED]')
  out = out.replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]:[REDACTED]@')
  out = out.replace(/([?&](?:api[_-]?key|key|token|access_token|secret)=)[^&\s]+/gi, '$1[REDACTED]')
  return out
}

function formatError(err: unknown, apiKey?: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return redactApiKeyText(err.message, apiKey)
  }
  const text = String(err ?? '').trim()
  return redactApiKeyText(text || 'Unknown error', apiKey)
}

function normalizeHttpBaseUrl(rawUrl: string): string | null {
  const cleaned = rawUrl.trim().replace(/\/+$/, '')
  if (!cleaned) return null
  try {
    const parsed = new URL(cleaned)
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0) {
      return cleaned
    }
  } catch {
    return null
  }
  return null
}

function buildAuthHeaders(apiKey: string, extra?: Record<string, string>): Record<string, string> {
  const trimmedKey = apiKey.trim()
  return {
    ...(extra ?? {}),
    ...(trimmedKey.length > 0 ? { Authorization: `Bearer ${trimmedKey}` } : {}),
  }
}

function buildEndpointUrl(
  baseUrl: string,
  suffix: '/audio/transcriptions' | '/audio/speech' | '/models' | '/audio/voices',
): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  if (suffix === '/audio/speech' && /\/audio\/speech$/i.test(trimmed)) {
    return trimmed
  }
  if (suffix === '/audio/transcriptions' && /\/audio\/transcriptions$/i.test(trimmed)) {
    return trimmed
  }
  if (suffix === '/models' || suffix === '/audio/voices') {
    const root = trimmed.replace(/\/audio\/(?:speech|transcriptions)$/i, '')
    return `${root}${suffix}`
  }
  return `${trimmed}${suffix}`
}

function parseModelsPayload(raw: unknown): { sttModels: string[]; ttsModels: string[] } {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.data)
      ? obj.data
      : Array.isArray(obj?.models)
        ? obj.models
        : []

  const sttModels: string[] = []
  const ttsModels: string[] = []
  const seenStt = new Set<string>()
  const seenTts = new Set<string>()

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!id) continue
    const modelType = typeof rec.model_type === 'string' ? rec.model_type.trim().toLowerCase() : ''

    const isStt =
      modelType === 'audio_stt' ||
      (!modelType && /(asr|stt|whisper|transcrib|voxtral|sensevoice|funasr|paraformer)/i.test(id))
    const isTts =
      modelType === 'audio_tts' ||
      (!modelType && /(tts|speech|customvoice|kokoro|cosyvoice|indextts|moss-tts|chattts|fish-speech|eleven)/i.test(id))

    if (isStt && !seenStt.has(id)) {
      seenStt.add(id)
      sttModels.push(id)
    }
    if (isTts && !seenTts.has(id)) {
      seenTts.add(id)
      ttsModels.push(id)
    }
  }

  return { sttModels, ttsModels }
}

function parseVoicesPayload(raw: unknown, includeOmlxPresets: boolean): string[] {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.voices)
      ? obj.voices
      : Array.isArray(obj?.data)
        ? obj.data
        : []

  const remote: string[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    let name = ''
    if (typeof entry === 'string') {
      name = entry.trim()
    } else if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>
      if (typeof rec.id === 'string') name = rec.id.trim()
      else if (typeof rec.name === 'string') name = rec.name.trim()
    }
    if (name && !seen.has(name)) {
      seen.add(name)
      remote.push(name)
    }
  }

  if (includeOmlxPresets) {
    for (const preset of PRESET_OMLX_VOICES) {
      if (!seen.has(preset)) {
        seen.add(preset)
        remote.push(preset)
      }
    }
  }
  return remote
}

function toArrayBufferBackedUint8Array(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes.byteLength)
  out.set(bytes)
  return out
}

function extractWavBytesFromSttRequest(req: ButlerSttTranscribeRequest): Uint8Array<ArrayBuffer> | null {
  if (req.wavBytes instanceof Uint8Array && req.wavBytes.byteLength > 0) {
    return toArrayBufferBackedUint8Array(req.wavBytes)
  }
  if (typeof req.wavBase64 === 'string' && req.wavBase64.trim().length > 0) {
    const stripped = stripDataUriPrefix(req.wavBase64)
    if (!stripped) return null
    const buf = Buffer.from(stripped, 'base64')
    if (buf.byteLength === 0) return null
    return toArrayBufferBackedUint8Array(buf)
  }
  return null
}

async function readErrorBodySnippet(resp: Response, apiKey?: string): Promise<string> {
  try {
    const text = (await resp.text()).replace(/\s+/g, ' ').trim()
    return text ? redactApiKeyText(text.slice(0, 200), apiKey) : ''
  } catch {
    return ''
  }
}

/**
 * Create the main-process Butler voice gateway handling config persistence,
 * validated WAV clone storage, oMLX probing, serialized STT queuing, and
 * single-active streaming TTS with clone-safety guards.
 */
export function createButlerVoiceService(deps: ButlerVoiceServiceDeps): ButlerVoiceService {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch
  const nowFn = deps.now ?? (() => Date.now())

  let disposed = false
  const sttQueue: QueuedSttJob[] = []
  let sttRunning = false
  let activeSttController: AbortController | null = null
  const activeTtsRuns = new Map<string, ActiveTtsRun>()

  const stopActiveTts = (requestId?: string): void => {
    if (activeTtsRuns.size === 0) return
    if (requestId !== undefined) {
      const target = activeTtsRuns.get(requestId)
      if (!target) return
      activeTtsRuns.delete(requestId)
      target.abortReason = 'caller'
      target.controller.abort()
      return
    }
    const targets = [...activeTtsRuns.values()]
    activeTtsRuns.clear()
    for (const target of targets) {
      target.abortReason = 'caller'
      target.controller.abort()
    }
  }

  const executeStt = async (req: ButlerSttTranscribeRequest): Promise<ButlerSttTranscribeResult> => {
    const startedAt = nowFn()
    const wavBytes = extractWavBytesFromSttRequest(req)
    if (!wavBytes) {
      return { ok: false, text: '', latencyMs: 0, error: 'Empty audio input' }
    }

    const cfg = readButlerVoiceConfig(deps.settingsPath())
    const sttEndpoint = resolveEffectiveSttEndpoint(cfg)
    const baseUrl = normalizeHttpBaseUrl(sttEndpoint.baseUrl)
    if (cfg.provider === 'system' || !baseUrl) {
      return {
        ok: false,
        text: '',
        latencyMs: Math.max(0, Math.round(nowFn() - startedAt)),
        error: 'STT endpoint URL is not configured',
      }
    }

    const defaultSttModel =
      cfg.provider === 'omlx' ? DEFAULT_OMLX_STT_MODEL : DEFAULT_OPENAI_STT_MODEL
    const form = new FormData()
    const blob = new Blob([wavBytes], { type: 'audio/wav' })
    form.append('file', blob, 'speech.wav')
    form.append('model', cfg.sttModel || defaultSttModel)

    const lang = (req.language ?? cfg.sttLanguage).trim()
    if (lang && lang !== 'auto') {
      form.append('language', lang)
    }
    if (typeof req.prompt === 'string' && req.prompt.trim().length > 0) {
      form.append('prompt', req.prompt.trim())
    }

    const controller = new AbortController()
    activeSttController = controller
    const timer = setTimeout(() => controller.abort(), STT_TIMEOUT_MS)

    try {
      const resp = await fetchImpl(buildEndpointUrl(baseUrl, '/audio/transcriptions'), {
        method: 'POST',
        headers: buildAuthHeaders(sttEndpoint.apiKey),
        body: form,
        signal: controller.signal,
      })
      const latencyMs = Math.max(0, Math.round(nowFn() - startedAt))

      if (!resp.ok) {
        const detail = await readErrorBodySnippet(resp, sttEndpoint.apiKey)
        return {
          ok: false,
          text: '',
          latencyMs,
          error: detail ? `HTTP ${resp.status}: ${detail}` : `HTTP ${resp.status}`,
        }
      }

      const respContentType = resp.headers.get('content-type')?.toLowerCase() ?? ''
      const rawBody = (await resp.text()).trim()
      if (respContentType.includes('text/plain') && !rawBody.startsWith('{')) {
        return {
          ok: true,
          text: rawBody,
          latencyMs,
        }
      }

      let data: Record<string, unknown> | null = null
      try {
        const parsed: unknown = JSON.parse(rawBody)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          data = parsed as Record<string, unknown>
        }
      } catch (err) {
        if (respContentType.includes('text/plain')) {
          return {
            ok: true,
            text: rawBody,
            latencyMs,
          }
        }
        throw err
      }

      const text = typeof data?.text === 'string' ? data.text.trim() : ''
      const language = typeof data?.language === 'string' ? data.language : undefined
      const duration =
        typeof data?.duration === 'number' && Number.isFinite(data.duration)
          ? data.duration
          : undefined

      return {
        ok: true,
        text,
        ...(language !== undefined ? { language } : {}),
        ...(duration !== undefined ? { duration } : {}),
        latencyMs,
      }
    } catch (err) {
      const latencyMs = Math.max(0, Math.round(nowFn() - startedAt))
      return {
        ok: false,
        text: '',
        latencyMs,
        error: controller.signal.aborted
          ? 'STT request timed out or aborted'
          : formatError(err, sttEndpoint.apiKey),
      }
    } finally {
      clearTimeout(timer)
      if (activeSttController === controller) {
        activeSttController = null
      }
    }
  }

  const pumpSttQueue = async (): Promise<void> => {
    if (sttRunning || disposed) return
    const next = sttQueue.shift()
    if (!next) return
    sttRunning = true
    try {
      const res = await executeStt(next.req)
      next.resolve(res)
    } catch (err) {
      next.resolve({ ok: false, text: '', latencyMs: 0, error: formatError(err) })
    } finally {
      sttRunning = false
      void pumpSttQueue()
    }
  }

  const pumpTtsStream = async (
    run: ActiveTtsRun,
    baseUrl: string,
    apiKey: string,
    ttsFormat: ButlerTtsFormat,
    payload: Record<string, unknown>,
    fallbackToSystem: boolean,
    emitEvent: (event: ButlerTtsStreamEvent) => void,
  ): Promise<void> => {
    // Yield one microtask so `startTts` returns its initial result before emitting chunks.
    await Promise.resolve()
    if (disposed || isTtsCallerAborted(run) || activeTtsRuns.get(run.requestId) !== run) {
      return
    }

    let gotFirstByte = false
    const firstByteTimer = setTimeout(() => {
      if (run.abortReason === null && !gotFirstByte) {
        run.abortReason = 'first-byte-timeout'
        run.controller.abort()
      }
    }, TTS_FIRST_BYTE_TIMEOUT_MS)

    const totalTimer = setTimeout(() => {
      if (run.abortReason === null) {
        run.abortReason = 'total-timeout'
        run.controller.abort()
      }
    }, TTS_TOTAL_TIMEOUT_MS)

    try {
      const resp = await fetchImpl(buildEndpointUrl(baseUrl, '/audio/speech'), {
        method: 'POST',
        headers: buildAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(payload),
        signal: run.controller.signal,
      })

      if (disposed || isTtsCallerAborted(run)) return

      if (!resp.ok) {
        const detail = await readErrorBodySnippet(resp, apiKey)
        throw new Error(detail ? `HTTP ${resp.status}: ${detail}` : `HTTP ${resp.status}`)
      }

      const contentType = resp.headers.get('content-type')?.trim() || undefined

      if (resp.body) {
        const reader = resp.body.getReader()
        while (true) {
          const { done, value } = await reader.read()
          if (disposed || isTtsCallerAborted(run)) {
            await reader.cancel().catch(() => undefined)
            return
          }
          if (done) break
          if (value && value.byteLength > 0) {
            if (!gotFirstByte) {
              gotFirstByte = true
              clearTimeout(firstByteTimer)
            }
            emitEvent({
              requestId: run.requestId,
              type: 'chunk',
              chunk: new Uint8Array(value),
              ...(contentType ? { contentType } : {}),
              format: ttsFormat,
            })
          }
        }
      } else {
        const raw = new Uint8Array(await resp.arrayBuffer())
        if (disposed || isTtsCallerAborted(run)) return
        if (raw.byteLength > 0) {
          gotFirstByte = true
          clearTimeout(firstByteTimer)
          emitEvent({
            requestId: run.requestId,
            type: 'chunk',
            chunk: raw,
            ...(contentType ? { contentType } : {}),
            format: ttsFormat,
          })
        }
      }

      if (disposed || isTtsCallerAborted(run)) return
      emitEvent({ requestId: run.requestId, type: 'done' })
    } catch (err) {
      if (disposed || isTtsCallerAborted(run)) return
      const errorMessage =
        run.abortReason === 'first-byte-timeout'
          ? 'TTS first-byte timeout'
          : run.abortReason === 'total-timeout'
            ? 'TTS total stream timeout'
            : formatError(err, apiKey)
      emitEvent({
        requestId: run.requestId,
        type: 'error',
        fallbackSystem: fallbackToSystem,
        error: errorMessage,
      })
    } finally {
      clearTimeout(firstByteTimer)
      clearTimeout(totalTimer)
      if (activeTtsRuns.get(run.requestId) === run) {
        activeTtsRuns.delete(run.requestId)
      }
    }
  }

  return {
    getConfig(): ButlerVoiceConfig {
      return readButlerVoiceConfig(deps.settingsPath())
    },

    setConfig(patch: unknown): ButlerVoiceConfig {
      return writeButlerVoiceConfig(deps.settingsPath(), patch)
    },

    getCloneState(): ButlerVoiceCloneState {
      const rec = readCloneRecord(deps.cloneStorePath())
      if (!rec) {
        return {
          hasAudio: false,
          fileName: '',
          byteLength: 0,
          updatedAt: null,
        }
      }
      return {
        hasAudio: true,
        fileName: rec.fileName,
        byteLength: rec.byteLength,
        updatedAt: rec.updatedAt,
      }
    },

    async setCloneAudio(req: ButlerVoiceCloneUploadRequest): Promise<ButlerVoiceConfig> {
      if (!req || typeof req !== 'object' || typeof req.audioBase64 !== 'string') {
        throw new Error('Invalid clone audio upload request')
      }
      const { audioBase64, bytes } = decodeAndValidateWavBase64(req.audioBase64)
      const safeFileName = sanitizeCloneFileName(
        typeof req.fileName === 'string' ? req.fileName : 'reference.wav',
      )
      const record: CloneAudioRecord = {
        audioBase64,
        fileName: safeFileName,
        byteLength: bytes.byteLength,
        updatedAt: nowFn(),
      }
      const targetPath = deps.cloneStorePath()
      mkdirSync(dirname(targetPath), { recursive: true })
      await atomicWriteFile(targetPath, Buffer.from(JSON.stringify(record, null, 2), 'utf8'))

      return writeButlerVoiceConfig(deps.settingsPath(), {
        cloneHasAudio: true,
        cloneAudioName: safeFileName,
        ...(req.refText !== undefined ? { cloneRefText: req.refText } : {}),
      })
    },

    async clearCloneAudio(): Promise<ButlerVoiceConfig> {
      await rm(deps.cloneStorePath(), { force: true })
      return writeButlerVoiceConfig(deps.settingsPath(), {
        cloneHasAudio: false,
        cloneAudioName: '',
        cloneEnabled: false,
      })
    },

    async probe(req?: ButlerVoiceProbeRequest): Promise<ButlerVoiceProbeResult> {
      const startedAt = nowFn()
      const cfg = readButlerVoiceConfig(deps.settingsPath())
      const provider = req?.provider ?? cfg.provider
      if (provider === 'system') {
        return {
          ok: false,
          latencyMs: 0,
          sttModels: [],
          ttsModels: [],
          voices: [],
          error: 'System voice does not require a remote endpoint',
        }
      }

      const target = req?.target ?? 'shared'
      const defaultEndpoint =
        target === 'stt'
          ? resolveEffectiveSttEndpoint(cfg)
          : target === 'tts'
            ? resolveEffectiveTtsEndpoint(cfg)
            : { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey }

      const rawUrl =
        req?.baseUrl !== undefined && req.baseUrl.trim().length > 0
          ? req.baseUrl
          : defaultEndpoint.baseUrl
      const baseUrl = normalizeHttpBaseUrl(rawUrl)
      const fallbackVoices = provider === 'omlx' ? [...PRESET_OMLX_VOICES] : []
      if (!baseUrl) {
        return {
          ok: false,
          latencyMs: Math.max(0, Math.round(nowFn() - startedAt)),
          sttModels: [],
          ttsModels: [],
          voices: fallbackVoices,
          error: 'Invalid or empty base URL',
        }
      }

      const apiKey = req?.apiKey !== undefined ? req.apiKey.trim() : defaultEndpoint.apiKey
      const defaultTtsModel =
        provider === 'omlx' ? DEFAULT_OMLX_TTS_MODEL : DEFAULT_OPENAI_TTS_MODEL
      const ttsModel = req?.ttsModel?.trim() || cfg.ttsModel || defaultTtsModel
      const headers = buildAuthHeaders(apiKey)

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)

      try {
        const modelsPromise = fetchImpl(buildEndpointUrl(baseUrl, '/models'), {
          method: 'GET',
          headers,
          signal: controller.signal,
        })
        const voicesPromise =
          provider === 'omlx'
            ? fetchImpl(
                `${buildEndpointUrl(baseUrl, '/audio/voices')}?model=${encodeURIComponent(ttsModel)}`,
                {
                  method: 'GET',
                  headers,
                  signal: controller.signal,
                },
              )
            : Promise.resolve(null)

        const [modelsSettled, voicesSettled] = await Promise.allSettled([
          modelsPromise,
          voicesPromise,
        ])
        const latencyMs = Math.max(0, Math.round(nowFn() - startedAt))

        if (modelsSettled.status === 'rejected') {
          return {
            ok: false,
            latencyMs,
            sttModels: [],
            ttsModels: [],
            voices: fallbackVoices,
            error: controller.signal.aborted
              ? 'Connection timed out'
              : formatError(modelsSettled.reason, apiKey),
          }
        }

        const modelsResp = modelsSettled.value
        const modelsContentType = modelsResp.headers.get('content-type')?.trim() || undefined
        if (!modelsResp.ok) {
          if (
            provider === 'openai' &&
            (modelsResp.status === 404 || modelsResp.status === 405 || modelsResp.status === 501)
          ) {
            return {
              ok: true,
              latencyMs,
              httpStatus: modelsResp.status,
              ...(modelsContentType ? { contentType: modelsContentType } : {}),
              sttModels: [],
              ttsModels: [],
              voices: [],
              note: 'models_endpoint_unsupported',
            }
          }
          const detail = await readErrorBodySnippet(modelsResp, apiKey)
          return {
            ok: false,
            latencyMs,
            httpStatus: modelsResp.status,
            ...(modelsContentType ? { contentType: modelsContentType } : {}),
            sttModels: [],
            ttsModels: [],
            voices: fallbackVoices,
            error: detail ? `HTTP ${modelsResp.status}: ${detail}` : `HTTP ${modelsResp.status}`,
          }
        }

        const modelsJson = (await modelsResp.json()) as unknown
        const { sttModels, ttsModels } = parseModelsPayload(modelsJson)

        let voices: string[] = fallbackVoices
        if (
          provider === 'omlx' &&
          voicesSettled.status === 'fulfilled' &&
          voicesSettled.value !== null &&
          voicesSettled.value.ok
        ) {
          try {
            const voicesJson = (await voicesSettled.value.json()) as unknown
            voices = parseVoicesPayload(voicesJson, true)
          } catch {
            voices = fallbackVoices
          }
        }

        return {
          ok: true,
          latencyMs,
          httpStatus: modelsResp.status,
          ...(modelsContentType ? { contentType: modelsContentType } : {}),
          sttModels,
          ttsModels,
          voices,
        }
      } catch (err) {
        return {
          ok: false,
          latencyMs: Math.max(0, Math.round(nowFn() - startedAt)),
          sttModels: [],
          ttsModels: [],
          voices: fallbackVoices,
          error: controller.signal.aborted
            ? 'Connection timed out'
            : formatError(err, apiKey),
        }
      } finally {
        clearTimeout(timer)
      }
    },

    transcribe(req: ButlerSttTranscribeRequest): Promise<ButlerSttTranscribeResult> {
      if (disposed) {
        return Promise.resolve({
          ok: false,
          text: '',
          latencyMs: 0,
          error: 'Voice service is disposed',
        })
      }

      const purpose: 'command' | 'wake' = req.purpose === 'wake' ? 'wake' : 'command'

      // Drop older queued wake segments when a fresher wake turn arrives.
      if (purpose === 'wake') {
        for (let i = sttQueue.length - 1; i >= 0; i -= 1) {
          if (sttQueue[i]!.purpose === 'wake') {
            const [dropped] = sttQueue.splice(i, 1)
            dropped?.resolve({
              ok: false,
              text: '',
              latencyMs: 0,
              error: 'Superseded by newer wake segment',
            })
          }
        }
      }

      return new Promise<ButlerSttTranscribeResult>((resolve) => {
        const job: QueuedSttJob = { req, purpose, resolve }
        if (purpose === 'command') {
          const firstWakeIndex = sttQueue.findIndex((item) => item.purpose === 'wake')
          if (firstWakeIndex >= 0) {
            sttQueue.splice(firstWakeIndex, 0, job)
          } else {
            sttQueue.push(job)
          }
        } else {
          sttQueue.push(job)
        }
        void pumpSttQueue()
      })
    },

    async startTts(
      req: ButlerTtsStartRequest,
      emitEvent: (event: ButlerTtsStreamEvent) => void,
    ): Promise<ButlerTtsStartResult> {
      const requestId = typeof req.requestId === 'string' ? req.requestId.trim() : ''
      if (!requestId) {
        return { ok: false, requestId: '', error: 'Missing requestId' }
      }

      // Default legacy behavior aborts all existing TTS streams immediately.
      // Prefetch requests opt in to bounded concurrent synthesis (max 2).
      if (req.allowConcurrent === true) {
        if (activeTtsRuns.has(requestId)) {
          stopActiveTts(requestId)
        }
        while (activeTtsRuns.size >= MAX_CONCURRENT_TTS_RUNS) {
          const oldestKey = activeTtsRuns.keys().next().value
          if (!oldestKey) break
          stopActiveTts(oldestKey)
        }
      } else {
        stopActiveTts()
      }

      if (disposed) {
        return { ok: false, requestId, error: 'Voice service is disposed' }
      }

      const stored = readButlerVoiceConfig(deps.settingsPath())
      const cfg = req.configOverride ? mergeButlerVoiceConfig(stored, req.configOverride) : stored
      const ttsEndpoint = resolveEffectiveTtsEndpoint(cfg)
      const baseUrl = normalizeHttpBaseUrl(ttsEndpoint.baseUrl)
      if (cfg.provider === 'system' || !baseUrl) {
        return { ok: false, requestId, fallbackSystem: true }
      }

      const text = typeof req.text === 'string' ? req.text.trim() : ''
      if (!text) {
        return { ok: false, requestId, error: 'TTS text must not be empty' }
      }

      const isOmlx = cfg.provider === 'omlx'
      const defaultTtsModel = isOmlx ? DEFAULT_OMLX_TTS_MODEL : DEFAULT_OPENAI_TTS_MODEL
      const defaultVoice = isOmlx ? DEFAULT_OMLX_TTS_VOICE : DEFAULT_OPENAI_TTS_VOICE
      const voice = req.voice?.trim() || cfg.ttsVoice.trim() || defaultVoice
      const effectiveFormat: ButlerTtsFormat = isOmlx ? cfg.ttsFormat || 'wav' : cfg.ttsFormat || 'mp3'
      const instructions =
        req.instructions !== undefined ? req.instructions.trim() : cfg.ttsInstructions.trim()

      const payload: Record<string, unknown> = isOmlx
        ? {
            model: cfg.ttsModel || defaultTtsModel,
            input: text,
            voice,
            stream: true,
            response_format: effectiveFormat,
            streaming_interval: 0.3,
          }
        : {
            model: cfg.ttsModel || defaultTtsModel,
            input: text,
            voice,
            response_format: effectiveFormat,
          }

      if (typeof req.speed === 'number' && Number.isFinite(req.speed) && req.speed > 0) {
        if (isOmlx || req.speed !== 1) {
          payload.speed = req.speed
        }
      }
      if (instructions.length > 0) {
        payload.instructions = instructions
      }

      if (isOmlx) {
        // Voice clone guard: attach ref_audio/ref_text only for oMLX when both are valid.
        const trimmedRefText = cfg.cloneRefText.trim()
        const cloneRecord =
          cfg.cloneEnabled && trimmedRefText.length > 0
            ? readCloneRecord(deps.cloneStorePath())
            : null
        if (cloneRecord && trimmedRefText.length > 0) {
          payload.ref_audio = cloneRecord.audioBase64
          payload.ref_text = trimmedRefText
        }
      }

      const run: ActiveTtsRun = {
        requestId,
        controller: new AbortController(),
        abortReason: null,
      }
      activeTtsRuns.set(requestId, run)
      void pumpTtsStream(
        run,
        baseUrl,
        ttsEndpoint.apiKey,
        effectiveFormat,
        payload,
        cfg.fallbackToSystem,
        emitEvent,
      )
      return { ok: true, requestId }
    },

    stopTts(requestId?: string): void {
      stopActiveTts(requestId)
    },

    dispose(): void {
      disposed = true
      stopActiveTts()
      activeSttController?.abort()
      activeSttController = null
      while (sttQueue.length > 0) {
        const dropped = sttQueue.shift()
        dropped?.resolve({
          ok: false,
          text: '',
          latencyMs: 0,
          error: 'Voice service is disposed',
        })
      }
    },
  }
}
