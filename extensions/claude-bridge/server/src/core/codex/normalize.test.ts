import { describe, expect, it } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { GATE_TRACE, loadTrace, notifications, threadByPrompt } from './fixtures/load'
import { CodexEventNormalizer } from './normalize'

const trace = loadTrace(GATE_TRACE)
const threads = threadByPrompt(trace)

function eventsFor(threadId: string): AgentEvent[] {
  const n = new CodexEventNormalizer(() => 0)
  return notifications(trace)
    .filter((f) => f.params?.threadId === threadId)
    .flatMap((f) => n.normalize(f.method, f.params, f.emittedAtMs))
}

const at = 1_000
const n = () => new CodexEventNormalizer(() => at)
const item = (completed: boolean, item: Record<string, unknown>) =>
  [
    completed ? 'item/completed' : 'item/started',
    { threadId: 't', turnId: 'u', item, [completed ? 'completedAtMs' : 'startedAtMs']: 5 },
  ] as const

describe(`CodexEventNormalizer on the recorded ${GATE_TRACE} gate trace`, () => {
  it('records a lockdown that starts threads without config warnings', () => {
    // 0.168+ warns on every thread when config.toml still sets the deprecated
    // `features.multi_agent`; the chat would show it as a notice.
    const methods = notifications(trace).map((f) => f.method)
    expect(methods).not.toContain('configWarning')
    expect(methods).not.toContain('warning')
  })

  it(`replays the root-turn and item lifecycle fields recorded in ${GATE_TRACE}`, () => {
    const frames = notifications(trace)
    const turns = frames.filter((f) => f.method === 'turn/started')
    expect(turns).toHaveLength(3)
    for (const { params } of turns) expect(params.turn.rootTurnId).toBe(params.turn.id)
    const completed = frames.filter((f) => f.method === 'item/completed')
    expect(completed.length).toBeGreaterThan(0)
    for (const { method, params, emittedAtMs } of completed) {
      expect(params.item.startedAtMs).toBeTypeOf('number')
      expect(params.item.completedAtMs).toBe(params.completedAtMs)
      const events = n().normalize(method, params, emittedAtMs)
      for (const event of events) expect(event.at).toBe(params.completedAtMs)
    }
  })

  it('projects a direct-tool turn: refusals stay invisible, MCP call, reasoning, streamed text, usage', () => {
    const events = eventsFor(threads['probe-a']!)
    const kinds = events.map((e) => e.kind)
    expect(kinds[0]).toBe('turn.started')
    expect(kinds.at(-1)).toBe('turn.completed')
    expect(events.find((e) => e.kind === 'message.user')).toMatchObject({ text: 'probe-a' })
    // exec_command/shell/apply_patch were refused inside codex: no tool item reached Bridge.
    const tools = events.filter((e) => e.kind === 'tool.started' || e.kind === 'tool.completed')
    expect(tools.map((e) => e.kind)).toEqual(['tool.started', 'tool.completed'])
    expect(tools[1]).toMatchObject({
      tool: { source: 'mcp', server: 'bridge', name: 'Read' },
      input: { path: 'a.txt' },
      status: 'completed',
      output: [{ type: 'text', text: 'MCP-OK Read' }],
    })
    expect(events.find((e) => e.kind === 'reasoning')).toMatchObject({ summary: ['Thinking about it'] })
    expect(events.filter((e) => e.kind === 'reasoning.delta').map((e: any) => e.delta)).toEqual(['Thinking about it'])
    const deltas = events.filter((e) => e.kind === 'message.assistant.delta')
    expect(deltas.map((e: any) => e.delta).join('')).toBe('all done')
    expect(events.find((e) => e.kind === 'message.assistant')).toMatchObject({ text: 'all done', id: deltas[0]!.id })
    const usage = events.filter((e) => e.kind === 'usage')
    expect(usage.length).toBeGreaterThan(0)
    expect(usage.at(-1)).toMatchObject({ last: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } })
    expect(events.find((e) => e.kind === 'turn.completed')).toMatchObject({ status: 'completed' })
    expect(events.every((e) => e.threadId === threads['probe-a'] && typeof e.at === 'number' && e.at > 0)).toBe(true)
  })

  it('surfaces MCP calls made from code-mode JavaScript as ordinary tool events', () => {
    const events = eventsFor(threads['probe-c']!)
    expect(events.filter((e) => e.kind === 'tool.completed')).toEqual([
      expect.objectContaining({ tool: { source: 'mcp', server: 'bridge', name: 'Read' }, input: { path: 'c.txt' } }),
    ])
    expect(events.some((e) => e.kind === 'item.unsupported')).toBe(false)
  })

  it('keeps interleaved parallel threads apart by thread id', () => {
    const b = eventsFor(threads['probe-b']!)
    expect(b.filter((e) => e.kind === 'tool.completed').map((e: any) => e.tool.name)).toEqual(['Bash'])
    expect(b.find((e) => e.kind === 'message.assistant')).toMatchObject({ text: 'b done' })
  })

  it('ignores account- and server-level notifications', () => {
    const quiet = n()
    for (const method of [
      'account/rateLimits/updated',
      'remoteControl/status/changed',
      'mcpServer/startupStatus/updated',
      'thread/status/changed',
      'thread/started',
    ]) {
      expect(quiet.normalize(method, { threadId: 't' })).toEqual([])
    }
  })
})

