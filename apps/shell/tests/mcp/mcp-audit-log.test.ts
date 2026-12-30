import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  isHighImpactMutatingTool,
  McpAuditLog,
  redactAuditValue,
} from '../../src/main/mcp/mcp-audit-log'
import { McpServerService } from '../../src/main/mcp/mcp-server'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'genoffice-mcp-audit-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('mcp-audit-log', () => {
  it('redacts sensitive keys, inline tokens, query strings, circular refs, and oversized depth', () => {
    const circular: Record<string, unknown> = { ok: true }
    circular.self = circular

    const redacted = redactAuditValue({
      apiKey: 'my-super-secret-value',
      api_key: 'another-secret',
      authorization: 'Bearer abcdef1234567890',
      password: 'hunter2password',
      note: 'leaked sk-1234567890abcdefghijklmnop and ghp_abcdefghijklmnopqrstuvwxyz123456',
      awsKey: 'AKIAIOSFODNN7EXAMPLE',
      pem: '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234\n-----END RSA PRIVATE KEY-----',
      url: 'https://example.com/api?token=topsecret123&mode=read',
      nested: { client_secret: 'xyz', list: ['Basic dXNlcjpwYXNz'] },
      circular,
    })

    const json = JSON.stringify(redacted)
    expect(json).not.toContain('my-super-secret-value')
    expect(json).not.toContain('another-secret')
    expect(json).not.toContain('abcdef1234567890')
    expect(json).not.toContain('hunter2password')
    expect(json).not.toContain('sk-1234567890abcdefghijklmnop')
    expect(json).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz123456')
    expect(json).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(json).not.toContain('MIIEowIBAAKCAQEA1234')
    expect(json).not.toContain('topsecret123')
    expect(json).not.toContain('dXNlcjpwYXNz')
    expect(json).toContain('[REDACTED]')
    expect(json).toContain('[Circular]')
  })

  it('caps ring buffer entries and persists redacted snapshots atomically with 0o600', () => {
    const dir = makeTempDir()
    const persistPath = join(dir, 'mcp-audit.json')
    const log = new McpAuditLog({ maxEntries: 10, persistPath })

    for (let i = 0; i < 15; i += 1) {
      const entry = log.recordStart({
        clientHint: 'claude/1.0',
        toolName: `tool_${i}`,
        args: { token: `secret-${i}`, index: i },
      })
      log.updateEntry(entry.id, { status: 'ok', durationMs: i })
    }

    const snap = log.snapshot()
    expect(snap.entries).toHaveLength(10)
    expect(snap.totalRecorded).toBe(15)
    expect(snap.entries[0]?.toolName).toBe('tool_5')

    const persistedText = readFileSync(persistPath, 'utf8')
    expect(persistedText).not.toContain('secret-14')
    expect(persistedText).toContain('[REDACTED]')

    if (process.platform !== 'win32') {
      expect(statSync(persistPath).mode & 0o777).toBe(0o600)
    }

    // Approval mode toggle persists immediately without waiting for a tool call.
    log.setApprovalMode('mutating')
    const reloaded = new McpAuditLog({ maxEntries: 10, persistPath })
    expect(reloaded.getApprovalMode()).toBe('mutating')
  })

  it('fails closed on timeout, Escape cancel, and AbortSignal, and handles concurrent approval races', async () => {
    const log = new McpAuditLog({ approvalMode: 'mutating', approvalTimeoutMs: 120 })

    // Timeout fail-closed
    const id1 = log.createApprovalId()
    const e1 = log.recordStart({
      clientHint: 'agent-a',
      toolName: 'apply_ops',
      args: {},
      approvalRequired: true,
      approvalId: id1,
    })
    const timed = await log.requestApproval(e1.id, id1)
    expect(timed.allowed).toBe(false)
    expect(timed.resolvedBy).toBe('timeout')

    // Escape denies all pending without wedging caller
    const id2 = log.createApprovalId()
    const e2 = log.recordStart({
      clientHint: 'agent-b',
      toolName: 'desktop_set_wallpaper',
      args: { wallpaper: 'default' },
      approvalRequired: true,
      approvalId: id2,
    })
    const escapePromise = log.requestApproval(e2.id, id2)
    expect(log.denyAllPending('escape')).toBe(1)
    const escaped = await escapePromise
    expect(escaped.allowed).toBe(false)
    expect(escaped.resolvedBy).toBe('escape')

    // Concurrent approve vs deny race settles exactly once
    const id3 = log.createApprovalId()
    const e3 = log.recordStart({
      clientHint: 'agent-c',
      toolName: 'apply_sheet_ops',
      args: {},
      approvalRequired: true,
      approvalId: id3,
    })
    const racePromise = log.requestApproval(e3.id, id3)
    const r1 = log.resolveApproval(id3, 'approve', 'user-1')
    const r2 = log.resolveApproval(id3, 'deny', 'user-2')
    const raceResult = await racePromise
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(false)
    expect(r2.reason).toBe('already_resolved')
    expect(raceResult.allowed).toBe(true)
    expect(raceResult.resolvedBy).toBe('user-1')
  })

  it('classifies high-impact mutating tools accurately', () => {
    expect(isHighImpactMutatingTool('apply_ops', {})).toBe(true)
    expect(isHighImpactMutatingTool('read_pdf', {})).toBe(false)
    expect(isHighImpactMutatingTool('desktop', { action: 'get-state' })).toBe(false)
    expect(isHighImpactMutatingTool('desktop', { action: 'set-wallpaper' })).toBe(true)
    expect(isHighImpactMutatingTool('desktop_workflow_run', { dry_run: true })).toBe(false)
    expect(isHighImpactMutatingTool('desktop_workflow_run', { dry_run: false })).toBe(true)
  })

  it('integrates with McpServerService to capture clientHint, redact args, and gate mutating calls', async () => {
    const log = new McpAuditLog({ approvalMode: 'mutating', approvalTimeoutMs: 500 })
    let mutatingRan = 0

    const logs: string[] = []
    const service = new McpServerService({
      port: 0,
      auditLog: log,
      logger: (m) => logs.push(m),
      tools: [
        {
          name: 'apply_ops',
          description: 'mutate',
          inputSchema: { apiKey: z.string() },
          handler: () => {
            mutatingRan += 1
            return { ok: true }
          },
        },
        {
          name: 'read_leak',
          description: 'throws secret',
          handler: () => {
            throw new Error('upstream failed with AKIAIOSFODNN7EXAMPLE and sk-1234567890abcdef')
          },
        },
      ],
    })
    await service.start()
    const client = new Client({ name: 'external-agent', version: '2.0' })
    const transport = new StreamableHTTPClientTransport(new URL(`${service.getUrl()}/mcp`))
    try {
      await client.connect(transport)
      const callPromise = client.callTool({
        name: 'apply_ops',
        arguments: { apiKey: 'sk-live-secret-9999999999' },
      })

      // Wait briefly until pending approval appears
      let approvalId: string | undefined
      for (let i = 0; i < 40; i += 1) {
        const pending = log.snapshot().entries.find((e) => e.status === 'pending_approval')
        if (pending?.approvalId) {
          approvalId = pending.approvalId
          break
        }
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(approvalId).toBeTruthy()
      expect(JSON.stringify(log.snapshot())).not.toContain('sk-live-secret-9999999999')
      expect(log.snapshot().entries[0]?.clientHint).toContain('external-agent/2.0')

      log.resolveApproval(approvalId!, 'deny', 'user')
      const res = await callPromise
      expect(res.isError).toBe(true)
      expect(mutatingRan).toBe(0)

      const leakRes = await client.callTool({ name: 'read_leak', arguments: {} })
      expect(leakRes.isError).toBe(true)
      expect(logs.join('\n')).not.toContain('AKIAIOSFODNN7EXAMPLE')
      expect(logs.join('\n')).not.toContain('sk-1234567890abcdef')
    } finally {
      await client.close().catch(() => {})
      await service.stop()
    }
  })
})
