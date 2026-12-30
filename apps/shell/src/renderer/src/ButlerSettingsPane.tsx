import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { htmlLang } from '@genoffice/i18n'
import {
  BUTLER_TONE_STYLES,
  mergeButlerPrefs,
  normalizeButlerPrefs,
  sameButlerPrefs,
  type ButlerPrefs,
  type ButlerPrefsPatch,
  type ButlerToneStyle,
  type ButlerWorkerThinkingEffort,
} from '../../shared/butler-prefs'
import {
  BUTLER_TTS_FORMATS,
  BUTLER_VOICE_PRESETS,
  DEFAULT_OMLX_STT_MODEL,
  DEFAULT_OMLX_TTS_MODEL,
  DEFAULT_OPENAI_STT_MODEL,
  DEFAULT_OPENAI_TTS_MODEL,
  PRESET_OMLX_VOICES,
  PRESET_OPENAI_VOICES,
  mergeButlerVoiceConfig,
  normalizeButlerVoiceConfig,
  resolveEffectiveSttEndpoint,
  resolveEffectiveTtsEndpoint,
  sameButlerVoiceConfig,
  type ButlerSttLanguage,
  type ButlerTtsFormat,
  type ButlerVoiceCloneState,
  type ButlerVoiceConfig,
  type ButlerVoiceConfigPatch,
  type ButlerVoicePresetId,
  type ButlerVoiceProbeResult,
  type ButlerVoiceProvider,
} from '../../shared/butler-voice-api'
import type { SystemPresenceSettings } from '../../shared/home-api'
import { uint8ToBase64 } from './butler-audio-dsp'
import {
  getButlerSpeechState,
  listVoices,
  speakButler,
  speakButlerSmart,
  startButlerMicCapture,
  stopButlerSpeech,
  subscribeButlerSpeechState,
  type ButlerMicCaptureHandle,
  type ButlerSpeechState,
} from './butler-voice'
import {
  createVoiceDiagnosticsRunner,
  type VoiceDiagnosticsReport,
} from './butler-voice-diagnostics'
import { acceleratorFromKeyEvent, formatHotkeyParts, hotkeyPresets } from './hotkey-recorder'
import { useI18n, type TFunc } from './locale'
import './butler-settings.css'

type TextFieldKey = 'name' | 'honorific' | 'userName'
type TextDrafts = Record<TextFieldKey, string | null>

type VoiceTextFieldKey =
  | 'baseUrl'
  | 'apiKey'
  | 'sttBaseUrl'
  | 'sttApiKey'
  | 'ttsBaseUrl'
  | 'ttsApiKey'
  | 'sttModel'
  | 'ttsModel'
  | 'ttsVoice'
  | 'ttsInstructions'
  | 'cloneRefText'
  | 'wakeAliases'
type VoiceTextDrafts = Record<VoiceTextFieldKey, string | null>

const PRESET_ORDER: readonly ButlerVoicePresetId[] = [
  'openai',
  'siliconflow',
  'groq',
  'omlx',
  'custom',
]

function detectActiveVoicePreset(cfg: ButlerVoiceConfig): ButlerVoicePresetId {
  if (cfg.provider === 'omlx') return 'omlx'
  const sharedUrl = cfg.baseUrl.trim().toLowerCase()
  const sttUrl = cfg.sttBaseUrl.trim().toLowerCase()
  if (!cfg.separateEndpoints) {
    if (sharedUrl.includes('api.openai.com')) return 'openai'
    if (sharedUrl.includes('siliconflow.cn')) return 'siliconflow'
  } else if (sttUrl.includes('api.groq.com')) {
    return 'groq'
  }
  return 'custom'
}

const EMPTY_VOICE_DRAFTS: VoiceTextDrafts = {
  baseUrl: null,
  apiKey: null,
  sttBaseUrl: null,
  sttApiKey: null,
  ttsBaseUrl: null,
  ttsApiKey: null,
  sttModel: null,
  ttsModel: null,
  ttsVoice: null,
  ttsInstructions: null,
  cloneRefText: null,
  wakeAliases: null,
}

const STT_LANGUAGE_OPTIONS: readonly { readonly value: ButlerSttLanguage; readonly label: string }[] = [
  { value: 'zh', label: '中文 (zh)' },
  { value: 'en', label: 'English (en)' },
  { value: 'ja', label: '日本語 (ja)' },
  { value: 'ko', label: '한국어 (ko)' },
]

const CLONE_MAX_RECORD_MS = 10_000

function detectIsMac(): boolean {
  return typeof navigator !== 'undefined' && navigator.platform.toLowerCase().includes('mac')
}

function primarySubtag(tag: string): string {
  return tag.trim().toLowerCase().split(/[-_]/)[0] ?? ''
}

function uniqueNonEmpty(items: readonly (string | undefined | null)[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of items) {
    const trimmed = typeof item === 'string' ? item.trim() : ''
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    result.push(trimmed)
  }
  return result
}

async function readFileAsBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    const buf = await file.arrayBuffer()
    return new Uint8Array(buf)
  }
  if (typeof Response !== 'undefined') {
    const buf = await new Response(file).arrayBuffer()
    return new Uint8Array(buf)
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const res = reader.result
      if (res instanceof ArrayBuffer) {
        resolve(new Uint8Array(res))
      } else {
        reject(new Error('Failed to read file bytes'))
      }
    }
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'))
    reader.readAsArrayBuffer(file)
  })
}

function SwitchRow({
  label,
  description,
  checked,
  onToggle,
}: {
  label: string
  description: string
  checked: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <div className="set-field set-field-top">
      <div className="set-field-text">
        <div className="set-field-stack">
          <div className="set-field-label">{label}</div>
          <div className="set-field-desc">{description}</div>
        </div>
      </div>
      <button
        type="button"
        className="set-switch"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onToggle}
      />
    </div>
  )
}

/**
 * SettingsModal -> AI Butler pane: master switch, summon shortcut presets &
 * recorder, persona identity, proactive notification controls, oMLX/system TTS
 * & STT engine, voice cloning, and hands-free wake-word controls.
 */
