/**
 * Shared IPC contracts, defaults, and pure validation types for Butler Voice
 * Global Hotkey (toggle / push-to-talk), Offline Voice Fallback, and opt-in
 * Clipboard Context attachment.
 *
 * Kept Electron-free and DOM-free so main, preload, renderer, and Vitest share
 * one exact contract with zero runtime side effects.
 */

export type ButlerHotkeyMode = 'toggle' | 'push-to-talk'

export type ButlerHotkeyConflictReason =
  | 'invalid'
  | 'reserved'
  | 'os-conflict'
  | 'register-error'
  | 'disabled'
  | null

export interface ButlerHotkeyConfig {
  readonly enabled: boolean
  readonly accelerator: string
  readonly mode: ButlerHotkeyMode
  readonly autoListen: boolean
  readonly pttMaxHoldMs: number
}

export interface ButlerHotkeyConfigPatch {
  readonly enabled?: boolean
  readonly accelerator?: string
  readonly mode?: ButlerHotkeyMode
  readonly autoListen?: boolean
  readonly pttMaxHoldMs?: number
}

export interface ButlerHotkeyStatus {
  readonly config: ButlerHotkeyConfig
  readonly registered: boolean
  readonly activeAccelerator: string | null
  readonly conflict: boolean
  readonly conflictReason: ButlerHotkeyConflictReason
  readonly lastError: string | null
  readonly pttActive: boolean
  readonly updatedAt: number
}

export interface ButlerHotkeyEvent {
  readonly type: 'toggle' | 'ptt-hold' | 'ptt-release' | 'status'
  readonly mode: ButlerHotkeyMode
  readonly autoListen: boolean
  readonly flushPending?: boolean
  readonly reason?: string
  readonly status: ButlerHotkeyStatus
}

export type ButlerOfflineVoiceTier = 'remote' | 'web-speech' | 'sapi' | 'text-bubble'

export interface ButlerOfflineVoiceStatus {
  readonly mode: ButlerOfflineVoiceTier | 'idle'
  readonly channel: 'tts' | 'stt' | 'none'
  readonly offline: boolean
  readonly speaking: boolean
  readonly listening: boolean
  readonly activeRunId: number
  readonly fallbackSwitches: number
  readonly lastReason: string | null
  readonly lastTextBubble: string | null
  readonly updatedAt: number
}

export interface ButlerSapiSpeakRequest {
  readonly requestId: string
  readonly text: string
  readonly rate?: number
  readonly voiceName?: string
  readonly timeoutMs?: number
  readonly muted?: boolean
}

export interface ButlerSapiSpeakResult {
  readonly ok: boolean
  readonly requestId: string
  readonly cancelled?: boolean
  readonly timedOut?: boolean
  readonly muted?: boolean
  readonly exitCode?: number | null
  readonly error?: string
}

export interface ButlerVoiceClipConfig {
  readonly enabled: boolean
  readonly maxSnippetChars: number
}

export interface ButlerVoiceClipPreview {
  readonly clipId: string
  readonly capturedAt: number
  readonly excerpt: string
  readonly charCount: number
  readonly originalCharCount: number
  readonly truncated: boolean
  readonly redactedCount: number
  readonly strippedControlCount: number
  readonly sourceLabel: string
}

export interface ButlerVoiceClipPreviewResult {
  readonly ok: boolean
  readonly enabled: boolean
  readonly preview: ButlerVoiceClipPreview | null
  readonly reason?: 'disabled' | 'empty' | 'error'
  readonly error?: string
}

export interface ButlerVoiceClipAttachResult {
  readonly ok: boolean
  readonly attached: boolean
  readonly text: string
  readonly reason?: 'disabled' | 'missing' | 'mismatch'
}

export const BUTLER_VOICE_HUD_CHANNELS = {
  hotkeyStatus: 'home:butler-hotkey-status',
  hotkeySet: 'home:butler-hotkey-set',
  hotkeyRelease: 'home:butler-hotkey-release',
  hotkeyEvent: 'home:butler-hotkey-event',
  clipPreview: 'home:butler-clip-preview',
  clipAttach: 'home:butler-clip-attach',
  clipClear: 'home:butler-clip-clear',
  sapiSpeak: 'home:butler-offline-sapi-speak',
  sapiStop: 'home:butler-offline-sapi-stop',
} as const

