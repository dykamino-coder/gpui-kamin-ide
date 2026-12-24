import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { portableTurns } from '../conversation/portable-turns'
import { GATE_TRACE, loadTrace, notifications, threadByPrompt } from './fixtures/load'
import { CodexEventNormalizer } from './normalize'
import { CodexTranscriptProjector, type CodexTranscriptEntry } from './transcript'

const trace = loadTrace(GATE_TRACE)
const threads = threadByPrompt(trace)

function transcriptFor(threadId: string): CodexTranscriptEntry[] {
  const normalizer = new CodexEventNormalizer(() => 0)
  const projector = new CodexTranscriptProjector('/work/ws')
  projector.project({ kind: 'session.started', threadId, at: 0, engine: 'codex', model: 'gpt-5.5', resumed: false })
  return notifications(trace)
    .filter((f) => f.params?.threadId === threadId)
    .flatMap((f) => normalizer.normalize(f.method, f.params, f.emittedAtMs))
    .flatMap((e) => projector.project(e))
}

describe('CodexTranscriptProjector', () => {
  it('writes the recorded turn as a linked Bridge transcript marked engine=codex', () => {
    const all = transcriptFor(threads['probe-a']!)
    const bookkeeping = (e: { subtype?: string }) => e.subtype === 'api_usage' || e.subtype === 'engine_context'
    const entries = all.filter((e) => !bookkeeping(e))
    // Usage and context lines hang off the chain: each points at a chat entry, none is a parent.
    const usage = all.filter((e) => e.subtype === 'api_usage')
    expect(usage.length).toBeGreaterThan(0)
    expect(all.filter((e) => e.subtype === 'engine_context')).toHaveLength(usage.length)
    const uuids = new Set(entries.map((e) => e.uuid))
    for (const u of all.filter(bookkeeping)) {
      expect(uuids.has(u.parentUuid!)).toBe(true)
      expect(all.some((e) => e.parentUuid === u.uuid)).toBe(false)
      expect(u.engine).toBe('codex')
    }
    for (const u of usage) expect(u.model).toBe('gpt-5.5')
    expect(entries.map((e) => [e.type, (e.message?.content as any)?.[0]?.type ?? 'text'])).toEqual([
      ['user', 'text'],
      ['assistant', 'tool_use'],
      ['user', 'tool_result'],
      ['assistant', 'thinking'],
      ['assistant', 'text'],
    ])
    expect(
      entries.every((e) => e.engine === 'codex' && e.sessionId === threads['probe-a'] && e.cwd === '/work/ws'),
    ).toBe(true)
    // One chain: each entry points at the previous one.
    entries.forEach((e, i) => expect(e.parentUuid).toBe(i === 0 ? null : entries[i - 1]!.uuid))
    expect(new Set(entries.map((e) => e.uuid)).size).toBe(entries.length)
    const [, toolUse, toolResult, , text] = entries
    const use = (toolUse!.message!.content as any[])[0]
    expect(use).toMatchObject({ type: 'tool_use', name: 'mcp__bridge__Read', input: { path: 'a.txt' } })
    expect((toolResult!.message!.content as any[])[0]).toEqual({
      type: 'tool_result',
      tool_use_id: use.id,
      content: [{ type: 'text', text: 'MCP-OK Read' }],
    })
    expect(text!.message).toMatchObject({
      role: 'assistant',
      model: 'gpt-5.5',
      content: [{ type: 'text', text: 'all done' }],
    })
    expect(entries[0]!.message).toEqual({ role: 'user', content: 'probe-a' })
    expect(entries.every((e) => !Number.isNaN(Date.parse(e.timestamp!)))).toBe(true)
  })

  const base = { threadId: 't', at: 0 }
  const project = (...events: AgentEvent[]) => {
    const p = new CodexTranscriptProjector()
    return events.flatMap((e) => p.project(e))
  }

  it('preserves notice ancestry across every reply/resume ordering without making notices model turns', () => {
    const messages: AgentEvent[] = [
      { ...base, kind: 'message.user', id: 'u1', turnId: 't1', text: 'remember 42' },
      { ...base, kind: 'message.assistant', id: 'a1', turnId: 't1', text: 'remembered' },
      { ...base, kind: 'message.user', id: 'u2', turnId: 't2', text: 'still there?' },
    ]
    // Every placement of the ordered restart/recovered pair among the turns,
    // including equal timestamps, and every point at which a new binding seeds
    // its projector from the persisted chain. No scheduling or clock assumptions.
    for (let stopped = 0; stopped <= messages.length; stopped++) {
      for (let recovered = stopped; recovered <= messages.length; recovered++) {
        const events: AgentEvent[] = []
        for (let slot = 0; slot <= messages.length; slot++) {
          if (slot === stopped) events.push({ ...base, kind: 'notice', level: 'warning', message: 'stopped' })
          if (slot === recovered) events.push({ ...base, kind: 'notice', level: 'warning', message: 'recovered' })
          if (slot < messages.length) events.push(messages[slot]!)
        }
        for (let resume = 0; resume <= events.length; resume++) {
          let projector = new CodexTranscriptProjector('/work/ws')
          const entries: CodexTranscriptEntry[] = []
          events.forEach((event, index) => {
            if (index === resume) projector = new CodexTranscriptProjector('/work/ws', entries.at(-1)?.uuid)
            entries.push(...projector.project(event))
          })
          entries.forEach((entry, index) => {
            expect(entry.parentUuid).toBe(index === 0 ? null : entries[index - 1]!.uuid)
          })
          expect(new Set(entries.map((entry) => entry.uuid)).size).toBe(entries.length)
          expect(entries.filter((entry) => entry.type === 'system').map((entry) => entry.content)).toEqual([
            'stopped',
            'recovered',
          ])
          const items = entries.map((entry, offset) => ({ entry, offset, end: offset + 1 }))
          for (const target of ['claude', 'codex', 'antigravity'] as const) {
            expect(portableTurns(items, target).map((turn) => turn.entry?.uuid)).toEqual(['u1', 'a1', 'u2'])
          }
        }
      }
    }
  })

  // codex app-server reports a turn-failing error twice: an `error`
  // notification (willRetry false), then turn/completed failed carrying the
  // same TurnError (bespoke_event_handling.rs handle_error_notification).
  it('shows a turn error once when codex reports it as an error notice and as the failed turn', () => {
    const normalizer = new CodexEventNormalizer(() => 0)
    const projector = new CodexTranscriptProjector('/work/ws')
    const limit = 'You have hit your usage limit.'
    const raw = (turnId: string, message: string, completedMessage = message) => [
      normalizer.normalize('error', { threadId: 't', turnId, willRetry: false, error: { message } }, 1),
      normalizer.normalize(
        'turn/completed',
        { threadId: 't', turn: { id: turnId, status: 'failed', items: [], error: { message: completedMessage } } },
        2,
      ),
    ]
    const events = [...raw('a', limit), ...raw('b', 'first failure', 'last failure')].flat()
    const entries = events.flatMap((e) => projector.project(e))
    expect(entries.map((e) => [e.turnId, e.level, e.content])).toEqual([
      ['a', 'error', limit],
      ['b', 'error', 'first failure'],
      ['b', 'error', 'last failure'],
    ])
    expect(
      events.filter((e) => e.kind === 'turn.completed').map((e) => 'errorReported' in e && e.errorReported),
    ).toEqual([true, false])
  })

  it('marks failures, interrupts, compaction and reroutes as system entries', () => {
    const entries = project(
      { ...base, kind: 'model.rerouted', turnId: 'u', from: 'a', to: 'b', reason: 'capacity' },
      { ...base, kind: 'context.compaction', turnId: 'u', id: 'c1', trigger: 'manual' },
      { ...base, kind: 'turn.completed', turnId: 'u', status: 'interrupted' },
      { ...base, kind: 'turn.completed', turnId: 'v', status: 'failed', error: { message: 'usage limit reached' } },
      { ...base, kind: 'turn.completed', turnId: 'w', status: 'completed' },
      { ...base, kind: 'notice', level: 'error', message: 'retrying', willRetry: true },
      { ...base, kind: 'item.unsupported', turnId: 'w', itemType: 'plan' },
    )
    expect(entries.map((e) => [e.type, e.subtype, e.level, e.content, e.interruptedByUser])).toEqual([
      ['system', undefined, 'info', 'Model rerouted from a to b (capacity)', undefined],
      ['system', 'compact_boundary', 'info', 'Conversation compacted', undefined],
      ['system', undefined, 'info', 'Interrupted by user', true],
      ['system', undefined, 'error', 'usage limit reached', undefined],
      ['system', undefined, 'warning', 'Unsupported codex item: plan', undefined],
    ])
    expect(entries[1]!.compactMetadata).toEqual({ trigger: 'manual', contextExport: 'unavailable' })
  })

  it('keeps the engine setup warnings out of the chat and a warning inside a turn in it', () => {
    const normalizer = new CodexEventNormalizer(() => 0)
    const projector = new CodexTranscriptProjector('/work/ws')
    projector.project({
      kind: 'session.started',
      threadId: 't',
      at: 0,
      engine: 'codex',
      model: 'gpt-5.5',
      resumed: true,
    })
    const unstable =
      'Under-development features enabled: mcp_tool_list_changed. Under-development features are incomplete and may behave unpredictably.'
    const rows = [
      ['warning', { threadId: 't', message: unstable }], // at thread resume, before any turn
      ['configWarning', { summary: 'Error parsing rules; custom rules not applied.' }],
      ['deprecationNotice', { summary: 'a setting is deprecated' }],
      ['turn/started', { threadId: 't', turn: { id: 'u' } }],
      ['warning', { threadId: 't', message: 'Model is under heavy load' }],
    ] as const
    const entries = rows
      .flatMap(([method, params]) => normalizer.normalize(method, params))
      .flatMap((e) => projector.project(e))
    expect(entries.filter((e) => e.type === 'system').map((e) => e.content)).toEqual(['Model is under heavy load'])
  })

  it('renders web search as WebSearch, commandExecution as Bash, and failed tools with their error', () => {
    const tool = { source: 'builtin', name: 'web_search' } as const
    const [use] = project({
      ...base,
      kind: 'tool.completed',
      id: 's',
      turnId: 'u',
      tool,
      input: { query: 'q' },
      status: 'completed',
      output: [],
    })
    expect((use!.message!.content as any[])[0]).toMatchObject({ name: 'WebSearch', input: { query: 'q' } })
    const [bashUse] = project({
      ...base,
      kind: 'tool.completed',
      id: 'c',
      turnId: 'u',
      tool: { source: 'builtin', name: 'command' },
      input: { command: 'ls -la' },
      status: 'completed',
      output: [{ type: 'text', text: 'total 0' }],
    })
    expect((bashUse!.message!.content as any[])[0]).toMatchObject({ name: 'Bash', input: { command: 'ls -la' } })
    const [, result] = project({
      ...base,
      kind: 'tool.completed',
      id: 'x',
      turnId: 'u',
      tool: { source: 'mcp', server: 'bridge_interactive', name: 'AskUserQuestion' },
      input: 'raw',
      status: 'failed',
      output: [],
      error: 'cancelled',
    })
    expect((result!.message!.content as any[])[0]).toMatchObject({
      is_error: true,
      content: [{ type: 'text', text: 'Error: cancelled' }],
    })
  })

  it('a failed call without a reason keeps its output and adds no bare status line', () => {
    const [, result] = project({
      ...base,
      kind: 'tool.completed',
      id: 'p',
      turnId: 'u',
      tool: { source: 'mcp', server: 'user-tools', name: 'PowerShell' },
      input: { command: 'Write-Output a; Get-ChildItem missing -ErrorAction Ignore' },
      status: 'failed',
      output: [{ type: 'text', text: 'Exit code 1\na' }],
    })
    expect((result!.message!.content as any[])[0]).toMatchObject({
      is_error: true,
      content: [{ type: 'text', text: 'Exit code 1\na' }],
    })
  })

  it('preserves user images, reasoning duration and turn error details for chat parity', () => {
    const entries = project(
      {
        ...base,
        kind: 'message.user',
        id: 'u-img',
        turnId: 'u',
        text: 'look',
        media: [{ type: 'image', url: 'data:image/png;base64,aGVsbG8=' }],
      },
      { ...base, kind: 'reasoning', id: 'r1', turnId: 'u', summary: ['pondering'], content: [], durationMs: 4200 },
      {
        ...base,
        kind: 'turn.completed',
        turnId: 'u',
        status: 'failed',
        error: { message: 'rate limited', details: 'retry after 30s' },
      },
    )
    expect(entries[0]!.message?.content).toEqual([
      { type: 'text', text: 'look' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
    ])
    expect(entries[1]!.thinkingDurationMs).toBe(4200)
    expect(entries[2]!.content).toBe('rate limited\nretry after 30s')
  })

  it("keeps an image Codex names by its file as the picture itself, never the file's path", () => {
    // app-server UserInput::localImage {type, path} (codex/protocol.ts): the
    // normalizer passes the path on as the image's url.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-img-'))
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const shot = path.join(dir, 'shot.png')
    fs.writeFileSync(shot, png)
    const [user, tool] = project(
      {
        ...base,
        kind: 'message.user',
        id: 'u-local',
        turnId: 'u',
        text: 'look',
        media: [
          { type: 'image', url: shot },
          { type: 'image', url: path.join(dir, 'gone.png') },
          { type: 'image', url: 'https://example.invalid/pixel.png' },
        ],
      },
      {
        ...base,
        kind: 'tool.completed',
        id: 'view',
        turnId: 'u',
        tool: { source: 'dynamic', name: 'view' },
        input: {},
        status: 'completed',
        output: [{ type: 'image', url: shot }],
      },
    ).filter((e) => e.type === 'user')
    const picture = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } }
    expect(user!.message?.content).toEqual([
      { type: 'text', text: 'look' },
      picture,
      { type: 'text', text: '[Image unavailable: gone.png]' },
      { type: 'text', text: '[Image not loaded: https://example.invalid/pixel.png]' },
    ])
    expect((tool!.message?.content as { content: unknown }[])[0]!.content).toEqual([picture])
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('records a response usage split into Claude usage fields without moving the chain', () => {
    const tokens = (input: number, cached: number, write: number, output: number, reasoning: number) => ({
      inputTokens: input,
      cachedInputTokens: cached,
      cacheWriteInputTokens: write,
      outputTokens: output,
      reasoningOutputTokens: reasoning,
      totalTokens: input + output,
    })
    const p = new CodexTranscriptProjector()
    p.setModel('gpt-5.5')
    const [user] = p.project({ ...base, kind: 'message.user', id: 'q', turnId: 'u', text: 'hi' } as AgentEvent)
    const [usage] = p.project({
      ...base,
      kind: 'usage',
      turnId: 'u',
      last: tokens(1000, 600, 100, 50, 20),
      total: tokens(3000, 0, 0, 70, 0),
      contextWindow: 258000,
    } as AgentEvent)
    const [reply] = p.project({ ...base, kind: 'message.assistant', id: 'a', turnId: 'u', text: 'ok' } as AgentEvent)
    expect(usage).toMatchObject({
      type: 'system',
      subtype: 'api_usage',
      uuid: 'usage:u:3070',
      parentUuid: user!.uuid,
      model: 'gpt-5.5',
      contextWindow: 258000,
      usage: {
        input_tokens: 300,
        cache_read_input_tokens: 600,
        cache_creation_input_tokens: 100,
        output_tokens: 50,
        reasoning_output_tokens: 20,
      },
    })
    expect(reply!.parentUuid).toBe(user!.uuid)
  })

  it('skips empty reasoning and transport-only events', () => {
    expect(
      project(
        { ...base, kind: 'reasoning', id: 'r', turnId: 'u', summary: [], content: [] },
        { ...base, kind: 'message.assistant.delta', id: 'm', turnId: 'u', delta: 'x' },
        { ...base, kind: 'usage', turnId: 'u', total: {} as any, last: {} as any, contextWindow: null },
        { ...base, kind: 'turn.started', turnId: 'u' },
      ),
    ).toEqual([])
  })
})
