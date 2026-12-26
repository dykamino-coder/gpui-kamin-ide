import { Client, port, chat } from './session-antigravity-fixture.test-support'
import { describe, expect, it } from 'vitest'

describe('an Antigravity tab that reconnects without a conversation', () => {
  it('continues its previous session instead of starting another agy process', async () => {
    const { getSession, getAllSessions } = await import('./session-core')
    const running = () => getAllSessions().filter((s) => s.tokenId === 'tid-a' && s.state === 'running').length
    const own = await chat('/work/tab-reconnect')
    const before = running()
    own.client.close()
    await expect.poll(() => getSession(own.session.id)?.detachedAt, { timeout: 60_000 }).toBeTruthy()

    const again = await Client.open(port)
    try {
      again.send({
        type: 'session:create',
        token: 'tok-a',
        protocolVersion: 1,
        codexHookProtocol: 1,
        cwd: '/work/tab-reconnect',
        engine: 'antigravity',
        model: 'fake-google-model',
        previousSessionId: own.session.id,
      })
      const back = await again.next((f) => f.type === 'session:created' || f.type === 'session:error')
      expect(back).toMatchObject({ type: 'session:created', sessionId: own.session.id, reattached: true })
      expect(running()).toBe(before)
      expect(getSession(own.session.id)?.detachedAt).toBeNull()
    } finally {
      again.send({ type: 'session:end' })
      again.close()
    }
  }, 240_000)
})
