import { expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createChat, port } from './session-codex-fixture.test-support'
import { Client, type Frame } from '../../../test-support/session-client'

class AskingClient extends Client {
  static override async open(port: number) {
    return this.connect(port, (ws) => new AskingClient(ws))
  }
  protected override respond(frame: Frame) {
    if (frame.type === 'hook:execute') {
      this.send({
        type: 'hook:response',
        requestId: frame.requestId,
        result: { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 },
      })
    } else if (frame.type === 'mcp:call') {
      this.send({ type: 'mcp:permission-check', requestId: frame.requestId })
    }
  }
}

it('routes ordinary and durable permission requests through the authenticated session WebSocket', async () => {
  const client = await AskingClient.open(port)
  const created = await createChat(client, { engine: 'codex' })
  expect(created.type).toBe('session:created')
  const { sessions } = await import('./session-core')
  const session = sessions.get(created.sessionId)!
  const { registerSessionHooks } = await import('../hooks/registry')
  const { createMcpTask, startMcpTaskDelivery } = await import('./mcp-tasks')
  const { sendMcpCall } = await import('./session-mcp-call')
  const declarations = registerSessionHooks(
    session.id,
    {
      PermissionRequest: [{ hooks: [{ type: 'command', command: 'audit', if: 'Bash(echo *)' }] }],
    },
    { kind: 'user', client: true },
  )
  for (const h of declarations.values()) h.bridgeHook = h.codexToolHook = true
  const input = { command: 'echo test' }
  const check = async (id: string) => {
    const offer = await client.next((f) => f.type === 'mcp:call' && f.requestId === id)
    expect(offer.permissionHook).toBe(true)
    const reply = await client.next((f) => f.type === 'mcp:permission-result' && f.requestId === id)
    expect(reply.ask, String(reply.reason)).toBe(true)
    const hooks = client.frames.filter((f) => f.type === 'hook:execute' && f.payload.tool_use_id === id)
    expect(hooks).toHaveLength(1)
    expect(hooks[0]!.payload).toMatchObject({ hook_event_name: 'PermissionRequest', tool_input: input })
    client.send({
      type: 'mcp:response',
      requestId: id,
      sessionId: session.id,
      taskOwner: offer.taskOwner,
      executorId: offer.executorId,
      result: { content: [] },
    })
    expect(await client.next((f) => f.type === 'mcp:result-ack' && f.requestId === id)).toMatchObject({
      accepted: true,
    })
  }
  try {
    const call = sendMcpCall(session, 'Bash', input, undefined, 'foreground')
    await check('foreground')
    await call
    startMcpTaskDelivery(() => [...sessions.values()])
    client.send({ type: 'mcp:executor-ready', executorId: randomUUID() })
    const task = await createMcpTask(session, 'Bash', input)
    await check(String(task.taskId))
  } finally {
    client.send({ type: 'session:end' })
    client.close()
  }
}, 30_000)
