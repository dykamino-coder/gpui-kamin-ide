// Transcript rows and attachments of Claude Code that draw no chat row, so none
// may take a render slot or count toward a segment badge.
import { expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { isVisibleAttachment, NON_RENDERING_ENTRY_TYPES } from './utils'

it.each([
  'session-owner', 'resume-head-vouch', 'repl-mode', // CLI 2.1.313-2.1.322
  'derived-from', 'data-flow-records', 'data-flow-incomplete', // CLI 2.1.323-2.1.327
])('draws nothing for an entry of type %s', type => {
  expect(NON_RENDERING_ENTRY_TYPES.has(type)).toBe(true)
})

it.each([
  'message_pdf_reads', 'widget_context_hint', 'claude_app_notice', 'file_unchanged', 'output_limit_note', // CLI 2.1.313-2.1.322
  'agent_ask_notice', 'linked_plugin_tools_note', 'plugin_note', 'tool_results_cut', // CLI 2.1.323-2.1.327
])('hides the attachment %s', kind => {
  expect(isVisibleAttachment({ type: 'attachment', uuid: kind, attachment: { type: kind } } as unknown as JsonlEntryData)).toBe(false)
})
