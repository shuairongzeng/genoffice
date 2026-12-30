import { describe, expect, it, vi } from 'vitest'
import { createDocsSkill } from '../src/renderer/ai/docs-skill'
import {
  SCOPE_EDIT_ERROR,
  SCOPE_OFF_TOOLS,
  SCOPE_TOOL_ERROR,
  runScopedTool,
} from '../src/renderer/ai/selection-scope'
import {
  aiScopeRange,
  clearAiScope,
  setAiScope,
} from '../src/renderer/editor/ai-scope-guard'
import type { Editor } from '@tiptap/core'

function makeFakeEditor(blocks: string[]) {
  const nodes = blocks.map((text, i) => ({
    text,
    nodeSize: text.length + 2,
    offset: blocks.slice(0, i).reduce((sum, b) => sum + b.length + 2, 0),
  }))
  const doc = {
    childCount: nodes.length,
    forEach: (cb: (node: { nodeSize: number }, offset: number) => void) => {
      for (const n of nodes) cb({ nodeSize: n.nodeSize }, n.offset)
    },
  }
  const storage = { aiScopeGuard: { range: null as { from: number; to: number } | null, enforcing: false, blocked: 0 } }
  return {
    state: { doc },
    storage,
  } as unknown as Editor
}

describe('Docs AI scope guard & selection-only policy (#3164)', () => {
  it('sets, clears, and rejects invalid/out-of-range/deleted block indices cleanly', () => {
    const editor = makeFakeEditor(['Alpha', 'Beta', 'Gamma'])
    setAiScope(editor, 1, 1)
    expect(aiScopeRange(editor)).toEqual({ from: 7, to: 13 })

    // Invalid / collapsed / out-of-range / deleted block ranges clear the scope cleanly
    setAiScope(editor, -1, 1)
    expect(aiScopeRange(editor)).toBeNull()
    setAiScope(editor, 2, 1)
    expect(aiScopeRange(editor)).toBeNull()
    setAiScope(editor, 5, 6)
    expect(aiScopeRange(editor)).toBeNull()
    setAiScope(editor, Number.NaN, 1)
    expect(aiScopeRange(editor)).toBeNull()

    setAiScope(editor, 0, 2)
    expect(aiScopeRange(editor)).not.toBeNull()
    clearAiScope(editor)
    expect(aiScopeRange(editor)).toBeNull()
  })

  it('refuses out-of-body tools and restores enforcing=false on sync/async throw', async () => {
    const editor = makeFakeEditor(['Alpha', 'Beta'])
    setAiScope(editor, 0, 0)
    for (const toolName of ['write_document', 'set_header_footer', 'set_watermark', 'delete_note']) {
      expect(SCOPE_OFF_TOOLS.has(toolName)).toBe(true)
      const res = await runScopedTool(
        editor,
        { id: '1', name: toolName, input: {} },
        vi.fn(),
      )
      expect(res.isError).toBe(true)
      expect(res.output).toBe(SCOPE_TOOL_ERROR)
    }

    // Simulated blocked edit without changing doc returns SCOPE_EDIT_ERROR and resets enforcing
    const blockedRes = await runScopedTool(editor, { id: '2', name: 'edit_blocks', input: {} }, () => {
      expect(editor.storage.aiScopeGuard.enforcing).toBe(true)
      editor.storage.aiScopeGuard.blocked += 1
      return { output: 'ok', isError: false, mutated: true, summary: 'edit' }
    })
    expect(editor.storage.aiScopeGuard.enforcing).toBe(false)
    expect(blockedRes.isError).toBe(true)
    expect(blockedRes.output).toBe(SCOPE_EDIT_ERROR)

    // Throwing tool still resets enforcing=false
    expect(() =>
      runScopedTool(editor, { id: '3', name: 'edit_blocks', input: {} }, () => {
        throw new Error('boom')
      }),
    ).toThrow('boom')
    expect(editor.storage.aiScopeGuard.enforcing).toBe(false)

    await expect(
      runScopedTool(editor, { id: '4', name: 'edit_blocks', input: {} }, async () => {
        throw new Error('async boom')
      }),
    ).rejects.toThrow('async boom')
    expect(editor.storage.aiScopeGuard.enforcing).toBe(false)
  })

  it('fails closed for non-read tools when scoped with a null/deleted/cleared range', async () => {
    const editor = makeFakeEditor(['Alpha', 'Beta'])
    clearAiScope(editor)
    expect(aiScopeRange(editor)).toBeNull()

    const writeFn = vi.fn(() => ({ output: 'edited', isError: false, mutated: true, summary: 'ok' }))
    const blocked = await runScopedTool(editor, { id: 'w1', name: 'edit_blocks', input: {} }, writeFn)
    expect(blocked.isError).toBe(true)
    expect(blocked.output).toBe(SCOPE_EDIT_ERROR)
    expect(writeFn).not.toHaveBeenCalled()

    const readFn = vi.fn(() => ({ output: 'ok', isError: false, mutated: false, summary: 'read' }))
    const allowed = await runScopedTool(editor, { id: 'r1', name: 'read_blocks', input: {} }, readFn)
    expect(allowed.isError).toBe(false)
    expect(readFn).toHaveBeenCalledTimes(1)

    expect(typeof createDocsSkill).toBe('function')
    expect(SCOPE_OFF_TOOLS.has('set_page_setup')).toBe(true)
  })
})
