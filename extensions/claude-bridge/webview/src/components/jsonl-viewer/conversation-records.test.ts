import { describe, expect, it } from 'vitest'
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
