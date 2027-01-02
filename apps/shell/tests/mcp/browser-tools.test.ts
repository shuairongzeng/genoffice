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
import { McpAuditLog, redactStringSecrets } from '../../src/main/mcp/mcp-audit-log'
import { McpServerService } from '../../src/main/mcp/mcp-server'
import {
  createBrowserStore,
  createBrowserTools,
  extractSanitizedWebContent,
  parseSafeHttpUrl,
} from '../../src/main/mcp/tools/browser-tools'

const tempDirs: string[] = []

function makeTempDir(prefix = 'genoffice-br-mcp-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function fakePng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'latin1')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  buf.write('IEND', 29, 'latin1')
  return buf
}

const SAMPLE_HTML = `<!doctype html>
<html>
<head>
  <title>Quarterly Report &amp; Metrics</title>
  <style>body { color: red; }</style>
  <script>window.__xss = 1; alert('boom')</script>
</head>
<body>
  <!-- hidden comment with secret -->
  <h1>Q4 Summary</h1>
  <p>Revenue grew by <strong>24%</strong> year over year.</p>
  <iframe src="https://evil.example/frame"></iframe>
  <svg onload="alert(1)"><circle r="10"/></svg>
  <table id="metrics">
    <caption>Regional Results</caption>
    <tr><th>Region</th><th>Revenue</th><th>Growth</th></tr>
    <tr><td>APAC</td><td>$12M</td><td>31%</td></tr>
    <tr><td>EMEA</td><td>$9M</td><td>18%</td></tr>
  </table>
  <a href="/docs/full" onclick="steal()">Full Report</a>
  <a href="javascript:alert(1)">Bad JS</a>
  <a href="data:text/html,<script>alert(1)</script>">Bad Data</a>
  <a href="file:///etc/passwd">Bad File</a>
  <a href="https://user:pass@secret.example.com/private">Cred Link</a>
  <a href="https://example.com/kb">KB Portal</a>
</body>
</html>`

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('browser-tools MCP suite', () => {
  it('T1: opens safe URL, extracts sanitized text/tables/headings/links, and captures PNG screenshot', async () => {
    const dir = makeTempDir()
    const store = createBrowserStore()
    let fetchCalls = 0
    const tools = createBrowserTools({
      defaultSaveDir: () => dir,
      store,
      validateHost: async () => true,
      fetchPage: async (url) => {
        fetchCalls += 1
        return {
          finalUrl: url,
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: SAMPLE_HTML,
          bytes: Buffer.byteLength(SAMPLE_HTML, 'utf8'),
        }
      },
      captureScreenshot: async ({ width, height }) => fakePng(width ?? 1280, height ?? 720),
    })
    const byName = new Map(tools.map((t) => [t.name, t]))

    const opened = (await byName.get('browser_open')!.handler({
      url: 'https://example.com/report',
      requestId: 'open-1',
    })) as Record<string, unknown>
    expect(opened.status).toBe(200)
    expect(opened.title).toBe('Quarterly Report & Metrics')
    expect(opened.tablesCount).toBe(1)
    expect(opened.linksCount).toBe(2)
    expect(opened.cached).toBe(false)
    expect(fetchCalls).toBe(1)

    const extracted = (await byName.get('browser_extract')!.handler({
      url: 'https://example.com/report',
      includeTables: true,
      includeLinks: true,
    })) as {
      title: string
      text: string
      headings: Array<{ level: number; text: string }>
      tables: Array<{ caption?: string; headers: string[]; rows: string[][] }>
      links: Array<{ text: string; href: string }>
    }
    expect(fetchCalls).toBe(1) // reused cached snapshot
    expect(extracted.title).toBe('Quarterly Report & Metrics')
    expect(extracted.headings).toEqual([{ level: 1, text: 'Q4 Summary' }])
    expect(extracted.tables).toHaveLength(1)
    expect(extracted.tables[0]).toEqual({
      caption: 'Regional Results',
      headers: ['Region', 'Revenue', 'Growth'],
      rows: [
        ['APAC', '$12M', '31%'],
        ['EMEA', '$9M', '18%'],
      ],
      truncated: false,
    })
    expect(extracted.links.map((l) => l.href)).toEqual([
      'https://example.com/docs/full',
      'https://example.com/kb',
    ])
    // Active markup and dangerous links are completely removed
    expect(extracted.text).not.toContain('window.__xss')
    expect(extracted.text).not.toContain('color: red')
    expect(extracted.text).not.toContain('hidden comment')
    expect(extracted.text).not.toContain('onload')

    const shot = (await byName.get('browser_capture_screenshot')!.handler({
      url: 'https://example.com/report',
      path: 'kb/report.png',
      width: 1024,
      height: 640,
      requestId: 'shot-1',
    })) as { path: string; width: number; height: number; sha256: string }
    expect(existsSync(shot.path)).toBe(true)
    expect(shot.width).toBe(1024)
    expect(shot.height).toBe(640)
    expect(readFileSync(shot.path).subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
  })

  it('T2: blocks malformed, non-http, credentialed, loopback, private-IP, metadata SSRF URLs and path traversal', async () => {
    const blockedUrls = [
      '',
      '   ',
      'not-a-url',
      'file:///etc/passwd',
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'ftp://example.com/file',
      'chrome://settings',
      'about:blank',
      'http://localhost:3000/api',
      'http://localhost./api',
      'http://sub.localhost/api',
      'http://printer.local/status',
      'http://metadata.internal/token',
      'http://127.0.0.1/admin',
      'http://127.0.0.2:8080/health',
      'http://0.0.0.0/',
      'http://10.0.0.1/internal',
      'http://172.16.0.1/internal',
      'http://192.168.1.1/router',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/admin',
      'http://[::ffff:127.0.0.1]/admin',
      'http://[fe80::1%25eth0]/admin',
      'http://2130706433/admin',
      'http://0x7f000001/admin',
      'https://admin:supersecret@example.com/private',
      'http://example.com/\u0000evil',
      'http://example.com\\@127.0.0.1',
      `https://example.com/${'a'.repeat(2100)}`,
    ]
    for (const bad of blockedUrls) {
      expect(() => parseSafeHttpUrl(bad), `expected block for ${bad}`).toThrow()
    }

    // URL credentials must be redacted in audit helper too
    const redacted = redactStringSecrets('https://admin:supersecret@example.com/x?api_key=abc123')
    expect(redacted).not.toContain('supersecret')
    expect(redacted).not.toContain('abc123')
    expect(redacted).toContain('[REDACTED]')

    const dir = makeTempDir('genoffice-br-root-')
    const outside = makeTempDir('genoffice-br-outside-')
    const tools = createBrowserTools({
      defaultSaveDir: () => dir,
      validateHost: async () => true,
      fetchPage: async () => ({
        finalUrl: 'http://127.0.0.1/secret',
        status: 200,
        contentType: 'text/html',
        body: '<h1>oops</h1>',
        bytes: 13,
      }),
      captureScreenshot: async () => Buffer.from('not-a-png'),
    })
    const byName = new Map(tools.map((t) => [t.name, t]))

    // Redirect bounce into loopback finalUrl is rejected
    await expect(
      byName.get('browser_open')!.handler({ url: 'https://example.com/bounce' }),
    ).rejects.toThrow(/blocked/i)

    // Invalid PNG buffer (too small and bad signature) rejected
    await expect(
      byName.get('browser_capture_screenshot')!.handler({
        url: 'https://example.com/bad-png',
        path: 'bad.png',
      }),
    ).rejects.toThrow(/buffer too small/i)
    const badSigTools = createBrowserTools({
      defaultSaveDir: () => dir,
      validateHost: async () => true,
      captureScreenshot: async () => Buffer.alloc(32, 0x41),
    })
    await expect(
      badSigTools.find((t) => t.name === 'browser_capture_screenshot')!.handler({
        url: 'https://example.com/bad-sig',
        path: 'bad-sig.png',
      }),
    ).rejects.toThrow(/signature/i)

    // Path traversal, outside root, ADS, wrong extension rejected
    for (const badPath of [
      '../escape.png',
      join(outside, 'escape.png'),
      'shot.png:stream',
      'shot\u0000.png',
      'CON.png',
      'LPT1.png',
      'shot.jpg',
    ]) {
      await expect(
        byName.get('browser_capture_screenshot')!.handler({
          url: 'https://example.com/ok',
          path: badPath,
        }),
      ).rejects.toThrow()
    }

    // Symlink escape rejected
    const linkPath = join(dir, 'sym.png')
    const outTarget = join(outside, 'sym-target.png')
    writeFileSync(outTarget, 'orig')
    let linked = false
    try {
      symlinkSync(outTarget, linkPath)
      linked = true
    } catch {
      // Skip if unprivileged symlinks disabled on Windows.
    }
    if (linked) {
      await expect(
        byName.get('browser_capture_screenshot')!.handler({
          url: 'https://example.com/ok',
          path: 'sym.png',
          overwrite: true,
        }),
      ).rejects.toThrow(/escapes/i)
    }

    // Oversized text extraction truncates cleanly without splitting surrogate pairs
    const huge = `<p>${'W'.repeat(100_000)}</p>`
    const extracted = extractSanitizedWebContent(huge, 'https://example.com/', 'text/html', 2000)
    expect(extracted.truncated).toBe(true)
    expect(extracted.text.length).toBeLessThanOrEqual(2000)

    // Nested tag reconstruction (shallow + deep >=5 layers), trailing whitespace in closing tag,
    // and entity-encoded javascript: href are stripped cleanly
    const bypassHtml =
      '<div><scr<script></script>ipt>alert(42)</script>Safe<a href="java&#x09;script:alert(1)">X</a></div>'
    const bypassExtracted = extractSanitizedWebContent(bypassHtml, 'https://example.com/')
    expect(bypassExtracted.text).not.toContain('alert(42)')
    expect(bypassExtracted.text).toContain('Safe')
    expect(bypassExtracted.links).toEqual([])

    const trailingWsHtml = '<div><script>alert(1)</script >Hello<style\n>body{}</style\t>World</div>'
    const trailingWsExtracted = extractSanitizedWebContent(trailingWsHtml, 'https://example.com/')
    expect(trailingWsExtracted.text).not.toContain('alert(1)')
    expect(trailingWsExtracted.text).not.toContain('body{}')
    expect(trailingWsExtracted.text).toContain('Hello')
    expect(trailingWsExtracted.text).toContain('World')

    // Deep symmetric nested smuggling (6 layers) is completely removed by the 32-pass fixed-point loop
    const deepSymmetric = `<div>${'<scr'.repeat(6)}<script></script>${'ipt></script>'.repeat(6)}Clean</div>`
    const deepSymExtracted = extractSanitizedWebContent(deepSymmetric, 'https://example.com/')
    expect(deepSymExtracted.text).toBe('Clean')

    // Unbalanced nested smuggling strips the script payload and leaves no closing bracket or tag
    const deepNested = `<div>${'<scr'.repeat(6)}<script></script>${'ipt>'.repeat(6)}alert(99)</script>Clean</div>`
    const deepExtracted = extractSanitizedWebContent(deepNested, 'https://example.com/')
    expect(deepExtracted.text).not.toContain('alert(99)')
    expect(deepExtracted.text).not.toContain('>')
    expect(deepExtracted.text).toContain('Clean')

    // Non-finite screenshot dimensions rejected; out-of-range finite dimensions clamped before hook
    let seenWidth: number | undefined
    let seenHeight: number | undefined
    const dimTools = createBrowserTools({
      defaultSaveDir: () => dir,
      validateHost: async () => true,
      captureScreenshot: async ({ width, height }) => {
        seenWidth = width
        seenHeight = height
        return fakePng(width ?? 640, height ?? 480)
      },
    })
    const dimShot = dimTools.find((t) => t.name === 'browser_capture_screenshot')!
    await expect(
      dimShot.handler({ url: 'https://example.com/dim', width: Number.NaN, height: 600 }),
    ).rejects.toThrow(/finite number/i)
    await dimShot.handler({ url: 'https://example.com/dim', width: 50, height: 999999, path: 'clamped.png' })
    expect(seenWidth).toBe(320)
    expect(seenHeight).toBe(4096)
  })

  it('T3: handles mid-flight AbortSignal cancellation with lock cleanup and recovery', async () => {
    const dir = makeTempDir()
    const store = createBrowserStore()
    let abortOnCapture: AbortController | null = null
    let shotCalls = 0
    const tools = createBrowserTools({
      defaultSaveDir: () => dir,
      store,
      validateHost: async () => true,
      fetchPage: async (url, { signal }) => {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 200)
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer)
              reject(new Error('fetch aborted'))
            },
            { once: true },
          )
        })
        return { finalUrl: url, status: 200, contentType: 'text/plain', body: 'ok', bytes: 2 }
      },
      captureScreenshot: async () => {
        shotCalls += 1
        if (shotCalls === 1 && abortOnCapture) abortOnCapture.abort()
        return fakePng(640, 480)
      },
    })
    const byName = new Map(tools.map((t) => [t.name, t]))

    // Abort during fetch
    const fetchAbort = new AbortController()
    setTimeout(() => fetchAbort.abort(), 20)
    await expect(
      byName.get('browser_open')!.handler(
        { url: 'https://example.com/slow' },
        { signal: fetchAbort.signal },
      ),
    ).rejects.toThrow(/abort/i)
    expect(store.hasActiveLock('url:https://example.com/slow')).toBe(false)

    // Mid-flight abort during screenshot capture cleans up lock and temp files
    abortOnCapture = new AbortController()
    await expect(
      byName.get('browser_capture_screenshot')!.handler(
        { url: 'https://example.com/shot', path: 'aborted.png' },
        { signal: abortOnCapture.signal },
      ),
    ).rejects.toThrow(/aborted/i)
    expect(store.hasActiveLock('shot:https://example.com/shot')).toBe(false)
    expect(existsSync(join(dir, 'aborted.png'))).toBe(false)
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([])

    // Subsequent screenshot recovers cleanly
    const recovered = (await byName.get('browser_capture_screenshot')!.handler({
      url: 'https://example.com/shot',
      path: 'recovered.png',
    })) as { path: string; bytes: number }
    expect(existsSync(recovered.path)).toBe(true)
    expect(recovered.bytes).toBeGreaterThan(24)
  })

  it('T4: enforces idempotency on repeated open/extract/screenshot requests', async () => {
    const dir = makeTempDir()
    const store = createBrowserStore()
    let fetchCalls = 0
    let shotCalls = 0
    const tools = createBrowserTools({
      defaultSaveDir: () => dir,
      store,
      validateHost: async () => true,
      fetchPage: async (url) => {
        fetchCalls += 1
        return {
          finalUrl: url,
          status: 200,
          contentType: 'text/html',
          body: SAMPLE_HTML,
          bytes: Buffer.byteLength(SAMPLE_HTML, 'utf8'),
        }
      },
      captureScreenshot: async () => {
        shotCalls += 1
        return fakePng(800, 600)
      },
    })
    const byName = new Map(tools.map((t) => [t.name, t]))

    const [o1, o2] = (await Promise.all([
      byName.get('browser_open')!.handler({ url: 'https://example.com/idem', requestId: 'op-1' }),
      byName.get('browser_open')!.handler({ url: 'https://example.com/idem', requestId: 'op-1' }),
    ])) as Array<{ deduplicated: boolean }>
    expect(fetchCalls).toBe(1)
    expect([o1, o2].filter((x) => !x.deduplicated)).toHaveLength(1)
    expect([o1, o2].filter((x) => x.deduplicated)).toHaveLength(1)

    const e1 = (await byName.get('browser_extract')!.handler({
      url: 'https://example.com/idem',
      requestId: 'ext-1',
    })) as { deduplicated: boolean; text: string }
    const e2 = (await byName.get('browser_extract')!.handler({
      url: 'https://example.com/idem',
      requestId: 'ext-1',
    })) as { deduplicated: boolean; text: string }
    expect(e1.deduplicated).toBe(false)
    expect(e2.deduplicated).toBe(true)
    expect(e2.text).toBe(e1.text)

    const s1 = (await byName.get('browser_capture_screenshot')!.handler({
      url: 'https://example.com/idem',
      path: 'idem.png',
      requestId: 'sh-1',
    })) as { deduplicated: boolean; sha256: string }
    const s2 = (await byName.get('browser_capture_screenshot')!.handler({
      url: 'https://example.com/idem',
      path: 'idem.png',
      requestId: 'sh-1',
    })) as { deduplicated: boolean; sha256: string }
    expect(shotCalls).toBe(1)
    expect(s1.deduplicated).toBe(false)
    expect(s2.deduplicated).toBe(true)
    expect(s2.sha256).toBe(s1.sha256)

    // Reusing requestId with different screenshot parameters throws conflict error
    await expect(
      byName.get('browser_capture_screenshot')!.handler({
        url: 'https://example.com/idem',
        path: 'different.png',
        requestId: 'sh-1',
      }),
    ).rejects.toThrow(/different screenshot parameters/i)
  })

  it('T5: integrates with McpServerService + McpAuditLog redacting URL credentials and enforcing 0o600', async () => {
    const dir = makeTempDir()
    const auditPath = join(dir, 'mcp-audit.json')
    const auditLog = new McpAuditLog({ approvalMode: 'mutating', approvalTimeoutMs: 500, persistPath: auditPath })
    const service = new McpServerService({
      port: 0,
      auditLog,
      tools: createBrowserTools({
        defaultSaveDir: () => dir,
        validateHost: async () => true,
        captureScreenshot: async () => fakePng(640, 480),
      }),
    })
    await service.start()
    const client = new Client({ name: 'ai-butler-browser', version: '1.0' })
    const transport = new StreamableHTTPClientTransport(new URL(`${service.getUrl()}/mcp`))
    try {
      await client.connect(transport)
      const list = await client.listTools()
      expect(list.tools.map((t) => t.name)).toEqual(
        expect.arrayContaining(['browser_open', 'browser_extract', 'browser_capture_screenshot']),
      )

      const callPromise = client.callTool({
        name: 'browser_capture_screenshot',
        arguments: { url: 'https://admin:pw-secret-999@example.com/dash?token=tok-888' },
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
      expect(persisted).not.toContain('pw-secret-999')
      expect(persisted).not.toContain('tok-888')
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
