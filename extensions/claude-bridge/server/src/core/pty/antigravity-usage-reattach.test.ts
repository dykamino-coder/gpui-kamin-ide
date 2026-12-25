import './antigravity-test-env.test-support'
import { start } from './antigravity-test-driver.test-support'
import { expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

it('replays the last Antigravity usage when a fresh transport attaches', async () => {
  vi.stubEnv('FAKE_AGY_CONTEXT', '1')
  const cli = await start()
  cli.session.pty.write('first text\r')
  await expect
    .poll(() => cli.messages.some((m) => m.type === 'session:usage' && m.usage.contextTokens > 0), {
      timeout: 15000,
    })
    .toBe(true)
  const usage = cli.messages.findLast((m) => m.type === 'session:usage')!.usage
  const messages: unknown[] = []
  const ws = Object.create(cli.session.ws) as WebSocket
  Object.defineProperty(ws, 'readyState', { value: WebSocket.OPEN })
  vi.spyOn(ws, 'send').mockImplementation((raw) => {
    messages.push(JSON.parse(String(raw)))
  })
  const { reattachSession } = await import('./session-core')
  reattachSession(cli.session, ws)
  expect(messages).toContainEqual({ type: 'session:usage', sessionId: cli.session.id, usage })
}, 60000)
