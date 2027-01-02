/**
 * Configurable system-wide global hotkey manager for the Butler floating HUD.
 *
 * Supports both `toggle` and `push-to-talk` modes with strict accelerator
 * validation, OS and reserved-shortcut conflict detection, rapid double-toggle
 * debouncing, watchdog auto-release for push-to-talk holds, idempotent
 * registration, owner-only (`0o600`) persistence, and clean unregistering of
 * strictly the accelerator owned by this controller.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  DEFAULT_BUTLER_HOTKEY_CONFIG,
  DEFAULT_BUTLER_PTT_MAX_HOLD_MS,
  MAX_BUTLER_PTT_MAX_HOLD_MS,
  MIN_BUTLER_PTT_MAX_HOLD_MS,
  isButlerHotkeyMode,
  type ButlerHotkeyConfig,
  type ButlerHotkeyConfigPatch,
  type ButlerHotkeyConflictReason,
  type ButlerHotkeyEvent,
  type ButlerHotkeyStatus,
} from '../../shared/butler-voice-hud-api'
import { atomicWriteSecureFile } from './butler-secure-write'

const HOTKEY_STORE_FILENAME = 'butler-global-hotkey.json'
const MAX_ACCELERATOR_LENGTH = 64
const DEFAULT_TOGGLE_DEBOUNCE_MS = 160
const CONTROL_OR_BIDI_RE = /[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

const MODIFIER_CANONICAL: Readonly<Record<string, string>> = {
  command: 'Command',
  cmd: 'Command',
  control: 'Ctrl',
  ctrl: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  super: 'Super',
  meta: 'Meta',
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
}

const SPECIAL_KEY_CANONICAL: Readonly<Record<string, string>> = {
  space: 'Space',
  tab: 'Tab',
  enter: 'Enter',
  return: 'Return',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  plus: 'Plus',
  minus: 'Minus',
  printscreen: 'PrintScreen',
}

const KEY_PART_RE =
  /^([a-z0-9]|f([1-9]|1[0-9]|2[0-4])|num[0-9]|numdec|numadd|numsub|nummult|numdiv|[`\-=[\]\\;',./~])$/i

const RESERVED_OS_CHORD_SPECS = [
  'alt+f4',
  'ctrl+alt+delete',
  'commandorcontrol+alt+delete',
  'ctrl+shift+escape',
  'commandorcontrol+shift+escape',
  'super+l',
  'meta+l',
  'command+q',
  'command+tab',
]

const RESERVED_OS_CHORDS = new Set(RESERVED_OS_CHORD_SPECS.map((chord) => canonicalAcceleratorKey(chord)))

export interface HotkeyValidationResult {
  readonly valid: boolean
  readonly normalized: string | null
  readonly error: string | null
}

export interface GlobalShortcutAdapter {
  register(accelerator: string, callback: () => void): boolean
  unregister(accelerator: string): void
  isRegistered?(accelerator: string): boolean
}

export interface ButlerHotkeyHudTarget {
  isVisible(): boolean
  show(): void
  hide(): void
  toggle(): void
  onHotkeyEvent?(event: ButlerHotkeyEvent): void
}

export interface ButlerGlobalHotkeyDeps {
  readonly shortcut: GlobalShortcutAdapter
  readonly hud: ButlerHotkeyHudTarget
  readonly statePath?: string
  readonly reservedAccelerators?: () => readonly string[]
  readonly now?: () => number
  readonly toggleDebounceMs?: number
  readonly onStatusChange?: (status: ButlerHotkeyStatus) => void
  readonly onEvent?: (event: ButlerHotkeyEvent) => void
}

export interface ButlerGlobalHotkeyController {
  getConfig(): ButlerHotkeyConfig
  getStatus(): ButlerHotkeyStatus
  applyConfig(patch: ButlerHotkeyConfigPatch): Promise<ButlerHotkeyStatus>
  retry(): ButlerHotkeyStatus
  releasePushToTalk(reason?: string): ButlerHotkeyEvent | null
  triggerForTest(): void
  dispose(): void
}

/** Resolve the persisted Butler global hotkey config path inside `userDataDir`. */
export function butlerGlobalHotkeyPath(userDataDir: string): string {
  return join(userDataDir, HOTKEY_STORE_FILENAME)
}

function clampPttMaxHoldMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_BUTLER_PTT_MAX_HOLD_MS
  }
  return Math.min(MAX_BUTLER_PTT_MAX_HOLD_MS, Math.max(MIN_BUTLER_PTT_MAX_HOLD_MS, Math.round(value)))
}

function safeJsonReviver(key: string, value: unknown): unknown {
  if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined
  return value
}

/** Canonicalize a key combination string for case-insensitive conflict comparisons. */
export function canonicalAcceleratorKey(accelerator: string): string {
  return accelerator
    .trim()
    .toLowerCase()
    .split('+')
    .map((part) => {
      const p = part.trim()
      if (p === 'cmd' || p === 'command') return 'command'
      if (p === 'ctrl' || p === 'control') return 'ctrl'
      if (p === 'option' || p === 'alt') return 'alt'
      if (p === 'cmdorctrl' || p === 'commandorcontrol') return 'commandorcontrol'
      return p
    })
    .sort()
    .join('+')
}

/**
 * Validate and normalize an Electron `globalShortcut` accelerator string.
 * Rejects bare keys without modifiers, duplicate modifiers, shell/control/bidi
 * characters, reserved OS security chords, and malformed expressions.
 */
export function validateButlerHotkeyAccelerator(raw: unknown): HotkeyValidationResult {
  if (typeof raw !== 'string') {
    return { valid: false, normalized: null, error: 'Hotkey accelerator must be a string' }
  }
  if (CONTROL_OR_BIDI_RE.test(raw)) {
    CONTROL_OR_BIDI_RE.lastIndex = 0
    return { valid: false, normalized: null, error: 'Hotkey accelerator contains invalid control characters' }
  }
  CONTROL_OR_BIDI_RE.lastIndex = 0

  const trimmed = raw.trim()
  if (!trimmed) {
    return { valid: false, normalized: null, error: 'Hotkey accelerator cannot be empty' }
  }
  if (trimmed.length > MAX_ACCELERATOR_LENGTH) {
    return { valid: false, normalized: null, error: 'Hotkey accelerator exceeds length limit' }
  }
  if (/\s/.test(trimmed)) {
    return { valid: false, normalized: null, error: 'Hotkey accelerator cannot contain spaces' }
  }

  const rawParts = trimmed.split('+')
  if (rawParts.length < 2) {
    return {
      valid: false,
      normalized: null,
      error: 'Hotkey accelerator must include at least one modifier key',
    }
  }
  if (rawParts.length > 5) {
    return { valid: false, normalized: null, error: 'Hotkey accelerator has too many modifiers' }
  }

  const normalizedMods: string[] = []
  const seenMods = new Set<string>()
  for (let i = 0; i < rawParts.length - 1; i += 1) {
    const token = rawParts[i]!.trim().toLowerCase()
    const canonical = Object.prototype.hasOwnProperty.call(MODIFIER_CANONICAL, token)
      ? MODIFIER_CANONICAL[token]
      : undefined
    if (!canonical) {
      return { valid: false, normalized: null, error: `Unknown modifier key: ${rawParts[i]}` }
    }
    if (seenMods.has(canonical)) {
      return { valid: false, normalized: null, error: `Duplicate modifier key: ${canonical}` }
    }
    seenMods.add(canonical)
    normalizedMods.push(canonical)
  }

  const rawKey = rawParts[rawParts.length - 1]!.trim()
  if (!rawKey) {
    return { valid: false, normalized: null, error: 'Hotkey accelerator is missing a trigger key' }
  }

  const lowerKey = rawKey.toLowerCase()
  const special = Object.prototype.hasOwnProperty.call(SPECIAL_KEY_CANONICAL, lowerKey)
    ? SPECIAL_KEY_CANONICAL[lowerKey]
    : undefined
  let normalizedKey: string
  if (special) {
    normalizedKey = special
  } else if (KEY_PART_RE.test(rawKey)) {
    normalizedKey = rawKey.toUpperCase()
  } else {
    return { valid: false, normalized: null, error: `Invalid trigger key: ${rawKey}` }
  }

  const normalized = [...normalizedMods, normalizedKey].join('+')
  if (RESERVED_OS_CHORDS.has(canonicalAcceleratorKey(normalized))) {
    return {
      valid: false,
      normalized: null,
      error: `Hotkey chord is reserved by the operating system: ${normalized}`,
    }
  }

  return { valid: true, normalized, error: null }
}

