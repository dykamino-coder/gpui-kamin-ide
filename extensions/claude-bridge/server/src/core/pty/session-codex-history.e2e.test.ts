import { state, port, runtimeMod, newRuntime, createChat, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  it("gives a ChatGPT chat the user's synced CLAUDE.md and the project's AGENTS.md, also after resume", async () => {
    // Owner 20.11: a resumed GPT chat did not know CLAUDE.md / AGENTS.md. A
    // Claude session reads them from its session CLAUDE.md; codex never did.
    const hash = (s: string) => require('node:crypto').createHash('sha256').update(s).digest('hex').slice(0, 16)
    const sync = path.join(state.home, 'data', 'bridge-sync')
    const userDir = path.join(sync, 'users', hash('tok-a'))
    const projDir = path.join(sync, 'projects', hash('tok-a'), hash('/work/project'))
    fs.mkdirSync(userDir, { recursive: true })
    fs.mkdirSync(projDir, { recursive: true })
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'User rule UCM-4410: sign every answer.\n')
    fs.writeFileSync(path.join(projDir, 'AGENTS.md'), 'Project rule PAG-4411: run tests first.\n')
    const answered = new Set<string>()
    const recall = async (c: Client, word: string, id: string) => {
      await say(c, `/fake-recall ${word}`, id)
      const hit = await c.entry((e) => e.type === 'assistant' && text(e).startsWith('recall:') && !answered.has(e.uuid))
      answered.add(hit.uuid)
      return text(hit)
    }
    try {
      const client = await Client.open(port)
      await createChat(client, { engine: 'codex' })
      expect(await recall(client, 'UCM-4410', 's1')).toContain('User rule UCM-4410')
      expect(await recall(client, 'PAG-4411', 's2')).toContain('Project rule PAG-4411')
      const conv = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
      client.send({ type: 'session:end' })
      client.close()
      await runtimeMod.codexRuntime().close({ shutdown: true })
      runtimeMod.setCodexRuntimeForTests(newRuntime())

      // Edited while the chat was closed: the resumed thread learns the new text once.
      fs.writeFileSync(path.join(projDir, 'AGENTS.md'), 'Project rule PAG-5512: lint before commit.\n')
      const again = await Client.open(port)
      again.send({
        type: 'session:resume',
        token: 'tok-a',
        conversationId: conv,
        protocolVersion: 1,
        cwd: '/work/project',
      })
      expect(await again.next((f) => f.type === 'session:created')).toMatchObject({ engine: 'codex' })
      expect((await recall(again, 'PAG-5512', 's3')).split('Project rule PAG-5512')).toHaveLength(2)
      expect(await recall(again, 'UCM-4410', 's4')).toContain('User rule UCM-4410')
      expect((await recall(again, 'PAG-5512', 's5')).split('Project rule PAG-5512')).toHaveLength(2)
      again.send({ type: 'session:end' })
      again.close()
    } finally {
      fs.rmSync(path.join(sync, 'users'), { recursive: true, force: true })
      fs.rmSync(path.join(sync, 'projects'), { recursive: true, force: true })
    }
  }, 40_000)

  it('continues a chat that never ran a turn on a new thread after a restart, with its choice', async () => {
    // codex 0.160.1 writes a rollout only with the first turn (acceptance
    // 2026-11-12: such a chat came back as "Conversation not found").
    await runtimeMod.codexRuntime().close({ shutdown: true })
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_ROLLOUT_ON_TURN: '1' }))
    const { codexTranscriptPath } = await import('./codex-transcript-state')
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini')
    client.send({ type: 'session:change-effort', effort: 'low' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'low')
    const settingsDir = created.settingsDir as string
    const choice = fs.readdirSync(settingsDir).find((f) => f.startsWith('codex-choice-'))!
    const threadId = choice.slice('codex-choice-'.length, -'.json'.length)
    // The chat's transcript holds only a notice (e.g. a blocked first message).
    const transcript = codexTranscriptPath(settingsDir, threadId)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const notice = { type: 'system', uuid: 'n1', parentUuid: null, timestamp: new Date().toISOString() }
    fs.writeFileSync(
      transcript,
      JSON.stringify({ ...notice, sessionId: threadId, engine: 'codex', content: 'x' }) + '\n',
    )
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close({ shutdown: true })
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_ROLLOUT_ON_TURN: '1' }))

    const again = await Client.open(port)
    again.send({
      type: 'session:resume',
      noSpawnOnNotFound: true,
      token: 'tok-a',
      conversationId: threadId,
      protocolVersion: 1,
      cwd: '/work/project',
    })
    const resumed = await again.next(
      (f) => f.type === 'session:created' || f.type === 'session:resume-not-found' || f.type === 'session:error',
    )
    expect(resumed).toMatchObject({ type: 'session:created', engine: 'codex', model: 'gpt-fake-mini', effort: 'low' })
    expect(resumed.resumeNotFound).toBeUndefined()
    // Nothing to replay; the new thread's id reaches the client with its transcript.
    await again.next((f) => f.type === 'jsonl:status' && f.replayComplete === true)
    await say(again, 'first turn', 'k1')
    await again.entry((e) => text(e) === 'echo: first turn [model=gpt-fake-mini effort=low]')
    const next = (await again.next((f) => f.type === 'session:conversation-id')).conversationId
    expect(next).not.toBe(threadId)
    again.send({ type: 'session:end' })
    again.close()
    await runtimeMod.codexRuntime().close({ shutdown: true })
    runtimeMod.setCodexRuntimeForTests(newRuntime())
  }, 30_000)

  it('refuses a chat whose thread the Codex terminal writes, with a plain reason and no new thread', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    await say(client, 'before the terminal', 'w1')
    const threadId = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close({ shutdown: true })
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_THREAD_WRITER_BUSY: '1' }))
    try {
      const again = await Client.open(port)
      again.send({
        type: 'session:resume',
        noSpawnOnNotFound: true,
        token: 'tok-a',
        conversationId: threadId,
        protocolVersion: 1,
        cwd: '/work/project',
      })
      const answer = await again.next(
        (f) => f.type === 'session:created' || f.type === 'session:resume-not-found' || f.type === 'session:error',
      )
      expect(answer.type).toBe('session:error')
      expect(answer.error).toContain('open in another Codex process')
      expect(answer.error).not.toContain('active writer')
      expect(created.settingsDir).toBeTruthy()
      again.close()
    } finally {
      await runtimeMod.codexRuntime().close({ shutdown: true })
      runtimeMod.setCodexRuntimeForTests(newRuntime())
    }
  }, 30_000)

  it('reports a resume failure that is not "no rollout found" instead of starting a new thread', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, 'before the failure', 'r1')
    const threadId = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    client.send({ type: 'session:end' })
    client.close()
    await runtimeMod.codexRuntime().close({ shutdown: true })
    runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_RESUME_FAIL: 'fake app-server is busy' }))
    try {
      const again = await Client.open(port)
      again.send({
        type: 'session:resume',
        token: 'tok-a',
        conversationId: threadId,
        protocolVersion: 1,
        cwd: '/work/project',
      })
      const answer = await again.next(
        (f) => f.type === 'session:created' || f.type === 'session:resume-not-found' || f.type === 'session:error',
      )
      expect(answer.type).toBe('session:error')
      expect(answer.error).toContain('fake app-server is busy')
      again.close()
    } finally {
      await runtimeMod.codexRuntime().close({ shutdown: true })
      runtimeMod.setCodexRuntimeForTests(newRuntime())
    }
  }, 30_000)
})
