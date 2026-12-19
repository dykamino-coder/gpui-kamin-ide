import { afterEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { PtySession } from '../types/pty'
import { AntigravityTranscript } from '../pty/antigravity-transcript'
import { observeAntigravityChild, observeAntigravitySubagents } from '../hooks/antigravity-subagent-hooks'
import { CodexHost } from '../codex/codex-host'
import { CodexAgentSession } from '../codex/codex-session'
import { FakeCodexProcess, flush } from '../codex/fixtures/fake-process'
import { followActivity } from '../codex/follow-activity'
import { CodexTranscriptProjector } from '../codex/transcript'
import { CodexSubagentTranscripts } from '../codex/subagent-transcripts'
import { compareSession, main } from './cli'
vi.mock('../hooks/bridge-lifecycle', () => ({ runObservedLifecycle: vi.fn() }))

// Fixture pairs for the live engine × client run's instrument: each engine's
// native journal of one scenario, and the tree Bridge builds from that engine's
// own records. The scenario: a child that answers, a child whose call fails,
// and the same task retried by a new child. Every child ends in a final state.

let dir = ''
afterEach(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = ''
})
const temp = (name: string) => (dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), name))))
const jsonl = (file: string, rows: object[]) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, rows.map((row) => JSON.stringify(row) + '\n').join(''))
}
const final = { reader: 'completed', flaky: 'failed', retry: 'completed' }
const states = (r: Awaited<ReturnType<typeof compareSession>>) => r.children.map((c) => c.fields.state)

function claudeSession(root: string) {
  const file = path.join(root, 'session.jsonl')
  const agents = path.join(root, 'session', 'subagents')
  const call = (id: string, type: string) => ({
    type: 'assistant',
    message: {
      model: 'claude-opus-5-5',
      content: [{ type: 'tool_use', name: 'Agent', id, input: { subagent_type: type, prompt: type } }],
    },
  })
  const receipt = (id: string, child: string, error = false) => ({
    type: 'user',
    message: {
      content: [
        { type: 'tool_result', tool_use_id: id, is_error: error, content: error ? 'API Error: overloaded' : 'done' },
      ],
    },
    toolUseResult: error ? undefined : { status: 'completed', agentId: child },
  })
  jsonl(file, [
    { type: 'user', message: { content: 'Read the README' } },
    call('toolu_reader', 'reader'),
    call('toolu_flaky', 'flaky'),
    receipt('toolu_reader', 'a1'),
    receipt('toolu_flaky', 'a2', true),
    call('toolu_retry', 'flaky'),
    receipt('toolu_retry', 'a3'),
  ])
  const child = (id: string, type: string, call: string, model: string, text?: string) => {
    fs.mkdirSync(agents, { recursive: true })
    fs.writeFileSync(path.join(agents, `agent-${id}.meta.json`), JSON.stringify({ agentType: type, toolUseId: call }))
    jsonl(path.join(agents, `agent-${id}.jsonl`), [
      { type: 'user', isSidechain: true, agentId: id, message: { content: type } },
      ...(text
        ? [{ type: 'assistant', isSidechain: true, agentId: id, message: { model, content: [{ type: 'text', text }] } }]
        : []),
    ])
  }
  child('a1', 'reader', 'toolu_reader', 'claude-haiku-5-5', 'Intro, Usage.')
  child('a2', 'flaky', 'toolu_flaky', 'claude-haiku-5-5')
  child('a3', 'flaky', 'toolu_retry', 'claude-haiku-5-5', 'Checked.')
  return { file, agents }
}

it('Claude: a failed child and its retry match the CLI journal, nothing left running', async () => {
  const { file } = claudeSession(temp('cmp-claude-'))
  const result = await compareSession('claude', file, file)
  expect(result.ok).toBe(true)
  expect(states(result)).toEqual(['match', 'match', 'match'])
  const out: string[] = []
  expect(
    await main(['--engine', 'claude', '--native', file, '--bridge', file, '--client', 'web'], (t) => out.push(t)),
  ).toBe(0)
  expect(out[0]).toContain('claude × web: matches the native journal')
})

