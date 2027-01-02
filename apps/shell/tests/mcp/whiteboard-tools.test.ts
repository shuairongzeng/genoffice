import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpAuditLog } from '../../src/main/mcp/mcp-audit-log'
import { McpServerService } from '../../src/main/mcp/mcp-server'
import {
  createWhiteboardStore,
  createWhiteboardTools,
  MAX_WB_OPS_BYTES,
  renderBoardPageToSvg,
} from '../../src/main/mcp/tools/whiteboard-tools'

const tempDirs: string[] = []

function makeTempDir(prefix = 'genoffice-wb-mcp-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** Build a minimal valid PNG buffer with matching IHDR width and height. */
function fakePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'latin1')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8 // bit depth
  buf[25] = 6 // RGBA
  buf.write('IEND', 29, 'latin1')
  return buf
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('whiteboard-tools MCP suite', () => {
  it('T1: creates a board, applies catalog ops and page ops, queries outline, and exports SVG/PNG/VSDX', async () => {
    const dir = makeTempDir()
    const store = createWhiteboardStore()
    const tools = createWhiteboardTools({
      defaultSaveDir: () => dir,
      store,
      renderSvgToPng: async ({ width, height }) => fakePng(width, height),
    })
    const byName = new Map(tools.map((t) => [t.name, t]))

    const created = (await byName.get('whiteboard_create')!.handler({
      title: 'Architecture Flow',
      boardId: 'arch-01',
      path: 'arch-01.board',
      requestId: 'create-1',
    })) as Record<string, unknown>
    expect(created.boardId).toBe('arch-01')
    expect(created.deduplicated).toBe(false)
    expect(existsSync(join(dir, 'arch-01.board'))).toBe(true)

    const opsResult = (await byName.get('whiteboard_apply_ops')!.handler({
      boardId: 'arch-01',
      requestId: 'ops-1',
      ops: [
        { op: 'add', shape: 'rectangle', x: 40, y: 40, width: 160, height: 80, text: 'AI Butler', id: 'n1', color: '#bfdbfe' },
        { op: 'add', shape: 'diamond', x: 260, y: 40, width: 140, height: 80, text: 'Safe?', id: 'n2', color: '#fef08a' },
        { op: 'add', shape: 'ellipse', x: 460, y: 40, width: 150, height: 80, text: 'Export', id: 'n3', color: '#bbf7d0' },
        { op: 'connect', from: 'n1', to: 'n2', label: 'validate', route: 'elbow' },
        { op: 'connect', from: 'n2', to: 'n3', label: 'allow', route: 'curved' },
        { op: 'update', id: 'n1', text: 'AI Butler v2' },
        { op: 'move', id: 'n3', dx: 20, dy: 10 },
        { op: 'style', id: 'n1', bold: true, fontSize: 16, strokeWidth: 2 },
        { op: 'add_page', name: 'Sequence' },
        { op: 'add', shape: 'note', x: 20, y: 20, text: 'Page 2 Note', id: 'p2n1' },
        { op: 'rename_page', name: 'Sequence Notes' },
        { op: 'use_page', page: 1 },
      ],
    })) as Record<string, unknown>
    expect(opsResult.appliedCount).toBe(12)
    expect(opsResult.rejectedCount).toBe(0)
    expect(opsResult.revision).toBe(2)

    const outline = (await byName.get('whiteboard_outline')!.handler({
      boardId: 'arch-01',
      page: 1,
    })) as {
      objects: Array<{ text?: string; from?: string; to?: string }>
      connectors: Array<{ id: string; from?: string; to?: string; label?: string }>
      pages: unknown[]
    }
    expect(outline.pages).toHaveLength(2)
    expect(outline.objects.length).toBe(5)
    expect(outline.objects.some((o) => o.text === 'AI Butler v2')).toBe(true)
    expect(outline.objects.filter((o) => o.from && o.to)).toHaveLength(2)
    expect(outline.connectors).toHaveLength(2)
    expect(outline.connectors.map((c) => c.label)).toEqual(
      expect.arrayContaining(['validate', 'allow']),
    )

    const svgOut = (await byName.get('whiteboard_export')!.handler({
      boardId: 'arch-01',
      format: 'svg',
      path: 'arch.svg',
      requestId: 'exp-svg',
    })) as { path: string; bytes: number; sha256: string }
    const svgText = readFileSync(svgOut.path, 'utf8')
    expect(svgText).toContain('<svg ')
    expect(svgText).toContain('AI Butler v2')
    expect(svgText).not.toContain('<script')
    expect(svgOut.bytes).toBeGreaterThan(200)

    const pngOut = (await byName.get('whiteboard_export')!.handler({
      boardId: 'arch-01',
      format: 'png',
      path: 'arch.png',
      requestId: 'exp-png',
    })) as { path: string; width: number; height: number }
    const pngBytes = readFileSync(pngOut.path)
    expect(pngBytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(pngOut.width).toBeGreaterThanOrEqual(320)
    expect(pngOut.height).toBeGreaterThanOrEqual(200)

    const vsdxOut = (await byName.get('whiteboard_export')!.handler({
      boardId: 'arch-01',
      format: 'vsdx',
      path: 'arch.vsdx',
      requestId: 'exp-vsdx',
    })) as { path: string; pageCount: number; bytes: number }
    const vsdxBytes = readFileSync(vsdxOut.path)
    expect(vsdxBytes.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
    expect(vsdxOut.pageCount).toBe(2)
  })

  it('T2: rejects XSS, oversized payloads, path traversal, symlinks, ADS, and malformed fields', async () => {
    const dir = makeTempDir('genoffice-wb-root-')
    const outside = makeTempDir('genoffice-wb-outside-')
    const tools = createWhiteboardTools({ defaultSaveDir: () => dir })
    const byName = new Map(tools.map((t) => [t.name, t]))

    // Invalid create inputs
    await expect(byName.get('whiteboard_create')!.handler({ title: '' })).rejects.toThrow()
    await expect(byName.get('whiteboard_create')!.handler({ title: null as unknown as string })).rejects.toThrow()
    await expect(
      byName.get('whiteboard_create')!.handler({ title: 'BadId', boardId: '../evil' }),
    ).rejects.toThrow()

    await byName.get('whiteboard_create')!.handler({
      title: 'XSS <script>alert(1)</script> 🚀 مرحبا',
      boardId: 'xss-board',
    })

    // XSS & control chars are safely escaped in SVG output
    const apply = (await byName.get('whiteboard_apply_ops')!.handler({
      boardId: 'xss-board',
      ops: [
        {
          op: 'add',
          shape: 'note',
          x: 0,
          y: 0,
          id: 'xss1',
          text: '<script>alert("xss")</script><img src=x onerror=alert(1)>\u0000مرحبا',
        },
        null,
        { op: 'nonexistent_op' },
        { op: 'add', shape: 'note', x: 0, y: 0, text: 'x'.repeat(25_000) },
      ],
    })) as { appliedCount: number; rejectedCount: number }
    expect(apply.appliedCount).toBe(1)
    expect(apply.rejectedCount).toBe(3)

    const svgExp = (await byName.get('whiteboard_export')!.handler({
      boardId: 'xss-board',
      format: 'svg',
      path: 'xss.svg',
    })) as { path: string }
    const svg = readFileSync(svgExp.path, 'utf8')
    expect(svg).not.toContain('<script>')
    expect(svg).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
    expect(svg).not.toContain('\u0000')
    expect(svg).not.toContain('<img ')

    // Oversized ops payload rejected
    const hugeOps = Array.from({ length: 120 }, () => ({
      op: 'add',
      shape: 'note',
      x: 0,
      y: 0,
      text: 'A'.repeat(19_000),
    }))
    expect(Buffer.byteLength(JSON.stringify(hugeOps))).toBeGreaterThan(MAX_WB_OPS_BYTES)
    await expect(
      byName.get('whiteboard_apply_ops')!.handler({ boardId: 'xss-board', ops: hugeOps }),
    ).rejects.toThrow(/maximum size/i)

    // Path traversal, outside root, ADS, NUL, wrong extension, overwrite=false
    for (const badPath of [
      '../escape.svg',
      'nested/../../escape.svg',
      join(outside, 'escape.svg'),
      'bad.svg:stream',
      'bad\u0000.svg',
      'CON.svg',
      'NUL.svg',
      'COM1.svg',
      'wrong.html',
      'wrong.exe',
    ]) {
      await expect(
        byName.get('whiteboard_export')!.handler({
          boardId: 'xss-board',
          format: 'svg',
          path: badPath,
        }),
      ).rejects.toThrow()
    }

    // Existing file refused without overwrite:true
    await expect(
      byName.get('whiteboard_export')!.handler({
        boardId: 'xss-board',
        format: 'svg',
        path: 'xss.svg',
        overwrite: false,
      }),
    ).rejects.toThrow(/already exists/i)

    // Symlink escape blocked
    const linkPath = join(dir, 'escape-link.svg')
    const targetOutside = join(outside, 'real-target.svg')
    writeFileSync(targetOutside, 'initial')
    let symlinkCreated = false
    try {
      symlinkSync(targetOutside, linkPath)
      symlinkCreated = true
    } catch {
      // Skip if OS refuses unprivileged symlink creation on Windows.
    }
    if (symlinkCreated) {
      await expect(
        byName.get('whiteboard_export')!.handler({
          boardId: 'xss-board',
          format: 'svg',
          path: 'escape-link.svg',
          overwrite: true,
        }),
      ).rejects.toThrow(/escapes/i)
    }

    // Headless PNG without rasterizer fails cleanly
    await expect(
      byName.get('whiteboard_export')!.handler({
        boardId: 'xss-board',
        format: 'png',
        path: 'no-raster.png',
      }),
    ).rejects.toThrow(/unavailable/i)

    // Board titled "CON" exports safely via sanitized non-reserved stem (board-CON.svg)
    await byName.get('whiteboard_create')!.handler({ title: 'CON', boardId: 'wb-con' })
    const conExport = (await byName.get('whiteboard_export')!.handler({
      boardId: 'wb-con',
      format: 'svg',
    })) as { path: string }
    expect(conExport.path.toLowerCase()).toContain('board-con.svg')
    expect(existsSync(conExport.path)).toBe(true)

    // Ensure renderBoardPageToSvg rejects oversized/empty pages gracefully
    const emptySvg = renderBoardPageToSvg({ id: 'p1', shapes: [] }, 'Empty')
    expect(emptySvg.width).toBe(320)
    expect(emptySvg.height).toBe(200)
  })

  it('T3: handles mid-flight AbortSignal cancellation with lock release, temp cleanup, and recovery', async () => {
    const dir = makeTempDir()
    const store = createWhiteboardStore()
    let abortDuringRender: AbortController | null = null
    let renderCalls = 0
    const tools = createWhiteboardTools({
      defaultSaveDir: () => dir,
      store,
      renderSvgToPng: async ({ width, height }) => {
        renderCalls += 1
        if (renderCalls === 1 && abortDuringRender) {
          abortDuringRender.abort()
        }
        return fakePng(width, height)
      },
    })
    const byName = new Map(tools.map((t) => [t.name, t]))

    await byName.get('whiteboard_create')!.handler({ title: 'Abort Test', boardId: 'abort-wb' })
    await byName.get('whiteboard_apply_ops')!.handler({
      boardId: 'abort-wb',
      ops: [{ op: 'add', shape: 'note', x: 10, y: 10, text: 'Keep me', id: 'keep' }],
    })

    // Pre-aborted create with path rolls back in-memory registration cleanly
    const createAbort = new AbortController()
    createAbort.abort()
    await expect(
      byName.get('whiteboard_create')!.handler(
        { title: 'Rolled Back', boardId: 'rollback-wb', path: 'rollback.board', requestId: 'req-rb' },
        { signal: createAbort.signal },
      ),
    ).rejects.toThrow(/aborted/i)
    expect(store.get('rollback-wb')).toBeUndefined()
    expect(existsSync(join(dir, 'rollback.board'))).toBe(false)

    // Pre-aborted apply_ops must not mutate board
    const preAbort = new AbortController()
    preAbort.abort()
    await expect(
      byName.get('whiteboard_apply_ops')!.handler(
        { boardId: 'abort-wb', ops: [{ op: 'delete', id: 'keep' }] },
        { signal: preAbort.signal },
      ),
    ).rejects.toThrow(/aborted/i)
    expect(store.hasActiveLock('abort-wb')).toBe(false)

    // Mid-flight abort during PNG render releases lock and leaves zero .part files
    abortDuringRender = new AbortController()
    await expect(
      byName.get('whiteboard_export')!.handler(
        { boardId: 'abort-wb', format: 'png', path: 'aborted.png' },
        { signal: abortDuringRender.signal },
      ),
    ).rejects.toThrow(/aborted/i)
    expect(store.hasActiveLock('abort-wb')).toBe(false)
    expect(existsSync(join(dir, 'aborted.png'))).toBe(false)
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([])

    // Recovery: subsequent call succeeds and original node is intact
    const recovered = (await byName.get('whiteboard_export')!.handler({
      boardId: 'abort-wb',
      format: 'png',
      path: 'recovered.png',
    })) as { path: string; bytes: number }
    expect(existsSync(recovered.path)).toBe(true)
    expect(recovered.bytes).toBeGreaterThan(24)

    const outline = (await byName.get('whiteboard_outline')!.handler({
      boardId: 'abort-wb',
    })) as { objects: Array<{ text?: string }> }
    expect(outline.objects).toHaveLength(1)
    expect(outline.objects[0]?.text).toBe('Keep me')
  })

  it('T4: enforces idempotency on repeated and concurrent calls with identical requestId', async () => {
    const dir = makeTempDir()
    const store = createWhiteboardStore()
    const tools = createWhiteboardTools({ defaultSaveDir: () => dir, store })
    const byName = new Map(tools.map((t) => [t.name, t]))

    const c1 = (await byName.get('whiteboard_create')!.handler({
      title: 'Idempotent Board',
      boardId: 'idem-1',
      requestId: 'req-create',
    })) as { boardId: string; deduplicated: boolean }
    const c2 = (await byName.get('whiteboard_create')!.handler({
      title: 'Idempotent Board',
      boardId: 'idem-1',
      requestId: 'req-create',
    })) as { boardId: string; deduplicated: boolean }
    expect(c1.deduplicated).toBe(false)
    expect(c2.deduplicated).toBe(true)
    expect(c2.boardId).toBe(c1.boardId)

    // Concurrent replay of identical requestId applies exactly once
    const [r1, r2, r3] = (await Promise.all([
      byName.get('whiteboard_apply_ops')!.handler({
        boardId: 'idem-1',
        requestId: 'req-add-once',
        ops: [{ op: 'add', shape: 'rectangle', x: 0, y: 0, text: 'Singleton' }],
      }),
      byName.get('whiteboard_apply_ops')!.handler({
        boardId: 'idem-1',
        requestId: 'req-add-once',
        ops: [{ op: 'add', shape: 'rectangle', x: 0, y: 0, text: 'Singleton' }],
      }),
      byName.get('whiteboard_apply_ops')!.handler({
        boardId: 'idem-1',
        requestId: 'req-add-once',
        ops: [{ op: 'add', shape: 'rectangle', x: 0, y: 0, text: 'Singleton' }],
      }),
    ])) as Array<{ deduplicated: boolean; revision: number }>
    expect([r1, r2, r3].filter((r) => !r.deduplicated)).toHaveLength(1)
    expect([r1, r2, r3].filter((r) => r.deduplicated)).toHaveLength(2)

    const outline = (await byName.get('whiteboard_outline')!.handler({
      boardId: 'idem-1',
    })) as { objects: unknown[]; revision: number }
    expect(outline.objects).toHaveLength(1)
    expect(outline.revision).toBe(2)

    const e1 = (await byName.get('whiteboard_export')!.handler({
      boardId: 'idem-1',
      format: 'svg',
      path: 'idem.svg',
      requestId: 'req-export',
    })) as { sha256: string; deduplicated: boolean }
    const e2 = (await byName.get('whiteboard_export')!.handler({
      boardId: 'idem-1',
      format: 'svg',
      path: 'idem.svg',
      requestId: 'req-export',
    })) as { sha256: string; deduplicated: boolean }
    expect(e1.deduplicated).toBe(false)
    expect(e2.deduplicated).toBe(true)
    expect(e2.sha256).toBe(e1.sha256)

    // Reusing the same requestId with a different format raises a conflict error
    await expect(
      byName.get('whiteboard_export')!.handler({
        boardId: 'idem-1',
        format: 'vsdx',
        path: 'idem.vsdx',
        requestId: 'req-export',
      }),
    ).rejects.toThrow(/different export parameters/i)
  })

  it('T5: integrates with McpServerService + McpAuditLog approval gate and 0o600 persistence', async () => {
    const dir = makeTempDir()
    const auditPath = join(dir, 'mcp-audit.json')
    const auditLog = new McpAuditLog({ approvalMode: 'mutating', approvalTimeoutMs: 500, persistPath: auditPath })
    const service = new McpServerService({
      port: 0,
      auditLog,
      tools: createWhiteboardTools({ defaultSaveDir: () => dir }),
    })
    await service.start()
    const client = new Client({ name: 'ai-butler-test', version: '1.0' })
    const transport = new StreamableHTTPClientTransport(new URL(`${service.getUrl()}/mcp`))
    try {
      await client.connect(transport)
      const list = await client.listTools()
      const names = list.tools.map((t) => t.name)
      expect(names).toEqual(
        expect.arrayContaining([
          'whiteboard_create',
          'whiteboard_apply_ops',
          'whiteboard_outline',
          'whiteboard_export',
        ]),
      )

      // Mutating whiteboard_create triggers pending approval when approvalMode === 'mutating'
      const callPromise = client.callTool({
        name: 'whiteboard_create',
        arguments: { title: 'Secret token=sk-test-1234567890abcdef' },
      })
      let approvalId: string | undefined
      for (let i = 0; i < 40; i += 1) {
        const pending = auditLog.snapshot().entries.find((e) => e.status === 'pending_approval')
        if (pending?.approvalId) {
          approvalId = pending.approvalId
          break
        }
        await new Promise((r) => setTimeout(r, 15))
      }
      expect(approvalId).toBeTruthy()
      const persisted = readFileSync(auditPath, 'utf8')
      expect(persisted).not.toContain('sk-test-1234567890abcdef')
      expect(persisted).toContain('[REDACTED]')
      if (process.platform !== 'win32') {
        expect(statSync(auditPath).mode & 0o777).toBe(0o600)
      }
      auditLog.resolveApproval(approvalId!, 'deny', 'tester')
      const res = await callPromise
      expect(res.isError).toBe(true)
    } finally {
      await client.close().catch(() => {})
      await service.stop()
    }
  })
})
