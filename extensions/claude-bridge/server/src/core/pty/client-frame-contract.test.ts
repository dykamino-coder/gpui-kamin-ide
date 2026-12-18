// The session socket's client frames against their one declaration
// (packages/contracts/client-frames*.ts) and its reader. The fixtures are the
// frames the released 1.0.181 clients (KaminIDE's connection manager and the
// client library) put on the wire, one per field where the contracts copy and
// the server copy of the declaration disagreed: a new server must read each.
import { describe, expect, it } from 'vitest'
import type { ClientMessage } from '@kamin/bridge-contracts/client-frames'
import { readClientMessage } from '@kamin/bridge-contracts/client-frame-reader'

const RELEASED: Record<string, ClientMessage> = {
  // engine: AgentEngine (server copy) over string (contracts copy).
  'agent:set-default-engine': { type: 'agent:set-default-engine', engine: 'codex' },
  // token? from the server copy: 1.0.181 sends none, the dashboard sends one.
  'codex:models': { type: 'codex:models' },
  // engine: AgentEngine, preferences sent as `true` only.
  'engine:models': { type: 'engine:models', engine: 'claude', preferences: true },
  // timing: ClientTiming (server copy) over an untyped object.
  'mcp:response': {
    type: 'mcp:response',
    requestId: 'r1',
    taskOwner: 'o1',
    executorId: 'e1',
    result: { content: [{ type: 'text', text: 'ok' }] },
    timing: { queuedMs: 1, toolMs: 2, totalMs: 4, permissionWaitMs: 1, taskHookMs: 0 },
  },
  // The full field list of the server copy: a resume carries the create fields.
  'session:resume': {
    type: 'session:resume',
    token: 't',
    cwd: '/work',
    cols: 120,
    rows: 40,
    protocolVersion: 1,
    submissionWire: 2,
    history: { mode: 'paged', cursor: { head: 'h1', pos: 10, lastPos: 9, lastUuid: 'u9' } },
    noSpawnOnNotFound: true,
    conversationId: 'c1',
    workspacePermission: 'ask',
    engine: 'claude',
    effort: 'high',
    configPending: true,
    configOnAttach: true,
    basePrompt: 'rules',
    transcriptMirrorDir: '/cache/transcripts',
    externalTools: [{ name: 'tool', description: 'd', inputSchema: { type: 'object' } }],
    // A host declaration as the host library sends it: the task protocols ride along.
    host: {
      tools: ['Read', 'Bash'],
      platform: 'win32',
      place: 'KaminIDE',
      home: 'C:/Users/u',
      taskCreationProtocol: 1,
      taskCompletionProtocol: 1,
    },
  },
  // Both fields optional: 1.0.181 sends them, older clients sent neither.
  'session:config-ready': { type: 'session:config-ready', attachId: 'a1', hookSyncFailed: false, codexHookProtocol: 1 },
  // model? and engine: AgentEngine; basePrompt and shownTurn ride along.
  'session:switch-engine': {
    type: 'session:switch-engine',
    model: 'gpt-5',
    basePrompt: 'rules',
    engine: 'codex',
    shownTurn: { id: 'x' },
  },
  // The six frames only the server copy declared.
  'jsonl:download-request': { type: 'jsonl:download-request', agentId: 'sub1', transferId: 'x1' },
  'jsonl:sync-request': { type: 'jsonl:sync-request' },
  'jsonl:segment-request': { type: 'jsonl:segment-request', fromTs: '', toTs: '' },
  'hook:response': {
    type: 'hook:response',
    requestId: 'h1',
    result: { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 3 },
  },
  'mcp:register-external-tools': { type: 'mcp:register-external-tools', tools: [] },
  'mcp:register-external-content': {
    type: 'mcp:register-external-content',
    resources: [],
    resourceTemplates: [],
    prompts: [],
  },
  // The question relay (client → server), checked further by its own contract.
  'client-elicitation:request': {
    type: 'client-elicitation:request',
    v: 1,
    id: 'q1',
    serverName: 'srv',
    mode: 'form',
    message: 'Pick one',
  },
  'client-elicitation:cancel': { type: 'client-elicitation:cancel', v: 1, id: 'q1' },
}

describe('client frames of the session socket', () => {
  it.each(Object.entries(RELEASED))('reads %s as the released client sends it', (_type, frame) => {
    const read = readClientMessage(JSON.parse(JSON.stringify(frame)))
    expect(read).toEqual({ ok: true, frame, known: true })
  })

  it('reads a host declaration without tools (no declaration to the server)', () => {
    const frame = { type: 'session:create', token: 't', host: { platform: 'linux' } }
    expect(readClientMessage(frame)).toMatchObject({ ok: true, known: true })
  })

  it('passes a field it does not know, untouched', () => {
    const frame = { type: 'session:input', data: 'ls', newerField: { nested: 1 } }
    expect(readClientMessage(frame)).toEqual({ ok: true, frame, known: true })
  })

  it('passes a frame type it does not know to the handlers', () => {
    const frame = { type: 'session:from-a-newer-client', v: 9 }
    expect(readClientMessage(frame)).toEqual({ ok: true, frame, known: false })
  })

  it('passes a submission of a newer format to its own contract', () => {
    const frame = { type: 'session:submitText', data: 'hi', submissionId: 's1', wire: 99 }
    expect(readClientMessage(frame)).toMatchObject({ ok: true, known: true })
  })

  it('reads the start frame of a reconnect (cursor proof and a previous session)', () => {
    const resume = {
      type: 'session:resume',
      token: 't',
      conversationId: 'c1',
      history: { mode: 'paged', pageProof: { head: 'h1', pos: 3 } },
    }
    const create = { type: 'session:create', token: 't', previousSessionId: 's0', history: { mode: 'paged' } }
    expect(readClientMessage(resume)).toMatchObject({ ok: true })
    expect(readClientMessage(create)).toMatchObject({ ok: true })
  })

  it('refuses a field of the wrong kind by type and field only', () => {
    expect(readClientMessage({ type: 'session:resize', cols: '120', rows: 40 })).toEqual({
      ok: false,
      type: 'session:resize',
      field: 'cols',
    })
    expect(readClientMessage({ type: 'mcp:response', requestId: 7, result: null })).toEqual({
      ok: false,
      type: 'mcp:response',
      field: 'requestId',
    })
    expect(readClientMessage({ type: 'session:input', data: { secret: 'x' } })).toEqual({
      ok: false,
      type: 'session:input',
      field: 'data',
    })
  })

  it('leaves a frame without a type to the caller', () => {
    expect(readClientMessage({ data: 'x' })).toEqual({ ok: false, field: 'type' })
    expect(readClientMessage([1])).toEqual({ ok: false, field: '' })
  })
})
