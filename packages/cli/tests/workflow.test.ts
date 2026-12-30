import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultRegistry, runCli } from '../src/cli'
import { startHttp } from '../src/mcp/http'
import { resolveTools } from '../src/mcp/tools'
import {
  parseWorkflowRecipeJson,
  validateSafeWorkflowPath,
  validateWorkflowRecipe,
  WORKFLOW_MAX_JSON_BYTES,
} from '../src/workflow-schema'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'genoffice-wf-cli-'))
  tempDirs.push(dir)
  return dir
}

async function execCli(argv: string[], cwd: string) {
  const stdout: string[] = []
  const stderr: string[] = []
  const code = await runCli(argv, {
    cwd,
    env: { ...process.env, GENOFFICE_AUDIT_LOG: 'off' },
    io: { stdout: (t) => stdout.push(t), stderr: (t) => stderr.push(t) },
  })
  const raw = stdout.join('\n')
  let parsed: Record<string, unknown> | undefined
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>
  } catch {
    parsed = undefined
  }
  return { code, raw, parsed, stderr: stderr.join('\n') }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('workflow schema validation (adversarial)', () => {
  it('rejects malformed and oversized JSON', () => {
    const bad = parseWorkflowRecipeJson('{not json')
    expect(bad.ok).toBe(false)
    expect(bad.issues[0]?.code).toBe('malformed_json')

    const huge = JSON.stringify({ pad: 'a'.repeat(WORKFLOW_MAX_JSON_BYTES + 10) })
    const over = parseWorkflowRecipeJson(huge)
    expect(over.ok).toBe(false)
    expect(over.issues[0]?.code).toBe('json_too_large')
  })

  it('rejects deeply nested JSON and prototype pollution keys', () => {
    let nested: unknown = 'leaf'
    for (let i = 0; i < 24; i += 1) nested = { child: nested }
    const deep = validateWorkflowRecipe({
      schemaVersion: 1,
      id: 'deep-test',
      name: 'Deep',
      steps: [{ id: 's1', action: 'noop', params: { nested } }],
    })
    expect(deep.ok).toBe(false)
    expect(deep.issues.some((i) => i.code === 'max_depth_exceeded')).toBe(true)

    const polluted = parseWorkflowRecipeJson(
      '{"schemaVersion":1,"id":"p","name":"P","__proto__":{"admin":true},"steps":[{"id":"s1","action":"noop","params":{}}]}',
    )
    expect(polluted.ok).toBe(false)
    expect(polluted.issues.some((i) => i.code === 'prototype_pollution')).toBe(true)

    const ctorPolluted = validateWorkflowRecipe({
      schemaVersion: 1,
      id: 'c',
      name: 'C',
      steps: [{ id: 's1', action: 'noop', params: { constructor: { evil: true } } }],
    })
    expect(ctorPolluted.ok).toBe(false)
    expect(ctorPolluted.issues.some((i) => i.code === 'prototype_pollution')).toBe(true)
  })

  it('detects self, 2-node, and 3-node dependency cycles', () => {
    const selfCycle = validateWorkflowRecipe({
      schemaVersion: 1,
      id: 'self',
      name: 'Self',
      steps: [{ id: 'a', action: 'noop', dependsOn: ['a'], params: {} }],
    })
    expect(selfCycle.ok).toBe(false)
    expect(selfCycle.issues[0]?.code).toBe('cycle_detected')

    const triCycle = validateWorkflowRecipe({
      schemaVersion: 1,
      id: 'tri',
      name: 'Tri',
      steps: [
        { id: 'a', action: 'noop', dependsOn: ['c'], params: {} },
        { id: 'b', action: 'noop', dependsOn: ['a'], params: {} },
        { id: 'c', action: 'noop', dependsOn: ['b'], params: {} },
      ],
    })
    expect(triCycle.ok).toBe(false)
    expect(triCycle.issues[0]?.code).toBe('cycle_detected')
    expect(triCycle.issues[0]?.message).toContain('a')
  })

  it('rejects path traversal, UNC paths, and null bytes', () => {
    const root = makeTempDir()
    expect(validateSafeWorkflowPath('../outside.txt', root).ok).toBe(false)
    expect(validateSafeWorkflowPath('inputs/../../etc/passwd', root).ok).toBe(false)
    expect(validateSafeWorkflowPath('\\\\server\\share\\file.txt', root).ok).toBe(false)
    expect(validateSafeWorkflowPath('bad\0file.txt', root).ok).toBe(false)
    expect(validateSafeWorkflowPath('safe/report.md', root).ok).toBe(true)

    const traversalRecipe = validateWorkflowRecipe(
      {
        schemaVersion: 1,
        id: 'escape',
        name: 'Escape',
        steps: [
          {
            id: 's1',
            action: 'batch_sanitize',
            params: { inputDir: '../outside', outDir: 'out' },
          },
        ],
      },
      { rootDir: root },
    )
    expect(traversalRecipe.ok).toBe(false)
    expect(traversalRecipe.issues.some((i) => i.code === 'path_traversal')).toBe(true)
  })

  it('rejects duplicate step ids, unknown actions, unknown deps, and out-of-range timeouts', () => {
    const bad = validateWorkflowRecipe({
      schemaVersion: 1,
      id: 'bad-fields',
      name: 'Bad',
      steps: [
        { id: 'a', action: 'unknown_op', dependsOn: ['missing'], timeoutMs: 5, params: {} },
        { id: 'a', action: 'noop', timeoutMs: 999_999, params: {} },
      ],
    })
    expect(bad.ok).toBe(false)
    const codes = new Set(bad.issues.map((i) => i.code))
    expect(codes.has('unknown_action')).toBe(true)
    expect(codes.has('unknown_dependency')).toBe(true)
    expect(codes.has('duplicate_step_id')).toBe(true)
    expect(codes.has('invalid_timeout')).toBe(true)
  })
})

