/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { AiCheckpointBar } from '../src/renderer/src/AiCheckpointBar'
import { AI_CHECKPOINT_STRINGS, getAiCheckpointStrings } from '../src/renderer/src/ai-checkpoint-strings'
import type {
  AiCheckpointBridgeApi,
  AiCheckpointDiffResult,
  AiCheckpointEntry,
  AiCheckpointRollbackResult,
} from '../src/shared/ai-checkpoint-api'

const actEnv = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnv.IS_REACT_ACT_ENVIRONMENT = true

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

const SAMPLE_ENTRY: AiCheckpointEntry = {
  id: 'cp-demo-1',
  filePath: '/docs/report.md',
  canonicalPath: '/docs/report.md',
  fileName: 'report.md',
  tabId: 'tab-1',
  kind: 'markdown',
  summary: 'Polish executive summary',
  beforeHash: 'a'.repeat(64),
  beforeBytes: 120,
  beforeMtimeMs: 1000,
  afterHash: 'b'.repeat(64),
  afterBytes: 165,
  afterMtimeMs: 2000,
  isBinary: false,
  status: 'active',
  stats: {
    bytesBefore: 120,
    bytesAfter: 165,
    bytesDelta: 45,
    linesAdded: 4,
    linesRemoved: 1,
    linesChanged: 5,
    sectionsChanged: 2,
    isBinary: false,
    truncated: false,
  },
  createdAt: 1000,
  finalizedAt: 2000,
  lastAccessedAt: 2000,
}

const SAMPLE_DIFF: AiCheckpointDiffResult = {
  ok: true,
  checkpointId: SAMPLE_ENTRY.id,
  filePath: SAMPLE_ENTRY.filePath,
  unifiedText: '--- a/report.md\n+++ b/report.md\n@@ -1,2 +1,3 @@\n-old\n+new',
  hunks: [
    {
      header: '@@ -1,2 +1,3 @@',
      oldStart: 1,
      oldCount: 2,
      newStart: 1,
      newCount: 3,
      lines: [
        { kind: 'delete', oldLine: 1, text: 'old' },
        { kind: 'add', newLine: 1, text: 'new' },
      ],
    },
  ],
  stats: SAMPLE_ENTRY.stats!,
  externalChangeDetected: true,
  source: 'recorded_after',
}

function makeMockApi(overrides?: Partial<AiCheckpointBridgeApi>): AiCheckpointBridgeApi {
  return {
    list: vi.fn(async () => ({
      ok: true,
      entries: [SAMPLE_ENTRY],
      totalBytes: 285,
      totalCount: 1,
      recoveredFromCorruption: false,
    })),
    snapshot: vi.fn(async () => ({ ok: true, checkpoint: SAMPLE_ENTRY })),
    diff: vi.fn(async () => SAMPLE_DIFF),
    rollback: vi.fn(async (): Promise<AiCheckpointRollbackResult> => ({
      ok: true,
      checkpoint: { ...SAMPLE_ENTRY, status: 'rolled_back' },
    })),
    remove: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(async () => true),
    onChanged: vi.fn(() => () => {}),
    ...overrides,
  }
}

describe('ai-checkpoint-strings (21 locales invariant)', () => {
  it('matches the exact 21 shell locales with zero tr or hu', () => {
    const shellLocales = readdirSync(resolve(__dirname, '../src/renderer/src/strings'))
      .filter((f) => f.endsWith('.ts'))
      .map((f) => f.replace(/\.ts$/, ''))
      .sort()
    const cpLocales = Object.keys(AI_CHECKPOINT_STRINGS).sort()
    expect(shellLocales.length).toBe(21)
    expect(cpLocales).toEqual(shellLocales)
    expect(cpLocales).not.toContain('tr')
    expect(cpLocales).not.toContain('hu')
    expect(getAiCheckpointStrings('zh').rollbackBtn).toBe('一键回滚')
    expect(getAiCheckpointStrings('unknown-locale').rollbackBtn).toBe('Rollback')
  })
})

