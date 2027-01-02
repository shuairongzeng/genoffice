/**
 * Standalone main-process runtime wiring helper for Butler Voice HUD
 * global hotkey, offline Windows SAPI bridge, and opt-in clipboard preview.
 *
 * Keeps `apps/shell/src/main/index.ts` changes strictly minimal.
 */

import { clipboard, globalShortcut } from 'electron'

import {
  BUTLER_VOICE_HUD_CHANNELS,
  type ButlerHotkeyEvent,
} from '../../shared/butler-voice-hud-api'
import {
  butlerGlobalHotkeyPath,
  createButlerGlobalHotkey,
  type ButlerGlobalHotkeyController,
  type ButlerHotkeyHudTarget,
} from './butler-global-hotkey'
import { createButlerSapiBridge, type ButlerSapiBridge } from './butler-sapi-bridge'
import {
  createButlerVoiceContextClip,
  type ButlerVoiceContextClipController,
} from './butler-voice-context-clip'

export interface ButlerVoiceHudRuntime {
  readonly globalHotkey: ButlerGlobalHotkeyController
  readonly voiceClip: ButlerVoiceContextClipController
  readonly sapiBridge: ButlerSapiBridge
  dispose(): void
}

export interface ButlerVoiceHudRuntimeDeps {
  readonly userDataDir: string
  readonly hud: ButlerHotkeyHudTarget & {
    send(channel: string, payload?: unknown): void
  }
  readonly reservedAccelerators?: () => readonly string[]
}

/** Instantiate the Butler Voice HUD runtime controllers with clean disposal. */
export function createButlerVoiceHudRuntime(
  deps: ButlerVoiceHudRuntimeDeps,
): ButlerVoiceHudRuntime {
  const sapiBridge = createButlerSapiBridge()
  const voiceClip = createButlerVoiceContextClip({
    readClipboardText: () => clipboard.readText(),
  })
  const globalHotkey = createButlerGlobalHotkey({
    shortcut: globalShortcut,
    statePath: butlerGlobalHotkeyPath(deps.userDataDir),
    reservedAccelerators: deps.reservedAccelerators,
    hud: {
      isVisible: () => deps.hud.isVisible(),
      show: () => deps.hud.show(),
      hide: () => deps.hud.hide(),
      toggle: () => deps.hud.toggle(),
      onHotkeyEvent: (event: ButlerHotkeyEvent) => {
        deps.hud.send(BUTLER_VOICE_HUD_CHANNELS.hotkeyEvent, event)
      },
    },
  })

  return {
    globalHotkey,
    voiceClip,
    sapiBridge,
    dispose(): void {
      globalHotkey.dispose()
      sapiBridge.dispose()
      voiceClip.clearPreview()
    },
  }
}
