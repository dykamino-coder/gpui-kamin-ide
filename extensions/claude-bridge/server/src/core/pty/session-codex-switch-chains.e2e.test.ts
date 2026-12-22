import { state, port, runtimeMod, newRuntime, createChat, say } from './session-codex-fixture.test-support'
import { switchTo, after, answerAfter } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { BridgeSession } from '@kamin/bridge-client'
import { describe, expect, it, vi } from 'vitest'

describe('engine switch inside one chat', () => {
  it('resumes the switched conversation in the standalone SDK and answers on the new engine', async () => {
    const session = new BridgeSession({
      serverUrl: `http://127.0.0.1:${port}`,
      cwd: '/work/project',
      token: 'tok-a',
      engine: 'claude',
    })
    const wait = { timeoutMs: 15_000 }
    try {
      session.connect()
      const first = await session.ready(wait)
      expect((await session.ask('/fake-note 4217', wait)).text).toContain('4217')
      const conversation = await session.conversation.identified(wait)
      const changes: string[] = []
      session.onMessage((frame) => {
        if (frame.type === 'session:restarted' || frame.type === 'session:engine-switch-failed')
          changes.push(String(frame.engine ?? frame.error))
      })
      expect(session.send({ type: 'session:switch-engine', engine: 'codex', model: 'gpt-fake' })).toBe(true)
      await vi.waitFor(() => expect(changes).toEqual(['codex']), { timeout: 15_000 })
      // Each engine owns a native transcript. Resume the joining engine's id.
      await vi.waitFor(() => expect(session.conversationId).not.toBe(conversation), { timeout: 15_000 })
      const joined = await session.conversation.identified(wait)
      const switched = session.sessionId
      expect(switched).toBeTruthy()
      expect(switched).not.toBe(first.sessionId)
      expect((await session.ask('before reconnect', wait)).text).toMatch(/^echo: before reconnect /)
      session.drop()
      expect((await session.ready(wait)).sessionId).toBe(switched)
      expect(session.conversationId).toBe(joined)
      expect((await session.ask('after reconnect', wait)).text).toMatch(/^echo: after reconnect /)
    } finally {
      session.close()
    }
  }, 60_000)

  // Each chain recalls only at its end: an earlier recall answer would put the
  // marker into the carried history and hide a lost prompt.
  const chains: Array<[string, string[]]> = [
    ['ChatGPT → Claude', ['codex', 'claude']],
    ['ChatGPT → Claude → ChatGPT', ['codex', 'claude', 'codex']],
    ['Claude → ChatGPT → Claude', ['claude', 'codex', 'claude']],
  ]
  const modelOf = (engine: string) => (engine === 'codex' ? 'gpt-fake' : 'claude-sonnet-5-5')
  it.each(chains)(
    "keeps the chat's standing instructions on %s",
    async (_name, [start, ...hops]) => {
      const client = await Client.open(port)
      const marker = `BP-HOP-${start}-${hops.length}`
      await createChat(client, { engine: start, basePrompt: `Standing rule ${marker}: answer tersely.` })
      await say(client, '/fake-note 7', 'h0')
      await client.entry((e) => e.type === 'assistant' && text(e).includes('7'), 15_000)
      for (const engine of hops) {
        expect((await switchTo(client, engine, modelOf(engine))).restarted).toMatchObject({
          type: 'session:restarted',
          engine,
        })
      }
      const mark = client.frames.length
      await say(client, `/fake-recall ${marker}`, 'h1')
      const recall = text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))
      expect(recall).toContain(`Standing rule ${marker}`)
      client.send({ type: 'session:end' })
      client.close()
    },
    60_000,
  )

  it('restarts an empty chat on the other engine, holds a prompt sent meanwhile and refuses the same engine', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    expect((await switchTo(client, 'codex', 'gpt-fake-mini')).restarted).toMatchObject({
      type: 'session:engine-switch-failed',
    })
    // A prompt sent right after the pick waits for the new engine.
    const from = client.frames.length
    client.send({ type: 'session:switch-engine', engine: 'claude', model: 'claude-sonnet-5-5' })
    await say(client, '/fake-note 77', 'e1')
    expect(await client.next((f) => f.type === 'session:restarted', 15_000, from)).toMatchObject({ engine: 'claude' })
    await after(client, from)((e) => e.type === 'assistant' && text(e) === 'noted: 77')
    expect(client.frames.slice(from).some((f) => f.type === 'session:error')).toBe(false)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('REAL121: a new ChatGPT chat whose engine reports no effort runs on the catalog default it shows', async () => {
    const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const lines = () => (fs.existsSync(rpcFile) ? fs.readFileSync(rpcFile, 'utf8').split('\n').filter(Boolean) : [])
    const working = runtimeMod.codexRuntime()
    // Like the real app-server: thread/start answers `reasoningEffort: null`, and
    // a turn without effort runs on a level of its own (here `low`).
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_UNREPORTED_EFFORT: 'low' }))
    try {
      // One chat per connection, as the other tests do.
      const turn = async (id: string) => {
        const client = await Client.open(port)
        const rpc = lines().length
        // Its own folder: a chat in the same folder reopens that folder's last thread.
        const created = await createChat(client, { engine: 'codex', cwd: `/work/real121-${id}` })
        const mark = client.frames.length
        await say(client, `hi ${id}`, id)
        const answer = text(await answerAfter(client, mark, `echo: hi ${id}`))
        const calls = lines()
          .slice(rpc)
          .map((l) => JSON.parse(l) as { method: string; effort: string | null; instructions: string | null })
        client.send({ type: 'session:end' })
        client.close()
        return { created, answer, calls }
      }
      // The catalog names `medium` for gpt-fake: shown, named and sent.
      const listed = await turn('r1')
      expect(listed.created).toMatchObject({ effort: 'medium' })
      expect(listed.calls.find((c) => c.method === 'thread/start')!.instructions).toContain(
        'with reasoning effort `medium`',
      )
      expect(listed.calls.filter((c) => c.method === 'turn/start').map((c) => c.effort)).toEqual(['medium'])
      expect(listed.answer).toContain('effort=medium]')
      // Retire each temporary runtime permanently. A late acquire must not
      // restart its child process after the fixture has switched owners.
      // A catalog without a default: no level is shown and none is sent.
      await runtimeMod.codexRuntime().close({ shutdown: true })
      runtimeMod.setCodexRuntimeForTests(
        newRuntime({ FAKE_CODEX_UNREPORTED_EFFORT: 'low', FAKE_CODEX_NO_DEFAULT_EFFORT: '1' }),
      )
      const unlisted = await turn('r2')
      expect(unlisted.created).toMatchObject({ effort: null })
      expect(unlisted.calls.filter((c) => c.method === 'turn/start').map((c) => c.effort)).toEqual([null])
    } finally {
      await runtimeMod.codexRuntime().close({ shutdown: true })
      runtimeMod.setCodexRuntimeForTests(working)
    }
  }, 60_000)
  it('keeps the chat on the leaving engine when the joining one fails to start (B1)', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'claude' })
    await say(client, '/fake-note 4217', 'f1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 4217', 15_000)
    const first = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    const working = runtimeMod.codexRuntime()
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_THREAD_START_FAIL: 'thread start refused' }))
    try {
      const failed = await switchTo(client, 'codex', 'gpt-fake')
      expect(failed.restarted).toMatchObject({ type: 'session:engine-switch-failed' })
      expect(failed.restarted.error).toContain('thread start refused')
      expect(client.frames.slice(failed.from).some((f) => f.type === 'session:restarted')).toBe(false)
    } finally {
      await runtimeMod.codexRuntime().close({ shutdown: true })
      runtimeMod.setCodexRuntimeForTests(working)
    }
    // The Claude session still runs the chat, with its conversation as it was.
    const mark = client.frames.length
    await say(client, '/fake-recall 4217', 'f2')
    expect(text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))).toContain(
      'noted: 4217',
    )
    expect(
      client.frames.filter((f) => f.type === 'session:conversation-id').every((f) => f.conversationId === first),
    ).toBe(true)
    const { SESSIONS_BASE, sanitizeDirName } = await import('./session-settings')
    const sessionsDir = path.join(SESSIONS_BASE, 'tid-a-' + sanitizeDirName('/work/project'))
    const { readManifest } = await import('../conversation/manifest')
    // No conversation was made of this chat: the failed switch committed nothing.
    const made = fs
      .readdirSync(sessionsDir)
      .map((d) => readManifest(path.join(sessionsDir, d)))
      .filter((m) => m?.segments[0]?.nativeId === first)
    expect(made).toHaveLength(0)
    // And a later switch works.
    expect((await switchTo(client, 'codex', 'gpt-fake')).restarted).toMatchObject({ type: 'session:restarted' })
    client.send({ type: 'session:end' })
    client.close()
  }, 60_000)
})