it('a Bridge tree that lost a child, a parent or a model is reported, without chat text', async () => {
  const root = temp('cmp-diff-')
  const native = claudeSession(path.join(root, 'native'))
  const bridge = claudeSession(path.join(root, 'bridge'))
  fs.rmSync(path.join(bridge.agents, 'agent-a3.jsonl'))
  const reader = path.join(bridge.agents, 'agent-a1.jsonl')
  fs.writeFileSync(reader, fs.readFileSync(reader, 'utf8').replace('claude-haiku-5-5', 'claude-opus-5-5'))
  const result = await compareSession('claude', native.file, bridge.file)
  expect(result.ok).toBe(false)
  expect(result.missing).toEqual(['a3'])
  expect(result.children.find((c) => c.id === 'a1')?.fields.model).toBe('mismatch')
  const out: string[] = []
  expect(await main(['--engine', 'claude', '--native', native.file, '--bridge', bridge.file], (t) => out.push(t))).toBe(
    1,
  )
  expect(out[0]).toContain('Missing from Bridge: 1')
  expect(out[0]).not.toContain('Intro, Usage.')
})

it('ChatGPT: a failed child turn and its retry match the rollouts, nothing left running', async () => {
  const root = temp('cmp-codex-')
  const file = path.join(root, 't1.jsonl')
  const proc = new FakeCodexProcess({
    'thread/start': () => ({ thread: { id: 't1', model: 'gpt-5.5', cwd: '/w', path: null }, model: 'gpt-5.5' }),
    'turn/start': () => ({ turn: { id: 'u1', status: 'inProgress', error: null } }),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
  })
  const host = new CodexHost(proc)
  const agent = await CodexAgentSession.start({ host, cwd: '/w', model: 'gpt-5.5' })
  const projector = new CodexTranscriptProjector('/w')
  const transcripts = new CodexSubagentTranscripts(() => file, '/w')
  const append = (entries: object[]) => entries.length && jsonl(file, entries)
  const off = followActivity(
    agent,
    (e) => append(projector.project(e)),
    (id, e, role) => transcripts.write(id, e, role),
  )
  const rollouts = path.join(root, 'sessions')
  const rollout = (id: string, role: string | null, rows: object[]) =>
    jsonl(path.join(rollouts, `rollout-${id}.jsonl`), [
      {
        timestamp: 't',
        type: 'session_meta',
        payload: {
          id,
          session_id: 't1',
          source: role
            ? { subagent: { thread_spawn: { parent_thread_id: 't1', depth: 1, agent_role: role } } }
            : 'vscode',
        },
      },
      ...rows.map((payload) => ({ timestamp: 't', ...payload })),
    ])
  rollout('t1', null, [])
  const child = (id: string, role: string, text: string | null) => {
    proc.notify('thread/started', {
      thread: { id, parentThreadId: 't1', agentRole: role, model: 'gpt-5.6-luna', cwd: '/w' },
    })
    const item = {
      type: 'collabAgentToolCall',
      id: `spawn-${id}`,
      tool: 'spawnAgent',
      senderThreadId: 't1',
      receiverThreadIds: [id],
      prompt: role,
      model: 'gpt-5.6-luna',
    }
    proc.notify('item/completed', { threadId: 't1', turnId: 'u1', item: { ...item, status: 'completed' } })
    proc.notify('turn/started', { threadId: id, turn: { id: `turn-${id}`, status: 'inProgress', error: null } })
    if (text)
      proc.notify('item/completed', {
        threadId: id,
        turnId: `turn-${id}`,
        item: { type: 'agentMessage', id: `m-${id}`, text },
      })
    const error = text ? null : { message: 'stream disconnected' }
    proc.notify('turn/completed', {
      threadId: id,
      turn: { id: `turn-${id}`, status: text ? 'completed' : 'failed', error },
    })
    rollout(id, role, [
      { type: 'turn_context', payload: { model: 'gpt-5.6-luna' } },
      { type: 'event_msg', payload: { type: 'task_started' } },
      ...(text
        ? [{ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: text } }]
        : [{ type: 'event_msg', payload: { type: 'error', message: 'stream disconnected' } }]),
    ])
  }
  proc.notify('turn/started', { threadId: 't1', turn: { id: 'u1', status: 'inProgress', error: null } })
  child('c-reader', 'reader', 'Intro, Usage.')
  child('c-flaky', 'flaky', null)
  child('c-retry', 'flaky', 'Checked.')
  proc.notify('turn/completed', { threadId: 't1', turn: { id: 'u1', status: 'completed', error: null } })
  await flush()
  await flush()
  off()
  const result = await compareSession('codex', rollouts, file)
  expect(result.children.map((c) => c.notes).flat()).toEqual([])
  expect(result.ok).toBe(true)
  expect(states(result)).toEqual(['match', 'match', 'match'])
  await host.close()
})

