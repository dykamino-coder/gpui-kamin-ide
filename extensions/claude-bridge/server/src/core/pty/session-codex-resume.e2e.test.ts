import { state, port, runtimeMod, newRuntime, createChat, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  it('lets an idle ChatGPT chat sleep instead of ending it, and wakes it with the next message', async () => {
    const { sweepIdleSessions } = await import('./session-hibernation')
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex', basePrompt: 'Standing rule BP-SLEEP-3301: answer tersely.' })
    await say(client, 'before sleep', 'z1')
    const first = await client.entry((e) => text(e).startsWith('echo: before sleep'))
    const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId

    // An hour later: the sweep puts the chat to sleep; the client is told it
    // sleeps, not that the session ended (which made it resume at once).
    const mark = client.frames.length
    const config = { idleMs: 15 * 60_000, maxAwake: 0, wakeConcurrency: 2, evictIdleMs: 60_000 }
    expect(sweepIdleSessions(Date.now() + 60 * 60_000, config)).toBeGreaterThanOrEqual(1)
    await client.next((f) => f.type === 'session:activity' && f.hibernation === 'asleep', 15_000, mark)

    await say(client, '/fake-recall BP-SLEEP-3301', 'z2')
    const recall = await client.entry(
      (e) =>
        e.type === 'assistant' &&
        text(e).startsWith('recall:') &&
        client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= mark,
      15_000,
    )
    // Same thread, the chat's standing instructions still there.
    expect(recall.sessionId).toBe(conv)
    expect(text(recall)).toContain('Standing rule BP-SLEEP-3301')
    const after = client.frames.slice(mark)
    expect(after.some((f) => f.type === 'session:activity' && f.hibernation === 'awake')).toBe(true)
    expect(after.some((f) => f.type === 'session:exit')).toBe(false)
    const user = await client.entry((e) => e.type === 'user' && text(e) === '/fake-recall BP-SLEEP-3301')
    expect(user.parentUuid).toBe(first.uuid)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('keeps a ChatGPT chat awake while its turn runs', async () => {
    const { sweepIdleSessions } = await import('./session-hibernation')
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, '/fake-slow', 'w1')
    await client.next((f) => f.type === 'session:activity' && f.isWorking === true, 15_000)
    const mark = client.frames.length
    const config = { idleMs: 15 * 60_000, maxAwake: 0, wakeConcurrency: 2, evictIdleMs: 60_000 }
    sweepIdleSessions(Date.now() + 60 * 60_000, config)
    await new Promise((r) => setTimeout(r, 300))
    expect(client.frames.slice(mark).some((f) => f.type === 'session:activity' && f.hibernation === 'asleep')).toBe(
      false,
    )
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('resumes a codex chat on the model and effort chosen after its last turn', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    expect(created.codexCollaboration).toEqual({ selected: 'default', available: ['default', 'plan'] })
    await say(client, 'first turn', 'k1')
    await client.entry((e) => text(e).startsWith('echo: first turn [model=gpt-fake effort=medium]'))
    const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    // Chosen in the chat, no turn afterwards: codex's rollout does not know it yet.
    client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini')
    client.send({ type: 'session:change-effort', effort: 'low' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'low')
    client.send({ type: 'session:codex-collaboration', sessionId: created.sessionId, mode: 'plan' })
    await client.next((f) => f.type === 'session:codex-collaboration' && f.codexCollaboration.selected === 'plan')
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime())

    const again = await Client.open(port)
    again.send({
      type: 'session:resume',
      token: 'tok-a',
      conversationId: conv,
      protocolVersion: 1,
      cwd: '/work/project',
    })
    const resumed = await again.next((f) => f.type === 'session:created')
    expect(resumed).toMatchObject({
      codexCollaboration: { selected: 'plan', available: ['default', 'plan'] },
      engine: 'codex',
      model: 'gpt-fake-mini',
      effort: 'low',
    })
    await say(again, 'after restart', 'k2')
    await again.entry((e) => text(e) === 'echo: after restart [model=gpt-fake-mini effort=low]')
    const first = await again.entry((e) => e.subtype === 'codex_turn_request' && e.requestedEffort === 'low')
    again.send({ type: 'session:change-effort', effort: 'xhigh' })
    await again.next((f) => f.type === 'session:model-changed' && f.effort === 'xhigh')
    again.send({ type: 'session:codex-collaboration', sessionId: resumed.sessionId, mode: 'default' })
    await again.next((f) => f.type === 'session:codex-collaboration' && f.codexCollaboration.selected === 'default')
    // The Plan turn proposed a plan: picking Default approved it, and the
    // approval ran codex's own implementation turn.
    await again.entry((e) => text(e) === 'echo: Implement the plan. [model=gpt-fake-mini effort=xhigh]')
    await say(again, 'next turn', 'k3')
    const second = await again.entry((e) => e.subtype === 'codex_turn_request' && e.requestedEffort === 'xhigh')
    expect(second.turnId).not.toBe(first.turnId)
    await again.entry((e) => text(e) === 'echo: next turn [model=gpt-fake-mini effort=xhigh]')
    const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const requests = fs
      .readFileSync(rpcFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(
      requests
        .filter((r) => r.method === 'turn/start')
        .slice(-3)
        .map((r) => r.effort),
    ).toEqual([first.requestedEffort, second.requestedEffort, second.requestedEffort])
    const defaultMode = {
      mode: 'default',
      settings: { model: 'gpt-fake-mini', reasoning_effort: 'xhigh', developer_instructions: null },
    }
    expect(
      requests
        .filter((r) => r.method === 'turn/start')
        .slice(-3)
        .map((r) => r.collaborationMode),
    ).toEqual([
      { mode: 'plan', settings: { model: 'gpt-fake-mini', reasoning_effort: 'low', developer_instructions: null } },
      defaultMode,
      defaultMode,
    ])
    again.send({ type: 'session:end' })
    again.close()
  }, 30_000)

  it('brings a base prompt saved after the first turn and the exact model to the resumed thread, once', async () => {
    // Owner's case: the thread ran turns before the prompt was saved; after a
    // restart codex resumes it, and resume instructions never reach its context.
    // Answers already given (a resumed chat replays them) are not the new one.
    const answered = new Set<string>()
    const recall = async (c: Client, word: string, id: string) => {
      await say(c, `/fake-recall ${word}`, id)
      const hit = await c.entry((e) => e.type === 'assistant' && text(e).startsWith('recall:') && !answered.has(e.uuid))
      answered.add(hit.uuid)
      return text(hit)
    }
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    expect(await recall(client, 'BP-RES-7310', 'p1')).toBe('recall: nothing about BP-RES-7310')
    // The model line arrives with the first turn (the start named no model).
    expect(await recall(client, 'runs on the model', 'p1m')).toContain('`gpt-fake`')
    const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close()
    runtimeMod.setCodexRuntimeForTests(newRuntime())

    const again = await Client.open(port)
    again.send({
      type: 'session:resume',
      token: 'tok-a',
      conversationId: conv,
      protocolVersion: 1,
      cwd: '/work/project',
      basePrompt: 'Saved later BP-RES-7310: reply in Russian.',
    })
    expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ engine: 'codex' })
    const seen = await recall(again, 'BP-RES-7310', 'p2')
    expect(seen.split('Saved later BP-RES-7310')).toHaveLength(2)
    // The chat shows the message, not the context sent in front of it.
    const bubble = await again.entry((e) => e.type === 'user' && text(e).includes('/fake-recall BP-RES-7310'))
    expect(text(bubble)).toBe('/fake-recall BP-RES-7310')
    // Delivered once: the next turns do not repeat it.
    expect((await recall(again, 'BP-RES-7310', 'p3')).split('Saved later BP-RES-7310')).toHaveLength(2)

    // A model and effort switch updates the model line once, without the prompt again.
    again.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    await again.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini')
    again.send({ type: 'session:change-effort', effort: 'low' })
    await again.next((f) => f.type === 'session:model-changed' && f.effort === 'low')
    const lines = await recall(again, 'runs on the model', 'p4')
    expect(lines).toContain('This chat runs on the model `gpt-fake-mini` with reasoning effort `low`.')
    expect(lines.split('`gpt-fake-mini`')).toHaveLength(2)
    expect((await recall(again, 'BP-RES-7310', 'p5')).split('Saved later BP-RES-7310')).toHaveLength(2)
    expect((await recall(again, 'gpt-fake-mini', 'p6')).split('runs on the model `gpt-fake-mini`')).toHaveLength(2)
    again.send({ type: 'session:end' })
    again.close()
  }, 40_000)
})
