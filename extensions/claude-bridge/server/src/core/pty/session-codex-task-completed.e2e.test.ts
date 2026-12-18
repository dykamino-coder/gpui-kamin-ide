import { expect, it } from 'vitest'
import { createChat, port } from './session-codex-fixture.test-support'
import { Client, type Frame } from '../../../test-support/session-client'

class TasksClient extends Client {
  static override async open(port: number) {
    return this.connect(port, (ws) => new TasksClient(ws))
  }
  protected override respond(frame: Frame) {
    if (frame.type === 'mcp:call' && frame.taskCreationHook) {
      this.send({ type: 'mcp:todo-check', requestId: frame.requestId, ids: [], createdIds: ['step'] })
      return
    }
    if (frame.type === 'mcp:call' && frame.taskCompletionHook) {
      this.send({ type: 'mcp:todo-check', requestId: frame.requestId, ids: ['step'] })
      return
    }
    if (frame.type === 'mcp:todo-result') {
      this.send({
        type: 'mcp:response',
        requestId: frame.requestId,
        result: { isError: !frame.allowed, content: [{ type: 'text', text: frame.reason ?? 'ok' }] },
      })
      return
    }
    if (frame.type !== 'hook:execute') super.respond(frame)
  }
  release(frame: Frame, stdout = '') {
    this.send({
      type: 'hook:response',
      requestId: frame.requestId,
      result: { stdout, stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 },
    })
  }
}

it('gates new Codex tasks and ignores continue false without a block decision', async () => {
  const client = await TasksClient.open(port)
  try {
    const created = await createChat(client, { engine: 'codex' })
    const { sessions } = await import('./session-core')
    const session = sessions.get(created.sessionId)!
    const { registerSessionHooks } = await import('../hooks/registry')
    const { sendMcpCall } = await import('./session-mcp-call')
    const declarations = registerSessionHooks(
      session.id,
      { TaskCreated: [{ hooks: [{ type: 'command', command: 'audit' }] }] },
      { kind: 'user', client: true },
    )
    for (const h of declarations.values()) h.bridgeHook = h.codexToolHook = true
    const write = () =>
      sendMcpCall(session, 'TodoWrite', {
        todos: [{ taskId: 'step', content: 'Build', status: 'pending' }],
      })
    expect(await write()).toMatchObject({ isError: true })
    expect(client.mcpCalls).toHaveLength(0)
    session.host = { tools: ['TodoWrite'], platform: 'linux', place: 'fixture', taskCreationProtocol: 1 }
    const first = write()
    const check = await client.next((f) => f.type === 'hook:execute' && f.event === 'TaskCreated')
    expect(check.payload).toMatchObject({ task_id: 'step', task_subject: 'Build', task_status: 'pending' })
    client.release(check, '{"decision":"block"}')
    expect(await first).toMatchObject({ isError: true })
    const retry = write()
    const again = await client.next(
      (f) => f.type === 'hook:execute' && f.requestId !== check.requestId && f.event === 'TaskCreated',
    )
    client.release(again, '{"continue":false}')
    expect(await retry).toMatchObject({ isError: false })
  } finally {
    client.send({ type: 'session:end' })
    client.close()
  }
}, 30000)

it('keeps a Codex replacement pending during TaskCompleted and rejects stale completions', async () => {
  const client = await TasksClient.open(port)
  try {
    const created = await createChat(client, { engine: 'codex' })
    expect(created.type).toBe('session:created')
    const { sessions } = await import('./session-core')
    const session = sessions.get(created.sessionId)!
    const { registerSessionHooks } = await import('../hooks/registry')
    const { sendMcpCall } = await import('./session-mcp-call')
    const declarations = registerSessionHooks(
      session.id,
      {
        TaskCompleted: [{ hooks: [{ type: 'command', command: 'audit' }] }],
      },
      { kind: 'user', client: true },
    )
    for (const h of declarations.values()) h.bridgeHook = h.codexToolHook = true
    const step = { content: 'Build', taskId: 'step', status: 'in_progress' }
    let saved = 'No todos.'
    client.mcpReply = (frame) => {
      if (frame.toolName === 'TodoWrite') saved = JSON.stringify(frame.input.todos)
      return { content: [{ type: 'text', text: saved }] }
    }
    const write = (todos: unknown[]) => sendMcpCall(session, 'TodoWrite', { todos })
    const complete = () => write([{ ...step, status: 'completed' }])
    await write([{ content: 'Build', status: 'completed' }])
    await write([step])
    expect(client.mcpCalls.map((f) => f.toolName)).toEqual(['TodoWrite', 'TodoWrite'])
    expect(await complete()).toMatchObject({ isError: true })
    expect(client.mcpCalls).toHaveLength(2)
    session.host = { tools: ['TodoWrite'], platform: 'linux', place: 'fixture', taskCompletionProtocol: 1 }
    const first = complete()
    const check = await client.next((f) => f.type === 'hook:execute' && f.event === 'TaskCompleted')
    expect(check.payload.task_id).toBe('step')
    expect(await write([])).toMatchObject({ isError: true })
    client.release(check, '{"decision":"block"}')
    expect(await first).toMatchObject({ isError: true })
    expect(JSON.parse(saved)).toEqual([step])
    const second = complete()
    const next = await client.next(
      (f) => f.type === 'hook:execute' && f.event === 'TaskCompleted' && f.requestId !== check.requestId,
    )
    const original = session.engine
    session.engine = 'antigravity'
    try {
      client.release(next)
      expect(await second).toMatchObject({ isError: true })
      expect(JSON.parse(saved)).toEqual([step])
    } finally {
      session.engine = original
    }
  } finally {
    client.send({ type: 'session:end' })
    client.close()
  }
}, 30000)
