import type { AgentToolCall, ToolExecution } from '@genoffice/agent-core'
import { t } from '../i18n/locale'

/**
 * "Selection only" PDF runs (#3164): the request is limited to the user's
 * selection, a text selection or a dragged region, so the agent changes
 * nothing outside the pages it covers.
 *
 * Tools that act on one page take a `page`; they run only on the selected
 * pages. These act on the whole document or file, or on a pending block
 * addressed by id whose page cannot be checked, and are not offered.
 */
export const SCOPE_OFF_TOOLS: ReadonlySet<string> = new Set([
  'apply_ops',
  'find_sensitive_info',
  'edit_inserted_text',
  'move_inserted_text',
  'delete_inserted_text',
  'delete_markup',
  'delete_note',
  'reply_note',
  'edit_note',
  'set_watermark',
  'set_header_footer',
  'insert_blank_page',
  'set_page_size',
  'crop_pages',
  'extract_pages',
  'split_pdf',
  'split_pages',
  'merge_pages',
  'replace_pages',
])

const READ_TOOLS: ReadonlySet<string> = new Set([
  'search_text',
  'read_pages',
  'read_annotations',
  'list_form_fields',
  'list_page_images',
  'list_inserted_text',
  'get_outline',
  'image_search',
  'generate_image',
  'create_document',
])

export const SCOPE_TOOL_ERROR =
  'Nothing was changed: this request is limited to the user’s selection, and this tool changes the document beyond it. Make the change on the selected page, or tell the user to turn off "Selection only" for it.'

export const scopePageError = (first: number, last: number): string =>
  `Nothing was changed: this request is limited to the user’s selection on ${
    last > first ? `pages ${first}-${last}` : `page ${first}`
  }; edits on other pages are refused.`

const refused = (output: string): ToolExecution => ({
  output,
  isError: true,
  mutated: false,
  summary: t('aiSumScopeBlocked'),
})

/**
 * The refusal for a tool call of a scoped run, or null when it may run.
 * `first`..`last` are the selection's original page numbers (1-based).
 */
export function scopeRefusal(
  call: AgentToolCall,
  first: number,
  last: number,
): ToolExecution | null {
  if (SCOPE_OFF_TOOLS.has(call.name)) return refused(SCOPE_TOOL_ERROR)
  if (READ_TOOLS.has(call.name)) return null
  const page = Number(call.input.page)
  if (!Number.isInteger(page) || page < first || page > last) {
    return refused(scopePageError(first, last))
  }
  return null
}
