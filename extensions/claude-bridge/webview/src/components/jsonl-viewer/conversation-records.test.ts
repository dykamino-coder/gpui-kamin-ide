import { describe, expect, it } from 'vitest'
import { compactSummaryText } from './entry-draws'
import type { JsonlEntryData } from '../../types/jsonl'
import { isPromptRow } from './turn-step-rows'
import { conversationRecordKind, isConversationMessage, type ConversationRecord } from '@kamin/bridge-contracts/conversation-records'

const cases: [string, ConversationRecord, string, boolean][] = [
  ['human', { type: 'user', message: { content: 'Please inspect this file' } }, 'human', true],
  // Claude CLI writes every Bridge-delivered prompt with this origin; the 1.0.183 candidate hid them.
  ['bridge-delivered', { type: 'user', origin: { kind: 'plugin', name: 'kamin-bridge', asUser: true }, message: { content: 'Name three colors' } } as ConversationRecord, 'human', true],
  ['plugin text', { type: 'user', origin: { kind: 'plugin', name: 'other' }, message: { content: 'From a plugin' } } as ConversationRecord, 'system', false],
  ['main agent', { type: 'assistant', message: { content: [{ type: 'text', text: 'Progress report' }] } }, 'assistant', true],
  ['API error', { type: 'assistant', isApiErrorMessage: true, message: { content: 'Try again' } }, 'assistant', false],
  ['synthetic notice', { type: 'assistant', message: { model: '<synthetic>', content: 'Try again' } }, 'assistant', false],
  ['thought', { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'Consider the result' }] } }, 'thought', false],
  ['tool call', { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read' }] } }, 'tool', false],
  ['tool result', { type: 'user', message: { content: [{ type: 'tool_result', content: 'Result' }] } }, 'tool', false],
  ['task', { type: 'user', message: { content: 'MCP task abc123 (user-tools/PowerShell) failed.' } }, 'task', false],
  ['queued prompt', { type: 'attachment', attachment: { type: 'queued_command', prompt: 'Please continue' } }, 'human', true],
  ['queued task', { type: 'attachment', attachment: { type: 'queued_command', prompt: 'MCP task abc123 (user-tools/PowerShell) completed.' } }, 'task', false],
  ['teammate', { type: 'user', message: { content: '<teammate-message teammate_id="helper">Ready</teammate-message>' } }, 'teammate', false],
  // Delivered while a turn runs: Claude CLI 2.1.317+ files the message as an attachment and
  // names its sender there, not on the row. It drew as the user's own bubble.
  ['agent message in a running turn', { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true,
    origin: { kind: 'peer', from: 'reviewer', name: 'reviewer' }, prompt: '<agent-message from="reviewer">\nReview done\n</agent-message>' } }, 'teammate', false],
  ['agent message after a turn', { type: 'user', isMeta: true, origin: { kind: 'peer', from: 'reviewer' },
    message: { content: 'Another Claude session sent a message:\n<agent-message from="reviewer">\nReview done\n</agent-message>\n\nNote' } } as ConversationRecord, 'teammate', false],
  ['peer without a known tag', { type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'peer' }, prompt: 'Review done' } }, 'teammate', false],
  ['agent message by its text', { type: 'user', message: { content: '<agent-message from="reviewer">Review done</agent-message>' } }, 'teammate', false],
  ['queued Bridge prompt', { type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'plugin', asUser: true }, prompt: 'Please continue' } }, 'human', true],
  ['queued channel text', { type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'channel' }, prompt: 'From a channel' } }, 'system', false],
  ['wake notice', { type: 'user', message: { content: '<wake reason="thread-activity">\nNew activity\n</wake>' } }, 'system', false],
  ['relayed text', { type: 'user', message: { content: '[session] <relay from="thread">\nHello\n</relay>' } }, 'system', false],
  ['plugin monitor', { type: 'user', message: { content: '<plugin-monitor-notification>\nplugin: a\nline: "x"\n</plugin-monitor-notification>\n\n<bridge-context>note</bridge-context>' } }, 'system', false],
  ['plugin monitor the CLI wrapped as a paste', { type: 'user', origin: { kind: 'human' }, message: { content: '<pasted_content id="41">\n<plugin-monitor-notification>\nplugin: a\n</plugin-monitor-notification>\n</pasted_content id="41">' } } as ConversationRecord, 'system', false],
  ['service text the user pasted', { type: 'user', message: { content: '<pasted_content id="41">\n<wake>\nWhat is this?\n</wake>\n</pasted_content id="41">' } }, 'human', true],
  ['shell output', { type: 'user', message: { content: '<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>' } }, 'system', false],
  ['shell command', { type: 'user', message: { content: '<bash-input>ls</bash-input>' } }, 'human', true],
  ['question about a tag', { type: 'user', message: { content: '<channel>news</channel>\nWhy does this feed fail?' } }, 'human', true],
  ['side agent', { type: 'assistant', agentId: 'helper', message: { content: 'Ready' } }, 'teammate', false],
  ['hook', { type: 'system', content: 'Hook complete' }, 'system', false],
  ['reminder', { type: 'attachment', attachment: { type: 'todo' } }, 'system', false],
  ['model context', { type: 'user', message: { content: '<system-reminder>Context only</system-reminder>' } }, 'system', false],
  ['question', { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion' }] } }, 'action', false],
  ['permission', { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'ExitPlanMode' }] } }, 'action', false],
]

describe.each(['claude', 'codex', 'antigravity'])('%s conversation classifier', engine => {
  it.each(cases)('%s', (_name, record, kind, counted) => {
    const entry = { ...record, engine }
    expect(conversationRecordKind(entry)).toBe(kind)
    expect(isConversationMessage(entry)).toBe(counted)
    expect(isPromptRow(entry as JsonlEntryData)).toBe(kind === 'human')
  })
})

it.each(['system-reminder', 'tools-used-before-summary'])('shows a compaction summary without the CLI note in <%s>', (tag) => {
  const lead = 'This session is being continued from a previous conversation.'
  const summary = 'Summary:\n1. The user asked about `<system-reminder>x</system-reminder>`.'
  const entry = { type: 'user', isCompactSummary: true, message: { content: `${lead}\n\n<${tag}>\nBash, Edit\n</${tag}>\n${summary}` } }
  expect(compactSummaryText(entry as never)).toBe(`${lead}\n\n${summary}`)
})