export interface ButlerVoiceHudPreloadBridge {
  getHotkeyStatus(): Promise<ButlerHotkeyStatus>
  setHotkeyConfig(patch: ButlerHotkeyConfigPatch): Promise<ButlerHotkeyStatus>
  releaseHotkey(reason?: string): Promise<{ ok: boolean }>
  onHotkeyEvent(handler: (ev: ButlerHotkeyEvent) => void): () => void
  previewClip(opts?: Partial<ButlerVoiceClipConfig>): Promise<ButlerVoiceClipPreviewResult>
  attachClip(promptText: string, clipId: string): Promise<ButlerVoiceClipAttachResult>
  clearClip(): Promise<{ ok: boolean }>
  speakOfflineSapi(req: ButlerSapiSpeakRequest): Promise<ButlerSapiSpeakResult>
  stopOfflineSapi(requestId?: string): Promise<{ ok: boolean; stopped: boolean }>
}

export const DEFAULT_BUTLER_HOTKEY_ACCELERATOR = 'Alt+Space'
export const DEFAULT_BUTLER_PTT_MAX_HOLD_MS = 15_000
export const MIN_BUTLER_PTT_MAX_HOLD_MS = 2_000
export const MAX_BUTLER_PTT_MAX_HOLD_MS = 60_000

export const DEFAULT_BUTLER_HOTKEY_CONFIG: ButlerHotkeyConfig = {
  enabled: false,
  accelerator: DEFAULT_BUTLER_HOTKEY_ACCELERATOR,
  mode: 'push-to-talk',
  autoListen: true,
  pttMaxHoldMs: DEFAULT_BUTLER_PTT_MAX_HOLD_MS,
}

export const DEFAULT_BUTLER_VOICE_CLIP_CONFIG: ButlerVoiceClipConfig = {
  enabled: false,
  maxSnippetChars: 2_000,
}

export const MIN_BUTLER_CLIP_CHARS = 120
export const MAX_BUTLER_CLIP_CHARS = 4_000

export function isButlerHotkeyMode(value: unknown): value is ButlerHotkeyMode {
  return value === 'toggle' || value === 'push-to-talk'
}

export function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isButlerHotkeyConfigPatch(value: unknown): value is ButlerHotkeyConfigPatch {
  if (!isPlainObjectRecord(value)) return false
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false
  if (value.accelerator !== undefined && typeof value.accelerator !== 'string') return false
  if (value.mode !== undefined && !isButlerHotkeyMode(value.mode)) return false
  if (value.autoListen !== undefined && typeof value.autoListen !== 'boolean') return false
  if (
    value.pttMaxHoldMs !== undefined &&
    (typeof value.pttMaxHoldMs !== 'number' || !Number.isFinite(value.pttMaxHoldMs))
  ) {
    return false
  }
  return true
}

export function isButlerSapiSpeakRequest(value: unknown): value is ButlerSapiSpeakRequest {
  if (!isPlainObjectRecord(value)) return false
  if (typeof value.requestId !== 'string' || value.requestId.trim().length === 0) return false
  if (typeof value.text !== 'string') return false
  if (value.rate !== undefined && (typeof value.rate !== 'number' || !Number.isFinite(value.rate))) {
    return false
  }
  if (value.voiceName !== undefined && typeof value.voiceName !== 'string') return false
  if (
    value.timeoutMs !== undefined &&
    (typeof value.timeoutMs !== 'number' || !Number.isFinite(value.timeoutMs))
  ) {
    return false
  }
  if (value.muted !== undefined && typeof value.muted !== 'boolean') return false
  return true
}

export function isButlerVoiceClipConfigPatch(
  value: unknown,
): value is Partial<ButlerVoiceClipConfig> {
  if (!isPlainObjectRecord(value)) return false
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') return false
  if (
    value.maxSnippetChars !== undefined &&
    (typeof value.maxSnippetChars !== 'number' || !Number.isFinite(value.maxSnippetChars))
  ) {
    return false
  }
  return true
}
