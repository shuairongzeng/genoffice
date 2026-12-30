/**
 * @vitest-environment jsdom
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HomeApi } from '../src/shared/home-api'
import type { McpAuditSnapshot } from '../src/shared/mcp-audit-api'
import { ButlerMcpFeed } from '../src/renderer/src/ButlerMcpFeed'
import { LocaleProvider } from '../src/renderer/src/locale'

const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
actEnvironment.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let pushListeners: Array<(next: McpAuditSnapshot) => void>
let snapshotMock: ReturnType<typeof vi.fn>
let setModeMock: ReturnType<typeof vi.fn>
let resolveMock: ReturnType<typeof vi.fn>
let denyAllMock: ReturnType<typeof vi.fn>
let clearMock: ReturnType<typeof vi.fn>

function renderFeed(): void {
  act(() => {
    root.render(
      createElement(
        LocaleProvider,
        { initialLocale: 'en' },
        createElement(ButlerMcpFeed),
      ),
    )
  })
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  pushListeners = []

  const initial: McpAuditSnapshot = {
    approvalMode: 'off',
    approvalTimeoutMs: 60_000,
    pendingCount: 0,
    totalRecorded: 0,
    entries: [],
  }
  snapshotMock = vi.fn(async () => initial)
  setModeMock = vi.fn(async (mode: 'off' | 'mutating') => ({ ...initial, approvalMode: mode }))
  resolveMock = vi.fn(async (approvalId: string, decision: 'approve' | 'deny') => ({
    ok: true,
    approvalId,
    decision,
  }))
  denyAllMock = vi.fn(async () => 1)
  clearMock = vi.fn(async () => initial)

  ;(window as unknown as { aiOffice: Partial<HomeApi> }).aiOffice = {
    getMcpAuditSnapshot: snapshotMock,
    setMcpApprovalMode: setModeMock,
    resolveMcpApproval: resolveMock,
    denyAllMcpApprovals: denyAllMock,
    clearMcpAudit: clearMock,
    onMcpAuditChanged: (cb) => {
      pushListeners.push(cb)
      return () => {
        pushListeners = pushListeners.filter((fn) => fn !== cb)
      }
    },
  }
})

afterEach(() => {
  act(() => {
    root.unmount()
  })
  host.remove()
})

describe('ButlerMcpFeed', () => {
  it('renders empty state and toggles approval gate mode', async () => {
    renderFeed()
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.textContent).toContain('No external MCP tool calls yet.')

    const toggle = host.querySelector('[data-testid="butler-mcp-gate-toggle"]') as HTMLButtonElement
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => {
      toggle.click()
      await Promise.resolve()
    })
    expect(setModeMock).toHaveBeenCalledWith('mutating')
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
  })

  it('shows pending approval with redacted args, handles Approve/Deny, and denies on Escape', async () => {
    renderFeed()
    await act(async () => {
      await Promise.resolve()
    })

    const pushed: McpAuditSnapshot = {
      approvalMode: 'mutating',
      approvalTimeoutMs: 60_000,
      pendingCount: 1,
      totalRecorded: 1,
      entries: [
        {
          id: 'mcp-1',
          seq: 1,
          timestamp: Date.now(),
          clientHint: 'claude-code/1.2',
          toolName: 'apply_ops',
          redactedArgs: { apiKey: '[REDACTED]', doc: 'plan.docx' },
          status: 'pending_approval',
          approvalId: 'apr-123',
          approvalRequired: true,
        },
      ],
    }

    act(() => {
      for (const fn of pushListeners) fn(pushed)
    })

    expect(host.textContent).toContain('apply_ops')
    expect(host.textContent).toContain('claude-code/1.2')
    expect(host.textContent).toContain('[REDACTED]')
    // Pending entry appears only once as an approval card, not duplicated in recent rows.
    expect(host.querySelectorAll('.butler-mcp-approval-card')).toHaveLength(1)
    expect(host.querySelectorAll('.butler-mcp-entry-row')).toHaveLength(0)

    // defaultPrevented Escape is ignored cleanly.
    act(() => {
      const prevented = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
      prevented.preventDefault()
      window.dispatchEvent(prevented)
    })
    expect(denyAllMock).not.toHaveBeenCalled()

    // Unhandled Escape denies all pending approvals without wedging caller.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(denyAllMock).toHaveBeenCalledWith('escape')

    const approveBtn = host.querySelector('[data-testid="butler-mcp-approve-btn"]') as HTMLButtonElement
    const denyBtn = host.querySelector('[data-testid="butler-mcp-deny-btn"]') as HTMLButtonElement
    await act(async () => {
      approveBtn.click()
      await Promise.resolve()
    })
    expect(resolveMock).toHaveBeenCalledWith('apr-123', 'approve')
    await act(async () => {
      denyBtn.click()
      await Promise.resolve()
    })
    expect(resolveMock).toHaveBeenCalledWith('apr-123', 'deny')

    // Rejected IPC call surfaces exactly one alert banner outside <h2>.
    setModeMock.mockRejectedValueOnce(new Error('IPC denied'))
    const toggle = host.querySelector('[data-testid="butler-mcp-gate-toggle"]') as HTMLButtonElement
    await act(async () => {
      toggle.click()
      await Promise.resolve()
    })
    const alerts = host.querySelectorAll('[role="alert"]')
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.closest('h2')).toBeNull()
    expect(alerts[0]?.textContent).toContain('IPC denied')
  })
})
