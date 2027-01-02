/**
 * Standalone IPC registration helper for Butler Voice HUD global hotkey,
 * offline Windows SAPI bridge, and opt-in clipboard snippet previews.
 *
 * Kept separate from `butler-ipc.ts` so the shared IPC module stays thin.
 */

import { ipcMain, type WebContents } from 'electron'

import {
  BUTLER_VOICE_HUD_CHANNELS,
  DEFAULT_BUTLER_HOTKEY_CONFIG,
  isButlerHotkeyConfigPatch,
  isButlerSapiSpeakRequest,
  isButlerVoiceClipConfigPatch,
  isPlainObjectRecord,
  type ButlerHotkeyStatus,
  type ButlerSapiSpeakResult,
  type ButlerVoiceClipAttachResult,
  type ButlerVoiceClipPreviewResult,
} from '../../shared/butler-voice-hud-api'
import type { ButlerGlobalHotkeyController } from './butler-global-hotkey'
import type { ButlerSapiBridge } from './butler-sapi-bridge'
import type { ButlerVoiceContextClipController } from './butler-voice-context-clip'

export { BUTLER_VOICE_HUD_CHANNELS }

export interface ButlerVoiceHudIpcDeps {
  readonly isAuthorizedSender: (wc: WebContents) => boolean
  readonly globalHotkey?: ButlerGlobalHotkeyController
  readonly voiceClip?: ButlerVoiceContextClipController
  readonly sapiBridge?: ButlerSapiBridge
}

function unavailableHotkeyStatus(): ButlerHotkeyStatus {
  return {
    config: { ...DEFAULT_BUTLER_HOTKEY_CONFIG },
    registered: false,
    activeAccelerator: null,
    conflict: false,
    conflictReason: 'disabled',
    lastError: null,
    pttActive: false,
    updatedAt: Date.now(),
  }
}

/** Register IPC handlers for Butler Voice HUD hotkey, offline SAPI, and clipboard preview. */
export function registerButlerVoiceHudIpc(deps: ButlerVoiceHudIpcDeps): void {
  ipcMain.handle(BUTLER_VOICE_HUD_CHANNELS.hotkeyStatus, async (event): Promise<ButlerHotkeyStatus> => {
    if (!deps.isAuthorizedSender(event.sender)) {
      throw new Error('Unauthorized butler hotkey status request')
    }
    return deps.globalHotkey ? deps.globalHotkey.getStatus() : unavailableHotkeyStatus()
  })

  ipcMain.handle(
    BUTLER_VOICE_HUD_CHANNELS.hotkeySet,
    async (event, rawPatch: unknown): Promise<ButlerHotkeyStatus> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler hotkey config update')
      }
      if (!isButlerHotkeyConfigPatch(rawPatch)) {
        throw new Error('Invalid butler hotkey config patch')
      }
      return deps.globalHotkey
        ? deps.globalHotkey.applyConfig(rawPatch)
        : unavailableHotkeyStatus()
    },
  )

  ipcMain.handle(
    BUTLER_VOICE_HUD_CHANNELS.hotkeyRelease,
    async (event, reason?: unknown): Promise<{ ok: boolean }> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler hotkey release request')
      }
      const safeReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'renderer'
      deps.globalHotkey?.releasePushToTalk(safeReason)
      return { ok: true }
    },
  )

  ipcMain.handle(
    BUTLER_VOICE_HUD_CHANNELS.clipPreview,
    async (event, rawOpts?: unknown): Promise<ButlerVoiceClipPreviewResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler clipboard preview request')
      }
      if (!deps.voiceClip) {
        return { ok: false, enabled: false, preview: null, reason: 'disabled' }
      }
      if (rawOpts !== undefined) {
        if (!isButlerVoiceClipConfigPatch(rawOpts)) {
          throw new Error('Invalid butler clipboard preview options')
        }
        deps.voiceClip.setConfig(rawOpts)
      }
      return deps.voiceClip.capturePreview('clipboard')
    },
  )

  ipcMain.handle(
    BUTLER_VOICE_HUD_CHANNELS.clipAttach,
    async (event, rawReq: unknown): Promise<ButlerVoiceClipAttachResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler clipboard attach request')
      }
      if (!isPlainObjectRecord(rawReq) || typeof rawReq.promptText !== 'string' || typeof rawReq.clipId !== 'string') {
        throw new Error('Invalid butler clipboard attach payload')
      }
      if (!deps.voiceClip) {
        return { ok: false, attached: false, text: rawReq.promptText, reason: 'disabled' }
      }
      return deps.voiceClip.attachToPrompt(rawReq.promptText, rawReq.clipId)
    },
  )

  ipcMain.handle(BUTLER_VOICE_HUD_CHANNELS.clipClear, async (event): Promise<{ ok: boolean }> => {
    if (!deps.isAuthorizedSender(event.sender)) {
      throw new Error('Unauthorized butler clipboard clear request')
    }
    deps.voiceClip?.clearPreview()
    return { ok: true }
  })

  ipcMain.handle(
    BUTLER_VOICE_HUD_CHANNELS.sapiSpeak,
    async (event, rawReq: unknown): Promise<ButlerSapiSpeakResult> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler SAPI speak request')
      }
      if (!isButlerSapiSpeakRequest(rawReq)) {
        throw new Error('Invalid butler SAPI speak request')
      }
      if (!deps.sapiBridge) {
        return {
          ok: false,
          requestId: rawReq.requestId,
          error: 'Windows SAPI bridge is unavailable',
        }
      }
      return deps.sapiBridge.speak(rawReq)
    },
  )

  ipcMain.handle(
    BUTLER_VOICE_HUD_CHANNELS.sapiStop,
    async (event, requestId?: unknown): Promise<{ ok: boolean; stopped: boolean }> => {
      if (!deps.isAuthorizedSender(event.sender)) {
        throw new Error('Unauthorized butler SAPI stop request')
      }
      if (requestId !== undefined && typeof requestId !== 'string') {
        throw new Error('Invalid butler SAPI requestId')
      }
      const stopped = deps.sapiBridge ? deps.sapiBridge.stop(requestId) : false
      return { ok: true, stopped }
    },
  )
}