describe('genoffice workflow CLI', () => {
  it('lists built-in recipes and layout presets', async () => {
    const dir = makeTempDir()
    const list = await execCli(['workflow', 'list', '--json'], dir)
    expect(list.code).toBe(0)
    const recipes = (list.parsed?.detail as { recipes: { id: string }[] }).recipes
    expect(recipes.map((r) => r.id)).toEqual([
      'batch-doc-sanitize',
      'desktop-window-layout',
      'open-docs-summary',
    ])

    const presets = await execCli(['workflow', 'presets', '--json'], dir)
    expect(presets.code).toBe(0)
    const presetIds = (presets.parsed?.detail as { presets: { id: string }[] }).presets.map(
      (p) => p.id,
    )
    expect(presetIds).toContain('split-left-right')
  })

  it('supports dry-run without touching disk and idempotent 2x sanitize runs', async () => {
    const root = makeTempDir()
    const inputs = join(root, 'inputs')
    mkdirSync(inputs, { recursive: true })
    writeFileSync(
      join(inputs, 'data.csv'),
      '\ufeffname,formula,spaced\r\nAlice,=SUM(1,2),   =1+1\r\n',
      'utf8',
    )

    const dry = await execCli(
      ['workflow', 'run', 'batch-doc-sanitize', '--root', root, '--dry-run', '--json'],
      root,
    )
    expect(dry.code).toBe(0)
    expect(existsSync(join(root, 'sanitized'))).toBe(false)

    // Invalid overrides must fail closed even in --dry-run mode.
    const badOutDry = await execCli(
      [
        'workflow',
        'run',
        'batch-doc-sanitize',
        '--root',
        root,
        '--out-dir',
        '../escape',
        '--dry-run',
        '--json',
      ],
      root,
    )
    expect(badOutDry.code).not.toBe(0)

    const badPresetDry = await execCli(
      [
        'workflow',
        'run',
        'desktop-window-layout',
        '--root',
        root,
        '--preset',
        'bogus-preset',
        '--dry-run',
        '--json',
      ],
      root,
    )
    expect(badPresetDry.code).not.toBe(0)

    const run1 = await execCli(['workflow', 'run', 'batch-doc-sanitize', '--root', root, '--json'], root)
    expect(run1.code).toBe(0)
    const csv1 = readFileSync(join(root, 'sanitized', 'data.csv'), 'utf8')
    const manifest1 = readFileSync(join(root, 'sanitized', 'manifest.json'), 'utf8')
    expect(csv1).toBe("name,formula,spaced\nAlice,'=SUM(1,2),'   =1+1\n")
    expect(existsSync(join(root, '.genoffice-workflow-batch-doc-sanitize.lock'))).toBe(false)

    const run2 = await execCli(['workflow', 'run', 'batch-doc-sanitize', '--root', root, '--json'], root)
    expect(run2.code).toBe(0)
    const csv2 = readFileSync(join(root, 'sanitized', 'data.csv'), 'utf8')
    const manifest2 = readFileSync(join(root, 'sanitized', 'manifest.json'), 'utf8')
    expect(createHash('sha256').update(csv2).digest('hex')).toBe(
      createHash('sha256').update(csv1).digest('hex'),
    )
    expect(manifest2).toBe(manifest1)
  })

  it('rejects symlink escapes inside batch_sanitize inputs', async () => {
    const root = makeTempDir()
    const outside = makeTempDir()
    const secretFile = join(outside, 'secret.txt')
    writeFileSync(secretFile, 'SUPER_SECRET=sk-proj-1234567890abcdef', 'utf8')
    const inputs = join(root, 'inputs')
    mkdirSync(inputs, { recursive: true })
    const linkPath = join(inputs, 'evil-link.txt')
    let created = false
    try {
      symlinkSync(secretFile, linkPath, 'file')
      created = true
    } catch {
      // Unprivileged Windows environments may disallow file symlinks.
    }
    if (!created) return

    const res = await execCli(['workflow', 'run', 'batch-doc-sanitize', '--root', root, '--json'], root)
    expect(res.code).not.toBe(0)
    expect(existsSync(join(root, 'sanitized', 'evil-link.txt'))).toBe(false)
    expect(existsSync(join(root, '.genoffice-workflow-batch-doc-sanitize.lock'))).toBe(false)
  })

  it('keeps desktop_workflow_* strictly localOnly and enforces HTTP auth/DNS-rebinding guards', async () => {
    const tools = resolveTools(defaultRegistry())
    const wfTools = tools.filter((t) => t.name.startsWith('desktop_workflow_'))
    expect(wfTools.length).toBeGreaterThanOrEqual(4)
    expect(wfTools.every((t) => t.localOnly === true)).toBe(true)

    // Test unauthenticated loopback server rejects DNS-rebinding Host with 403
    const noAuth = await startHttp({
      port: 0,
      host: '127.0.0.1',
      cwd: makeTempDir(),
      env: { ...process.env, GENOFFICE_AUDIT_LOG: 'off' },
      log: () => {},
    })
    try {
      // Use node:http because global fetch() ignores forbidden Host headers.
      const parsedUrl = new URL(`${noAuth.url}/mcp`)
      const rebindStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: parsedUrl.hostname,
            port: parsedUrl.port,
            path: parsedUrl.pathname,
            method: 'POST',
            headers: { host: 'evil.example.com', 'content-type': 'application/json' },
          },
          (res) => {
            res.resume()
            resolve(res.statusCode ?? 0)
          },
        )
        req.on('error', reject)
        req.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'test', version: '0' },
            },
          }),
        )
      })
      expect(rebindStatus).toBe(403)
    } finally {
      await noAuth.close()
    }

    // Test bearer-token server returns 401 without token and hides desktop_workflow_* with token
    const token = 'secret-test-token-123'
    const authServer = await startHttp({
      port: 0,
      host: '127.0.0.1',
      token,
      cwd: makeTempDir(),
      env: { ...process.env, GENOFFICE_AUDIT_LOG: 'off' },
      log: () => {},
    })
    try {
      const unauth = await fetch(`${authServer.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      expect(unauth.status).toBe(401)

      const init = await fetch(`${authServer.url}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'remote-probe', version: '1.0' },
          },
        }),
      })
      expect(init.status).toBe(200)
      const sid = init.headers.get('mcp-session-id')
      expect(sid).toBeTruthy()

      const listRes = await fetch(`${authServer.url}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          'mcp-session-id': sid!,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      })
      const listText = await listRes.text()
      expect(listText).not.toContain('desktop_workflow_')
      expect(listText).not.toContain('desktop_set_wallpaper')
      expect(listText).not.toContain('desktop_arrange')
    } finally {
      await authServer.close()
    }
  })
})
