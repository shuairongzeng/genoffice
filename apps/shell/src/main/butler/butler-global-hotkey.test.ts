import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  butlerGlobalHotkeyPath,
  canonicalAcceleratorKey,
  createButlerGlobalHotkey,
  validateButlerHotkeyAccelerator,
  type GlobalShortcutAdapter,
} from './butler-global-hotkey'
import type { ButlerHotkeyEvent } from '../../shared/butler-voice-hud-api'

function createFakeShortcut() {
  const bindings = new Map<string, () => void>()
  let refuseAll = false
  let throwOnRegister: Error | null = null
  const registerCalls: string[] = []
  const unregisterCalls: string[] = []

  const adapter: GlobalShortcutAdapter = {
    register(accel, cb) {
      registerCalls.push(accel)
      if (throwOnRegister) throw throwOnRegister
      if (refuseAll || bindings.has(accel)) return false
      bindings.set(accel, cb)
      return true
    },
    unregister(accel) {
      unregisterCalls.push(accel)
      bindings.delete(accel)
    },
    isRegistered(accel) {
      return bindings.has(accel)
    },
  }

  return {
    adapter,
    bindings,
    registerCalls,
    unregisterCalls,
    setRefuseAll: (v: boolean) => {
      refuseAll = v
    },
    setThrowOnRegister: (err: Error | null) => {
      throwOnRegister = err
    },
    press: (accel: string) => {
      bindings.get(accel)?.()
    },
  }
}

function createFakeHud() {
  let visible = false
  const events: ButlerHotkeyEvent[] = []
  return {
    isVisible: () => visible,
    show: () => {
      visible = true
    },
    hide: () => {
      visible = false
    },
    toggle: () => {
      visible = !visible
    },
    onHotkeyEvent: (ev: ButlerHotkeyEvent) => {
      events.push(ev)
    },
    events,
  }
}