describe('AiCheckpointBar UI', () => {
  let host: HTMLDivElement | null = null
  let root: Root | null = null

  afterEach(() => {
    if (root) {
      act(() => root!.unmount())
      root = null
    }
    host?.remove()
    host = null
  })

  it('renders diff preview, handles external edit conflict guard, and triggers backup rollback', async () => {
    const rollbackMock = vi.fn(async (req: { checkpointId: string; createSafetyBackup?: boolean }) => {
      if (!req.createSafetyBackup) {
        return {
          ok: false,
          conflict: true,
          reason: 'external_modification' as const,
          currentBytes: 210,
          checkpoint: SAMPLE_ENTRY,
        }
      }
      return {
        ok: true,
        conflict: false,
        safetyBackupPath: '/store/backups/cp-demo-1.bak',
        checkpoint: { ...SAMPLE_ENTRY, status: 'rolled_back' as const },
      }
    })
    const api = makeMockApi({ rollback: rollbackMock })

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(
        createElement(AiCheckpointBar, {
          lang: 'en',
          initialEntries: [SAMPLE_ENTRY],
          initialRecoveryNotice: 'Recovered corrupt index',
          apiOverride: api,
        }),
      )
    })
    await flush()

    expect(host.querySelector('[data-testid="ai-checkpoint-recovery"]')).not.toBeNull()
    expect(host.textContent).toContain('+4')
    expect(host.textContent).toContain('-1')

    // Open diff preview.
    const diffBtn = host.querySelector('[data-testid="ai-cp-diff-btn-cp-demo-1"]') as HTMLButtonElement
    act(() => diffBtn.click())
    await flush()
    expect(host.querySelector('[data-testid="ai-cp-diff-panel-cp-demo-1"]')).not.toBeNull()
    expect(host.textContent).toContain('File changed on disk after this AI turn.')

    // Escape closes diff preview.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(host.querySelector('[data-testid="ai-cp-diff-panel-cp-demo-1"]')).toBeNull()

    // First rollback returns conflict -> displays warning dialog instead of overwriting.
    const rbBtn = host.querySelector('[data-testid="ai-cp-rollback-btn-cp-demo-1"]') as HTMLButtonElement
    act(() => rbBtn.click())
    await flush()
    expect(host.querySelector('[data-testid="ai-cp-conflict-cp-demo-1"]')).not.toBeNull()

    // Confirm Backup & Rollback calls backend with createSafetyBackup: true.
    const confirmBtn = host.querySelector('[data-testid="ai-cp-backup-rollback-cp-demo-1"]') as HTMLButtonElement
    act(() => confirmBtn.click())
    await flush()
    expect(rollbackMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ checkpointId: 'cp-demo-1', createSafetyBackup: true }),
    )
    expect(host.textContent).toContain('Safety backup saved.')
  })

  it('cancels an in-flight rollback on Escape', async () => {
    let resolveRollback: ((r: AiCheckpointRollbackResult) => void) | null = null
    const cancelMock = vi.fn(async () => true)
    const api = makeMockApi({
      cancel: cancelMock,
      rollback: vi.fn(
        () =>
          new Promise<AiCheckpointRollbackResult>((resolve) => {
            resolveRollback = resolve
          }),
      ),
    })

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(createElement(AiCheckpointBar, { lang: 'en', initialEntries: [SAMPLE_ENTRY], apiOverride: api }))
    })
    await flush()

    const rbBtn = host.querySelector('[data-testid="ai-cp-rollback-btn-cp-demo-1"]') as HTMLButtonElement
    act(() => rbBtn.click())
    expect(rbBtn.disabled).toBe(true)

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(cancelMock).toHaveBeenCalledTimes(1)
    expect(rbBtn.disabled).toBe(false)
    resolveRollback?.({ ok: false, aborted: true, reason: 'aborted' })
    await flush()
  })

  it('prevents duplicate rollback IPC calls on rapid synchronous double-click', async () => {
    let resolveRollback: ((r: AiCheckpointRollbackResult) => void) | null = null
    const rollbackMock = vi.fn(
      () =>
        new Promise<AiCheckpointRollbackResult>((resolve) => {
          resolveRollback = resolve
        }),
    )
    const api = makeMockApi({ rollback: rollbackMock })

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(createElement(AiCheckpointBar, { lang: 'en', initialEntries: [SAMPLE_ENTRY], apiOverride: api }))
    })
    await flush()

    const rbBtn = host.querySelector('[data-testid="ai-cp-rollback-btn-cp-demo-1"]') as HTMLButtonElement
    act(() => {
      rbBtn.click()
      rbBtn.click()
    })
    expect(rollbackMock).toHaveBeenCalledTimes(1)
    resolveRollback?.({ ok: true, checkpoint: { ...SAMPLE_ENTRY, status: 'rolled_back' } })
    await flush()
  })

  it('ignores stale settlement from a cancelled rollback when a second rollback is in flight (#7)', async () => {
    const resolvers: Array<(r: AiCheckpointRollbackResult) => void> = []
    const rollbackMock = vi.fn(
      () =>
        new Promise<AiCheckpointRollbackResult>((resolve) => {
          resolvers.push(resolve)
        }),
    )
    const api = makeMockApi({ rollback: rollbackMock, cancel: vi.fn(async () => true) })

    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    act(() => {
      root!.render(createElement(AiCheckpointBar, { lang: 'en', initialEntries: [SAMPLE_ENTRY], apiOverride: api }))
    })
    await flush()

    const rbBtn = host.querySelector('[data-testid="ai-cp-rollback-btn-cp-demo-1"]') as HTMLButtonElement
    // Start rollback #1, cancel via Escape, then immediately start rollback #2.
    act(() => rbBtn.click())
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    act(() => rbBtn.click())
    expect(rollbackMock).toHaveBeenCalledTimes(2)
    expect(rbBtn.disabled).toBe(true)

    // Stale error settlement from rollback #1 must NOT clear busy state or show error banner.
    resolvers[0]!({ ok: false, error: 'stale failure' })
    await flush()
    expect(rbBtn.disabled).toBe(true)
    expect(host.querySelector('[data-testid="ai-checkpoint-status"]')).toBeNull()

    // Settle rollback #2 cleanly.
    resolvers[1]!({ ok: true, checkpoint: { ...SAMPLE_ENTRY, status: 'rolled_back' } })
    await flush()
    expect(rbBtn.disabled).toBe(false)
  })
})
