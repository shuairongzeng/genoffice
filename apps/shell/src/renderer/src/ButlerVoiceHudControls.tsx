/**
 * Compact Butler Voice HUD ergonomics controls:
 * - Global hotkey mode/conflict pill with Escape/blur PTT lock release
 * - Offline voice fallback status indicator + instant text-bubble card
 * - Opt-in clipboard snippet preview chip before sending
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import type {
  ButlerHotkeyEvent,
  ButlerHotkeyStatus,
  ButlerOfflineVoiceStatus,
  ButlerVoiceClipPreview,
  ButlerVoiceHudPreloadBridge,
} from '../../shared/butler-voice-hud-api'
import { getButlerVoiceHudStrings } from './butler-voice-hud-strings'
export { isVoiceHudDismissPhrase } from './butler-voice-offline'
export type { ButlerVoiceClipPreview } from '../../shared/butler-voice-hud-api'
import './butler-voice-hud.css'

export interface ButlerVoiceHudControlsProps {
  readonly lang: string
  readonly activeListening?: boolean
  readonly offlineStatus?: ButlerOfflineVoiceStatus | null
  readonly fallbackBubbleText?: string | null
  readonly clip?: ButlerVoiceClipPreview | null
  readonly onDismissBubble?: () => void
  readonly onHotkeyEvent?: (ev: ButlerHotkeyEvent) => void
  readonly onClipChange?: (clip: ButlerVoiceClipPreview | null) => void
  readonly onEscapeStop?: () => void
}

function getBridge(): Partial<ButlerVoiceHudPreloadBridge> | undefined {
  if (typeof window === 'undefined') return undefined
  return window.aiOffice?.butlerVoiceHud
}

export function ButlerVoiceHudControls(props: ButlerVoiceHudControlsProps): React.JSX.Element {
  const s = getButlerVoiceHudStrings(props.lang)
  const [hotkeyStatus, setHotkeyStatus] = useState<ButlerHotkeyStatus | null>(null)
  const [clip, setClip] = useState<ButlerVoiceClipPreview | null>(props.clip ?? null)
  const [clipNotice, setClipNotice] = useState<string | null>(null)
  const [clipBusy, setClipBusy] = useState(false)
  const onHotkeyEventRef = useRef(props.onHotkeyEvent)
  onHotkeyEventRef.current = props.onHotkeyEvent
  const onEscapeStopRef = useRef(props.onEscapeStop)
  onEscapeStopRef.current = props.onEscapeStop

  useEffect(() => {
    if (props.clip !== undefined) setClip(props.clip)
  }, [props.clip])

  useEffect(() => {
    const bridge = getBridge()
    if (!bridge) return
    let alive = true
    void bridge
      .getHotkeyStatus?.()
      .then((status) => {
        if (alive && status) setHotkeyStatus(status)
      })
      .catch(() => undefined)
    const off = bridge.onHotkeyEvent?.((ev) => {
      if (!alive || !ev) return
      setHotkeyStatus(ev.status)
      onHotkeyEventRef.current?.(ev)
    })
    return () => {
      alive = false
      off?.()
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      const bridge = getBridge()
      void bridge?.releaseHotkey?.('escape')
      void bridge?.stopOfflineSapi?.()
      onEscapeStopRef.current?.()
    }
    const onBlur = (): void => {
      if (hotkeyStatus?.pttActive) {
        void getBridge()?.releaseHotkey?.('blur')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
    }
  }, [hotkeyStatus?.pttActive])

  const handleAttachClip = useCallback(async () => {
    const bridge = getBridge()
    if (!bridge?.previewClip || clipBusy) return
    setClipBusy(true)
    setClipNotice(null)
    try {
      const res = await bridge.previewClip({ enabled: true })
      if (res?.ok && res.preview) {
        setClip(res.preview)
        props.onClipChange?.(res.preview)
      } else {
        setClip(null)
        props.onClipChange?.(null)
        setClipNotice(res?.reason === 'empty' ? s.clipEmpty : res?.error ?? s.clipEmpty)
      }
    } catch {
      setClipNotice(s.clipEmpty)
    } finally {
      setClipBusy(false)
    }
  }, [clipBusy, props.onClipChange, s.clipEmpty])

  const handleRemoveClip = useCallback(async () => {
    setClip(null)
    setClipNotice(null)
    props.onClipChange?.(null)
    await getBridge()?.clearClip?.().catch(() => undefined)
  }, [props.onClipChange])

  const modeLabel =
    props.offlineStatus?.mode === 'web-speech'
      ? s.modeWebSpeech
      : props.offlineStatus?.mode === 'sapi'
        ? s.modeSapi
        : props.offlineStatus?.mode === 'text-bubble'
          ? s.modeTextBubble
          : s.modeRemote

  const hotkeyTone = hotkeyStatus?.conflict
    ? 'conflict'
    : hotkeyStatus?.pttActive
      ? 'active'
      : hotkeyStatus?.registered
        ? 'ok'
        : 'idle'

  const hotkeyLabel = hotkeyStatus?.conflict
    ? `${s.hotkeyConflict}${hotkeyStatus.config.accelerator ? ` · ${hotkeyStatus.config.accelerator}` : ''}`
    : hotkeyStatus?.pttActive
      ? s.hotkeyHolding
      : hotkeyStatus?.registered
        ? `${hotkeyStatus.config.mode === 'push-to-talk' ? s.hotkeyPtt : s.hotkeyToggle} · ${hotkeyStatus.activeAccelerator ?? hotkeyStatus.config.accelerator}`
        : s.hotkeyOff

  const showOfflinePill = Boolean(props.offlineStatus && props.offlineStatus.mode !== 'idle')
  const bubbleText = props.fallbackBubbleText ?? props.offlineStatus?.lastTextBubble ?? null

  return (
    <div
      className="butler-vhud-bar"
      data-testid="butler-vhud-bar"
      data-active-listening={props.activeListening ? 'true' : 'false'}
    >
      <div className="butler-vhud-row">
        <div className="butler-vhud-badges">
          <span
            className="butler-vhud-pill"
            data-testid="butler-vhud-hotkey-pill"
            data-tone={hotkeyTone}
            title={hotkeyStatus?.lastError ?? undefined}
          >
            <span className="butler-vhud-dot" aria-hidden="true" />
            <span>{hotkeyLabel}</span>
          </span>
          {showOfflinePill && (
            <span
              className="butler-vhud-pill"
              data-testid="butler-vhud-offline-pill"
              data-tone={props.offlineStatus?.offline ? 'offline' : 'ok'}
              aria-live="polite"
              title={props.offlineStatus?.lastReason ?? undefined}
            >
              <span className="butler-vhud-dot" aria-hidden="true" />
              <span>
                {props.offlineStatus?.offline ? `${s.offlineBadge} · ${modeLabel}` : modeLabel}
              </span>
            </span>
          )}
        </div>
        <button
          type="button"
          className="butler-vhud-btn"
          data-testid="butler-vhud-clip-btn"
          disabled={clipBusy}
          title={s.clipOptInHint}
          onClick={() => void handleAttachClip()}
        >
          {s.clipAttach}
        </button>
      </div>

      {clipNotice && (
        <div className="butler-vhud-notice" data-testid="butler-vhud-clip-notice">
          {clipNotice}
        </div>
      )}

      {clip && (
        <div className="butler-vhud-clip-chip" data-testid="butler-vhud-clip-chip">
          <div className="butler-vhud-clip-head">
            <div className="butler-vhud-clip-meta">
              <span>{s.clipPreviewLabel}</span>
              <span>{clip.charCount} chars</span>
              {clip.redactedCount > 0 && (
                <span data-testid="butler-vhud-clip-redacted">
                  {clip.redactedCount} {s.clipRedacted}
                </span>
              )}
              {clip.truncated && (
                <span data-testid="butler-vhud-clip-truncated">{s.clipTruncated}</span>
              )}
            </div>
            <button
              type="button"
              className="butler-vhud-btn"
              data-testid="butler-vhud-clip-remove"
              onClick={() => void handleRemoveClip()}
            >
              {s.clipRemove}
            </button>
          </div>
          <p className="butler-vhud-clip-excerpt">{clip.excerpt}</p>
        </div>
      )}

      {bubbleText && (
        <div
          className="butler-vhud-bubble"
          data-testid="butler-vhud-text-bubble"
          role="status"
          aria-live="polite"
        >
          <div className="butler-vhud-bubble-head">
            <span>{s.fallbackBubbleTitle}</span>
            {props.onDismissBubble && (
              <button
                type="button"
                className="butler-vhud-btn"
                data-testid="butler-vhud-bubble-dismiss"
                onClick={props.onDismissBubble}
              >
                {s.dismissBubble}
              </button>
            )}
          </div>
          <p className="butler-vhud-bubble-text">{bubbleText}</p>
        </div>
      )}
    </div>
  )
}
