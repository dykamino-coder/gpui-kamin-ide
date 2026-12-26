import { expect, it } from 'vitest'
import { createChat, port, say } from './session-codex-fixture.test-support'
import { Client } from '../../../test-support/session-client'

it('relays a Codex child status once through the session socket', async () => {
  const client = await Client.open(port)
  try {
    const created = await createChat(client, { engine: 'codex', codexHookProtocol: 1 })
    expect(created.type).toBe('session:created')
    const { registerSessionHooks } = await import('../hooks/registry')
    const hooks = registerSessionHooks(
      created.sessionId,
      {
        TeammateIdle: [{ hooks: [{ type: 'command', command: 'idle-listener' }] }],
      },
      { kind: 'user', client: true },
    )
    for (const hook of hooks.values()) hook.bridgeHook = hook.codexToolHook = true
    await say(client, 'fixture child idle', 'idle-test')
    const call = await client.next((f) => f.type === 'hook:execute' && f.event === 'TeammateIdle')
    client.send({
      type: 'hook:response',
      requestId: call.requestId,
      result: { exitCode: 0, outcome: 'success', durationMs: 1, stdout: '', stderr: '' },
    })
    expect(call).toMatchObject({
      command: 'idle-listener',
      codexToolHook: { source: 'user' },
      payload: { hook_event_name: 'TeammateIdle', teammate_name: 'Ada', agent_type: 'reader' },
    })
    expect(call.payload.agent_id).toBe(call.payload.team_name + '-child')
    await client.next((f) => f.type === 'session:activity' && !f.isWorking, 10000, client.frames.indexOf(call))
    expect(client.frames.filter((f) => f.event === 'TeammateIdle')).toHaveLength(1)
  } finally {
    client.send({ type: 'session:end' })
    client.close()
  }
}, 30000)
