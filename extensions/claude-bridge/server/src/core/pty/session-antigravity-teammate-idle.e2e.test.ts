import { expect, it } from 'vitest'
import { chat, success, upload } from './session-antigravity-fixture.test-support'

it('relays only one fully idle child from the Antigravity hook transport', async () => {
  await upload('tok-a', 'user', {
    agents: { 'reader.md': '---\nname: reader\ndescription: Read\ntools: Read\n---\nReview the document' },
    settings: JSON.stringify({
      hooks: { TeammateIdle: [{ hooks: [{ type: 'command', command: 'idle-listener' }] }] },
    }),
  })
  const own = await chat('/work/idle')
  try {
    expect(own.loaded().agents.reader.meta.subagent).toBe(true)
    own.client.hookResponse = () => success()
    await own.send('fixture child idle')
    const calls = own.client.hookCalls.filter((f) => f.event === 'TeammateIdle')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      command: 'idle-listener',
      codexToolHook: { source: 'user' },
      payload: {
        hook_event_name: 'TeammateIdle',
        agent_type: 'reader',
        agent_id: expect.any(String),
        team_name: expect.any(String),
      },
    })
    const payload = calls[0]!.payload
    expect(payload.teammate_name).toBe(payload.agent_id)
    expect(payload.team_name).not.toBe(payload.agent_id)
  } finally {
    own.close()
  }
}, 45000)
