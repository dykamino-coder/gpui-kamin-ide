import { beforeEach, describe, expect, it, vi } from 'vitest'

// The other engines' turns written into a codex thread as history items, with
// no turn run: a new thread is created holding them; a thread the chat returns
// to takes them from the session that has just opened it.

const holder = vi.hoisted(() => ({ host: null as unknown }))
vi.mock('../codex/codex-runtime', () => ({ codexRuntime: () => ({ host: async () => holder.host }) }))

import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import { CodexHost } from '../codex/codex-host'
import { FakeCodexProcess } from '../codex/fixtures/fake-process'
import type { LogItem } from '../conversation/unified-log'
import { codexContinuation, codexItems } from './codex-continuation'

const entry = (uuid: string, type: 'user' | 'assistant', content: string | ContentBlock[], extra = {}) =>
  ({ type, uuid, parentUuid: null, message: { role: type, content }, ...extra }) as JsonlEntry

/** A conversation as the unified log holds it after Claude and Gemini turns. */
function conversation(): LogItem[] {
  const entries: JsonlEntry[] = [
    entry('u1', 'user', 'Read the notes.\n\n<bridge-context>\nhidden history\n</bridge-context>'),
    entry('a0', 'assistant', [{ type: 'thinking', thinking: 'Claude reasoning, signed for Claude' }]),
    entry('a1', 'assistant', [
      { type: 'text', text: 'Reading.' },
      { type: 'tool_use', id: 'toolu_1', name: 'mcp__user-tools__Read', input: { file_path: '/w/notes.md' } },
    ]),
    entry('u2', 'user', [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'FALCON' }] }]),
    entry('a2', 'assistant', 'The notes say FALCON.'),
    entry('g1', 'assistant', [{ type: 'tool_use', id: 'step:4', name: 'view_file', input: { AbsolutePath: '/w/a' } }], {
      engine: 'antigravity',
    }),
    entry('g2', 'user', [{ type: 'tool_result', tool_use_id: 'step:4', content: 'alpha' }], { engine: 'antigravity' }),
    entry('g3', 'assistant', [{ type: 'tool_use', id: 'step:9', name: 'mcp_bridge_Bash', input: { command: 'ls' } }]),
  ]
  return entries.map((e, i) => ({ entry: e, offset: i, end: i + 1 }))
}

function setup(extra: Record<string, (p: any) => unknown> = {}) {
  const proc = new FakeCodexProcess({
    'thread/start': () => ({ thread: { id: 'seeded-1', model: 'gpt-6', cwd: '/s', path: null }, model: 'gpt-6' }),
    'thread/resume': (p) => ({ thread: { id: p.threadId, model: 'gpt-6', cwd: '/s', path: null }, model: 'gpt-6' }),
    'thread/inject_items': () => ({}),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
    ...extra,
  })
  const host = new CodexHost(proc)
  holder.host = host
  return { proc, host }
}

const target = { engine: 'codex' as const, nativeId: 'thread-1', settingsDir: '/s', model: 'gpt-6' }
const context = { conversationId: 'c', log: '' }

describe('codex thread history of the other engines turns', () => {
  beforeEach(() => {
    holder.host = null
  })

  it('gives codex the conversation as its own items: messages, gateway calls under its names, full results', () => {
    expect(codexItems(conversation())).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Read the notes.' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Reading.' }] },
      {
        type: 'function_call',
        name: 'mcp__bridge__Read',
        arguments: '{"file_path":"/w/notes.md"}',
        call_id: 'toolu_1',
      },
      { type: 'function_call_output', call_id: 'toolu_1', output: 'FALCON' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The notes say FALCON.' }] },
      // A tool codex does not have: told as text; the cut call is gone.
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '[tool view_file] {"AbsolutePath":"/w/a"}' }],
      },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '[view_file result] alpha' }] },
    ])
  })

  it('writes into the thread the joining session has open, before its first turn, without running one', async () => {
    const { proc, host } = setup()
    host.attach('thread-1', { onNotification() {}, onExit() {} })
    expect(await codexContinuation.syncOpen!(target, conversation(), context)).toEqual({ kind: 'delivered' })
    expect(proc.requests('thread/inject_items')).toEqual([{ threadId: 'thread-1', items: codexItems(conversation()) }])
    // The session keeps it: no resume or unsubscribe of its thread, no turn.
    expect(proc.requests('thread/resume')).toEqual([])
    expect(proc.requests('thread/unsubscribe')).toEqual([])
    expect(proc.requests('turn/start')).toEqual([])
    expect(codexContinuation.sync).toBeUndefined()
  })

  it('never writes into a thread no session holds', async () => {
    const { proc } = setup()
    expect(await codexContinuation.syncOpen!(target, conversation(), context)).toMatchObject({
      kind: 'fallback',
      reason: 'native_sync_failed',
    })
    expect(proc.requests('thread/inject_items')).toEqual([])
  })

  it('an app-server without the method fails the write', async () => {
    const { host } = setup({
      'thread/inject_items': () => {
        throw new Error('thread/inject_items not implemented')
      },
    })
    host.attach('thread-1', { onNotification() {}, onExit() {} })
    await expect(codexContinuation.syncOpen!(target, conversation(), context)).rejects.toThrow('inject_items')
  })
  it('a chat codex never ran in starts from a new thread holding the conversation', async () => {
    const { proc } = setup()
    const { nativeId: _n, ...fresh } = target
    expect(await codexContinuation.seed!(fresh, conversation(), context)).toEqual({
      kind: 'seeded',
      nativeId: 'seeded-1',
    })
    expect(proc.requests('thread/start')).toEqual([
      { model: 'gpt-6', cwd: '/s', approvalPolicy: 'never', sandbox: 'read-only' },
    ])
    expect(proc.requests('thread/inject_items')[0].threadId).toBe('seeded-1')
    expect(proc.requests('thread/unsubscribe')).toEqual([{ threadId: 'seeded-1' }])
  })
})
