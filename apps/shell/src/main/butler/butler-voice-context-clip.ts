/**
 * Opt-in clipboard snippet context attachment for Butler Voice HUD.
 *
 * Security & privacy invariants:
 * - Strictly opt-in (`enabled: false` by default).
 * - Never auto-sends clipboard contents without an explicit preview chip `clipId`.
 * - Strips ASCII control characters, Unicode bidi overrides/isolates, and BOM.
 * - Redacts credentials, API keys, JWTs, and PEM private keys BEFORE clipping so
 *   truncated secrets cannot leak partial fragments.
 * - Neutralizes XML fence breakout tags before prompt injection.
 * - Caps payload read/processing size safely so 200KB+ payloads never stall HUD.
 */

import { randomBytes } from 'node:crypto'

import {
  DEFAULT_BUTLER_VOICE_CLIP_CONFIG,
  MAX_BUTLER_CLIP_CHARS,
  MIN_BUTLER_CLIP_CHARS,
  type ButlerVoiceClipAttachResult,
  type ButlerVoiceClipConfig,
  type ButlerVoiceClipPreview,
  type ButlerVoiceClipPreviewResult,
} from '../../shared/butler-voice-hud-api'
import { clipCodePointSafe, redactActiveContextSecrets } from './butler-active-context'

const MAX_CLIPBOARD_SCAN_CHARS = 64 * 1024
const MAX_HARD_INPUT_CHARS = 512 * 1024

// Strip ASCII C0/DEL (preserving tab, LF, CR), Unicode bidi controls, and BOM.
const CONTROL_AND_BIDI_RE =
  /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g

const FENCE_TAG_RE = /<\/?\s*(?:clipboard_context|active_document_context|butler_live_state)\b[^>]*>/gi

const EXTRA_CLIP_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi,
  /\b(?:AIza[0-9A-Za-z\-_]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z\-]{10,})\b/g,
]

export interface ButlerVoiceContextClipDeps {
  readonly readClipboardText: () => string
  readonly initialConfig?: Partial<ButlerVoiceClipConfig>
  readonly now?: () => number
}

export interface ButlerVoiceContextClipController {
  getConfig(): ButlerVoiceClipConfig
  setConfig(patch: Partial<ButlerVoiceClipConfig>): ButlerVoiceClipConfig
  capturePreview(sourceLabel?: string): ButlerVoiceClipPreviewResult
  getPendingPreview(): ButlerVoiceClipPreview | null
  clearPreview(): void
  attachToPrompt(promptText: string, clipId: string): ButlerVoiceClipAttachResult
}

function clampMaxSnippetChars(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(MAX_BUTLER_CLIP_CHARS, Math.max(MIN_BUTLER_CLIP_CHARS, Math.round(value)))
}

/** Strip control chars, bidi overrides, and fence-breakout tags from untrusted clipboard text. */
export function sanitizeClipboardText(raw: string): {
  readonly text: string
  readonly strippedCount: number
} {
  if (!raw) return { text: '', strippedCount: 0 }
  let strippedCount = 0
  const noCtrl = raw.replace(CONTROL_AND_BIDI_RE, () => {
    strippedCount += 1
    return ''
  })
  const noFence = noCtrl.replace(FENCE_TAG_RE, () => {
    strippedCount += 1
    return '[fence]'
  })
  return {
    text: noFence.replace(/\r\n?/g, '\n').trim(),
    strippedCount,
  }
}

/**
 * Redact secrets using `redactActiveContextSecrets` plus extra strict patterns
 * for multi-segment API keys and truncated PEM blocks.
 */
export function redactClipboardSecrets(raw: string): {
  readonly text: string
  readonly redactedCount: number
} {
  if (!raw) return { text: '', redactedCount: 0 }
  const base = redactActiveContextSecrets(raw)
  let current = base.text
  let extraHits = 0

  for (const pattern of EXTRA_CLIP_SECRET_PATTERNS) {
    pattern.lastIndex = 0
    current = current.replace(pattern, () => {
      extraHits += 1
      return '[REDACTED]'
    })
  }

  return {
    text: current,
    redactedCount: base.redactedCount + extraHits,
  }
}

/** Format a preview chip as a bounded XML-fenced clipboard context block. */
export function formatClipboardContextBlock(preview: ButlerVoiceClipPreview): string {
  const safeExcerpt = preview.excerpt.replace(FENCE_TAG_RE, '[fence]')
  const meta: string[] = [`chars=${preview.charCount}`]
  if (preview.truncated) meta.push(`truncated_from=${preview.originalCharCount}`)
  if (preview.redactedCount > 0) meta.push(`redacted=${preview.redactedCount}`)
  return [
    `<clipboard_context ${meta.join(' ')}>`,
    safeExcerpt,
    '</clipboard_context>',
  ].join('\n')
}