describe('butler-global-hotkey', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'butler-hotkey-test-'))
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('validates and normalizes valid accelerators while rejecting invalid or dangerous strings', () => {
    expect(validateButlerHotkeyAccelerator('alt+space')).toEqual({
      valid: true,
      normalized: 'Alt+Space',
      error: null,
    })
    expect(validateButlerHotkeyAccelerator('ctrl+shift+f9')).toEqual({
      valid: true,
      normalized: 'Ctrl+Shift+F9',
      error: null,
    })
    expect(validateButlerHotkeyAccelerator('CommandOrControl+Alt+K')).toEqual({
      valid: true,
      normalized: 'CommandOrControl+Alt+K',
      error: null,
    })

    const invalidCases: unknown[] = [
      '',
      '   ',
      null,
      undefined,
      123,
      'Space',
      'F5',
      'Alt+',
      '+Space',
      'Alt+Alt+Space',
      'Bogus+Space',
      'constructor+Space',
      '__proto__+Space',
      'toString+Space',
      'Alt+constructor',
      'Alt+Space; rm -rf /',
      'Alt+Space\nInjected',
      'Alt+\u202eSpace',
      'Alt+F4',
      'Ctrl+Alt+Delete',
      'Alt+Ctrl+Delete',
      'Shift+Ctrl+Escape',
      'CommandOrControl+Alt+Delete',
      'Meta+L',
      'A'.repeat(80),
      'Alt+Ctrl+Shift+Super+Meta+K',
    ]
    for (const sample of invalidCases) {
      const res = validateButlerHotkeyAccelerator(sample)
      expect(res.valid, `expected invalid for ${String(sample)}`).toBe(false)
      expect(res.normalized).toBeNull()
      expect(res.error).toBeTruthy()
    }
  })

  it('canonicalizes equivalent modifier aliases for conflict comparison', () => {
    expect(canonicalAcceleratorKey('Option+Space')).toBe(canonicalAcceleratorKey('alt+space'))
    expect(canonicalAcceleratorKey('Control+Shift+J')).toBe(canonicalAcceleratorKey('Shift+Ctrl+J'))
  })

  it('registers Alt+Space, persists 0o600 config, and avoids reserved or OS conflicts', async () => {
    const shortcut = createFakeShortcut()
    const hud = createFakeHud()
    const statePath = butlerGlobalHotkeyPath(tempDir)
    const ctrl = createButlerGlobalHotkey({
      shortcut: shortcut.adapter,
      hud,
      statePath,
      reservedAccelerators: () => ['Ctrl+Alt+Space'],
    })

    // Conflict with reserved shortcut from system-presence.
    const reserved = await ctrl.applyConfig({ enabled: true, accelerator: 'Control+Option+Space' })
    expect(reserved.registered).toBe(false)
    expect(reserved.conflict).toBe(true)
    expect(reserved.conflictReason).toBe('reserved')

    // Valid non-conflicting Alt+Space registers cleanly.
    const ok = await ctrl.applyConfig({ enabled: true, accelerator: 'alt+space', mode: 'toggle' })
    expect(ok.registered).toBe(true)
    expect(ok.activeAccelerator).toBe('Alt+Space')
    expect(ok.conflict).toBe(false)

    // Verify file mode on POSIX (Windows ignores POSIX mode bits).
    if (process.platform !== 'win32') {
      expect(statSync(statePath).mode & 0o777).toBe(0o600)
    }

    // Simulate OS rejecting registration on a new chord while Alt+Space is active:
    // the previous working shortcut and persisted disk config must stay intact.
    shortcut.setRefuseAll(true)
    const refused = await ctrl.applyConfig({ enabled: true, accelerator: 'Ctrl+Shift+B' })
    expect(refused.registered).toBe(true)
    expect(refused.activeAccelerator).toBe('Alt+Space')
    expect(refused.conflict).toBe(true)
    expect(refused.conflictReason).toBe('os-conflict')
    expect(shortcut.bindings.has('Alt+Space')).toBe(true)
    expect(JSON.parse(readFileSync(statePath, 'utf8')).accelerator).toBe('Alt+Space')

    // Simulate thrown exception during registration on a new chord.
    shortcut.setThrowOnRegister(new Error('RegisterHotKey failed'))
    const errored = await ctrl.applyConfig({ enabled: true, accelerator: 'Ctrl+Shift+Y' })
    expect(errored.registered).toBe(true)
    expect(errored.activeAccelerator).toBe('Alt+Space')
    expect(errored.conflict).toBe(true)
    expect(errored.conflictReason).toBe('register-error')
    expect(errored.lastError).toContain('RegisterHotKey failed')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).accelerator).toBe('Alt+Space')

    // Simulate reserved conflict while Alt+Space is active.
    const reservedWhileActive = await ctrl.applyConfig({ enabled: true, accelerator: 'Ctrl+Alt+Space' })
    expect(reservedWhileActive.registered).toBe(true)
    expect(reservedWhileActive.activeAccelerator).toBe('Alt+Space')
    expect(reservedWhileActive.conflict).toBe(true)
    expect(reservedWhileActive.conflictReason).toBe('reserved')
    expect(JSON.parse(readFileSync(statePath, 'utf8')).accelerator).toBe('Alt+Space')

    ctrl.dispose()
  })

  it('keeps registration idempotent and debounces rapid double-toggle presses', async () => {
    const shortcut = createFakeShortcut()
    const hud = createFakeHud()
    let clock = 1000
    const ctrl = createButlerGlobalHotkey({
      shortcut: shortcut.adapter,
      hud,
      now: () => clock,
      toggleDebounceMs: 160,
    })

    await ctrl.applyConfig({ enabled: true, accelerator: 'Alt+Space', mode: 'toggle' })
    expect(shortcut.registerCalls).toHaveLength(1)

    // Rapid double-register of the exact same active accelerator must be a no-op.
    await ctrl.applyConfig({ enabled: true, accelerator: 'option+space', mode: 'toggle' })
    await ctrl.applyConfig({ enabled: true, accelerator: 'Alt+Space', mode: 'toggle' })
    expect(shortcut.registerCalls).toHaveLength(1)
    expect(shortcut.unregisterCalls).toHaveLength(0)

    // Rapid double-toggle within debounce window triggers only once.
    shortcut.press('Alt+Space')
    clock += 40
    shortcut.press('Alt+Space')
    expect(hud.isVisible()).toBe(true)
    expect(hud.events).toHaveLength(1)

    // After debounce expires, second press hides HUD.
    clock += 200
    shortcut.press('Alt+Space')
    expect(hud.isVisible()).toBe(false)
    expect(hud.events).toHaveLength(2)

    ctrl.dispose()
    ctrl.dispose()
    expect(shortcut.unregisterCalls).toHaveLength(1)
  })

  it('handles push-to-talk hold, Escape/manual release, and watchdog auto-release', async () => {
    const shortcut = createFakeShortcut()
    const hud = createFakeHud()
    let clock = 5000
    const ctrl = createButlerGlobalHotkey({
      shortcut: shortcut.adapter,
      hud,
      now: () => clock,
      toggleDebounceMs: 100,
    })

    await ctrl.applyConfig({
      enabled: true,
      accelerator: 'Alt+Space',
      mode: 'push-to-talk',
      pttMaxHoldMs: 5000,
    })

    shortcut.press('Alt+Space')
    expect(ctrl.getStatus().pttActive).toBe(true)
    expect(hud.isVisible()).toBe(true)
    expect(hud.events.at(-1)?.type).toBe('ptt-hold')

    // Explicit Escape release unlocks immediately without flushing partial noise.
    const released = ctrl.releasePushToTalk('escape')
    expect(released?.type).toBe('ptt-release')
    expect(released?.flushPending).toBe(false)
    expect(ctrl.getStatus().pttActive).toBe(false)

    // Releasing again when already idle is a safe no-op.
    expect(ctrl.releasePushToTalk('escape')).toBeNull()

    // Watchdog auto-releases a stuck PTT hold after pttMaxHoldMs.
    clock += 500
    shortcut.press('Alt+Space')
    expect(ctrl.getStatus().pttActive).toBe(true)
    vi.advanceTimersByTime(5001)
    expect(ctrl.getStatus().pttActive).toBe(false)
    expect(hud.events.at(-1)?.reason).toBe('timeout')
    expect(hud.events.at(-1)?.flushPending).toBe(true)

    ctrl.dispose()
  })

  it('unregisters only its own accelerator on disable and quit, leaving peer shortcuts intact', async () => {
    const shortcut = createFakeShortcut()
    shortcut.adapter.register('Ctrl+Alt+Space', () => undefined)
    const hud = createFakeHud()
    const ctrl = createButlerGlobalHotkey({
      shortcut: shortcut.adapter,
      hud,
    })

    await ctrl.applyConfig({ enabled: true, accelerator: 'Alt+Space' })
    expect(shortcut.bindings.has('Alt+Space')).toBe(true)
    expect(shortcut.bindings.has('Ctrl+Alt+Space')).toBe(true)

    await ctrl.applyConfig({ enabled: false })
    expect(shortcut.bindings.has('Alt+Space')).toBe(false)
    expect(shortcut.bindings.has('Ctrl+Alt+Space')).toBe(true)

    await ctrl.applyConfig({ enabled: true, accelerator: 'Alt+Space' })
    ctrl.dispose()
    expect(shortcut.bindings.has('Alt+Space')).toBe(false)
    expect(shortcut.bindings.has('Ctrl+Alt+Space')).toBe(true)
  })

  it('preserves an active valid binding when a subsequent patch passes an invalid accelerator', async () => {
    const shortcut = createFakeShortcut()
    const hud = createFakeHud()
    const ctrl = createButlerGlobalHotkey({
      shortcut: shortcut.adapter,
      hud,
    })

    const initial = await ctrl.applyConfig({ enabled: true, accelerator: 'Alt+Space', mode: 'toggle' })
    expect(initial.registered).toBe(true)

    const bad = await ctrl.applyConfig({ accelerator: 'constructor+Space' })
    expect(bad.conflict).toBe(true)
    expect(bad.conflictReason).toBe('invalid')
    expect(bad.registered).toBe(true)
    expect(bad.activeAccelerator).toBe('Alt+Space')
    expect(shortcut.bindings.has('Alt+Space')).toBe(true)

    ctrl.dispose()
  })
})