it('Antigravity: a child that errored and its retry: one lost model is reported; the end state is a stated limitation', async () => {
  const root = temp('cmp-agy-')
  // agy names conversations by UUID; Bridge follows only those.
  const [main, reader, flaky, retry] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  const brain = path.join(root, 'brain')
  const journal = (id: string) => path.join(brain, id, '.system_generated/logs/transcript_full.jsonl')
  const steps = (id: string, ...rows: object[]) =>
    jsonl(
      journal(id),
      rows.map((row, i) => ({ step_index: i, status: 'DONE', ...row })),
    )
  const created = (child: string) => ({
    type: 'INVOKE_SUBAGENT',
    source: 'MODEL',
    content: 'Created the following subagent:\n' + JSON.stringify({ conversationId: child }),
  })
  const invoke = (type: string) => ({
    type: 'PLANNER_RESPONSE',
    source: 'MODEL',
    model: 'gemini-4-neon-high',
    tool_calls: [{ name: 'invoke_subagent', args: { TypeName: type, Role: type, Prompt: type } }],
  })
  const from = (task: string) => ({
    type: 'SYSTEM_MESSAGE',
    source: 'SYSTEM',
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=t sender=${main} priority=HIGH content=${task}`,
  })
  const said = (content: string) => ({ type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-flash', content })
  steps(
    main,
    { type: 'USER_INPUT', source: 'USER', content: 'Read the README' },
    invoke('reader'),
    created(reader),
    invoke('flaky'),
    created(flaky),
    invoke('flaky'),
    created(retry),
  )
  steps(reader, from('reader'), said('Intro, Usage.'))
  steps(flaky, from('flaky'), { type: 'PLANNER_RESPONSE', source: 'MODEL', model: 'gemini-4-flash', status: 'ERROR' })
  steps(retry, from('flaky'), said('Checked.'))
  const output = path.join(root, 'project', main + '.jsonl')
  fs.mkdirSync(path.dirname(output), { recursive: true })
  const owner = { nativeId: main, transcript: new AntigravityTranscript(journal(main), output, main, () => {}) }
  owner.transcript.drain()
  const session = { engine: 'antigravity' } as PtySession
  const spawn = (call: string, type: string, child: string) => {
    const toolCall = { id: call, name: 'invoke_subagent', args: { TypeName: type, Role: type, Prompt: type } }
    observeAntigravitySubagents(session, 'PreToolUse', { conversationId: main, toolCall }, { decision: 'auto_approve' })
    const result = 'Created the following subagent:\n' + JSON.stringify({ conversationId: child })
    observeAntigravitySubagents(session, 'PostToolUse', { conversationId: main, toolCall, result }, {})
    observeAntigravityChild(session, { conversationId: child }, owner, 'PreInvocation')
  }
  const stop = (child: string, terminationReason: string) =>
    observeAntigravityChild(session, { conversationId: child, terminationReason, fullyIdle: true }, owner, 'Stop')
  spawn('call-reader', 'reader', reader)
  stop(reader, 'NO_TOOL_CALL')
  spawn('call-flaky', 'flaky', flaky)
  stop(flaky, 'ERROR')
  spawn('call-retry', 'flaky', retry)
  stop(retry, 'NO_TOOL_CALL')
  for (let i = 0; i < 5; i++) await setImmediate()
  const result = await compareSession('antigravity', brain, output, main)
  // Found by this instrument: a child whose only model step errored has no row
  // in Bridge's side chain, so the page loses its model (a follow-up fix).
  expect(result.children.filter((c) => c.notes.length).map((c) => [c.id === flaky, c.notes])).toEqual([
    [true, ['model: native gemini-4-flash, Bridge undefined']],
  ])
  expect(result.ok).toBe(false)
  expect(result.limitations).toContain('state')
  const { bridgeTree } = await import('./bridge-tree')
  const tree = await bridgeTree(output, path.join(root, 'project', main, 'subagents'))
  const name = { [reader]: 'reader', [flaky]: 'flaky', [retry]: 'retry' }
  expect(Object.fromEntries(tree.map((c) => [name[c.id], c.state]))).toEqual(final)
})
