import { port, runtimeMod, claudeMonitor, createChat, say, rpcCalls } from './session-codex-fixture.test-support'
import { Client, text, type Frame } from '../../../test-support/session-client'
import { describe, expect, it } from 'vitest'

// The selector disables an engine the server is not signed in to; sign-in and
// sign-out reach open sockets live.
describe('engine sign-in in the model selector', () => {
  const prefs = (client: Client, pred: (f: Frame) => boolean, from: number) =>
    client.next((f) => f.type === 'agent:preferences' && pred(f), 10_000, from)

  it('uses the fallback engine defaults for the first turn, including effort', async () => {
    claudeMonitor.record({ loggedIn: false })
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'claude', model: 'opus', effort: 'high' })
    expect(created).toMatchObject({ type: 'session:created', engine: 'codex' })
    await say(client, 'fallback', 'first')
    const answer = await client.entry((e) => text(e).startsWith('echo: fallback'))
    expect(text(answer)).toBe('echo: fallback [model=gpt-fake effort=medium]')
    expect(rpcCalls('turn/start').at(-1)?.effort).not.toBe('high')
    expect(created.effort).toBe('medium')
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('opens the chat on the signed-in engine, refuses a signed-out main agent and pushes sign-in changes', async () => {
    // Earlier cases swap the runtime; the dashboard routes announce sign-ins
    // of the runtime they were registered with (one per server in production).
    const { Hono } = await import('hono')
    const { registerCodexAccountRoutes } = await import('../dashboard/controllers/codex-account')
    const dashboard = new Hono()
    registerCodexAccountRoutes(dashboard, () => runtimeMod.codexRuntime())
    claudeMonitor.record({ loggedIn: false })
    const client = await Client.open(port)
    // Main agent Claude, Claude signed out, ChatGPT signed in → a ChatGPT chat, with the reason.
    const created = await createChat(client, { engine: 'claude', token: 'tok-b' })
    expect(created).toMatchObject({ type: 'session:created', engine: 'codex' })
    expect(created.engineNotice).toContain(
      'Claude is not signed in on this Bridge server. This chat runs ChatGPT instead',
    )
    expect(await prefs(client, () => true, 0)).toMatchObject({
      defaultEngine: 'claude',
      auth: { claude: { loggedIn: false, reason: 'Claude is not signed in on this Bridge server.' } },
    })

    let from = client.frames.length
    client.send({ type: 'agent:set-default-engine', engine: 'codex' })
    expect(await prefs(client, (f) => f.defaultEngine === 'codex', from)).not.toHaveProperty('error')
    from = client.frames.length
    client.send({ type: 'agent:set-default-engine', engine: 'claude' })
    expect(await prefs(client, (f) => 'error' in f, from)).toMatchObject({
      error: 'Claude is not signed in on this Bridge server.',
      defaultEngine: 'codex',
    })

    // `claude login` on the server: the selector learns it without a reconnect.
    from = client.frames.length
    claudeMonitor.record({ loggedIn: true })
    expect(await prefs(client, (f) => f.auth?.claude?.loggedIn === true, from)).toMatchObject({
      auth: { claude: { loggedIn: true, reason: null }, codex: { loggedIn: true } },
    })

    // ChatGPT sign-out from the dashboard, then nothing signed in at all.
    from = client.frames.length
    await dashboard.request('/api/dashboard/codex/logout', { method: 'POST' })
    expect(await prefs(client, (f) => f.auth?.codex?.loggedIn === false, from)).toMatchObject({
      auth: { claude: { loggedIn: true }, codex: { reason: 'ChatGPT is not signed in on this Bridge server.' } },
    })
    from = client.frames.length
    claudeMonitor.record({ loggedIn: false })
    expect(await prefs(client, (f) => f.auth?.claude?.loggedIn === false, from)).toMatchObject({
      auth: { claude: { loggedIn: false }, codex: { loggedIn: false } },
    })

    // The administrator signs ChatGPT in again: pushed as well.
    from = client.frames.length
    await dashboard.request('/api/dashboard/codex/login', { method: 'POST' })
    expect(await prefs(client, (f) => f.auth?.codex?.loggedIn === true, from)).toMatchObject({
      auth: { claude: { loggedIn: false }, codex: { loggedIn: true, reason: null } },
    })
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)
})