function normalizeConfig(raw: unknown, fallback: ButlerHotkeyConfig = DEFAULT_BUTLER_HOTKEY_CONFIG): ButlerHotkeyConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...fallback }
  }
  const obj = raw as Record<string, unknown>
  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled
  const mode = isButlerHotkeyMode(obj.mode) ? obj.mode : fallback.mode
  const autoListen = typeof obj.autoListen === 'boolean' ? obj.autoListen : fallback.autoListen
  const pttMaxHoldMs =
    obj.pttMaxHoldMs !== undefined ? clampPttMaxHoldMs(obj.pttMaxHoldMs) : fallback.pttMaxHoldMs
  const candidateAccel = typeof obj.accelerator === 'string' ? obj.accelerator : fallback.accelerator
  const validated = validateButlerHotkeyAccelerator(candidateAccel)
  const accelerator = validated.valid && validated.normalized ? validated.normalized : fallback.accelerator
  return { enabled, accelerator, mode, autoListen, pttMaxHoldMs }
}

function readPersistedConfig(statePath?: string): ButlerHotkeyConfig {
  if (!statePath || !existsSync(statePath)) return { ...DEFAULT_BUTLER_HOTKEY_CONFIG }
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8'), safeJsonReviver) as unknown
    return normalizeConfig(raw)
  } catch {
    return { ...DEFAULT_BUTLER_HOTKEY_CONFIG }
  }
}

/**
 * Create the Butler global hotkey controller.
 *
 * Notice we intentionally only unregister `registeredAccelerator` (never
 * `globalShortcut.unregisterAll()`) so peer shortcuts managed by
 * `system-presence.ts` remain completely undisturbed.
 */
