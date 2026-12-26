// The test API writes its frames as the session socket writes its own.
import { describe, expect, it, vi } from 'vitest'

const socket = {
  readyState: 1,
  sent: [] as string[],
  send(data: string) {
    this.sent.push(data)
  },
}
vi.mock('../pty/session-ws-sockets', () => ({ getSessionWs: (id: string) => (id === 'open' ? socket : undefined) }))

const { createTestRoutes } = await import('./routes')

describe('test API socket writes', () => {
  it('sends a named frame through the session wire and refuses a session without a socket', async () => {
    const api = createTestRoutes()
    const frame = { type: 'session:conversation-id', conversationId: 'c-1' }
    const sent = await api.request('/api/test/ws-send/open', { method: 'POST', body: JSON.stringify(frame) })
    expect(await sent.json()).toEqual({ sent: true })
    expect(socket.sent.map((data) => JSON.parse(data))).toEqual([frame])
    const missing = await api.request('/api/test/ws-send/closed', { method: 'POST', body: '{}' })
    expect(missing.status).toBe(400)
  })
})
