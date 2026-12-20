import { expect, it } from 'vitest'
import { chat, success, upload } from './session-antigravity-fixture.test-support'

it('relays the synced Antigravity permission hook only when the workspace asks', async () => {
  await upload('tok-a', 'user', {
    settings: JSON.stringify({
      hooks: {
        PermissionRequest: [
          { matcher: 'Write', hooks: [{ type: 'command', command: 'permission-audit', if: 'Write(./notes)' }] },
        ],
      },
    }),
  })
  const own = await chat('/work/permission')
  try {
    const { sendMcpCall } = await import('./session-mcp-call')
    const { client, session } = own
    client.hookResponse = () => success()
    let answer: boolean | undefined
    client.mcpResponse = async (frame) => {
      if (!frame.permissionHook) return
      client.send({ type: 'mcp:permission-check', requestId: frame.requestId })
      const reply = await client.next((f) => f.type === 'mcp:permission-result' && f.requestId === frame.requestId)
      answer = reply.ask
    }
    await sendMcpCall(session, 'Read', { file_path: 'notes' })
    expect(answer).toBeUndefined()
    await sendMcpCall(session, 'Write', { file_path: 'other', content: 'skip' })
    expect(answer).toBe(true)
    expect(client.hookCalls.some((f) => f.event === 'PermissionRequest')).toBe(false)
    answer = undefined
    await sendMcpCall(session, 'Write', { file_path: 'notes', content: 'hello' })
    expect(answer).toBe(true)
    const calls = client.hookCalls.filter((f) => f.event === 'PermissionRequest')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      command: 'permission-audit',
      codexToolHook: { source: 'user' },
      payload: { tool_name: 'Write', tool_input: { file_path: 'notes', content: 'hello' } },
    })
  } finally {
    own.close()
  }
}, 45_000)
