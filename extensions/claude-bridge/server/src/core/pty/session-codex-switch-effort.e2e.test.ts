import { state, port, runtimeMod, newRuntime, createChat, say } from './session-codex-fixture.test-support'
import { switchTo, after, answerAfter } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('engine switch inside one chat', () => {
  it('an app-server without thread/inject_items leaves the native Claude session working', async () => {
    const client = await Client.open(port)
    const working = runtimeMod.codexRuntime()
    try {
      await createChat(client, { engine: 'claude' })
      await say(client, '/fake-note EGRET-1', 'e1')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: EGRET-1', 15_000)
      // No native write capability: reject the switch before stopping Claude.
      runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_NO_INJECT: '1' }))
      const join = await switchTo(client, 'codex', 'gpt-fake')
      expect(join.restarted).toMatchObject({ type: 'session:engine-switch-failed' })
      expect(join.restarted.error).toContain('could not accept the conversation')
      expect(client.frames.slice(join.from).some((f) => f.type === 'session:restarted')).toBe(false)
      let mark = client.frames.length
      await say(client, '/fake-recall EGRET-1', 'e2')
      expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: EGRET-1')
      await say(client, '/fake-note EGRET-2', 'e3')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: EGRET-2', 15_000)
      const back = await switchTo(client, 'codex', 'gpt-fake')
      expect(back.restarted).toMatchObject({ type: 'session:engine-switch-failed' })
      mark = client.frames.length
      await say(client, '/fake-recall EGRET-2', 'e4')
      expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: EGRET-2')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(working)
    }
  }, 60_000)
  it('REAL120: the effort the chat shows is the one turn/start names and the model line states', async () => {
    const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const rpcCount = () =>
      fs.existsSync(rpcFile) ? fs.readFileSync(rpcFile, 'utf8').split('\n').filter(Boolean).length : 0
    const rpcSince = (from: number) =>
      fs
        .readFileSync(rpcFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .slice(from)
        .map(
          (line) =>
            JSON.parse(line) as {
              method: string
              model: string | null
              effort: string | null
              instructions: string | null
            },
        )
    let client = await Client.open(port)
    // One turn: what the engine ran it with (its echo), and what turn/start carried.
    const turn = async (message: string, id: string) => {
      const mark = client.frames.length
      const rpc = rpcCount()
      await say(client, message, id)
      const answer = text(await answerAfter(client, mark, `echo: ${message}`))
      const starts = rpcSince(rpc).filter((r) => r.method === 'turn/start')
      return { ran: /effort=(\w+)\]/.exec(answer)?.[1], sent: starts.map((r) => r.effort) }
    }
    const line = async (id: string) => {
      const mark = client.frames.length
      await say(client, '/fake-recall chat runs', id)
      return text(await answerAfter(client, mark, 'recall:'))
        .split(' | ')
        .filter((l) => l.startsWith('This chat runs'))
        .at(-1)
    }

    // (a) A new ChatGPT chat shows the effort its engine resolves (thread/start
    // gets that line); High picked in the selector reaches the first turn.
    let rpc = rpcCount()
    expect(await createChat(client, { engine: 'codex' })).toMatchObject({ effort: 'medium' })
    const start = rpcSince(rpc).find((r) => r.method === 'thread/start')!
    expect(start).toMatchObject({ effort: null })
    expect(start.instructions).toContain('This chat runs on the model `gpt-fake` with reasoning effort `medium`.')
    expect(await turn('a0', 'a0')).toEqual({ ran: 'medium', sent: ['medium'] })
    client.send({ type: 'session:change-effort', effort: 'high' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'high')
    expect(await turn('a1', 'a1')).toEqual({ ran: 'high', sent: ['high'] })
    expect(await line('a2')).toBe('This chat runs on the model `gpt-fake` with reasoning effort `high`.')
    client.send({ type: 'session:end' })
    client.close()

    // (b) Claude on High → ChatGPT: the chat stays on High in the UI and in the engine.
    client = await Client.open(port)
    expect(await createChat(client, { engine: 'claude' })).toMatchObject({ effort: 'high' })
    rpc = rpcCount()
    const { restarted } = await switchTo(client, 'codex', 'gpt-fake')
    expect(restarted).toMatchObject({ type: 'session:restarted', engine: 'codex', effort: 'high' })
    expect(rpcSince(rpc).find((r) => r.method === 'thread/start')!.instructions).toContain(
      'This chat runs on the model `gpt-fake` with reasoning effort `high`.',
    )
    expect(await turn('b1', 'b1')).toEqual({ ran: 'high', sent: ['high'] })

    // (c) The selector mid-chat: the next turn and the line follow it, both ways.
    client.send({ type: 'session:change-effort', effort: 'low' })
    expect(await client.next((f) => f.type === 'session:model-changed')).toMatchObject({ effort: 'low', inPlace: true })
    expect(await turn('c1', 'c1')).toEqual({ ran: 'low', sent: ['low'] })
    expect(await line('c2')).toBe('This chat runs on the model `gpt-fake` with reasoning effort `low`.')
    const back = client.frames.length
    client.send({ type: 'session:change-effort', effort: 'high' })
    expect(await client.next((f) => f.type === 'session:model-changed', 10_000, back)).toMatchObject({ effort: 'high' })
    expect(await turn('c3', 'c3')).toEqual({ ran: 'high', sent: ['high'] })
    expect(await line('c4')).toBe('This chat runs on the model `gpt-fake` with reasoning effort `high`.')

    // Reopened (thread/resume): the chat still shows and runs High.
    const conversationId = client.frames.filter((f) => f.type === 'session:conversation-id').at(-1)!.conversationId
    const { findSessionByConversation } = await import('./session-core')
    client.send({ type: 'session:end' })
    // The end and resume travel on different sockets. Wait for the old owner
    // to stop; otherwise a valid live reattach need not call thread/resume.
    await vi.waitFor(() => expect(findSessionByConversation('tid-a', conversationId)).toBeUndefined())
    client.close()
    client = await Client.open(port)
    rpc = rpcCount()
    client.send({ type: 'session:resume', token: 'tok-a', conversationId, protocolVersion: 1, cwd: '/work/project' })
    expect(await client.next((f) => f.type === 'session:created', 15_000)).toMatchObject({ effort: 'high' })
    expect(client.frames.find((f) => f.type === 'session:created')?.reattached).not.toBe(true)
    expect(rpcSince(rpc).some((r) => r.method === 'thread/resume')).toBe(true)
    expect(await turn('r1', 'r1')).toEqual({ ran: 'high', sent: ['high'] })

    // (d) ChatGPT → Claude keeps it too.
    const toClaude = await switchTo(client, 'claude', 'claude-sonnet-5-5')
    expect(toClaude.restarted).toMatchObject({ engine: 'claude', effort: 'high' })
    client.send({ type: 'session:end' })
    client.close()
  }, 90_000)
  it("keeps the chat's standing instructions across Claude → ChatGPT → Claude, exactly once", async () => {
    const client = await Client.open(port)
    const basePrompt = 'Standing rule BP-MARK-5521: answer tersely.'
    await createChat(client, { engine: 'claude', basePrompt })
    await say(client, '/fake-note 9', 'b1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 9', 15_000)

    const toGpt = await switchTo(client, 'codex', 'gpt-fake')
    expect(toGpt.restarted).toMatchObject({ type: 'session:restarted', engine: 'codex' })
    let mark = client.frames.length
    await say(client, '/fake-recall BP-MARK-5521', 'b2')
    const recall = text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))
    // The developer instructions of the codex thread carry the prompt, once.
    expect(recall).toContain('Standing rule BP-MARK-5521')
    expect(recall.split('BP-MARK-5521')).toHaveLength(2)

    // Back on Claude and on ChatGPT again: still there (the new segment keeps it too).
    expect((await switchTo(client, 'claude', 'claude-sonnet-5-5')).restarted).toMatchObject({ engine: 'claude' })
    expect((await switchTo(client, 'codex', 'gpt-fake')).restarted).toMatchObject({ engine: 'codex' })
    mark = client.frames.length
    await say(client, '/fake-recall BP-MARK-5521', 'b3')
    const again = text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))
    expect(again.split('Standing rule BP-MARK-5521')).toHaveLength(2)

    // Another chat without a prompt does not get this one.
    const other = await Client.open(port)
    await createChat(other, { engine: 'codex' })
    const from = other.frames.length
    await say(other, '/fake-recall BP-MARK-5521', 'o1')
    const none = await other.entry(
      (e) =>
        e.type === 'assistant' &&
        text(e).startsWith('recall:') &&
        other.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= from,
      15_000,
    )
    expect(text(none)).toBe('recall: nothing about BP-MARK-5521')
    for (const c of [client, other]) {
      c.send({ type: 'session:end' })
      c.close()
    }
  }, 60_000)
})
