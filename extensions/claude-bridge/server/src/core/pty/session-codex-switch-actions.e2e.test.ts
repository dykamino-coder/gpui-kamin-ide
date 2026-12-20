import { state, port, createChat, say } from './session-codex-fixture.test-support'
import { switchTo } from './session-switch-fixture.test-support'
import { Client } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// A chat moved from Claude to ChatGPT (its weekly limit ran out): every action
// on a message queued behind a running ChatGPT turn acts or says why it cannot.
describe('actions on a queued message after a Claude to ChatGPT switch', () => {
  const rpcCalls = (method: string) =>
    fs
      .readFileSync(path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line.includes(`"method":"${method}"`)).length
  const frame = (client: Client, id: string, from: number, pred: (f: Record<string, any>) => boolean = () => true) =>
    client.next((f) => f.type === 'session:submission' && f.id === id && pred(f), 10_000, from)

  async function switchedChatWithTurn(client: Client) {
    await createChat(client, { engine: 'claude' })
    const { restarted } = await switchTo(client, 'codex', 'gpt-fake')
    expect(restarted).toMatchObject({ type: 'session:restarted', engine: 'codex' })
    await say(client, '/fake-slow', `slow-${Math.random()}`)
    await client.next((f) => f.type === 'streaming:entry' && f.entry.message.content[0].text.length > 0)
    return restarted.sessionId as string
  }

  it('Send now and Interrupt and send each act; none is answered with silence', async () => {
    vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1')
    const client = await Client.open(port)
    const sessionId = await switchedChatWithTurn(client)
    let from = client.frames.length
    client.send({ type: 'session:submitText', data: 'first queued', submissionId: 'q1' })
    const queued = await frame(client, 'q1', from, (f) => f.state === 'queued')
    expect(queued).toMatchObject({ sessionId, actions: expect.arrayContaining(['cancel', 'push', 'interrupt']) })
    expect(queued.cutIn).toBeUndefined()

    const steers = rpcCalls('turn/steer')
    from = client.frames.length
    client.send({ type: 'session:submission-action', id: 'q1', action: 'push' })
    expect(await frame(client, 'q1', from, (f) => f.state === 'read')).toMatchObject({ cutIn: true })
    expect(rpcCalls('turn/steer')).toBe(steers + 1)

    from = client.frames.length
    client.send({ type: 'session:submitText', data: 'second queued', submissionId: 'q2' })
    await frame(client, 'q2', from, (f) => f.state === 'queued')
    client.send({ type: 'session:submission-action', id: 'q2', action: 'interrupt' })
    // The turn is stopped and q2 runs as the next one.
    await frame(client, 'q2', from, (f) => f.state === 'read')
    expect(client.frames.slice(from).some((f) => f.actionRejected)).toBe(false)

    // An action on a message no longer waiting is answered, not dropped.
    from = client.frames.length
    client.send({ type: 'session:submission-action', id: 'q1', action: 'push' })
    expect((await frame(client, 'q1', from, (f) => f.actionRejected === true)).warning).toMatch(/no longer waiting/)
    await client.end(sessionId)
    client.close()
    vi.unstubAllEnvs()
  }, 40_000)

  it('cuts in by default; a refused steer requeues, then both actions still act', async () => {
    const client = await Client.open(port)
    const sessionId = await switchedChatWithTurn(client)
    // codex's own answer to a steer into a review turn.
    const refusal = path.join(state.home, 'codex-home', 'fake-state', 'steer-refusal')
    fs.writeFileSync(refusal, 'cannot steer a review turn')
    let from = client.frames.length
    client.send({ type: 'session:submitText', data: 'cut in', submissionId: 'c1' })
    const requeued = await frame(client, 'c1', from, (f) => f.state === 'queued' && !!f.warning)
    expect(requeued.warning).toContain('cannot steer a review turn')
    expect(requeued.actions).toEqual(expect.arrayContaining(['cancel', 'interrupt']))
    expect(requeued.cutIn).toBeUndefined()
    // The same action again acts (the refusal was once).
    from = client.frames.length
    client.send({ type: 'session:submission-action', id: 'c1', action: 'push' })
    expect(await frame(client, 'c1', from, (f) => f.state === 'read')).toMatchObject({ cutIn: true })
    // A later message cuts in at once, exactly once.
    const steers = rpcCalls('turn/steer')
    from = client.frames.length
    client.send({ type: 'session:submitText', data: 'cut in again', submissionId: 'c2' })
    expect(await frame(client, 'c2', from, (f) => f.state === 'read')).toMatchObject({ cutIn: true })
    expect(rpcCalls('turn/steer')).toBe(steers + 1)
    expect(client.frames.slice(from).filter((f) => f.id === 'c2' && f.state === 'queued')).toEqual([])
    await client.end(sessionId)
    client.close()
  }, 40_000)
})
