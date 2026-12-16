import { state, port, createChat, say } from './session-codex-fixture.test-support'
import { switchTo, answerAfter } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('engine switch inside one chat', () => {
  it('REAL119: the model gets its exact id and effort: new chat, effort change, both switches, resume', async () => {
    const client = await Client.open(port)
    // What the engine was actually told (instructions, inputs), not a helper's output.
    const told = async (word: string, id: string) => {
      const mark = client.frames.length
      await say(client, `/fake-recall ${word}`, id)
      const answer = await answerAfter(client, mark, 'recall:')
      return text(answer)
        .slice('recall: '.length)
        .split(' | ')
        .filter((line) => !line.startsWith('/fake-recall'))
    }
    // A new ChatGPT chat that picked neither model nor effort: the catalog default.
    await createChat(client, { engine: 'codex' })
    expect(await told('chat runs', 'm1')).toEqual([
      'This chat runs on the model `gpt-fake` with reasoning effort `medium`.',
    ])
    client.send({ type: 'session:change-effort', effort: 'high' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'high')
    expect((await told('chat runs', 'm2')).at(-1)).toBe(
      'This chat runs on the model `gpt-fake` with reasoning effort `high`.',
    )
    // ChatGPT → Claude: the Claude CLI is told its effort (it names its id itself).
    await switchTo(client, 'claude', 'claude-sonnet-5-5')
    expect(await told('reasoning effort', 'm3')).toContain(
      'This chat was started with reasoning effort `high`. A later `/effort` command, or a Bridge note in a user message that names a new reasoning effort, sets the current level.',
    )
    // Claude → ChatGPT: the joining engine keeps the chat's effort. It
    // continues its own thread, which was told the earlier model: the line
    // for the new model and effort reaches it with this turn.
    await switchTo(client, 'codex', 'gpt-fake-mini')
    expect(await told('chat runs', 'm4')).toContain(
      'This chat runs on the model `gpt-fake-mini` with reasoning effort `high`.',
    )
    const id = client.frames.filter((f) => f.type === 'session:conversation-id').at(-1)!.conversationId
    client.send({ type: 'session:end' })
    client.close()
    // Reopened: the resumed thread keeps the line it was given, no second copy.
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', conversationId: id, protocolVersion: 1, cwd: '/work/project' })
    await again.next((f) => f.type === 'session:created', 15_000)
    const mark = again.frames.length
    again.send({ type: 'session:submitText', data: '/fake-recall chat runs', submissionId: 'm5' })
    // The reopened chat replays the earlier answers: only a new one counts.
    const earlier = new Set(client.entries().map((e) => e.uuid))
    const answer = await again.entry(
      (e) =>
        e.type === 'assistant' &&
        text(e).startsWith('recall:') &&
        !earlier.has(e.uuid) &&
        again.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= mark,
      15_000,
    )
    expect(text(answer)).toContain('This chat runs on the model `gpt-fake-mini` with reasoning effort `high`.')
    again.send({ type: 'session:end' })
    again.close()
  }, 60_000)

  it('continues its own codex thread on the model picked for the switch, not the one chosen in it before', async () => {
    const client = await Client.open(port)
    try {
      await createChat(client, { engine: 'codex' })
      client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
      await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini')
      await say(client, 'first on mini', 'k1')
      await client.entry((e) => text(e).startsWith('echo: first on mini'))
      await switchTo(client, 'claude', 'claude-sonnet-5-5')
      const back = await switchTo(client, 'codex', 'gpt-fake')
      expect(back.restarted).toMatchObject({ engine: 'codex', model: 'gpt-fake' })
      const mark = client.frames.length
      await say(client, '/fake-recall chat runs', 'k2')
      const lines = text(await answerAfter(client, mark, 'recall:'))
        .slice('recall: '.length)
        .split(' | ')
      expect(lines.some((l) => l.startsWith('This chat runs on the model `gpt-fake` '))).toBe(true)
      // Its own thread is resumed on the model picked for the switch.
      const rpc = fs
        .readFileSync(path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
      expect(rpc.filter((r) => r.method === 'thread/resume').at(-1)?.model).toBe('gpt-fake')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 60_000)

  it('ChatGPT gets the Claude turns as its own thread history, with no hidden block, joining or returning', async () => {
    const client = await Client.open(port)
    try {
      await createChat(client, { engine: 'claude' })
      await say(client, '/fake-note HERON-1', 'n1')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: HERON-1', 15_000)
      const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
      const rpcSince = (from: number) =>
        (fs.existsSync(rpcFile) ? fs.readFileSync(rpcFile, 'utf8').split('\n').filter(Boolean) : [])
          .slice(from)
          .map((l) => JSON.parse(l) as { method: string; instructions: string | null })
      const before = rpcSince(0).length
      // Joining: a new thread that already holds the Claude turns.
      const join = await switchTo(client, 'codex', 'gpt-fake')
      // It started exactly one thread — the session's own, with Bridge's
      // instructions — and no bare history thread beside it.
      const starts = rpcSince(before).filter((r) => r.method === 'thread/start')
      expect(starts).toHaveLength(1)
      expect(starts[0]!.instructions).toBeTruthy()
      expect(rpcSince(before).map((r) => r.method)).toContain('thread/inject_items')
      expect(join.restarted.engineSwitch.contextBytes).toBe(0)
      let mark = client.frames.length
      await say(client, '/fake-recall HERON-1', 'n2')
      expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: HERON-1')

      await switchTo(client, 'claude', 'claude-sonnet-5-5')
      await say(client, '/fake-note HERON-2', 'n3')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: HERON-2', 15_000)
      // Returning: its own thread, given the turns it missed.
      const back = await switchTo(client, 'codex', 'gpt-fake')
      expect(back.restarted.engineSwitch.contextBytes).toBe(0)
      mark = client.frames.length
      await say(client, '/fake-recall HERON-2', 'n4')
      const recall = text(await answerAfter(client, mark, 'recall:'))
      expect(recall).toContain('noted: HERON-2')
      expect(recall).not.toContain('bridge-context')
      expect(rpcSince(before).filter((r) => r.method === 'thread/inject_items').length).toBeGreaterThanOrEqual(2)
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 60_000)
})
