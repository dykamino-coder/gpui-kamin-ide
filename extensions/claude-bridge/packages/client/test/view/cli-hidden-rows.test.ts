// Transcript rows and attachments of Claude Code that draw no chat row, so none
// may take a render slot or count toward a segment badge.
import { expect, it } from 'vitest'
import { isVisibleAttachment, type ChatRow } from '../../chat-view.js'
import { NON_RENDERING_ENTRY_TYPES } from '../../transcript.js'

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
  expect(isVisibleAttachment({ type: 'attachment', uuid: kind, attachment: { type: kind } } as unknown as ChatRow)).toBe(false)
})

it.each([
  ['words', 'do it', true],
  ['words with a picture', [{ type: 'text', text: '[Image #1] look' }, { type: 'image', source: {} }], true], // CLI 2.1.354
  ['a picture alone', [{ type: 'image', source: {} }], true],
  ['blank words', '  ', false],
  ['blank blocks', [{ type: 'text', text: ' ' }], false],
  ['no prompt', undefined, false],
])('knows whether a message given to a running turn has %s', (_what, prompt, visible) => {
  const row = { type: 'attachment', uuid: 'q', attachment: { type: 'queued_command', prompt } }
  expect(isVisibleAttachment(row as unknown as ChatRow)).toBe(visible)
})
