/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { normalizeButlerPrefs } from '../src/shared/butler-prefs'
import {
  mergeButlerVoiceConfig,
  normalizeButlerVoiceConfig,
  type ButlerTtsStreamEvent,
  type ButlerVoiceConfig,
} from '../src/shared/butler-voice-api'
import type { HomeApi } from '../src/shared/home-api'
import { ButlerSettingsPane } from '../src/renderer/src/ButlerSettingsPane'
import { LocaleProvider, type TFunc } from '../src/renderer/src/locale'
import { loadStrings, translate } from '../src/renderer/src/strings'

const actEnv = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnv.IS_REACT_ACT_ENVIRONMENT = true

const enT: TFunc = (key, params) => translate('en', key, params)

let host: HTMLDivElement
let root: Root
const origSpeech = Object.getOwnPropertyDescriptor(window, 'speechSynthesis')

beforeAll(async () => {
  await Promise.all([loadStrings('en'), loadStrings('zh')])
})

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      getVoices: () => [{ name: 'Microsoft David', lang: 'en-US', localService: true }],
      speak: vi.fn(),
      cancel: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  if (origSpeech) {
    Object.defineProperty(window, 'speechSynthesis', origSpeech)
  } else {
    delete (window as unknown as { speechSynthesis?: unknown }).speechSynthesis
  }
  vi.restoreAllMocks()
})

describe('ButlerSettingsPane diagnostics panel UI', () => {
  it('guards rapid double-click and displays redacted error details safely', async () => {
    let storedVoice: ButlerVoiceConfig = normalizeButlerVoiceConfig({
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-ui-secret-9876543210',
      ttsFormat: 'wav',
      fallbackToSystem: true,
    })

    let resolveProbe!: () => void
    const probeGate = new Promise<void>((r) => {
      resolveProbe = r
    })
    const probeMock = vi.fn(async () => {
      await probeGate
      return {
        ok: false,
        latencyMs: 31,
        httpStatus: 401,
        contentType: 'application/json',
        sttModels: [],
        ttsModels: [],
        voices: [],
        error: 'HTTP 401: bad key sk-ui-secret-9876543210',
      }
    })
    const listeners = new Set<(ev: ButlerTtsStreamEvent) => void>()

    window.aiOffice = {
      getButlerPrefs: vi.fn(async () => normalizeButlerPrefs(undefined)),
      setButlerPrefs: vi.fn(async () => normalizeButlerPrefs(undefined)),
      onButlerPrefsChanged: vi.fn(() => () => {}),
      getButlerVoiceConfig: vi.fn(async () => storedVoice),
      setButlerVoiceConfig: vi.fn(async (patch) => {
        storedVoice = mergeButlerVoiceConfig(storedVoice, patch)
        return storedVoice
      }),
      onButlerVoiceConfigChanged: vi.fn(() => () => {}),
      butlerVoiceProbe: probeMock,
      butlerVoiceTtsStart: vi.fn(async (req) => ({ ok: true, requestId: req.requestId })),
      butlerVoiceTtsStop: vi.fn(async () => {}),
      onButlerVoiceTtsEvent: vi.fn((cb: (ev: ButlerTtsStreamEvent) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      }),
    } as unknown as HomeApi

    await act(async () => {
      root.render(
        createElement(LocaleProvider, { initial: 'en' }, createElement(ButlerSettingsPane, { t: enT })),
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const btn = host.querySelector<HTMLButtonElement>('[data-testid="butler-voice-diag-run-btn"]')
    expect(btn).toBeTruthy()

    // Simulate rapid double-click while probe is in flight.
    await act(async () => {
      btn!.click()
      btn!.click()
      await Promise.resolve()
    })
    expect(btn!.disabled).toBe(true)
    expect(probeMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveProbe()
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(btn!.disabled).toBe(false)
    const list = host.querySelector('[data-testid="butler-voice-diag-list"]')
    expect(list).toBeTruthy()
    expect(list!.textContent).not.toContain('sk-ui-secret-9876543210')
    expect(host.querySelector('[data-testid="butler-voice-diag-item-stt"]')?.getAttribute('data-status')).toBe('fail')
    expect(host.querySelector('[data-testid="butler-voice-diag-item-fallback"]')?.getAttribute('data-status')).toBe('pass')
  })
})