export function createButlerGlobalHotkey(
  deps: ButlerGlobalHotkeyDeps,
): ButlerGlobalHotkeyController {
  const nowFn = deps.now ?? (() => Date.now())
  const toggleDebounceMs =
    typeof deps.toggleDebounceMs === 'number' && Number.isFinite(deps.toggleDebounceMs)
      ? Math.max(0, Math.round(deps.toggleDebounceMs))
      : DEFAULT_TOGGLE_DEBOUNCE_MS

  let config: ButlerHotkeyConfig = readPersistedConfig(deps.statePath)
  let registeredAccelerator: string | null = null
  let conflict = false
  let conflictReason: ButlerHotkeyConflictReason = config.enabled ? null : 'disabled'
  let lastError: string | null = null
  let pttActive = false
  let pttWatchdog: ReturnType<typeof setTimeout> | null = null
  let lastToggleAtMs = -Infinity
  let disposed = false
  let updatedAt = nowFn()

  const buildStatus = (): ButlerHotkeyStatus => ({
    config: { ...config },
    registered: registeredAccelerator !== null,
    activeAccelerator: registeredAccelerator,
    conflict,
    conflictReason,
    lastError,
    pttActive,
    updatedAt,
  })

  const emitStatus = (): ButlerHotkeyStatus => {
    updatedAt = nowFn()
    const status = buildStatus()
    deps.onStatusChange?.(status)
    return status
  }

  const emitEvent = (event: Omit<ButlerHotkeyEvent, 'status'>): ButlerHotkeyEvent => {
    updatedAt = nowFn()
    const full: ButlerHotkeyEvent = { ...event, status: buildStatus() }
    deps.hud.onHotkeyEvent?.(full)
    deps.onEvent?.(full)
    return full
  }

  const clearPttWatchdog = (): void => {
    if (pttWatchdog !== null) {
      clearTimeout(pttWatchdog)
      pttWatchdog = null
    }
  }

  const unregisterOwned = (): void => {
    if (registeredAccelerator === null) return
    const owned = registeredAccelerator
    registeredAccelerator = null
    try {
      deps.shortcut.unregister(owned)
    } catch {
      // Best-effort unregister during shutdown or OS release race.
    }
  }

  const releasePushToTalk = (reason = 'manual'): ButlerHotkeyEvent | null => {
    if (!pttActive) {
      clearPttWatchdog()
      return null
    }
    pttActive = false
    clearPttWatchdog()
    const flushPending = reason === 'release' || reason === 'hotkey' || reason === 'timeout'
    return emitEvent({
      type: 'ptt-release',
      mode: config.mode,
      autoListen: config.autoListen,
      flushPending,
      reason,
    })
  }

  const handleHotkeyPressed = (): void => {
    if (disposed || !config.enabled) return
    const now = nowFn()

    if (config.mode === 'push-to-talk') {
      if (pttActive) {
        if (now - lastToggleAtMs < toggleDebounceMs) return
        lastToggleAtMs = now
        releasePushToTalk('hotkey')
        return
      }
      if (now - lastToggleAtMs < toggleDebounceMs) return
      lastToggleAtMs = now
      pttActive = true
      if (!deps.hud.isVisible()) {
        deps.hud.show()
      }
      clearPttWatchdog()
      pttWatchdog = setTimeout(() => {
        pttWatchdog = null
        releasePushToTalk('timeout')
      }, config.pttMaxHoldMs)
      pttWatchdog.unref?.()
      emitEvent({
        type: 'ptt-hold',
        mode: 'push-to-talk',
        autoListen: config.autoListen,
        reason: 'hotkey',
      })
      return
    }

    // Toggle mode: debounce rapid OS key-repeat or accidental double-presses.
    if (now - lastToggleAtMs < toggleDebounceMs) return
    lastToggleAtMs = now
    const wasVisible = deps.hud.isVisible()
    deps.hud.toggle()
    const isNowVisible = deps.hud.isVisible()
    emitEvent({
      type: 'toggle',
      mode: 'toggle',
      autoListen: !wasVisible && isNowVisible && config.autoListen,
      reason: isNowVisible ? 'shown' : 'hidden',
    })
  }

  const hasReservedConflict = (candidate: string): string | null => {
    const reserved = deps.reservedAccelerators?.() ?? []
    const canonical = canonicalAcceleratorKey(candidate)
    for (const entry of reserved) {
      if (typeof entry !== 'string' || !entry.trim()) continue
      if (canonicalAcceleratorKey(entry) === canonical) {
        return entry.trim()
      }
    }
    return null
  }

  const registerCurrent = (): ButlerHotkeyStatus => {
    if (disposed) return buildStatus()

    if (!config.enabled) {
      releasePushToTalk('disabled')
      unregisterOwned()
      conflict = false
      conflictReason = 'disabled'
      lastError = null
      return emitStatus()
    }

    const validation = validateButlerHotkeyAccelerator(config.accelerator)
    if (!validation.valid || !validation.normalized) {
      releasePushToTalk('invalid')
      unregisterOwned()
      conflict = true
      conflictReason = 'invalid'
      lastError = validation.error ?? 'Invalid hotkey accelerator'
      return emitStatus()
    }

    const normalized = validation.normalized

    // Idempotency: keep an already-active identical binding without OS churn.
    if (
      registeredAccelerator !== null &&
      canonicalAcceleratorKey(registeredAccelerator) === canonicalAcceleratorKey(normalized)
    ) {
      conflict = false
      conflictReason = null
      lastError = null
      return emitStatus()
    }

    const reservedMatch = hasReservedConflict(normalized)
    if (reservedMatch) {
      releasePushToTalk('reserved')
      unregisterOwned()
      conflict = true
      conflictReason = 'reserved'
      lastError = `Accelerator ${normalized} conflicts with existing shortcut ${reservedMatch}`
      return emitStatus()
    }

    // If another process already owns the accelerator, do not drop a working
    // previous shortcut unless we are explicitly moving away from it.
    let osAlreadyTaken = false
    try {
      osAlreadyTaken = Boolean(deps.shortcut.isRegistered?.(normalized))
    } catch {
      osAlreadyTaken = false
    }
    if (osAlreadyTaken) {
      releasePushToTalk('os-conflict')
      unregisterOwned()
      conflict = true
      conflictReason = 'os-conflict'
      lastError = `Accelerator ${normalized} is already registered by another handler`
      return emitStatus()
    }

    unregisterOwned()

    try {
      const ok = deps.shortcut.register(normalized, handleHotkeyPressed)
      if (!ok) {
        conflict = true
        conflictReason = 'os-conflict'
        lastError = `Operating system refused to register ${normalized}`
        return emitStatus()
      }
      registeredAccelerator = normalized
      conflict = false
      conflictReason = null
      lastError = null
      return emitStatus()
    } catch (err) {
      conflict = true
      conflictReason = 'register-error'
      lastError = err instanceof Error ? err.message : String(err)
      return emitStatus()
    }
  }

  return {
    getConfig(): ButlerHotkeyConfig {
      return { ...config }
    },

    getStatus(): ButlerHotkeyStatus {
      return buildStatus()
    },

    async applyConfig(patch: ButlerHotkeyConfigPatch): Promise<ButlerHotkeyStatus> {
      if (disposed) return buildStatus()

      let nextConfig: ButlerHotkeyConfig
      if (patch.accelerator !== undefined) {
        const validation = validateButlerHotkeyAccelerator(patch.accelerator)
        if (!validation.valid || !validation.normalized) {
          conflict = true
          conflictReason = 'invalid'
          lastError = validation.error ?? 'Invalid hotkey accelerator'
          return emitStatus()
        }
        nextConfig = normalizeConfig({ ...config, ...patch, accelerator: validation.normalized }, config)
      } else {
        nextConfig = normalizeConfig({ ...config, ...patch }, config)
      }

      if (!nextConfig.enabled) {
        config = nextConfig
        if (deps.statePath) {
          await atomicWriteSecureFile(deps.statePath, `${JSON.stringify(config, null, 2)}\n`)
        }
        return registerCurrent()
      }

      const validation = validateButlerHotkeyAccelerator(nextConfig.accelerator)
      if (!validation.valid || !validation.normalized) {
        conflict = true
        conflictReason = 'invalid'
        lastError = validation.error ?? 'Invalid hotkey accelerator'
        return emitStatus()
      }
      const normalized = validation.normalized

      // Already registered on the exact same canonical chord: update metadata only.
      if (
        registeredAccelerator !== null &&
        canonicalAcceleratorKey(registeredAccelerator) === canonicalAcceleratorKey(normalized)
      ) {
        config = nextConfig
        if (config.mode !== 'push-to-talk' && pttActive) {
          releasePushToTalk('mode-switch')
        }
        if (deps.statePath) {
          await atomicWriteSecureFile(deps.statePath, `${JSON.stringify(config, null, 2)}\n`)
        }
        conflict = false
        conflictReason = null
        lastError = null
        return emitStatus()
      }

      // Check conflicts and acquire the new binding BEFORE dropping a working one or persisting.
      const reservedMatch = hasReservedConflict(normalized)
      if (reservedMatch) {
        conflict = true
        conflictReason = 'reserved'
        lastError = `Accelerator ${normalized} conflicts with existing shortcut ${reservedMatch}`
        return emitStatus()
      }

      let osAlreadyTaken = false
      try {
        osAlreadyTaken = Boolean(deps.shortcut.isRegistered?.(normalized))
      } catch {
        osAlreadyTaken = false
      }
      if (osAlreadyTaken) {
        conflict = true
        conflictReason = 'os-conflict'
        lastError = `Accelerator ${normalized} is already registered by another handler`
        return emitStatus()
      }

      try {
        const ok = deps.shortcut.register(normalized, handleHotkeyPressed)
        if (!ok) {
          conflict = true
          conflictReason = 'os-conflict'
          lastError = `Operating system refused to register ${normalized}`
          return emitStatus()
        }
      } catch (err) {
        conflict = true
        conflictReason = 'register-error'
        lastError = err instanceof Error ? err.message : String(err)
        return emitStatus()
      }

      // Swap cleanly after the new registration succeeded.
      const prevOwned = registeredAccelerator
      registeredAccelerator = normalized
      if (prevOwned !== null) {
        try {
          deps.shortcut.unregister(prevOwned)
        } catch {
          // Best-effort unregister of prior owned binding.
        }
      }
      config = nextConfig
      if (config.mode !== 'push-to-talk' && pttActive) {
        releasePushToTalk('mode-switch')
      }
      if (deps.statePath) {
        await atomicWriteSecureFile(deps.statePath, `${JSON.stringify(config, null, 2)}\n`)
      }
      conflict = false
      conflictReason = null
      lastError = null
      return emitStatus()
    },

    retry(): ButlerHotkeyStatus {
      if (disposed) return buildStatus()
      if (registeredAccelerator !== null && !conflict) return buildStatus()
      return registerCurrent()
    },

    releasePushToTalk,

    triggerForTest(): void {
      handleHotkeyPressed()
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      releasePushToTalk('dispose')
      unregisterOwned()
      conflict = false
      conflictReason = 'disabled'
      lastError = null
    },
  }
}
