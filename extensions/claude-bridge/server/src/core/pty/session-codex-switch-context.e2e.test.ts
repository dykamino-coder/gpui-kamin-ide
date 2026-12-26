import { state, port, createChat, say } from './session-codex-fixture.test-support'
import { switchTo, after, answerAfter } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('engine switch inside one chat', () => {
  it.each(['claude', 'codex'] as const)(
    'preserves answers across an empty segment on return to %s',
    async (first) => {
      const client = await Client.open(port)
      const other = first === 'codex' ? 'claude' : 'codex'
      const model = { codex: 'gpt-fake', claude: 'claude-sonnet-5-5' }
      try {
        expect(await createChat(client, { engine: first, cwd: state.home })).toMatchObject({ engine: first })
        await say(client, first === 'claude' ? '/fake-note 4217' : 'remember 4217', 'handoff-first')
        const original = text(await client.entry((e) => e.type === 'assistant' && text(e).includes('4217')))
        expect((await switchTo(client, other, model[other])).restarted.engine).toBe(other)
        expect((await switchTo(client, first, model[first])).restarted.engine).toBe(first)
        // The engine continues its own session, and the other one said
        // nothing meanwhile: no history block is handed to it.
        let from = client.frames.length
        await say(client, '/fake-recall previously selected', 'handoff-selection')
        expect(text(await answerAfter(client, from, 'recall:'))).not.toContain('previously selected:')
        from = client.frames.length
        await say(client, '/fake-recall 4217', 'handoff-answer')
        expect(text(await answerAfter(client, from, 'recall:'))).toContain(original)
      } finally {
        client.send({ type: 'session:end' })
        client.close()
      }
    },
    45_000,
  )

  it('carries the conversation Claude → ChatGPT → Claude in the same chat and resumes it', async () => {
    const client = await Client.open(port)
    expect(await createChat(client, { engine: 'claude' })).toMatchObject({ type: 'session:created', engine: 'claude' })
    await say(client, '/fake-note 4217', 'n1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 4217', 15_000)
    const first = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    // The engine's catalog names the model in the switch line once it has been read.
    const catalogAt = client.frames.length
    client.send({ type: 'codex:models', token: 'tok-a' })
    await client.next((f) => f.type === 'codex:models', 15_000, catalogAt)

    // Claude → ChatGPT: same socket, same chat; the conversation gets its own id.
    const toGpt = await switchTo(client, 'codex', 'gpt-fake')
    expect(toGpt.restarted).toMatchObject({ type: 'session:restarted', engine: 'codex', model: 'gpt-fake' })
    expect(toGpt.restarted.engineSwitch.prepareMs).toBeLessThan(200)
    // The joining ChatGPT offers its task modes as a new ChatGPT chat does.
    expect(toGpt.restarted.codexCollaboration).toEqual({ selected: 'default', available: ['default', 'plan'] })
    expect(client.frames.slice(toGpt.from).some((f) => f.type === 'jsonl:status' && f.compacted)).toBe(true)
    const id = (
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId !== first, 15_000, toGpt.from)
    ).conversationId
    const since = after(client, toGpt.from)
    await since((e) => e.type === 'assistant' && text(e) === 'noted: 4217') // history replayed into the chat
    await since((e) => e.subtype === 'engine_switch' && e.model === 'gpt-fake' && e.content === '→ GPT Fake')
    let mark = client.frames.length
    await say(client, '/fake-recall 4217', 'g1')
    const gptRecall = await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:'))
    expect(text(gptRecall)).toContain('noted: 4217')
    mark = client.frames.length
    await say(client, 'my dog is called Sharik', 'g2')
    await after(client, mark)((e) => text(e).startsWith('echo: my dog is called Sharik'))

    // ChatGPT → Claude: the new Claude session knows both segments.
    const toClaude = await switchTo(client, 'claude', 'claude-sonnet-5-5')
    expect(toClaude.restarted).toMatchObject({ engine: 'claude', model: 'claude-sonnet-5-5' })
    const back = after(client, toClaude.from)
    // The divider names the model as its engine's list does.
    await back((e) => e.subtype === 'engine_switch' && e.model === 'claude-sonnet-5-5' && e.content === '→ Sonnet 5.5')
    expect((await client.next((f) => f.type === 'session:conversation-id', 15_000, toClaude.from)).conversationId).toBe(
      id,
    )
    mark = client.frames.length
    await say(client, '/fake-recall Sharik', 'c2')
    const claudeRecall = await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:'))
    expect(text(claudeRecall)).toContain('my dog is called Sharik')
    mark = client.frames.length
    await say(client, '/fake-recall 4217', 'c3')
    expect(text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))).toContain(
      'noted: 4217',
    )
    console.info('engine switch timings', {
      toGpt: toGpt.restarted.engineSwitch,
      toGptMs: Math.round(toGpt.ms),
      toClaude: toClaude.restarted.engineSwitch,
      toClaudeMs: Math.round(toClaude.ms),
    })

    // One transcript: every segment on one parent chain, two switch markers.
    const { SESSIONS_BASE } = await import('./session-settings')
    const { unifiedLogPath } = await import('../conversation/conversation-ref')
    const dir = path.join(
      SESSIONS_BASE,
      'tid-a-' + (await import('./session-settings')).sanitizeDirName('/work/project'),
      id,
    )
    const log = fs
      .readFileSync(unifiedLogPath({ id, dir }), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(log.filter((e) => e.subtype === 'engine_switch')).toHaveLength(2)
    const byUuid = new Map(log.map((e) => [e.uuid, e]))
    const chain: any[] = []
    for (let e = log.filter((x) => !x.isSidechain).at(-1); e; e = byUuid.get(e.parentUuid)) chain.push(e)
    const chained = chain.map(text)
    for (const needle of ['noted: 4217', 'echo: my dog is called Sharik [model=gpt-fake effort=high]'])
      expect(chained).toContain(needle)
    expect(chain.at(-1)).toMatchObject({ sessionId: first }) // back into the chat's first segment

    client.send({ type: 'session:end' })
    client.close()

    // Reopening the chat resumes the conversation on its current engine.
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', conversationId: id, protocolVersion: 1, cwd: '/work/project' })
    expect(await again.next((f) => f.type === 'session:created' || f.type === 'session:error', 15_000)).toMatchObject({
      type: 'session:created',
      engine: 'claude',
    })
    await again.entry((e) => e.type === 'assistant' && text(e) === 'noted: 4217', 15_000)
    await again.entry((e) => text(e).startsWith('echo: my dog is called Sharik'), 15_000)
    again.send({ type: 'session:end' })
    again.close()
  }, 60_000)

  it('REAL119: receipts after a switch carry the user text, the engine gets the history, both ways', async () => {
    const client = await Client.open(port)
    const receipts = (id: string) => client.frames.filter((f) => f.type === 'session:submission' && f.id === id)
    const settled = (id: string, from: number) =>
      client.next(
        (f) => f.type === 'session:submission' && f.id === id && ['read', 'fallback', 'uncertain'].includes(f.state),
        15_000,
        from,
      )
    expect(await createChat(client, { engine: 'claude' })).toMatchObject({ engine: 'claude' })
    await say(client, '/fake-note 5307', 'r1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 5307', 15_000)

    // Claude → ChatGPT: the first turn carries the hidden history.
    await switchTo(client, 'codex', 'gpt-fake')
    let mark = client.frames.length
    client.send({ type: 'session:submitText', data: 'first on gpt', submissionId: 'g1' })
    expect(await settled('g1', mark)).toMatchObject({ state: 'read', text: 'first on gpt' })
    await after(client, mark)((e) => text(e).startsWith('echo: first on gpt'))
    mark = client.frames.length
    await say(client, '/fake-recall 5307', 'g2')
    expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: 5307')

    // ChatGPT → Claude: same contract on the terminal/mod path.
    await switchTo(client, 'claude', 'claude-sonnet-5-5')
    mark = client.frames.length
    client.send({ type: 'session:submitText', data: 'first on claude', submissionId: 'c1' })
    await settled('c1', mark)
    mark = client.frames.length
    await say(client, '/fake-recall 5307', 'c2')
    expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: 5307')
    for (const [id, typed] of [
      ['g1', 'first on gpt'],
      ['g2', '/fake-recall 5307'],
      ['c1', 'first on claude'],
      ['c2', '/fake-recall 5307'],
    ] as const) {
      expect(receipts(id).length).toBeGreaterThan(0)
      for (const r of receipts(id)) expect(r.text).toBe(typed)
    }
    client.send({ type: 'session:end' })
    client.close()
  }, 60_000)
})
