import {
  state,
  port,
  runtimeMod,
  app,
  newRuntime,
  createChat,
  say,
  FAKE_CODEX,
} from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  it('gates the chat until an administrator signs in with the device code', async () => {
    const runtime = runtimeMod.codexRuntime()
    const client = await Client.open(port)
    expect(await createChat(client, { engine: 'codex' })).toMatchObject({ type: 'session:created', engine: 'codex' })
    // An existing chat can lose its account. A new one is refused before
    // there is a session that could acknowledge or dismiss a message.
    await runtime.logout()
    const refused = await Client.open(port)
    expect(await createChat(refused, { engine: 'codex' })).toMatchObject({
      type: 'session:error',
      engineRefusal: 'sign-in',
    })
    refused.close()
    const receipt = await say(client, 'are you there?', 'gate-1')
    expect(receipt).toMatchObject({ state: 'uncertain' })
    expect(receipt.warning).toContain('not signed in')
    await client.next((f) => f.type === 'codex:auth' && f.loggedIn === false)

    const dismissedFrom = client.frames.length
    client.send({ type: 'session:submission-action', id: 'gate-1', action: 'dismiss' })
    expect(
      await client.next((f) => f.type === 'session:submission' && f.id === 'gate-1', 2_000, dismissedFrom),
    ).toMatchObject({ state: 'cancelled', committed: true })

    const status0 = await (await app.request('/api/dashboard/codex/account?force=true')).json()
    expect(status0).toMatchObject({ loggedIn: false, pendingLogin: null })
    const login = await (await app.request('/api/dashboard/codex/login', { method: 'POST' })).json()
    expect(login).toMatchObject({ verificationUrl: 'https://auth.example.test/codex/device', userCode: 'FAKE-1234' })
    await vi.waitFor(
      async () => {
        const s = await (await app.request('/api/dashboard/codex/account')).json()
        expect(s).toMatchObject({ loggedIn: true, email: 'fake@example.test', pendingLogin: null })
      },
      { timeout: 5_000, interval: 50 },
    )
    expect(await say(client, 'now?', 'gate-2')).toMatchObject({ state: 'read' })
    await client.entry((e) => text(e).startsWith('echo: now?'))
    const conversationId = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, conversationId })
    expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ reattached: true })
    expect(await again.next((f) => f.type === 'session:submission' && f.id === 'gate-1')).toMatchObject({
      state: 'cancelled',
      committed: true,
    })
    const repeatedFrom = again.frames.length
    again.send({ type: 'session:submitText', data: 'must not submit this duplicate', submissionId: 'gate-1' })
    const repeatedDismissal = await again.next(
      (f) => f.type === 'session:submission' && f.id === 'gate-1',
      2_000,
      repeatedFrom,
    )
    expect(repeatedDismissal).toMatchObject({ state: 'cancelled', committed: true })
    expect(repeatedDismissal).not.toHaveProperty('text')
    expect(repeatedDismissal).not.toHaveProperty('context')
    // A subsequent native turn proves the duplicate was not delivered ahead of it.
    expect(await say(again, 'after reconnect', 'gate-3')).toMatchObject({ state: 'read' })
    await again.entry((e) => text(e).startsWith('echo: after reconnect'))
    expect(again.entries().some((entry) => text(entry).includes('must not submit'))).toBe(false)
    again.send({ type: 'session:end' })
    again.close()
    client.close()
  }, 30_000)

  it.each(['session first', 'app-server first'] as const)(
    'resumes a codex chat after the app-server and the session are gone (%s)',
    async (order) => {
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      await say(client, 'remember 42', 'r1')
      const first = await client.entry((e) => text(e).startsWith('echo: remember 42'))
      const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
      const notices: Array<Record<string, any>> = []
      if (order === 'app-server first') {
        // Force the other legal order without sleeps: the still-live binding
        // reports the exit and successful recovery before the session ends.
        await runtimeMod.codexRuntime().close()
        notices.push(
          await client.entry(
            (e) =>
              e.type === 'system' &&
              e.content === 'The ChatGPT app-server stopped. Restarting it and resuming this conversation…',
          ),
        )
        notices.push(
          await client.entry(
            (e) =>
              e.type === 'system' &&
              e.content ===
                'Resumed the conversation on a restarted ChatGPT app-server. A reply that was in progress was cut off; send the message again if it is missing.',
          ),
        )
        expect(notices.map((e) => e.parentUuid)).toEqual([first.uuid, notices[0]!.uuid])
        expect(notices.every((e) => e.level === 'warning' && !e.message)).toBe(true)
      }
      await client.end(created.sessionId)
      client.close()
      // Process restart: the shared app-server goes away, a new runtime starts it again.
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime())

      const again = await Client.open(port)
      // No engine hint: the transcript decides.
      again.send({
        type: 'session:resume',
        token: 'tok-a',
        conversationId: conv,
        protocolVersion: 1,
        cwd: '/work/project',
      })
      expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ engine: 'codex' })
      await again.entry((e) => e.uuid === first.uuid) // history replayed
      for (const notice of notices) {
        expect(await again.entry((e) => e.uuid === notice.uuid)).toMatchObject(notice)
      }
      const history = await again.next((f) => f.type === 'session:output' && String(f.data).includes('Recent messages'))
      expect(history.data).toContain('remember 42')
      expect(history.data).toContain('echo: remember 42')
      await say(again, 'still there?', 'r2')
      const next = await again.entry((e) => text(e).startsWith('echo: still there?'))
      expect(next.sessionId).toBe(conv)
      const user = await again.entry((e) => e.type === 'user' && text(e) === 'still there?')
      // A visible system notice is a chain node, not a model turn. Preserve the
      // exact chain through both notices instead of assuming a direct parent.
      expect(user.parentUuid).toBe(notices.at(-1)?.uuid ?? first.uuid)
      expect(next.parentUuid).toBe(user.uuid)
      again.send({ type: 'session:end' })
      again.close()
    },
    30_000,
  )

  it('moves an open chat to the app-server of a new sign-in at its next message', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    await say(client, 'before the sign-in change', 'si1')
    const first = await client.entry((e) => text(e).startsWith('echo: before the sign-in change'))
    const runtime = runtimeMod.codexRuntime()
    const old = await runtime.host()
    const auth = path.join(state.home, 'codex-home', 'auth.json')
    try {
      // The Codex terminal signs another account in: new chats go to a new app-server.
      const release = await runtime.acquireTerminal()
      fs.writeFileSync(
        auth,
        JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'account-new', access_token: 'fixture' } }),
      )
      await release()
      expect(old.replacedBecause).toBe('account-changed')
      // The open chat continues on the server's current sign-in, not the old one.
      expect(await say(client, 'after the sign-in change', 'si2')).toMatchObject({ state: 'read' })
      const next = await client.entry((e) => text(e).startsWith('echo: after the sign-in change'))
      expect(next.sessionId).toBe(first.sessionId)
      const notice = await client.entry(
        (e) => e.type === 'system' && String(e.content).includes("server's current ChatGPT sign-in"),
      )
      expect(notice.level).toBe('warning')
      expect(old.alive).toBe(false)
      expect(old.threadCount).toBe(0)
      expect(await runtime.host()).not.toBe(old)
    } finally {
      fs.rmSync(auth, { force: true })
      await client.end(created.sessionId)
      client.close()
    }
  }, 30_000)

  it('signs the shared account in from the ChatGPT card while a Codex console is open', async () => {
    // The console's own Login button is this account action: refusing it while
    // the console runs left the card with an error and "Not signed in".
    const working = runtimeMod.codexRuntime()
    const signedOut = new runtimeMod.CodexRuntime({
      home: path.join(state.home, 'codex-home-console'),
      command: { command: process.execPath, args: [FAKE_CODEX] },
      env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
      extraEnv: { FAKE_CODEX_LOGIN_DELAY_MS: '50' },
    })
    runtimeMod.setCodexRuntimeForTests(signedOut)
    const { codexAccountDriver } = await import('../engine/codex-admin-driver')
    const { codexCardDriver } = await import('../engine/card-drivers')
    try {
      const closeConsole = await signedOut.acquireTerminal()
      try {
        expect(await codexCardDriver.account(true)).toMatchObject({ loggedIn: false, error: null })
        expect(await codexAccountDriver.login()).toMatchObject({ userCode: 'FAKE-1234' })
        await vi.waitFor(
          async () => expect(await codexCardDriver.account(true)).toMatchObject({ loggedIn: true, error: null }),
          { timeout: 10_000 },
        )
      } finally {
        await closeConsole()
      }
      expect(await codexCardDriver.account(true)).toMatchObject({ loggedIn: true, error: null })
    } finally {
      await signedOut.close()
      runtimeMod.setCodexRuntimeForTests(working)
    }
  }, 30_000)
})