export function ButlerSettingsPane({ t }: { t: TFunc }): React.JSX.Element {
  const { lang } = useI18n()
  const tRef = useRef(t)
  tRef.current = t

  const [prefs, setPrefs] = useState<ButlerPrefs>(() => normalizeButlerPrefs(undefined))
  const prefsRef = useRef<ButlerPrefs>(prefs)
  prefsRef.current = prefs
  const hydratedOrMutatedRef = useRef(false)

  const [voiceConfig, setVoiceConfig] = useState<ButlerVoiceConfig>(() =>
    normalizeButlerVoiceConfig(undefined),
  )
  const voiceConfigRef = useRef<ButlerVoiceConfig>(voiceConfig)
  voiceConfigRef.current = voiceConfig
  const voiceHydratedOrMutatedRef = useRef(false)
  const voiceSaveSeqRef = useRef(0)

  const [presence, setPresence] = useState<SystemPresenceSettings | null>(null)
  const [recording, setRecording] = useState(false)
  const [recordInvalid, setRecordInvalid] = useState(false)

  const [textDrafts, setTextDrafts] = useState<TextDrafts>({
    name: null,
    honorific: null,
    userName: null,
  })
  const textDraftsRef = useRef<TextDrafts>(textDrafts)
  textDraftsRef.current = textDrafts

  const [voiceDrafts, setVoiceDrafts] = useState<VoiceTextDrafts>(() => ({ ...EMPTY_VOICE_DRAFTS }))
  const voiceDraftsRef = useRef<VoiceTextDrafts>(voiceDrafts)
  voiceDraftsRef.current = voiceDrafts

  const [maxPerHourDraft, setMaxPerHourDraft] = useState<string | null>(null)
  const maxPerHourDraftRef = useRef<string | null>(maxPerHourDraft)
  maxPerHourDraftRef.current = maxPerHourDraft

  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [voicesLoaded, setVoicesLoaded] = useState(false)

  const [showApiKey, setShowApiKey] = useState(false)
  const [showSttApiKey, setShowSttApiKey] = useState(false)
  const [showTtsApiKey, setShowTtsApiKey] = useState(false)
  const [probingTarget, setProbingTarget] = useState<'shared' | 'stt' | 'tts' | null>(null)
  const [probeResults, setProbeResults] = useState<
    Partial<Record<'shared' | 'stt' | 'tts', ButlerVoiceProbeResult>>
  >({})
  const [probedSttModels, setProbedSttModels] = useState<string[]>([])
  const [probedTtsModels, setProbedTtsModels] = useState<string[]>([])
  const [probedVoices, setProbedVoices] = useState<string[]>([])

  const [diagRunning, setDiagRunning] = useState(false)
  const [diagReport, setDiagReport] = useState<VoiceDiagnosticsReport | null>(null)
  const diagAbortRef = useRef<AbortController | null>(null)
  const diagInFlightRef = useRef(false)

  const [cloneState, setCloneState] = useState<ButlerVoiceCloneState | null>(null)
  const [cloneRecording, setCloneRecording] = useState(false)
  const [cloneRecordLevel, setCloneRecordLevel] = useState(0)
  const [cloneBusy, setCloneBusy] = useState(false)
  const [cloneError, setCloneError] = useState<string | null>(null)
  const [speechState, setSpeechState] = useState<ButlerSpeechState>(() => getButlerSpeechState())

  const aliveRef = useRef(true)
  const cloneMicHandleRef = useRef<ButlerMicCaptureHandle | null>(null)
  const cloneRecordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cloneFileInputRef = useRef<HTMLInputElement | null>(null)

  const clearCloneTimer = useCallback(() => {
    if (cloneRecordTimerRef.current !== null) {
      clearTimeout(cloneRecordTimerRef.current)
      cloneRecordTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    aliveRef.current = true
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined

    if (typeof api?.getButlerPrefs === 'function') {
      void api
        .getButlerPrefs()
        .then((loaded) => {
          if (!aliveRef.current || hydratedOrMutatedRef.current) return
          const next = normalizeButlerPrefs(loaded)
          prefsRef.current = next
          setPrefs(next)
        })
        .catch(() => undefined)
    }

    const offButler = api?.onButlerPrefsChanged?.((incoming) => {
      if (!aliveRef.current) return
      hydratedOrMutatedRef.current = true
      const next = normalizeButlerPrefs(incoming)
      prefsRef.current = next
      setPrefs(next)
    })

    if (typeof api?.getButlerVoiceConfig === 'function') {
      void api
        .getButlerVoiceConfig()
        .then((loaded) => {
          if (!aliveRef.current || voiceHydratedOrMutatedRef.current) return
          const next = normalizeButlerVoiceConfig(loaded)
          voiceConfigRef.current = next
          setVoiceConfig(next)
        })
        .catch(() => undefined)
    }

    const offVoiceConfig = api?.onButlerVoiceConfigChanged?.((incoming) => {
      if (!aliveRef.current) return
      voiceHydratedOrMutatedRef.current = true
      const next = normalizeButlerVoiceConfig(incoming)
      voiceConfigRef.current = next
      setVoiceConfig(next)
    })

    if (typeof api?.butlerVoiceCloneGet === 'function') {
      void api
        .butlerVoiceCloneGet()
        .then((state) => {
          if (aliveRef.current && state) setCloneState(state)
        })
        .catch(() => undefined)
    }

    if (typeof api?.getSystemPresence === 'function') {
      void api
        .getSystemPresence()
        .then((sp) => {
          if (aliveRef.current && sp) setPresence(sp)
        })
        .catch(() => undefined)
    }

    const offSpeech = subscribeButlerSpeechState((next) => {
      if (aliveRef.current) setSpeechState(next)
    })

    void listVoices()
      .then((available) => {
        if (aliveRef.current) {
          setVoices(available)
          setVoicesLoaded(true)
        }
      })
      .catch(() => {
        if (aliveRef.current) setVoicesLoaded(true)
      })

    return () => {
      aliveRef.current = false
      offButler?.()
      offVoiceConfig?.()
      offSpeech()
      diagAbortRef.current?.abort()
      diagAbortRef.current = null
      clearCloneTimer()
      cloneMicHandleRef.current?.stop(false)
      cloneMicHandleRef.current = null
    }
  }, [clearCloneTimer])

  const commitButlerPrefs = useCallback((patch: ButlerPrefsPatch) => {
    hydratedOrMutatedRef.current = true
    const next = mergeButlerPrefs(prefsRef.current, patch)
    prefsRef.current = next
    setPrefs(next)
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    void api?.setButlerPrefs?.(patch)?.catch?.(() => undefined)
  }, [])

  const commitVoiceConfig = useCallback((patch: ButlerVoiceConfigPatch) => {
    voiceHydratedOrMutatedRef.current = true
    const seq = ++voiceSaveSeqRef.current
    const next = mergeButlerVoiceConfig(voiceConfigRef.current, patch)
    voiceConfigRef.current = next
    setVoiceConfig(next)
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    void api
      ?.setButlerVoiceConfig?.(patch)
      ?.then((persisted) => {
        if (!aliveRef.current || seq !== voiceSaveSeqRef.current || !persisted) return
        const normalized = normalizeButlerVoiceConfig(persisted)
        voiceConfigRef.current = normalized
        setVoiceConfig(normalized)
      })
      ?.catch?.(() => undefined)
  }, [])

  const applyHotkey = useCallback((patch: { enabled?: boolean; accelerator?: string }) => {
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    if (typeof api?.setGlobalHotkey !== 'function') return
    void api
      .setGlobalHotkey(patch)
      .then((sp) => {
        if (aliveRef.current && sp) setPresence(sp)
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!recording) return
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation?.()

      if (e.key === 'Escape') {
        setRecording(false)
        setRecordInvalid(false)
        return
      }

      const acc = acceleratorFromKeyEvent(e, detectIsMac())
      if (!acc) {
        setRecordInvalid(true)
        return
      }

      setRecordInvalid(false)
      setRecording(false)
      applyHotkey({ accelerator: acc })
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [recording, applyHotkey])

  const commitTextDraft = useCallback(
    (field: TextFieldKey, rawOverride?: string) => {
      const draft = rawOverride ?? textDraftsRef.current[field]
      if (draft === null) return
      const nextDrafts = { ...textDraftsRef.current, [field]: null }
      textDraftsRef.current = nextDrafts
      setTextDrafts(nextDrafts)

      const merged = mergeButlerPrefs(prefsRef.current, { [field]: draft })
      if (!sameButlerPrefs(prefsRef.current, merged)) {
        commitButlerPrefs({ [field]: merged[field] })
      }
    },
    [commitButlerPrefs],
  )

  const clearTextDraft = useCallback((field: TextFieldKey) => {
    const nextDrafts = { ...textDraftsRef.current, [field]: null }
    textDraftsRef.current = nextDrafts
    setTextDrafts(nextDrafts)
  }, [])

  const commitVoiceDraft = useCallback(
    (field: VoiceTextFieldKey, rawOverride?: string) => {
      const draft = rawOverride ?? voiceDraftsRef.current[field]
      if (draft === null) return
      const nextDrafts = { ...voiceDraftsRef.current, [field]: null }
      voiceDraftsRef.current = nextDrafts
      setVoiceDrafts(nextDrafts)

      const merged = mergeButlerVoiceConfig(voiceConfigRef.current, { [field]: draft })
      if (!sameButlerVoiceConfig(voiceConfigRef.current, merged)) {
        commitVoiceConfig({ [field]: merged[field] })
      }
    },
    [commitVoiceConfig],
  )

  const clearVoiceDraft = useCallback((field: VoiceTextFieldKey) => {
    const nextDrafts = { ...voiceDraftsRef.current, [field]: null }
    voiceDraftsRef.current = nextDrafts
    setVoiceDrafts(nextDrafts)
  }, [])

  const commitMaxPerHour = useCallback(
    (rawOverride?: string) => {
      const draft = rawOverride ?? maxPerHourDraftRef.current
      if (draft === null) return
      maxPerHourDraftRef.current = null
      setMaxPerHourDraft(null)

      const trimmed = draft.trim()
      if (!trimmed) return
      const parsed = Number(trimmed)
      if (!Number.isFinite(parsed)) return

      const clamped = Math.min(30, Math.max(1, Math.round(parsed)))
      if (clamped !== prefsRef.current.maxPerHour) {
        commitButlerPrefs({ maxPerHour: clamped })
      }
    },
    [commitButlerPrefs],
  )

  const handleProbeConnection = useCallback(
    async (target: 'shared' | 'stt' | 'tts' = 'shared') => {
      if (probingTarget !== null) return
      const api = typeof window !== 'undefined' ? window.aiOffice : undefined
      if (typeof api?.butlerVoiceProbe !== 'function') return

      const drafts = voiceDraftsRef.current
      const pendingPatch: ButlerVoiceConfigPatch = {}
      const nextDrafts: VoiceTextDrafts = { ...drafts }

      if (target === 'stt') {
        if (drafts.sttBaseUrl !== null) {
          ;(pendingPatch as Record<string, unknown>).sttBaseUrl = drafts.sttBaseUrl
          nextDrafts.sttBaseUrl = null
        }
        if (drafts.sttApiKey !== null) {
          ;(pendingPatch as Record<string, unknown>).sttApiKey = drafts.sttApiKey
          nextDrafts.sttApiKey = null
        }
      } else if (target === 'tts') {
        if (drafts.ttsBaseUrl !== null) {
          ;(pendingPatch as Record<string, unknown>).ttsBaseUrl = drafts.ttsBaseUrl
          nextDrafts.ttsBaseUrl = null
        }
        if (drafts.ttsApiKey !== null) {
          ;(pendingPatch as Record<string, unknown>).ttsApiKey = drafts.ttsApiKey
          nextDrafts.ttsApiKey = null
        }
      } else {
        if (drafts.baseUrl !== null) {
          ;(pendingPatch as Record<string, unknown>).baseUrl = drafts.baseUrl
          nextDrafts.baseUrl = null
        }
        if (drafts.apiKey !== null) {
          ;(pendingPatch as Record<string, unknown>).apiKey = drafts.apiKey
          nextDrafts.apiKey = null
        }
      }

      if (Object.keys(pendingPatch).length > 0) {
        voiceDraftsRef.current = nextDrafts
        setVoiceDrafts(nextDrafts)
        commitVoiceConfig(pendingPatch)
      }

      const current = voiceConfigRef.current
      const endpoint =
        target === 'stt'
          ? resolveEffectiveSttEndpoint(current)
          : target === 'tts'
            ? resolveEffectiveTtsEndpoint(current)
            : { baseUrl: current.baseUrl, apiKey: current.apiKey }

      setProbingTarget(target)
      setProbeResults((prev) => {
        const copy = { ...prev }
        delete copy[target]
        return copy
      })
      try {
        const res = await api.butlerVoiceProbe({
          target,
          provider: current.provider,
          baseUrl: endpoint.baseUrl,
          apiKey: endpoint.apiKey,
          ttsModel: current.ttsModel,
        })
        if (!aliveRef.current || !res) return
        setProbeResults((prev) => ({ ...prev, [target]: res }))
        if (res.ok) {
          if (target !== 'tts') {
            setProbedSttModels([...res.sttModels])
          }
          if (target !== 'stt') {
            setProbedTtsModels([...res.ttsModels])
            setProbedVoices([...res.voices])
          }

          if (voiceConfigRef.current.provider === 'omlx') {
            const syncPatch: ButlerVoiceConfigPatch = {
              ...(target !== 'tts' &&
              res.sttModels.length > 0 &&
              !res.sttModels.includes(voiceConfigRef.current.sttModel)
                ? { sttModel: res.sttModels[0] }
                : {}),
              ...(target !== 'stt' &&
              res.ttsModels.length > 0 &&
              !res.ttsModels.includes(voiceConfigRef.current.ttsModel)
                ? { ttsModel: res.ttsModels[0] }
                : {}),
              ...(target !== 'stt' &&
              res.voices.length > 0 &&
              !res.voices.includes(voiceConfigRef.current.ttsVoice)
                ? { ttsVoice: res.voices[0] }
                : {}),
            }
            if (Object.keys(syncPatch).length > 0) {
              commitVoiceConfig(syncPatch)
            }
          }
        }
      } catch (err: unknown) {
        if (!aliveRef.current) return
        setProbeResults((prev) => ({
          ...prev,
          [target]: {
            ok: false,
            latencyMs: 0,
            sttModels: [],
            ttsModels: [],
            voices: [],
            error: err instanceof Error ? err.message : String(err),
          },
        }))
      } finally {
        if (aliveRef.current) setProbingTarget(null)
      }
    },
    [commitVoiceConfig, probingTarget],
  )

  const handleRunDiagnostics = useCallback(async () => {
    if (diagInFlightRef.current) return
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    if (typeof api?.butlerVoiceProbe !== 'function') return

    // Flush any uncommitted endpoint/key drafts before running diagnostics.
    const drafts = voiceDraftsRef.current
    const pendingPatch: ButlerVoiceConfigPatch = {}
    const nextDrafts: VoiceTextDrafts = { ...drafts }
    for (const field of [
      'baseUrl',
      'apiKey',
      'sttBaseUrl',
      'sttApiKey',
      'ttsBaseUrl',
      'ttsApiKey',
      'ttsModel',
      'ttsVoice',
    ] as const) {
      if (drafts[field] !== null) {
        ;(pendingPatch as Record<string, unknown>)[field] = drafts[field]
        nextDrafts[field] = null
      }
    }
    if (Object.keys(pendingPatch).length > 0) {
      voiceDraftsRef.current = nextDrafts
      setVoiceDrafts(nextDrafts)
      commitVoiceConfig(pendingPatch)
    }

    diagInFlightRef.current = true
    setDiagRunning(true)
    const abortCtrl = new AbortController()
    diagAbortRef.current = abortCtrl

    let tempAudioCtx: AudioContext | null = null
    const runner = createVoiceDiagnosticsRunner({
      probe: (req) => api.butlerVoiceProbe!(req),
      startTts:
        typeof api.butlerVoiceTtsStart === 'function'
          ? (req) => api.butlerVoiceTtsStart!(req)
          : undefined,
      stopTts:
        typeof api.butlerVoiceTtsStop === 'function'
          ? (id) => api.butlerVoiceTtsStop!(id)
          : undefined,
      onTtsEvent:
        typeof api.onButlerVoiceTtsEvent === 'function'
          ? (handler) => api.onButlerVoiceTtsEvent!(handler)
          : undefined,
      decodeAudioData: async (data) => {
        const Ctor = (
          window as unknown as {
            AudioContext?: typeof AudioContext
            webkitAudioContext?: typeof AudioContext
          }
        ).AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        if (!Ctor) throw new Error('AudioContext unavailable')
        tempAudioCtx = new Ctor()
        try {
          return await tempAudioCtx.decodeAudioData(data)
        } finally {
          void tempAudioCtx.close().catch(() => {})
          tempAudioCtx = null
        }
      },
      listSystemVoices: () => listVoices(),
    })

    try {
      const report = await runner.run(voiceConfigRef.current, { signal: abortCtrl.signal })
      if (aliveRef.current) {
        setDiagReport(report)
      }
    } finally {
      if (tempAudioCtx) {
        void (tempAudioCtx as AudioContext).close().catch(() => {})
      }
      if (diagAbortRef.current === abortCtrl) {
        diagAbortRef.current = null
      }
      diagInFlightRef.current = false
      if (aliveRef.current) {
        setDiagRunning(false)
      }
    }
  }, [commitVoiceConfig])

  const applyVoicePreset = useCallback(
    (presetId: ButlerVoicePresetId) => {
      if (presetId === 'custom') {
        commitVoiceConfig({ provider: 'openai' })
        return
      }
      const spec = BUTLER_VOICE_PRESETS[presetId]
      const nextDrafts: VoiceTextDrafts = {
        ...voiceDraftsRef.current,
        baseUrl: null,
        sttBaseUrl: null,
        ttsBaseUrl: null,
        sttModel: null,
        ttsModel: null,
        ttsVoice: null,
      }
      voiceDraftsRef.current = nextDrafts
      setVoiceDrafts(nextDrafts)
      setProbeResults({})
      setProbedSttModels([])
      setProbedTtsModels([])
      setProbedVoices([])

      commitVoiceConfig({
        provider: spec.provider,
        separateEndpoints: spec.separateEndpoints,
        ...(spec.baseUrl ? { baseUrl: spec.baseUrl } : {}),
        ...(spec.sttBaseUrl ? { sttBaseUrl: spec.sttBaseUrl } : {}),
        ...(spec.ttsBaseUrl ? { ttsBaseUrl: spec.ttsBaseUrl } : {}),
        sttModel: spec.sttModel,
        ttsModel: spec.ttsModel,
        ttsVoice: spec.ttsVoice,
        ttsFormat: spec.ttsFormat,
      })
    },
    [commitVoiceConfig],
  )

  const uploadCloneAudio = useCallback(async (wavBytes: Uint8Array, fileName: string) => {
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    if (typeof api?.butlerVoiceCloneSet !== 'function') return

    setCloneBusy(true)
    setCloneError(null)
    try {
      const refText = (
        voiceDraftsRef.current.cloneRefText ?? voiceConfigRef.current.cloneRefText
      ).trim()
      const updated = await api.butlerVoiceCloneSet({
        audioBase64: uint8ToBase64(wavBytes),
        fileName,
        refText,
      })
      if (!aliveRef.current) return
      voiceHydratedOrMutatedRef.current = true
      const normalized = normalizeButlerVoiceConfig(updated)
      voiceConfigRef.current = normalized
      setVoiceConfig(normalized)
      setCloneState({
        hasAudio: normalized.cloneHasAudio,
        fileName: normalized.cloneAudioName || fileName,
        byteLength: wavBytes.byteLength,
        updatedAt: Date.now(),
      })
    } catch (err: unknown) {
      if (!aliveRef.current) return
      setCloneError(err instanceof Error ? err.message : String(err))
    } finally {
      if (aliveRef.current) setCloneBusy(false)
    }
  }, [])

  const handleCloneFileChange = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      e.target.value = ''
      if (!file) return
      try {
        const bytes = await readFileAsBytes(file)
        if (!aliveRef.current) return
        await uploadCloneAudio(bytes, file.name)
      } catch (err: unknown) {
        if (!aliveRef.current) return
        setCloneError(err instanceof Error ? err.message : String(err))
      }
    },
    [uploadCloneAudio],
  )

  const handleToggleCloneRecord = useCallback(() => {
    if (cloneRecording) {
      clearCloneTimer()
      cloneMicHandleRef.current?.stop(true)
      cloneMicHandleRef.current = null
      setCloneRecording(false)
      setCloneRecordLevel(0)
      return
    }

    setCloneError(null)
    setCloneRecording(true)
    setCloneRecordLevel(0)

    const handle = startButlerMicCapture({
      silenceMs: 2500,
      maxDurationMs: CLONE_MAX_RECORD_MS,
      continuous: false,
      onLevel: (level) => {
        if (aliveRef.current) setCloneRecordLevel(level)
      },
      onSpeechSegment: (wavBytes) => {
        clearCloneTimer()
        cloneMicHandleRef.current = null
        if (!aliveRef.current) return
        setCloneRecording(false)
        setCloneRecordLevel(0)
        void uploadCloneAudio(wavBytes, 'mic-sample.wav')
      },
      onError: (msg) => {
        clearCloneTimer()
        cloneMicHandleRef.current = null
        if (!aliveRef.current) return
        setCloneRecording(false)
        setCloneRecordLevel(0)
        setCloneError(msg)
      },
    })

    cloneMicHandleRef.current = handle
    cloneRecordTimerRef.current = setTimeout(() => {
      cloneRecordTimerRef.current = null
      if (cloneMicHandleRef.current === handle) {
        cloneMicHandleRef.current = null
        handle.stop(true)
        if (aliveRef.current) {
          setCloneRecording(false)
          setCloneRecordLevel(0)
        }
      }
    }, CLONE_MAX_RECORD_MS + 200)
  }, [clearCloneTimer, cloneRecording, uploadCloneAudio])

  const handleClearClone = useCallback(async () => {
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    if (typeof api?.butlerVoiceCloneClear !== 'function') return
    setCloneBusy(true)
    setCloneError(null)
    try {
      const updated = await api.butlerVoiceCloneClear()
      if (!aliveRef.current) return
      voiceHydratedOrMutatedRef.current = true
      const normalized = normalizeButlerVoiceConfig(updated)
      voiceConfigRef.current = normalized
      setVoiceConfig(normalized)
      setCloneState({
        hasAudio: false,
        fileName: '',
        byteLength: 0,
        updatedAt: null,
      })
    } catch (err: unknown) {
      if (!aliveRef.current) return
      setCloneError(err instanceof Error ? err.message : String(err))
    } finally {
      if (aliveRef.current) setCloneBusy(false)
    }
  }, [])

  const isMac = detectIsMac()
  const currentLangTag = htmlLang(lang)

  const sortedVoices = useMemo(() => {
    const primary = primarySubtag(htmlLang(lang))
    return [...voices].sort((a, b) => {
      const aMatch = primary && primarySubtag(a.lang) === primary ? 0 : 1
      const bMatch = primary && primarySubtag(b.lang) === primary ? 0 : 1
      if (aMatch !== bMatch) return aMatch - bMatch
      return a.name.localeCompare(b.name)
    })
  }, [voices, lang])

  const activePresetId = useMemo(() => detectActiveVoicePreset(voiceConfig), [voiceConfig])
  const activePresetSpec = BUTLER_VOICE_PRESETS[activePresetId]

  const sttModelOptions = useMemo(
    () =>
      uniqueNonEmpty([
        ...probedSttModels,
        ...activePresetSpec.sttModelSuggestions,
        voiceConfig.provider === 'omlx' ? DEFAULT_OMLX_STT_MODEL : DEFAULT_OPENAI_STT_MODEL,
        voiceConfig.sttModel,
      ]),
    [probedSttModels, activePresetSpec, voiceConfig.provider, voiceConfig.sttModel],
  )

  const ttsModelOptions = useMemo(
    () =>
      uniqueNonEmpty([
        ...probedTtsModels,
        ...activePresetSpec.ttsModelSuggestions,
        voiceConfig.provider === 'omlx' ? DEFAULT_OMLX_TTS_MODEL : DEFAULT_OPENAI_TTS_MODEL,
        voiceConfig.ttsModel,
      ]),
    [probedTtsModels, activePresetSpec, voiceConfig.provider, voiceConfig.ttsModel],
  )

  const presetVoiceOptions = useMemo(
    () =>
      uniqueNonEmpty([
        ...(probedVoices.length > 0
          ? probedVoices
          : voiceConfig.provider === 'omlx'
            ? PRESET_OMLX_VOICES
            : activePresetSpec.voiceSuggestions.length > 0
              ? activePresetSpec.voiceSuggestions
              : PRESET_OPENAI_VOICES),
        voiceConfig.ttsVoice,
      ]),
    [probedVoices, activePresetSpec, voiceConfig.provider, voiceConfig.ttsVoice],
  )

  const hasSelectedVoiceOption =
    prefs.voiceName === '' || sortedVoices.some((voice) => voice.name === prefs.voiceName)

  const hotkeyParts = presence ? formatHotkeyParts(presence.hotkey.accelerator, isMac) : []

  const isPreviewSpeaking = speechState.speaking && speechState.sourceId === 'settings-preview'

  const handlePreviewVoice = () => {
    if (isPreviewSpeaking) {
      stopButlerSpeech()
      return
    }

    const current = prefsRef.current
    const cleanHonorific = current.honorific.trim()
    const rawPreview = tRef.current('setButlerVoicePreviewText', {
      honorific: cleanHonorific,
      name: current.name,
    })
    const previewText =
      cleanHonorific.length > 0
        ? rawPreview.trim()
        : rawPreview.replace(/^[\s,，、.。:：،—-]+/, '').trim()
    const api = typeof window !== 'undefined' ? window.aiOffice : undefined
    if (typeof api?.butlerVoiceTtsStart === 'function') {
      const drafts = voiceDraftsRef.current
      const override: Partial<ButlerVoiceConfig> = {
        ...(drafts.baseUrl !== null ? { baseUrl: drafts.baseUrl } : {}),
        ...(drafts.apiKey !== null ? { apiKey: drafts.apiKey } : {}),
        ...(drafts.ttsBaseUrl !== null ? { ttsBaseUrl: drafts.ttsBaseUrl } : {}),
        ...(drafts.ttsApiKey !== null ? { ttsApiKey: drafts.ttsApiKey } : {}),
        ...(drafts.ttsModel !== null ? { ttsModel: drafts.ttsModel } : {}),
        ...(drafts.ttsVoice !== null ? { ttsVoice: drafts.ttsVoice } : {}),
        ...(drafts.ttsInstructions !== null ? { ttsInstructions: drafts.ttsInstructions } : {}),
        ...(drafts.cloneRefText !== null ? { cloneRefText: drafts.cloneRefText } : {}),
      }
      void speakButlerSmart(previewText, {
        prefs: current,
        voiceConfig: voiceConfigRef.current,
        langTag: currentLangTag,
        sourceId: 'settings-preview',
        ...(Object.keys(override).length > 0 ? { configOverride: override } : {}),
      })
      return
    }

    speakButler(previewText, {
      rate: current.voiceRate,
      voiceName: current.voiceName,
      langTag: currentLangTag,
    })
  }

  const effectiveCloneHasAudio = voiceConfig.cloneHasAudio || cloneState?.hasAudio === true
  const effectiveCloneAudioName =
    cloneState?.fileName || voiceConfig.cloneAudioName || 'sample.wav'
  const effectiveCloneRefText = (voiceDrafts.cloneRefText ?? voiceConfig.cloneRefText).trim()
  const showCloneIncompleteWarning =
    voiceConfig.cloneEnabled && (!effectiveCloneHasAudio || effectiveCloneRefText.length === 0)
  const showSystemVoiceControls =
    voiceConfig.provider === 'system' || voiceConfig.fallbackToSystem === true

  const renderProbeStatus = (
    result: ButlerVoiceProbeResult | undefined,
    testId: string,
  ): React.JSX.Element | null => {
    if (!result) return null
    let text = ''
    if (!result.ok) {
      text = t('setButlerVoiceProbeFail', { error: result.error || 'Unknown error' })
    } else if (result.note === 'models_endpoint_unsupported') {
      text = t('setButlerVoiceProbeOkEndpoint', { ms: result.latencyMs })
    } else {
      text = t('setButlerVoiceProbeOk', {
        ms: result.latencyMs,
        sttCount: result.sttModels.length,
        voiceCount: result.voices.length,
      })
    }
    return (
      <span
        className={`butler-voice-probe-status ${result.ok ? 'is-ok' : 'is-err'}`}
        data-testid={testId}
        role="status"
      >
        {text}
      </span>
    )
  }

  const renderVoiceComboInput = ({
    field,
    id,
    listId,
    label,
    placeholder,
    maxLength,
    options,
    extraButton,
  }: {
    field: 'sttModel' | 'ttsModel' | 'ttsVoice'
    id: string
    listId: string
    label: string
    placeholder: string
    maxLength: number
    options: readonly string[]
    extraButton?: React.JSX.Element
  }): React.JSX.Element => (
    <div className="set-field">
      <div className="set-field-text">
        <label className="set-field-label" htmlFor={id}>
          {label}
        </label>
      </div>
      <div className="butler-voice-picker">
        <input
          id={id}
          type="text"
          list={listId}
          className="set-input butler-voice-combo-input"
          aria-label={label}
          placeholder={placeholder}
          maxLength={maxLength}
          value={voiceDrafts[field] ?? voiceConfig[field]}
          onFocus={() => {
            if (voiceDraftsRef.current[field] === null) {
              const nextDrafts = { ...voiceDraftsRef.current, [field]: voiceConfigRef.current[field] }
              voiceDraftsRef.current = nextDrafts
              setVoiceDrafts(nextDrafts)
            }
          }}
          onChange={(e) => {
            const nextVal = e.target.value
            const nextDrafts = { ...voiceDraftsRef.current, [field]: nextVal }
            voiceDraftsRef.current = nextDrafts
            setVoiceDrafts(nextDrafts)
            if (options.includes(nextVal) && nextVal !== voiceConfigRef.current[field]) {
              commitVoiceDraft(field, nextVal)
            }
          }}
          onBlur={(e) => commitVoiceDraft(field, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitVoiceDraft(field, e.currentTarget.value)
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              clearVoiceDraft(field)
              e.currentTarget.blur()
            }
          }}
        />
        <datalist id={listId}>
          {options.map((opt) => (
            <option key={opt} value={opt} />
          ))}
        </datalist>
        {extraButton}
      </div>
    </div>
  )

  const renderVoiceTextInput = ({
    field,
    id,
    label,
    placeholder,
    maxLength,
    type = 'text',
    extraButton,
  }: {
    field: VoiceTextFieldKey
    id: string
    label: string
    placeholder?: string
    maxLength: number
    type?: 'text' | 'password'
    extraButton?: React.JSX.Element
  }): React.JSX.Element => (
    <div className="set-field">
      <div className="set-field-text">
        <label className="set-field-label" htmlFor={id}>
          {label}
        </label>
      </div>
      <div className="butler-voice-input-group">
        <input
          id={id}
          type={type}
          className="set-input"
          maxLength={maxLength}
          placeholder={placeholder}
          value={voiceDrafts[field] ?? voiceConfig[field]}
          onFocus={() => {
            if (voiceDraftsRef.current[field] === null) {
              const nextDrafts = { ...voiceDraftsRef.current, [field]: voiceConfigRef.current[field] }
              voiceDraftsRef.current = nextDrafts
              setVoiceDrafts(nextDrafts)
            }
          }}
          onChange={(e) => {
            const nextDrafts = { ...voiceDraftsRef.current, [field]: e.target.value }
            voiceDraftsRef.current = nextDrafts
            setVoiceDrafts(nextDrafts)
          }}
          onBlur={(e) => commitVoiceDraft(field, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitVoiceDraft(field, e.currentTarget.value)
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              clearVoiceDraft(field)
              e.currentTarget.blur()
            }
          }}
        />
        {extraButton}
      </div>
    </div>
  )

  return (
    <div className="butler-settings" data-testid="butler-settings-pane">
      <div className="butler-header">
        <h3 className="set-pane-title">{t('setSecButler')}</h3>
        <p className="butler-intro">{t('setButlerIntro')}</p>
      </div>

      <SwitchRow
        label={t('setButlerEnabled')}
        description={t('setButlerEnabledDesc')}
        checked={prefs.enabled}
        onToggle={() => commitButlerPrefs({ enabled: !prefsRef.current.enabled })}
      />

      {presence !== null && (
        <section className="butler-section" aria-label={t('setButlerHotkey')}>
          <SwitchRow
            label={t('setButlerHotkey')}
            description={t('setButlerHotkeyDesc')}
            checked={presence.hotkey.enabled}
            onToggle={() => {
              setRecording(false)
              setRecordInvalid(false)
              applyHotkey({ enabled: !presence.hotkey.enabled })
            }}
          />

          {presence.hotkey.enabled && (
            <div className="butler-hotkey-panel">
              <div className="butler-hotkey-top">
                <div className="butler-keycaps" aria-label={presence.hotkey.accelerator}>
                  {hotkeyParts.map((part, idx) => (
                    <span key={`${part}-${idx}`} className="butler-keycap-item">
                      {idx > 0 && (
                        <span className="butler-keycap-plus" aria-hidden="true">
                          +
                        </span>
                      )}
                      <kbd className="butler-kbd">{part}</kbd>
                    </span>
                  ))}
                </div>

                {presence.hotkeyActive && (
                  <span className="butler-hotkey-status is-active">
                    <span className="butler-hotkey-status-dot" aria-hidden="true" />
                    <span>{t('setButlerHotkeyActive')}</span>
                  </span>
                )}
              </div>

              <div className="butler-presets">
                {hotkeyPresets(isMac).map((preset, index) => {
                  const active = presence.hotkey.accelerator.toLowerCase() === preset.toLowerCase()
                  const label = formatHotkeyParts(preset, isMac).join('+')
                  return (
                    <button
                      key={preset}
                      type="button"
                      className={`butler-preset-chip${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      data-hotkey-preset={preset}
                      onClick={() => {
                        setRecording(false)
                        setRecordInvalid(false)
                        applyHotkey({ accelerator: preset })
                      }}
                    >
                      <span>{label}</span>
                      {index === 0 && (
                        <span className="butler-preset-badge">
                          {t('setButlerHotkeyRecommended')}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>

              <div className="butler-hotkey-actions">
                <button
                  type="button"
                  className={`butler-record-btn${recording ? ' is-recording' : ''}`}
                  aria-pressed={recording}
                  onClick={() => {
                    setRecordInvalid(false)
                    setRecording((prev) => !prev)
                  }}
                >
                  {recording ? t('setButlerHotkeyRecording') : t('setButlerHotkeyRecord')}
                </button>
                {recordInvalid && (
                  <span className="butler-hotkey-error" role="status">
                    {t('setButlerHotkeyInvalid')}
                  </span>
                )}
              </div>

              {!presence.hotkeyActive && (
                <div className="butler-hotkey-blocked">
                  <span>{t('setGlobalHotkeyBlocked')}</span>
                  <button
                    type="button"
                    className="set-btn"
                    onClick={() =>
                      applyHotkey({
                        enabled: true,
                        accelerator: presence.hotkey.accelerator,
                      })
                    }
                  >
                    {t('setGlobalHotkeyRetry')}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <section className="butler-section" aria-label={t('setButlerPersona')}>
        <SwitchRow
          label={t('setButlerPersona')}
          description={t('setButlerPersonaDesc')}
          checked={prefs.persona}
          onToggle={() => commitButlerPrefs({ persona: !prefsRef.current.persona })}
        />

        {(
          [
            {
              key: 'name',
              id: 'butler-name-input',
              labelKey: 'setButlerName',
              maxLength: 24,
              placeholder: undefined,
            },
            {
              key: 'honorific',
              id: 'butler-honorific-input',
              labelKey: 'setButlerHonorific',
              maxLength: 24,
              placeholder: t('setButlerHonorificPlaceholder'),
            },
            {
              key: 'userName',
              id: 'butler-user-name-input',
              labelKey: 'setButlerUserName',
              maxLength: 32,
              placeholder: undefined,
            },
          ] as const
        ).map(({ key, id, labelKey, maxLength, placeholder }) => (
          <div key={key} className="set-field">
            <div className="set-field-text">
              <label className="set-field-label" htmlFor={id}>
                {t(labelKey)}
              </label>
            </div>
            <input
              id={id}
              type="text"
              className="set-input"
              maxLength={maxLength}
              placeholder={placeholder}
              value={textDrafts[key] ?? prefs[key]}
              onFocus={() => {
                if (textDraftsRef.current[key] === null) {
                  const nextDrafts = { ...textDraftsRef.current, [key]: prefsRef.current[key] }
                  textDraftsRef.current = nextDrafts
                  setTextDrafts(nextDrafts)
                }
              }}
              onChange={(e) => {
                const nextDrafts = { ...textDraftsRef.current, [key]: e.target.value }
                textDraftsRef.current = nextDrafts
                setTextDrafts(nextDrafts)
              }}
              onBlur={(e) => commitTextDraft(key, e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commitTextDraft(key, e.currentTarget.value)
                  e.currentTarget.blur()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  clearTextDraft(key)
                  e.currentTarget.blur()
                }
              }}
            />
          </div>
        ))}

        <div className="set-field">
          <div className="set-field-text">
            <label className="set-field-label" htmlFor="butler-tone-style">
              {t('setButlerToneStyle')}
            </label>
          </div>
          <select
            id="butler-tone-style"
            className="butler-select"
            aria-label={t('setButlerToneStyle')}
            value={prefs.toneStyle}
            onChange={(e) => commitButlerPrefs({ toneStyle: e.target.value as ButlerToneStyle })}
          >
            {BUTLER_TONE_STYLES.map((tone) => (
              <option key={tone} value={tone}>
                {t(
                  tone === 'professional'
                    ? 'setButlerToneProfessional'
                    : tone === 'warm'
                      ? 'setButlerToneWarm'
                      : 'setButlerToneNatural',
                )}
              </option>
            ))}
          </select>
        </div>
      </section>

      <section className="butler-section" aria-label={t('butlerSetReasoningTitle')}>
        <h4 className="set-pane-subtitle">{t('butlerSetReasoningTitle')}</h4>

        <SwitchRow
          label={t('butlerSetChiefFast')}
          description={t('butlerSetChiefFastDesc')}
          checked={prefs.chiefFastMode}
          onToggle={() => commitButlerPrefs({ chiefFastMode: !prefsRef.current.chiefFastMode })}
        />

        <div className="set-field set-field-top">
          <div className="set-field-text">
            <div className="set-field-stack">
              <label className="set-field-label" htmlFor="butler-worker-effort">
                {t('butlerSetWorkerEffort')}
              </label>
              <div className="set-field-desc">{t('butlerSetWorkerEffortDesc')}</div>
            </div>
          </div>
          <select
            id="butler-worker-effort"
            className="butler-select"
            aria-label={t('butlerSetWorkerEffort')}
            value={prefs.workerThinkingEffort}
            onChange={(e) =>
              commitButlerPrefs({
                workerThinkingEffort: e.target.value as ButlerWorkerThinkingEffort,
              })
            }
          >
            <option value="high">{t('setAiThinkingHigh')}</option>
            <option value="medium">{t('setAiThinkingMedium')}</option>
            <option value="low">{t('setAiThinkingLow')}</option>
            <option value="follow">{t('butlerSetWorkerEffortFollow')}</option>
          </select>
        </div>

        <SwitchRow
          label={t('butlerSetPlanConfirm')}
          description={t('butlerSetPlanConfirmDesc')}
          checked={prefs.planConfirmBeforeDispatch}
          onToggle={() =>
            commitButlerPrefs({
              planConfirmBeforeDispatch: !prefsRef.current.planConfirmBeforeDispatch,
            })
          }
        />
      </section>

      <section className="butler-section" aria-label={t('setButlerProactive')}>
        <h4 className="set-pane-subtitle">{t('setButlerProactive')}</h4>

        <SwitchRow
          label={t('setButlerBriefing')}
          description={t('setButlerBriefingDesc')}
          checked={prefs.briefing}
          onToggle={() => commitButlerPrefs({ briefing: !prefsRef.current.briefing })}
        />

        <SwitchRow
          label={t('setButlerNotifyDone')}
          description={t('setButlerNotifyDoneDesc')}
          checked={prefs.notifyDone}
          onToggle={() => commitButlerPrefs({ notifyDone: !prefsRef.current.notifyDone })}
        />

        <SwitchRow
          label={t('setButlerNotifyConfirm')}
          description={t('setButlerNotifyConfirmDesc')}
          checked={prefs.notifyConfirm}
          onToggle={() => commitButlerPrefs({ notifyConfirm: !prefsRef.current.notifyConfirm })}
        />

        <SwitchRow
          label={t('setButlerDnd')}
          description={t('setButlerDndDesc')}
          checked={prefs.dnd}
          onToggle={() => commitButlerPrefs({ dnd: !prefsRef.current.dnd })}
        />

        <div className="set-field">
          <div className="set-field-text">
            <label className="set-field-label" htmlFor="butler-max-per-hour">
              {t('setButlerMaxPerHour')}
            </label>
          </div>
          <label className="set-num">
            <input
              id="butler-max-per-hour"
              type="number"
              className="set-input set-num-input"
              min={1}
              max={30}
              step={1}
              value={maxPerHourDraft ?? String(prefs.maxPerHour)}
              onFocus={() => {
                if (maxPerHourDraftRef.current === null) {
                  const val = String(prefsRef.current.maxPerHour)
                  maxPerHourDraftRef.current = val
                  setMaxPerHourDraft(val)
                }
              }}
              onChange={(e) => {
                maxPerHourDraftRef.current = e.target.value
                setMaxPerHourDraft(e.target.value)
              }}
              onBlur={(e) => commitMaxPerHour(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commitMaxPerHour(e.currentTarget.value)
                  e.currentTarget.blur()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  maxPerHourDraftRef.current = null
                  setMaxPerHourDraft(null)
                  e.currentTarget.blur()
                }
              }}
            />
            <span className="set-num-unit">{t('setButlerMaxPerHourUnit')}</span>
          </label>
        </div>
      </section>

      <section className="butler-section" aria-label={t('setButlerVoice')}>
        <SwitchRow
          label={t('setButlerVoice')}
          description={t('setButlerVoiceDesc')}
          checked={prefs.voice}
          onToggle={() => commitButlerPrefs({ voice: !prefsRef.current.voice })}
        />

        <div className="set-field">
          <div className="set-field-text">
            <label className="set-field-label" htmlFor="butler-voice-engine">
              {t('setButlerVoiceEngine')}
            </label>
          </div>
          <select
            id="butler-voice-engine"
            className="butler-select"
            aria-label={t('setButlerVoiceEngine')}
            value={voiceConfig.provider}
            onChange={(e) =>
              commitVoiceConfig({ provider: e.target.value as ButlerVoiceProvider })
            }
          >
            <option value="openai">{t('setButlerVoiceEngineOpenai')}</option>
            <option value="omlx">{t('setButlerVoiceEngineOmlx')}</option>
            <option value="system">{t('setButlerVoiceEngineSystem')}</option>
          </select>
        </div>

        {voiceConfig.provider !== 'system' && (
          <div className="butler-voice-panel" data-testid="butler-voice-omlx-panel">
            <div className="butler-voice-presets-row">
              <span className="set-field-label">{t('setButlerVoicePresetProvider')}</span>
              <div className="butler-voice-presets-chips">
                {PRESET_ORDER.map((presetId) => {
                  const active = activePresetId === presetId
                  const labelKey =
                    presetId === 'openai'
                      ? 'setButlerVoicePresetOpenai'
                      : presetId === 'siliconflow'
                        ? 'setButlerVoicePresetSiliconflow'
                        : presetId === 'groq'
                          ? 'setButlerVoicePresetGroq'
                          : presetId === 'omlx'
                            ? 'setButlerVoicePresetOmlx'
                            : 'setButlerVoicePresetCustom'
                  return (
                    <button
                      key={presetId}
                      type="button"
                      className={`butler-preset-chip${active ? ' is-active' : ''}`}
                      data-testid={`butler-voice-preset-${presetId}`}
                      aria-pressed={active}
                      onClick={() => applyVoicePreset(presetId)}
                    >
                      {t(labelKey)}
                    </button>
                  )
                })}
              </div>
            </div>

            <SwitchRow
              label={t('setButlerVoiceSeparateEndpoints')}
              description={t('setButlerVoiceSeparateEndpointsDesc')}
              checked={voiceConfig.separateEndpoints}
              onToggle={() =>
                commitVoiceConfig({ separateEndpoints: !voiceConfigRef.current.separateEndpoints })
              }
            />

            {!voiceConfig.separateEndpoints ? (
              <>
                {renderVoiceTextInput({
                  field: 'baseUrl',
                  id: 'butler-voice-base-url',
                  label: t('setButlerVoiceBaseUrl'),
                  placeholder: t('setButlerVoiceBaseUrlPlaceholder'),
                  maxLength: 512,
                })}

                {renderVoiceTextInput({
                  field: 'apiKey',
                  id: 'butler-voice-api-key',
                  label: t('setButlerVoiceApiKey'),
                  placeholder: t('setButlerVoiceApiKeyPlaceholder'),
                  maxLength: 256,
                  type: showApiKey ? 'text' : 'password',
                  extraButton: (
                    <button
                      type="button"
                      className="set-btn"
                      data-testid="butler-voice-toggle-key-btn"
                      aria-label={showApiKey ? t('setButlerVoiceHideKey') : t('setButlerVoiceShowKey')}
                      onClick={() => setShowApiKey((prev) => !prev)}
                    >
                      {showApiKey ? t('setButlerVoiceHideKey') : t('setButlerVoiceShowKey')}
                    </button>
                  ),
                })}

                <div className="butler-voice-probe-row">
                  <button
                    type="button"
                    className="set-btn"
                    data-testid="butler-voice-probe-btn"
                    disabled={probingTarget !== null}
                    onClick={() => void handleProbeConnection('shared')}
                  >
                    {probingTarget === 'shared' ? t('setButlerVoiceProbing') : t('setButlerVoiceProbe')}
                  </button>

                  {renderProbeStatus(probeResults.shared, 'butler-voice-probe-status')}
                </div>
              </>
            ) : (
              <>
                <div className="butler-voice-endpoint-card" data-testid="butler-voice-stt-endpoint-card">
                  <div className="butler-voice-endpoint-title">
                    {t('setButlerVoiceSttServiceTitle')}
                  </div>
                  {renderVoiceTextInput({
                    field: 'sttBaseUrl',
                    id: 'butler-voice-stt-base-url',
                    label: t('setButlerVoiceBaseUrl'),
                    placeholder: t('setButlerVoiceBaseUrlPlaceholder'),
                    maxLength: 512,
                  })}
                  {renderVoiceTextInput({
                    field: 'sttApiKey',
                    id: 'butler-voice-stt-api-key',
                    label: t('setButlerVoiceApiKey'),
                    placeholder: t('setButlerVoiceApiKeyPlaceholder'),
                    maxLength: 256,
                    type: showSttApiKey ? 'text' : 'password',
                    extraButton: (
                      <button
                        type="button"
                        className="set-btn"
                        aria-label={
                          showSttApiKey ? t('setButlerVoiceHideKey') : t('setButlerVoiceShowKey')
                        }
                        onClick={() => setShowSttApiKey((prev) => !prev)}
                      >
                        {showSttApiKey ? t('setButlerVoiceHideKey') : t('setButlerVoiceShowKey')}
                      </button>
                    ),
                  })}
                  <div className="butler-voice-probe-row">
                    <button
                      type="button"
                      className="set-btn"
                      data-testid="butler-voice-stt-probe-btn"
                      disabled={probingTarget !== null}
                      onClick={() => void handleProbeConnection('stt')}
                    >
                      {probingTarget === 'stt'
                        ? t('setButlerVoiceProbing')
                        : t('setButlerVoiceProbe')}
                    </button>
                    {renderProbeStatus(probeResults.stt, 'butler-voice-stt-probe-status')}
                  </div>
                </div>

                <div className="butler-voice-endpoint-card" data-testid="butler-voice-tts-endpoint-card">
                  <div className="butler-voice-endpoint-title">
                    {t('setButlerVoiceTtsServiceTitle')}
                  </div>
                  {renderVoiceTextInput({
                    field: 'ttsBaseUrl',
                    id: 'butler-voice-tts-base-url',
                    label: t('setButlerVoiceBaseUrl'),
                    placeholder: t('setButlerVoiceBaseUrlPlaceholder'),
                    maxLength: 512,
                  })}
                  {renderVoiceTextInput({
                    field: 'ttsApiKey',
                    id: 'butler-voice-tts-api-key',
                    label: t('setButlerVoiceApiKey'),
                    placeholder: t('setButlerVoiceApiKeyPlaceholder'),
                    maxLength: 256,
                    type: showTtsApiKey ? 'text' : 'password',
                    extraButton: (
                      <button
                        type="button"
                        className="set-btn"
                        aria-label={
                          showTtsApiKey ? t('setButlerVoiceHideKey') : t('setButlerVoiceShowKey')
                        }
                        onClick={() => setShowTtsApiKey((prev) => !prev)}
                      >
                        {showTtsApiKey ? t('setButlerVoiceHideKey') : t('setButlerVoiceShowKey')}
                      </button>
                    ),
                  })}
                  <div className="butler-voice-probe-row">
                    <button
                      type="button"
                      className="set-btn"
                      data-testid="butler-voice-tts-probe-btn"
                      disabled={probingTarget !== null}
                      onClick={() => void handleProbeConnection('tts')}
                    >
                      {probingTarget === 'tts'
                        ? t('setButlerVoiceProbing')
                        : t('setButlerVoiceProbe')}
                    </button>
                    {renderProbeStatus(probeResults.tts, 'butler-voice-tts-probe-status')}
                  </div>
                </div>
              </>
            )}

            {renderVoiceComboInput({
              field: 'sttModel',
              id: 'butler-voice-stt-model',
              listId: 'butler-voice-stt-model-list',
              label: t('setButlerVoiceSttModel'),
              placeholder: t('setButlerVoiceModelPlaceholder'),
              maxLength: 160,
              options: sttModelOptions,
            })}

            <div className="set-field">
              <div className="set-field-text">
                <label className="set-field-label" htmlFor="butler-voice-stt-lang">
                  {t('setButlerVoiceSttLang')}
                </label>
              </div>
              <select
                id="butler-voice-stt-lang"
                className="butler-select"
                aria-label={t('setButlerVoiceSttLang')}
                value={voiceConfig.sttLanguage}
                onChange={(e) =>
                  commitVoiceConfig({ sttLanguage: e.target.value as ButlerSttLanguage })
                }
              >
                <option value="auto">{t('setButlerVoiceSttLangAuto')}</option>
                {STT_LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {renderVoiceComboInput({
              field: 'ttsModel',
              id: 'butler-voice-tts-model',
              listId: 'butler-voice-tts-model-list',
              label: t('setButlerVoiceTtsModel'),
              placeholder: t('setButlerVoiceModelPlaceholder'),
              maxLength: 160,
              options: ttsModelOptions,
            })}

            {renderVoiceComboInput({
              field: 'ttsVoice',
              id: 'butler-voice-preset',
              listId: 'butler-voice-voice-list',
              label: t('setButlerVoicePreset'),
              placeholder: t('setButlerVoiceVoicePlaceholder'),
              maxLength: 120,
              options: presetVoiceOptions,
              extraButton: !showSystemVoiceControls ? (
                <button
                  type="button"
                  className="set-btn"
                  data-testid="butler-voice-preview-btn"
                  onClick={handlePreviewVoice}
                >
                  {isPreviewSpeaking ? t('setButlerVoiceStopPreview') : t('setButlerVoicePreview')}
                </button>
              ) : undefined,
            })}

            <div className="set-field">
              <div className="set-field-text">
                <label className="set-field-label" htmlFor="butler-voice-tts-format">
                  {t('setButlerVoiceTtsFormat')}
                </label>
              </div>
              <select
                id="butler-voice-tts-format"
                className="butler-select"
                aria-label={t('setButlerVoiceTtsFormat')}
                value={voiceConfig.ttsFormat}
                onChange={(e) =>
                  commitVoiceConfig({ ttsFormat: e.target.value as ButlerTtsFormat })
                }
              >
                {BUTLER_TTS_FORMATS.map((fmt) => (
                  <option key={fmt} value={fmt}>
                    {fmt.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>

            {renderVoiceTextInput({
              field: 'ttsInstructions',
              id: 'butler-voice-instructions',
              label: t('setButlerVoiceInstructions'),
              placeholder: t('setButlerVoiceInstructionsPlaceholder'),
              maxLength: 400,
            })}

            {voiceConfig.provider === 'omlx' && (
              <div className="butler-voice-clone-card" data-testid="butler-voice-clone-card">
                <SwitchRow
                  label={t('setButlerVoiceCloneTitle')}
                  description={t('setButlerVoiceCloneDesc')}
                  checked={voiceConfig.cloneEnabled}
                  onToggle={() =>
                    commitVoiceConfig({ cloneEnabled: !voiceConfigRef.current.cloneEnabled })
                  }
                />

                <div className="butler-voice-clone-toolbar">
                  <span className="butler-voice-clone-status">
                    {effectiveCloneHasAudio
                      ? t('setButlerVoiceCloneReady', { name: effectiveCloneAudioName })
                      : t('setButlerVoiceCloneNoAudio')}
                  </span>

                  <div className="butler-voice-clone-actions">
                    <input
                      ref={cloneFileInputRef}
                      type="file"
                      accept=".wav,audio/wav"
                      className="butler-visually-hidden"
                      data-testid="butler-voice-clone-file-input"
                      onChange={(e) => void handleCloneFileChange(e)}
                    />
                    <button
                      type="button"
                      className="set-btn"
                      data-testid="butler-voice-clone-upload-btn"
                      disabled={cloneBusy || cloneRecording}
                      onClick={() => cloneFileInputRef.current?.click()}
                    >
                      {t('setButlerVoiceCloneUpload')}
                    </button>
                    <button
                      type="button"
                      className={`butler-record-btn${cloneRecording ? ' is-recording' : ''}`}
                      data-testid="butler-voice-clone-record-btn"
                      disabled={cloneBusy}
                      aria-pressed={cloneRecording}
                      onClick={handleToggleCloneRecord}
                    >
                      {cloneRecording
                        ? t('setButlerVoiceCloneStopRecord')
                        : t('setButlerVoiceCloneRecord')}
                    </button>
                    <button
                      type="button"
                      className="set-btn danger"
                      data-testid="butler-voice-clone-clear-btn"
                      disabled={cloneBusy || cloneRecording || !effectiveCloneHasAudio}
                      onClick={() => void handleClearClone()}
                    >
                      {t('setButlerVoiceCloneClear')}
                    </button>
                  </div>
                </div>

                {cloneRecording && (
                  <div className="butler-voice-level-track" aria-hidden="true">
                    <div
                      className="butler-voice-level-fill"
                      style={{ transform: `scaleX(${Math.max(0.08, cloneRecordLevel)})` }}
                    />
                  </div>
                )}

                {renderVoiceTextInput({
                  field: 'cloneRefText',
                  id: 'butler-voice-clone-ref-text',
                  label: t('setButlerVoiceCloneRefText'),
                  placeholder: t('setButlerVoiceCloneRefTextPlaceholder'),
                  maxLength: 500,
                })}

                {showCloneIncompleteWarning && (
                  <p
                    className="butler-voice-clone-warning"
                    data-testid="butler-voice-clone-warning"
                    role="status"
                  >
                    {t('setButlerVoiceCloneWarnIncomplete')}
                  </p>
                )}

                {cloneError && (
                  <p className="butler-voice-clone-error" role="alert">
                    {cloneError}
                  </p>
                )}
              </div>
            )}

            <SwitchRow
              label={t('setButlerVoiceFallback')}
              description={t('setButlerVoiceFallbackDesc')}
              checked={voiceConfig.fallbackToSystem}
              onToggle={() =>
                commitVoiceConfig({ fallbackToSystem: !voiceConfigRef.current.fallbackToSystem })
              }
            />
          </div>
        )}

        <div className="butler-voice-diag-card" data-testid="butler-voice-diag-panel">
          <div className="butler-voice-diag-header">
            <span className="butler-voice-diag-title">{t('setButlerVoiceDiagTitle')}</span>
            <div className="butler-voice-diag-actions">
              {diagReport?.ttfaMs !== null && diagReport?.ttfaMs !== undefined && (
                <span className="butler-voice-diag-ttfa">
                  {t('setButlerVoiceDiagTtfa', { ms: diagReport.ttfaMs })}
                </span>
              )}
              <button
                type="button"
                className="set-btn"
                data-testid="butler-voice-diag-run-btn"
                disabled={diagRunning}
                onClick={() => void handleRunDiagnostics()}
              >
                {diagRunning ? t('setButlerVoiceDiagRunning') : t('setButlerVoiceDiagRun')}
              </button>
            </div>
          </div>

          {diagReport && (
            <ul className="butler-voice-diag-list" data-testid="butler-voice-diag-list">
              {diagReport.checks.map((item) => {
                const labelKey =
                  item.id === 'stt'
                    ? 'setButlerVoiceDiagStt'
                    : item.id === 'tts'
                      ? 'setButlerVoiceDiagTts'
                      : item.id === 'decode'
                        ? 'setButlerVoiceDiagDecode'
                        : 'setButlerVoiceDiagFallback'
                const badgeKey =
                  item.status === 'pass'
                    ? 'setButlerVoiceDiagPass'
                    : item.status === 'warn'
                      ? 'setButlerVoiceDiagWarn'
                      : item.status === 'fail'
                        ? 'setButlerVoiceDiagFail'
                        : 'setButlerVoiceDiagSkip'
                const metaParts: string[] = []
                if (item.httpStatus !== undefined) metaParts.push(`HTTP ${item.httpStatus}`)
                if (item.latencyMs !== null) metaParts.push(`${item.latencyMs}ms`)
                if (item.contentType) metaParts.push(item.contentType)
                const detailText =
                  item.code === 'system-mode'
                    ? t('setButlerVoiceDiagSystemMode')
                    : item.code === 'endpoint-missing'
                      ? t('setButlerVoiceDiagEndpointMissing')
                      : item.code === 'no-remote-tts'
                        ? t('setButlerVoiceDiagNoRemoteTts')
                        : item.code === 'tts-probe-failed'
                          ? t('setButlerVoiceDiagTtsProbeFailed')
                          : item.code === 'fallback-ready'
                            ? t('setButlerVoiceDiagFallbackReady', {
                                count: diagReport.systemVoiceCount,
                              })
                            : item.code === 'fallback-no-voices'
                              ? t('setButlerVoiceDiagFallbackNoVoices')
                              : item.code === 'fallback-unavailable'
                                ? t('setButlerVoiceDiagFallbackMissing')
                                : item.detail
                return (
                  <li
                    key={item.id}
                    className="butler-voice-diag-item"
                    data-testid={`butler-voice-diag-item-${item.id}`}
                    data-status={item.status}
                  >
                    <div className="butler-voice-diag-item-main">
                      <span className={`butler-voice-diag-badge is-${item.status}`}>
                        {t(badgeKey)}
                      </span>
                      <span className="butler-voice-diag-label">{t(labelKey)}</span>
                      <span className="butler-voice-diag-detail" title={detailText}>
                        {detailText}
                      </span>
                    </div>
                    {metaParts.length > 0 && (
                      <span className="butler-voice-diag-meta">{metaParts.join(' · ')}</span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="set-field">
          <div className="set-field-text">
            <label className="set-field-label" htmlFor="butler-voice-rate">
              {t('setButlerVoiceRate')}
            </label>
          </div>
          <div className="butler-voice-rate-ctrl">
            <input
              id="butler-voice-rate"
              type="range"
              className="set-range"
              min={0.7}
              max={1.6}
              step={0.1}
              value={prefs.voiceRate}
              aria-label={t('setButlerVoiceRate')}
              onChange={(e) => {
                const raw = Number(e.target.value)
                if (Number.isFinite(raw)) {
                  const rounded = Math.round(raw * 10) / 10
                  commitButlerPrefs({ voiceRate: rounded })
                }
              }}
            />
            <span className="butler-voice-rate-val">{`${prefs.voiceRate.toFixed(1)}×`}</span>
          </div>
        </div>

        {showSystemVoiceControls && (
          <>
            {voiceConfig.provider !== 'system' && (
              <p className="butler-voice-fallback-heading">
                {t('setButlerVoiceSystemFallbackLabel')}
              </p>
            )}
            <div className="set-field">
              <div className="set-field-text">
                <label className="set-field-label" htmlFor="butler-voice-name">
                  {t('setButlerVoiceName')}
                </label>
              </div>
              <div className="butler-voice-picker">
                <select
                  id="butler-voice-name"
                  className="butler-select"
                  value={prefs.voiceName}
                  aria-label={t('setButlerVoiceName')}
                  onChange={(e) => commitButlerPrefs({ voiceName: e.target.value })}
                >
                  <option value="">{t('setButlerVoiceAuto')}</option>
                  {!hasSelectedVoiceOption && (
                    <option value={prefs.voiceName}>{prefs.voiceName}</option>
                  )}
                  {sortedVoices.map((voice) => (
                    <option key={`${voice.name}::${voice.lang}`} value={voice.name}>
                      {voice.lang ? `${voice.name} (${voice.lang})` : voice.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="set-btn"
                  data-testid="butler-voice-preview-btn"
                  onClick={handlePreviewVoice}
                >
                  {isPreviewSpeaking ? t('setButlerVoiceStopPreview') : t('setButlerVoicePreview')}
                </button>
              </div>
            </div>
            {voicesLoaded && voices.length === 0 && (
              <p className="set-field-desc">{t('setButlerVoiceNone')}</p>
            )}
          </>
        )}
      </section>

      <section className="butler-section" aria-label={t('setButlerWakeSection')}>
        <h4 className="set-pane-subtitle">{t('setButlerWakeSection')}</h4>

        <SwitchRow
          label={t('setButlerWakeEnabled')}
          description={t('setButlerWakeEnabledDesc', { name: prefs.name })}
          checked={voiceConfig.wakeWordEnabled}
          onToggle={() =>
            commitVoiceConfig({ wakeWordEnabled: !voiceConfigRef.current.wakeWordEnabled })
          }
        />

        {renderVoiceTextInput({
          field: 'wakeAliases',
          id: 'butler-wake-aliases',
          label: t('setButlerWakeAliases'),
          placeholder: t('setButlerWakeAliasesPlaceholder'),
          maxLength: 240,
        })}

        <SwitchRow
          label={t('setButlerHotkeyAutoListen')}
          description={t('setButlerHotkeyAutoListenDesc')}
          checked={voiceConfig.hotkeyAutoListen}
          onToggle={() =>
            commitVoiceConfig({ hotkeyAutoListen: !voiceConfigRef.current.hotkeyAutoListen })
          }
        />

        <SwitchRow
          label={t('setButlerAutoSpeakReplies')}
          description={t('setButlerAutoSpeakRepliesDesc')}
          checked={voiceConfig.autoSpeakReplies}
          onToggle={() =>
            commitVoiceConfig({ autoSpeakReplies: !voiceConfigRef.current.autoSpeakReplies })
          }
        />

        <div className="set-field">
          <div className="set-field-text">
            <label className="set-field-label" htmlFor="butler-vad-silence">
              {t('setButlerVadSilence')}
            </label>
          </div>
          <div className="butler-voice-rate-ctrl">
            <input
              id="butler-vad-silence"
              type="range"
              className="set-range"
              min={450}
              max={3000}
              step={50}
              value={voiceConfig.vadSilenceMs}
              aria-label={t('setButlerVadSilence')}
              onChange={(e) => {
                const raw = Number(e.target.value)
                if (Number.isFinite(raw)) {
                  commitVoiceConfig({ vadSilenceMs: Math.round(raw) })
                }
              }}
            />
            <span className="butler-voice-rate-val butler-vad-val">
              {`${voiceConfig.vadSilenceMs} ms`}
            </span>
          </div>
        </div>
      </section>
    </div>
  )
}
