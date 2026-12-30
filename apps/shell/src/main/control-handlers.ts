import { existsSync } from 'node:fs'
import type { WebContents } from 'electron'
import type {
  ControlReply,
  ControlRequest,
  ControlTarget,
  RendererControlReply,
  RendererControlRequest,
} from '@genoffice/cli/control-protocol'
import type { TabKind } from '../shared/tabs-api'

export interface ControlHost {
  reveal(): void
  openDocument(path: string): boolean
  activateTab(id: string): void
  findTab(path: string): { id: string; kind: TabKind; webContents: WebContents } | undefined
  /** ms to keep asking a renderer that has not loaded its document yet */
  readyTimeoutMs?: number
}

const TARGET_KIND_BY_TAB: Partial<Record<TabKind, ControlTarget['kind']>> = {
  slides: 'slide',
  docs: 'block',
  sheets: 'range',
  pdf: 'page',
}

/**
 * Tab kinds whose renderer answers a text target today. Renderers that never
 * install `window.__genofficeControl` (markdown, html) would otherwise burn
 * the whole ready-timeout polling for a jump that cannot come; a kind joining
 * this set is a renderer-side change only.
 */
const TEXT_TARGET_TABS = new Set<TabKind>(['docs', 'sheets', 'pdf'])

/**
 * Runs one CLI control request against the open tabs. Renderers register
 * `window.__genofficeControl`; the shell evaluates it through the debugger
 * channel, so no preload surface grows and an unloaded document simply
 * answers `not_ready` until its file is in.
 */
export function controlHandler(host: ControlHost): (req: ControlRequest) => Promise<ControlReply> {
  return async (req) => {
    // the desktop domain is served by desktop-control.ts; this handler owns the
    // document-spot commands, which always carry a path
    if (req.cmd === 'desktop') {
      return fail('unsupported', `the desktop action "${req.action}" is not a document command`)
    }
    if (!existsSync(req.path)) {
      return fail('file_not_found', `file not found: ${req.path}`)
    }
    if (req.cmd === 'open') {
      host.reveal()
      // the tab lookup resolves links and casing; the raw-path route would open a twin tab
      const existing = host.findTab(req.path)
      if (existing) host.activateTab(existing.id)
      else if (!host.openDocument(req.path)) {
        return fail('unsupported', `GenOffice cannot open ${req.path}`)
      }
      if (!req.target) return { ok: true, result: { opened: req.path } }
      const tab = existing ?? host.findTab(req.path)
      if (!tab) return fail('file_not_open_in_gui', `no editor tab is showing ${req.path}`)
      // a text target is universal: any editor with a find can answer it; the
      // structural kinds stay matched to the tab's app
      if (req.target.kind !== 'text') {
        const expected = TARGET_KIND_BY_TAB[tab.kind]
        if (expected !== req.target.kind) {
          return fail('unsupported', `a ${tab.kind} tab takes a --${flagFor(expected)} target`, {
            supported: expected ? [flagFor(expected)] : [],
          })
        }
      }
      return ask(tab.webContents, { cmd: 'goto', target: req.target }, host.readyTimeoutMs)
    }
    const tab = host.findTab(req.path)
    if (!tab) {
      return fail('file_not_open_in_gui', `GenOffice does not have ${req.path} open`, {
        suggestion: `genoffice open ${req.path}`,
      })
    }
    return ask(tab.webContents, { cmd: 'selection' }, host.readyTimeoutMs)
  }
}

function flagFor(kind: ControlTarget['kind'] | undefined): string {
  switch (kind) {
    case 'slide':
      return 'slide'
    case 'block':
      return 'block'
    case 'range':
      return 'range'
    case 'page':
      return 'page'
    case 'text':
      return 'text'
    default:
      return 'target'
  }
}

/**
 * The search deep link's second half (issue #56): the caller has just opened
 * (or focused) the file's tab; this reveals the first text match in it. The
 * ask loop already carries the "renderer not loaded yet" window, so a fresh
 * tab's reveal waits for its document like `genoffice open --page` does.
 * Fire-and-forget by design: the open is the user's action, the reveal is
 * best-effort on top — a miss or a timeout degrades to today's behavior
 * (the file is open, at the top), never to a dialog.
 */
export function openDocumentAtText(
  host: Pick<ControlHost, 'findTab' | 'readyTimeoutMs'>,
  path: string,
  text: string,
): void {
  if (!text.trim()) return
  void (async () => {
    const tab = host.findTab(path)
    // nothing opened (unsupported type) or the app's renderer has no find
    // surface wired into the control hook — nothing to reveal, silently
    if (!tab || !TEXT_TARGET_TABS.has(tab.kind)) return
    await ask(tab.webContents, { cmd: 'goto', target: { kind: 'text', text } }, host.readyTimeoutMs)
  })()
}

function fail(
  reason: Extract<ControlReply, { ok: false }>['error']['reason'],
  message: string,
  detail?: Record<string, unknown>,
): ControlReply {
  return { ok: false, error: { reason, message, ...(detail ? { detail } : {}) } }
}

/** Validate an optional `{ page?: number }` payload coming across renderer IPC. */
export function parseOpenPage(opts: unknown): number | undefined {
  if (!opts || typeof opts !== 'object') return undefined
  const raw = (opts as { page?: unknown }).page
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) return undefined
  return raw
}

/**
 * Ask an open editor view to jump to a control target (e.g. a 1-based PDF page),
 * reusing the same `window.__genofficeControl` hook as `genoffice open --page`.
 */
export async function gotoTabTarget(
  wc: WebContents,
  target: ControlTarget,
  readyTimeoutMs?: number,
): Promise<ControlReply> {
  return ask(wc, { cmd: 'goto', target }, readyTimeoutMs)
}

async function ask(
  wc: WebContents,
  request: RendererControlRequest,
  readyTimeoutMs = 20_000,
): Promise<ControlReply> {
  const deadline = Date.now() + readyTimeoutMs
  for (;;) {
    if (wc.isDestroyed()) {
      return fail('app_unavailable', 'the editor tab was closed before it finished loading')
    }
    const reply = await evaluateControl(wc, request)
    if (reply.status === 'ok') return { ok: true, result: reply.result }
    if (reply.status === 'error') return { ok: false, error: reply.error }
    if (Date.now() > deadline) {
      return fail('app_unavailable', 'the editor did not finish loading the document in time')
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

async function evaluateControl(
  wc: WebContents,
  request: RendererControlRequest,
): Promise<RendererControlReply> {
  if (wc.isDestroyed() || wc.isLoading()) return { status: 'not_ready' }
  const script = `(async () => {
    const handler = window.__genofficeControl
    if (typeof handler !== 'function') return { status: 'not_ready' }
    try {
      return await handler(${JSON.stringify(request)})
    } catch (err) {
      return { status: 'error', error: { reason: 'app_unavailable', message: String(err && err.message || err) } }
    }
  })()`
  try {
    const reply = (await wc.executeJavaScript(script, true)) as RendererControlReply | undefined
    return reply && typeof reply === 'object' && 'status' in reply ? reply : { status: 'not_ready' }
  } catch {
    return { status: 'not_ready' }
  }
}