/**
 * Create the opt-in clipboard snippet controller backing Butler Voice HUD
 * preview chips. Pending previews are cleared atomically upon attachment so
 * repeated submits cannot duplicate the same snippet.
 */
export function createButlerVoiceContextClip(
  deps: ButlerVoiceContextClipDeps,
): ButlerVoiceContextClipController {
  const nowFn = deps.now ?? (() => Date.now())

  let config: ButlerVoiceClipConfig = {
    enabled:
      typeof deps.initialConfig?.enabled === 'boolean'
        ? deps.initialConfig.enabled
        : DEFAULT_BUTLER_VOICE_CLIP_CONFIG.enabled,
    maxSnippetChars: clampMaxSnippetChars(
      deps.initialConfig?.maxSnippetChars,
      DEFAULT_BUTLER_VOICE_CLIP_CONFIG.maxSnippetChars,
    ),
  }

  let pending: ButlerVoiceClipPreview | null = null

  return {
    getConfig(): ButlerVoiceClipConfig {
      return { ...config }
    },

    setConfig(patch: Partial<ButlerVoiceClipConfig>): ButlerVoiceClipConfig {
      const nextEnabled = typeof patch.enabled === 'boolean' ? patch.enabled : config.enabled
      const nextMax = clampMaxSnippetChars(patch.maxSnippetChars, config.maxSnippetChars)
      config = { enabled: nextEnabled, maxSnippetChars: nextMax }
      if (!config.enabled) {
        pending = null
      }
      return { ...config }
    },

    capturePreview(sourceLabel = 'clipboard'): ButlerVoiceClipPreviewResult {
      if (!config.enabled) {
        pending = null
        return { ok: false, enabled: false, preview: null, reason: 'disabled' }
      }

      let rawValue: unknown
      try {
        rawValue = deps.readClipboardText()
      } catch (err) {
        pending = null
        return {
          ok: false,
          enabled: true,
          preview: null,
          reason: 'error',
          error: err instanceof Error ? err.message : String(err),
        }
      }

      if (typeof rawValue !== 'string') {
        pending = null
        return { ok: true, enabled: true, preview: null, reason: 'empty' }
      }

      const originalCharCount = rawValue.length
      if (originalCharCount === 0 || rawValue.trim().length === 0) {
        pending = null
        return { ok: true, enabled: true, preview: null, reason: 'empty' }
      }

      // Hard-bound pathological multi-megabyte clipboards while leaving plenty
      // of room (64KB+) to catch full PEM blocks before clipping the excerpt.
      const scanCap = Math.min(originalCharCount, Math.max(MAX_CLIPBOARD_SCAN_CHARS, config.maxSnippetChars * 4))
      const boundedInput =
        originalCharCount > MAX_HARD_INPUT_CHARS
          ? rawValue.slice(0, MAX_HARD_INPUT_CHARS)
          : originalCharCount > scanCap
            ? rawValue.slice(0, scanCap)
            : rawValue

      const sanitized = sanitizeClipboardText(boundedInput)
      if (!sanitized.text) {
        pending = null
        return { ok: true, enabled: true, preview: null, reason: 'empty' }
      }

      // Redact before clipping so a secret straddling the snippet boundary is
      // replaced completely rather than leaving a partial token prefix.
      const redacted = redactClipboardSecrets(sanitized.text)
      const clipped = clipCodePointSafe(redacted.text, config.maxSnippetChars)
      const truncated = clipped.truncated || originalCharCount > boundedInput.length

      const preview: ButlerVoiceClipPreview = {
        clipId: `clip-${randomBytes(4).toString('hex')}`,
        capturedAt: nowFn(),
        excerpt: clipped.text,
        charCount: clipped.text.length,
        originalCharCount,
        truncated,
        redactedCount: redacted.redactedCount,
        strippedControlCount: sanitized.strippedCount,
        sourceLabel: sanitizeClipboardText(sourceLabel).text.slice(0, 32) || 'clipboard',
      }
      pending = preview
      return { ok: true, enabled: true, preview }
    },

    getPendingPreview(): ButlerVoiceClipPreview | null {
      return pending ? { ...pending } : null
    },

    clearPreview(): void {
      pending = null
    },

    attachToPrompt(promptText: string, clipId: string): ButlerVoiceClipAttachResult {
      if (!config.enabled) {
        return { ok: false, attached: false, text: promptText, reason: 'disabled' }
      }
      if (!pending) {
        return { ok: false, attached: false, text: promptText, reason: 'missing' }
      }
      if (!clipId || pending.clipId !== clipId) {
        return { ok: false, attached: false, text: promptText, reason: 'mismatch' }
      }
      const chosen = pending
      pending = null
      const block = formatClipboardContextBlock(chosen)
      const base = promptText.trim()
      return {
        ok: true,
        attached: true,
        text: base ? `${base}\n\n${block}` : block,
      }
    },
  }
}
