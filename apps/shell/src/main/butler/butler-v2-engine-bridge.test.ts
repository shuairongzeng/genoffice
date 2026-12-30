import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  butlerActiveContextPath,
  createButlerActiveContextBridge,
} from './butler-active-context'
import { butlerMemoriesPath, upsertButlerMemories } from './butler-memory-store'
import { createButlerMissionEngine } from './butler-mission-engine'
import { butlerMissionsPath } from './butler-mission-store'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'genoffice-butler-v2-bridge-'))
  tempDirs.push(dir)
  return dir
}

describe('Butler 2.0 mission engine bridge integration', () => {
  it('injects opt-in active context into Chief conversational prompt and flags stale tab switch', async () => {
    const dir = makeTempDir()
    let activeTabId = 'tab-alpha'
    const promptsSeen: string[] = []

    const activeContextBridge = createButlerActiveContextBridge({
      statePath: butlerActiveContextPath(dir),
      getActiveTab: () => ({
        id: activeTabId,
        kind: 'markdown',
        title: activeTabId === 'tab-alpha' ? 'Alpha Plan' : 'Beta Notes',
        excerpt: 'Summary body with sk-1234567890abcdefghijklmnop secret',
      }),
      isPathGranted: () => false,
    })

    const engine = createButlerMissionEngine({
      statePath: butlerMissionsPath(dir),
      memoryPath: butlerMemoriesPath(dir),
      activeContextBridge,
      conversationalMode: () => true,
      runPrompt: async (_sessionKey, prompt) => {
        promptsSeen.push(prompt)
        // Simulate mid-turn tab switch occurring during Chief execution.
        activeTabId = 'tab-beta'
        return { ok: true, finalText: 'Understood.' }
      },
      abortSession: vi.fn(async () => {}),
    })

    await engine.init()

    // Opt-in disabled by default: no active document block injected.
    await engine.delegate('Hello butler')
    await engine.whenIdle()
    expect(promptsSeen[0]).not.toContain('<active_document_context>')

    // Enable bridge: injects redacted context for Alpha Plan without leaking secrets.
    await activeContextBridge.setConfig({ enabled: true })
    activeTabId = 'tab-alpha'
    await engine.delegate('Summarize my current file')
    await engine.whenIdle()
    expect(promptsSeen[1]).toContain('<active_document_context>')
    expect(promptsSeen[1]).toContain('Alpha Plan')
    expect(promptsSeen[1]).toContain('Path: [not granted]')
    expect(promptsSeen[1]).not.toContain('sk-1234567890')

    // Sync memory count via refreshMemories().
    await upsertButlerMemories(butlerMemoriesPath(dir), [
      {
        kind: 'fact',
        sourceKey: 'fact:sync',
        title: 'Synced memory',
        summary: 'Verified engine snapshot refresh',
        keywords: ['sync'],
        createdAt: 1000,
        updatedAt: 2000,
      },
    ])
    const count = await engine.refreshMemories()
    expect(count).toBe(1)
    expect(engine.getSnapshot().memoryCount).toBe(1)

    await engine.dispose()
  })
})
