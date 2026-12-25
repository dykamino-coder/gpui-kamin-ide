import { state, port, runtimeMod, newRuntime, createChat, say } from './session-codex-fixture.test-support'
import { switchTo, after } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('engine switch inside one chat', () => {
  it('a second switch sent during the first waits and is refused; one conversation id (S3)', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'claude' })
    await say(client, '/fake-note 31', 'd1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 31', 15_000)
    // As the real client does. The server repeats an unacknowledged id every
    // second, also between this switch's request and its start.
    const { sessionId, conversationId, revision } = await client.next((f) => f.type === 'session:conversation-id')
    client.send({ type: 'session:conversation-id-ack', sessionId, conversationId, revision })
    const from = client.frames.length
    client.send({ type: 'session:switch-engine', engine: 'codex', model: 'gpt-fake' })
    client.send({ type: 'session:switch-engine', engine: 'codex', model: 'gpt-fake' })
    // A prompt sent in the same window reaches the joining engine.
    client.send({ type: 'session:submitText', data: '/fake-recall 31', submissionId: 'd2' })
    expect(await client.next((f) => f.type === 'session:restarted', 15_000, from)).toMatchObject({ engine: 'codex' })
    expect(await client.next((f) => f.type === 'session:engine-switch-failed', 15_000, from)).toMatchObject({
      error: 'This chat already runs on that engine',
    })
    const recall = await after(client, from)((e) => e.type === 'assistant' && text(e).startsWith('recall:'))
    expect(text(recall)).toContain('noted: 31')
    expect(client.frames.slice(from).filter((f) => f.type === 'session:restarted')).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 300))
    const ids = new Set(
      client.frames
        .slice(from)
        .filter((f) => f.type === 'session:conversation-id')
        .map((f) => f.conversationId),
    )
    expect(ids.size).toBe(1)
    await client.end(client.frames.findLast((f) => f.type === 'session:restarted')!.sessionId)
    client.close()
  }, 30_000)

  it('carries a history far over 128 KiB whole, in Claude own transcript, with no hidden block (B2)', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    for (let i = 0; i < 3; i++) {
      const mark = client.frames.length
      await say(client, `bulk ${i} BULKMARK-${i} ${'ж'.repeat(30_000)}`, `b${i}`)
      await after(client, mark)((e) => text(e).startsWith(`echo: bulk ${i}`))
    }
    let mark = client.frames.length
    await say(client, 'the newest fact is OKAPI-3', 'b9')
    await after(client, mark)((e) => text(e).startsWith('echo: the newest fact is OKAPI-3'))

    const toClaude = await switchTo(client, 'claude', 'claude-sonnet-5-5')
    expect(toClaude.restarted).toMatchObject({ type: 'session:restarted', engine: 'claude' })
    // The conversation is Claude's own resumed session: nothing rides the first turn.
    expect(toClaude.restarted.engineSwitch.contextBytes).toBe(0)
    // Not from `session:conversation-id`: the thread's own one may still arrive after the pick.
    const id = toClaude.restarted.conversationId
    const { SESSIONS_BASE, sanitizeDirName } = await import('./session-settings')
    const { unifiedLogPath } = await import('../conversation/conversation-ref')
    const dir = path.join(SESSIONS_BASE, 'tid-a-' + sanitizeDirName('/work/project'), id)
    // The archive keeps exact CLI receipts; native continuation restores full uploads.
    expect(fs.readFileSync(unifiedLogPath({ id, dir }), 'utf8')).toContain('bridge-message-file:')

    mark = client.frames.length
    await say(client, '/fake-recall OKAPI-3', 'b10')
    expect(text(await after(client, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))).toContain(
      'OKAPI-3',
    )
    // Verify every byte in the joining CLI's own transcript, without asking
    // the fake streaming transport to echo another 60 KiB assistant turn.
    const { loadManifest, activeSegment } = await import('../conversation/manifest')
    const { nativeTranscriptPath } = await import('../conversation/native-paths')
    const native = fs.readFileSync(nativeTranscriptPath(activeSegment(loadManifest(dir)!))!, 'utf8')
    expect(Buffer.byteLength(native)).toBeGreaterThan(128 * 1024)
    for (let i = 0; i < 3; i++) expect(native).toContain(`BULKMARK-${i} ${'ж'.repeat(30_000)}`)
    await client.end(client.frames.findLast((f) => f.type === 'session:restarted')!.sessionId)
    client.close()
  }, 90_000)

  it('a segment whose codex thread is gone continues on a new one with the whole conversation (S6)', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'claude' })
    await say(client, '/fake-note 9001', 'l1')
    await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 9001', 15_000)
    const first = (await client.next((f) => f.type === 'session:conversation-id')).conversationId
    const toGpt = await switchTo(client, 'codex', 'gpt-fake')
    const id = (
      await client.next((f) => f.type === 'session:conversation-id' && f.conversationId !== first, 15_000, toGpt.from)
    ).conversationId
    expect(toGpt.restarted).toMatchObject({ conversationId: id, revision: expect.any(Number), continues: first })
    let mark = client.frames.length
    await say(client, 'hello codex', 'l2') // takes the first-turn history
    await after(client, mark)((e) => text(e).startsWith('echo: hello codex'))
    await client.end(client.frames.findLast((f) => f.type === 'session:restarted')!.sessionId)
    client.close()

    // The app-server goes and its threads with it.
    await runtimeMod.codexRuntime().close()
    fs.rmSync(path.join(state.home, 'codex-home', 'fake-state', 'threads'), { recursive: true, force: true })
    runtimeMod.setCodexRuntimeForTests(newRuntime())

    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', conversationId: id, protocolVersion: 1, cwd: '/work/project' })
    expect(await again.next((f) => f.type === 'session:created' || f.type === 'session:error', 15_000)).toMatchObject({
      type: 'session:created',
      engine: 'codex',
    })
    mark = again.frames.length
    await say(again, 'recall 9001', 'l3')
    expect(text(await after(again, mark)((e) => e.type === 'assistant' && text(e).startsWith('recall:')))).toContain(
      'noted: 9001',
    )
    await again.end(again.frames.find((f) => f.type === 'session:created')!.sessionId)
    again.close()
  }, 60_000)
})
