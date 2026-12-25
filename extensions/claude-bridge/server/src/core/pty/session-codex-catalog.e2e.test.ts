import { state, port, runtimeMod, createChat } from './session-codex-fixture.test-support'
import { codexStatus } from '../codex/availability'
import { Client } from '../../../test-support/session-client'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  it('keeps the per-user main agent and serves the GPT model list', async () => {
    const client = await Client.open(port)
    client.send({ type: 'codex:models', token: 'tok-a' })
    const models = await client.next((f) => f.type === 'codex:models')
    expect(models.models.map((m: { id: string }) => m.id)).toEqual(['gpt-fake', 'gpt-fake-mini'])
    expect(models.account).toMatchObject({ loggedIn: true })

    client.send({ type: 'agent:set-default-engine', engine: 'codex' })
    expect(await client.next((f) => f.type === 'agent:preferences' && 'error' in f)).toMatchObject({
      error: expect.stringContaining('Not authenticated'),
    })

    // (A Claude chat would spawn the real CLI; any authenticated socket will do.)
    expect(await createChat(client, { engine: 'codex' })).toMatchObject({ engine: 'codex' })
    const from = client.frames.length
    client.send({ type: 'agent:set-default-engine', engine: 'codex' })
    expect(
      await client.next((f) => f.type === 'agent:preferences' && f.defaultEngine === 'codex', 5_000, from),
    ).toBeTruthy()
    client.send({ type: 'session:end' })
    client.close()

    // The next connection learns the main agent and opens the chat with it.
    const later = await Client.open(port)
    expect(await createChat(later, { engine: 'codex' })).toMatchObject({ engine: 'codex' })
    expect(await later.next((f) => f.type === 'agent:preferences')).toMatchObject({ defaultEngine: 'codex' })
    later.send({ type: 'session:end' })
    later.close()
  }, 30_000)

  it('without a codex binary marks ChatGPT unavailable and refuses the chat with the reason', async () => {
    const working = runtimeMod.codexRuntime()
    runtimeMod.setCodexRuntimeForTests(
      new runtimeMod.CodexRuntime({
        home: path.join(state.home, 'codex-home-missing'),
        command: { command: path.join(state.home, 'no-such-codex'), args: [] },
        env: { PATH: process.env.PATH ?? '' },
      }),
    )
    try {
      const client = await Client.open(port)
      client.send({ type: 'codex:models', token: 'tok-a' })
      expect(await client.next((f) => f.type === 'codex:models')).toMatchObject({
        models: [],
        unavailable: 'codex is not installed on this Bridge server',
      })
      expect(await createChat(client, { engine: 'codex' })).toMatchObject({
        type: 'session:error',
        error: expect.stringContaining('ChatGPT is unavailable: codex is not installed on this Bridge server'),
      })
      client.close()
    } finally {
      runtimeMod.setCodexRuntimeForTests(working)
    }
  }, 30_000)

  it('reports the codex version Bridge runs and the image pin on the status page', async () => {
    const runtime = runtimeMod.codexRuntime()
    expect(await codexStatus(() => runtime, { BRIDGE_CODEX_VERSION: '0.160.1' })).toEqual({
      available: true,
      version: '0.160.1-fake',
      reason: null,
      pinned: '0.160.1',
      observedAt: expect.any(String),
    })
  }, 30_000)
})