describe('CodexEventNormalizer edge cases', () => {
  it('maps failed and interrupted turns with their error', () => {
    const failed = n().normalize('turn/completed', {
      threadId: 't',
      turn: {
        id: 'u',
        status: 'failed',
        error: { message: 'usage limit', additionalDetails: 'try later', codexErrorInfo: null },
        durationMs: 9,
      },
    })
    expect(failed).toEqual([
      {
        threadId: 't',
        at,
        kind: 'turn.completed',
        turnId: 'u',
        status: 'failed',
        error: { message: 'usage limit', details: 'try later' },
        durationMs: 9,
      },
    ])
    expect(
      n().normalize('turn/completed', { threadId: 't', turn: { id: 'u', status: 'interrupted', error: null } }),
    ).toEqual([expect.objectContaining({ status: 'interrupted' })])
  })

  it('uses the frame emittedAtMs, else item lifecycle timestamps, else the clock', () => {
    expect(n().normalize('turn/started', { threadId: 't', turn: { id: 'u' } }, 42)[0]!.at).toBe(42)
    expect(n().normalize(...item(true, { type: 'agentMessage', id: 'm', text: 'x' }))[0]!.at).toBe(5)
    expect(n().normalize('turn/started', { threadId: 't', turn: { id: 'u' } })[0]!.at).toBe(at)
  })

  it('maps compaction from the item and ignores the deprecated thread/compacted twin', () => {
    expect(n().normalize(...item(true, { type: 'contextCompaction', id: 'c1' }))).toEqual([
      expect.objectContaining({ kind: 'context.compaction', id: 'c1', turnId: 'u' }),
    ])
    // Its start is the compaction's own start (PreCompact of an auto compaction).
    expect(n().normalize(...item(false, { type: 'contextCompaction', id: 'c1' }))).toEqual([
      expect.objectContaining({ kind: 'context.compacting', id: 'c1', turnId: 'u' }),
    ])
    expect(n().normalize('thread/compacted', { threadId: 't', turnId: 'u' })).toEqual([])
  })

  it('maps errors, warnings and model reroutes', () => {
    expect(
      n().normalize('error', { threadId: 't', turnId: 'u', willRetry: true, error: { message: 'stream lost' } }),
    ).toEqual([
      expect.objectContaining({ kind: 'notice', level: 'error', message: 'stream lost', willRetry: true, turnId: 'u' }),
    ])
    expect(n().normalize('warning', { threadId: null, message: 'heads up' })).toEqual([
      expect.objectContaining({ kind: 'notice', level: 'warning', message: 'heads up' }),
    ])
    expect(
      n().normalize('model/rerouted', { threadId: 't', turnId: 'u', fromModel: 'a', toModel: 'b', reason: 'capacity' }),
    ).toEqual([expect.objectContaining({ kind: 'model.rerouted', from: 'a', to: 'b', reason: 'capacity' })])
  })

  it('maps MCP failures, images and dynamic tools', () => {
    const [failed] = n().normalize(
      ...item(true, {
        type: 'mcpToolCall',
        id: 'x',
        server: 'bridge',
        tool: 'Bash',
        status: 'failed',
        arguments: {},
        result: null,
        error: { message: 'denied' },
        durationMs: 3,
      }),
    )
    expect(failed).toMatchObject({
      kind: 'tool.completed',
      status: 'failed',
      error: 'denied',
      output: [],
      durationMs: 3,
    })
    const [image] = n().normalize(
      ...item(true, {
        type: 'mcpToolCall',
        id: 'y',
        server: 'bridge',
        tool: 'Read',
        status: 'completed',
        arguments: {},
        result: {
          content: [
            { type: 'image', data: 'AAA', mimeType: 'image/jpeg' },
            { type: 'resource', uri: 'x' },
          ],
        },
        error: null,
      }),
    )
    expect(image).toMatchObject({
      output: [
        { type: 'image', url: 'data:image/jpeg;base64,AAA' },
        { type: 'json', value: { type: 'resource', uri: 'x' } },
      ],
    })
    const [dyn] = n().normalize(
      ...item(true, {
        type: 'dynamicToolCall',
        id: 'z',
        namespace: null,
        tool: 'probe',
        arguments: { a: 1 },
        status: 'completed',
        contentItems: [{ type: 'inputText', text: 'ok' }],
        success: false,
      }),
    )
    expect(dyn).toMatchObject({
      tool: { source: 'dynamic', name: 'probe' },
      status: 'failed',
      output: [{ type: 'text', text: 'ok' }],
    })
  })

  it('keeps a built-in command visible (declined) if one ever appears', () => {
    const [started] = n().normalize(
      ...item(false, { type: 'commandExecution', id: 'k', command: 'rm -rf /', status: 'inProgress' }),
    )
    expect(started).toMatchObject({
      kind: 'tool.started',
      tool: { source: 'builtin', name: 'command' },
      input: { command: 'rm -rf /' },
    })
    const [done] = n().normalize(
      ...item(true, {
        type: 'commandExecution',
        id: 'k',
        command: 'rm -rf /',
        status: 'declined',
        aggregatedOutput: null,
      }),
    )
    expect(done).toMatchObject({ kind: 'tool.completed', status: 'declined', output: [] })
  })

  it('maps provider-side web search as a built-in tool', () => {
    const search = {
      type: 'webSearch',
      id: 'w',
      query: 'kamin',
      action: { type: 'search', query: 'kamin', queries: null },
    }
    expect(n().normalize(...item(false, search))).toEqual([
      expect.objectContaining({
        kind: 'tool.started',
        tool: { source: 'builtin', name: 'web_search' },
        input: { query: 'kamin', action: search.action },
      }),
    ])
    expect(n().normalize(...item(true, { ...search, results: [{ url: 'u' }] }))).toEqual([
      expect.objectContaining({
        kind: 'tool.completed',
        status: 'completed',
        output: [{ type: 'json', value: { url: 'u' } }],
      }),
    ])
  })

  // ChatGPT subagents (codex multi-agent, app-server v2 ThreadItem
  // collabAgentToolCall / subAgentActivity, refs codex app-server-protocol
  // v2/item.rs): a delegation is a tool call in the chat, like Claude's Agent.
  it('shows a subagent spawn as an Agent tool call with what the subagent reported', () => {
    const spawn = {
      type: 'collabAgentToolCall',
      id: 'c1',
      tool: 'spawnAgent',
      status: 'inProgress',
      senderThreadId: 't',
      receiverThreadIds: [],
      prompt: 'Read the README and list its sections.',
      model: 'gpt-6',
      reasoningEffort: 'low',
      agentsStates: {},
    }
    expect(n().normalize(...item(false, spawn))).toEqual([
      expect.objectContaining({
        kind: 'tool.started',
        id: 'c1',
        tool: { source: 'builtin', name: 'agent:spawnAgent' },
        input: { prompt: spawn.prompt, model: 'gpt-6', agents: [] },
      }),
    ])
    const done = {
      ...spawn,
      status: 'completed',
      receiverThreadIds: ['child-1'],
      agentsStates: { 'child-1': { status: 'completed', message: 'Sections: Intro, Usage.' } },
    }
    expect(n().normalize(...item(true, done))).toEqual([
      expect.objectContaining({
        kind: 'tool.completed',
        status: 'completed',
        input: expect.objectContaining({ agents: ['child-1'] }),
        output: [
          { type: 'text', text: 'child-1 (completed): Sections: Intro, Usage.' },
          { type: 'text', text: 'agent_id: child-1' },
        ],
      }),
    ])
    const failed = { ...done, status: 'failed', agentsStates: { 'child-1': { status: 'errored', message: 'quota' } } }
    expect(n().normalize(...item(true, failed))).toEqual([
      expect.objectContaining({ kind: 'tool.completed', status: 'failed' }),
    ])
  })

  it("shows a subagent's start and end as notices, not as unsupported items", () => {
    const activity = (kind: string) => ({
      type: 'subAgentActivity',
      id: `a-${kind}`,
      kind,
      agentThreadId: 'child-1',
      agentPath: 'root/reader',
      model: null,
      reasoningEffort: null,
    })
    expect(n().normalize(...item(true, activity('started')))).toEqual([
      expect.objectContaining({ kind: 'notice', level: 'info', message: 'Subagent root/reader started' }),
    ])
    expect(n().normalize(...item(true, activity('interrupted')))).toEqual([
      expect.objectContaining({ kind: 'notice', level: 'warning', message: 'Subagent root/reader interrupted' }),
    ])
  })

  it('reports unknown item types instead of dropping them', () => {
    expect(n().normalize(...item(true, { type: 'hookPrompt', id: 'h', text: 'x' }))).toEqual([
      expect.objectContaining({ kind: 'item.unsupported', itemType: 'hookPrompt', id: 'h' }),
    ])
    expect(n().normalize(...item(false, { type: 'hookPrompt', id: 'h' }))).toEqual([])
  })

  it('shows a proposed plan as the answer it is, marked for approval', () => {
    expect(n().normalize(...item(true, { type: 'plan', id: 'p', text: '# Plan\n1. x' }))).toEqual([
      expect.objectContaining({ kind: 'message.assistant', id: 'p', text: '# Plan\n1. x', plan: true }),
    ])
    expect(n().normalize(...item(false, { type: 'plan', id: 'p', text: '' }))).toEqual([])
    expect(n().normalize(...item(true, { type: 'plan', id: 'p', text: '  ' }))).toEqual([])
  })

  it('preserves userMessage image/localImage/mention inputs and computes reasoning durationMs', () => {
    const norm = n()
    const [user] = norm.normalize(
      ...item(true, {
        type: 'userMessage',
        id: 'u-media',
        clientId: null,
        content: [
          { type: 'text', text: 'check this' },
          { type: 'image', url: 'data:image/png;base64,aGVsbG8=' },
          { type: 'localImage', path: '/tmp/shot.png' },
          { type: 'skill', name: 'review' },
          { type: 'mention', name: 'README.md' },
        ],
      }),
    )
    expect(user).toMatchObject({
      kind: 'message.user',
      text: 'check this\n@review\n@README.md',
      media: [
        { type: 'image', url: 'data:image/png;base64,aGVsbG8=' },
        { type: 'image', url: '/tmp/shot.png' },
      ],
    })

    expect(
      norm.normalize('item/started', {
        threadId: 't',
        turnId: 'u',
        startedAtMs: 1000,
        item: { type: 'reasoning', id: 'r1', summary: [], content: [] },
      }),
    ).toEqual([])
    const [done] = norm.normalize('item/completed', {
      threadId: 't',
      turnId: 'u',
      completedAtMs: 4500,
      item: { type: 'reasoning', id: 'r1', summary: ['step 1'], content: [] },
    })
    expect(done).toMatchObject({ kind: 'reasoning', id: 'r1', summary: ['step 1'], durationMs: 3500 })
  })
})
