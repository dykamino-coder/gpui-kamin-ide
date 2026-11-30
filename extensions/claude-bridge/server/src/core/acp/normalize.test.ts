import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '../../shared/agent-events'
import type { AcpEvent } from './events'
import { AcpEventNormalizer, MAX_RAW_CHARS, MAX_RAW_DEPTH, boundRaw } from './normalize'

const S = 'sess_1'
const live = { sessionId: S, replay: false }
const text = (t: string) => ({ type: 'text' as const, text: t })

function run(events: AcpEvent[], options: ConstructorParameters<typeof AcpEventNormalizer>[0] = {}) {
  const n = new AcpEventNormalizer({ nonce: 'n', now: () => 0, ...options })
  const out: AgentEvent[] = []
  n.prompt(S, [text('hi')], (e) => out.push(e))
  for (const e of events) n.normalize(e, (x) => out.push(x))
  return out
}

describe('AcpEventNormalizer', () => {
  it('streams chunks as deltas and closes each message into one item', () => {
    const out = run([
      { ...live, kind: 'thought', content: text('think ') },
      { ...live, kind: 'thought', content: text('more') },
      { ...live, kind: 'message', role: 'agent', messageId: 'm1', content: text('Hel') },
      { ...live, kind: 'message', role: 'agent', messageId: 'm1', content: text('lo') },
      { ...live, kind: 'message', role: 'agent', messageId: 'm2', content: text('Bye') },
      { kind: 'turn.ended', sessionId: S, stopReason: 'end_turn' },
    ])
    expect(out.map((e) => e.kind)).toEqual([
      'turn.started',
      'message.user',
      'reasoning.delta',
      'reasoning.delta',
      'reasoning',
      'message.assistant.delta',
      'message.assistant.delta',
      'message.assistant',
      'message.assistant.delta',
      'message.assistant',
      'turn.completed',
    ])
    const finals = out.filter((e) => e.kind === 'message.assistant' || e.kind === 'reasoning')
    expect(finals).toMatchObject([{ content: ['think more'] }, { text: 'Hello' }, { text: 'Bye' }])
    // Deltas and their final item share the id; every item id is distinct.
    const hello = out.filter((e) => 'id' in e && e.id === (finals[1] as { id: string }).id)
    expect(hello.map((e) => e.kind)).toEqual([
      'message.assistant.delta',
      'message.assistant.delta',
      'message.assistant',
    ])
    const turnId = (out[0] as { turnId: string }).turnId
    expect(out.every((e) => !('turnId' in e) || e.turnId === turnId)).toBe(true)
    expect(out.at(-1)).toMatchObject({ kind: 'turn.completed', status: 'completed' })
  })

  it('pairs a tool call with its result and closes open calls on cancel as failed', () => {
    const out = run([
      {
        ...live,
        kind: 'tool.started',
        toolCallId: 'call_1',
        title: 'Read',
        toolKind: 'read',
        status: 'pending',
        input: { path: 'a' },
      },
      {
        ...live,
        kind: 'tool.updated',
        toolCallId: 'call_1',
        status: 'completed',
        content: [
          { type: 'content', content: text('file body') },
          { type: 'diff', path: '/x' },
        ],
      },
      { ...live, kind: 'tool.started', toolCallId: 'call_2', title: 'Run', toolKind: 'execute', status: 'pending' },
      { kind: 'turn.ended', sessionId: S, stopReason: 'cancelled' },
    ])
    const done = out.filter((e) => e.kind === 'tool.completed')
    expect(done).toMatchObject([
      {
        id: 'n:call_1',
        tool: { source: 'builtin', name: 'read' },
        input: { path: 'a' },
        status: 'completed',
        output: [
          { type: 'text', text: 'file body' },
          { type: 'text', text: 'Edited /x' },
        ],
      },
      { id: 'n:call_2', status: 'failed', error: 'cancelled' },
    ])
    expect(out.at(-1)).toMatchObject({ kind: 'turn.completed', status: 'interrupted' })
  })

  it('maps a plan, a refusal notice and the agent exit', () => {
    const out = run([
      { ...live, kind: 'plan', entries: [{ content: 'step', priority: 'high', status: 'in_progress' }] },
      { kind: 'turn.ended', sessionId: S, stopReason: 'refusal' },
      { kind: 'agent.exited', code: 1, signal: null },
    ])
    expect(out.find((e) => e.kind === 'plan')).toMatchObject({ entries: [{ content: 'step', status: 'in_progress' }] })
    expect(out.find((e) => e.kind === 'notice')).toMatchObject({ level: 'warning' })
    // No turn was open at exit, so no session is reported as exited twice.
    expect(out.filter((e) => e.kind === 'session.exited')).toHaveLength(0)
  })

  it('reports the agent exit for a session in a turn, closing its open tool', () => {
    const out = run([
      { ...live, kind: 'tool.started', toolCallId: 'c', title: '', toolKind: 'other', status: 'pending' },
      { kind: 'agent.exited', code: 3, signal: null },
    ])
    expect(out.filter((e) => e.kind === 'tool.completed')).toMatchObject([{ status: 'failed', error: 'agent exited' }])
    expect(out.at(-1)).toMatchObject({ kind: 'session.exited', threadId: S, code: 3 })
  })

  it('skips replayed history unless asked, and maps replayed user turns when asked', () => {
    const replay = { sessionId: S, replay: true }
    const history: AcpEvent[] = [
      { ...replay, kind: 'message', role: 'user', content: text('earlier question') },
      { ...replay, kind: 'message', role: 'agent', content: text('earlier answer') },
    ]
    expect(run(history).map((e) => e.kind)).toEqual(['turn.started', 'message.user'])
    const mapped = run(history, { mapReplay: true }).filter(
      (e) => e.kind.startsWith('message.') && !e.kind.endsWith('delta'),
    )
    expect(mapped).toMatchObject([{ text: 'hi' }, { kind: 'message.user', text: 'earlier question' }])
  })

  it('ignores live user chunks: the prompt is recorded once', () => {
    const out = run([{ ...live, kind: 'message', role: 'user', content: text('hi') }])
    expect(out.filter((e) => e.kind === 'message.user')).toHaveLength(1)
  })

  it('bounds raw agent data by depth and size without recursion', () => {
    let deep: unknown = 'leaf'
    for (let i = 0; i < 100_000; i++) deep = { d: deep }
    expect(boundRaw(deep)).toBe(`[omitted: nested deeper than ${MAX_RAW_DEPTH} levels]`)
    const big = boundRaw({ s: 'x'.repeat(MAX_RAW_CHARS) }) as string
    expect(typeof big).toBe('string')
    expect(big).toContain('[truncated')
    const ok = { a: [1, { b: 'c' }] }
    expect(boundRaw(ok)).toBe(ok)
    const out = run([
      {
        ...live,
        kind: 'tool.started',
        toolCallId: 'd',
        title: '',
        toolKind: 'other',
        status: 'completed',
        input: deep,
      },
    ])
    expect(out.find((e) => e.kind === 'tool.completed')).toMatchObject({ input: expect.stringContaining('omitted') })
  })
})
