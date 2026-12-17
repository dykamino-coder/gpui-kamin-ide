import { describe, expect, it, vi } from 'vitest'
import { deleteConversationOnServer } from '../session/conversation-delete.js'
import { bridgeHttpBase } from '../transport/http.js'

const server = { serverUrl: 'wss://bridge.example:3456/', token: 'synthetic-token' }

describe('deleteConversationOnServer', () => {
  it('uses the session origin over HTTP', () => {
    expect(bridgeHttpBase('ws://localhost:3456/ws/session')).toBe('http://127.0.0.1:3456')
    expect(bridgeHttpBase('wss://bridge.example:3456/')).toBe('https://bridge.example:3456')
    expect(bridgeHttpBase('http://bridge:3456')).toBe('http://bridge:3456')
  })

  it('reports an unconfirmed deletion as not done', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    const fetch = vi.fn(async () => {
      throw timeout
    })
    expect(await deleteConversationOnServer(server, 'conv', () => null, fetch as never)).toEqual({
      ok: false,
      error: 'The server did not confirm the deletion in time; try again.',
    })
  })

  it('never calls a deletion done without the server saying so', async () => {
    const fetch = vi.fn(async () => Response.json({}, { status: 200 }))
    expect(await deleteConversationOnServer(server, 'conv', () => null, fetch as never)).toEqual({
      ok: false,
      error: 'The server refused the deletion (HTTP 200); the conversation was not deleted.',
    })
    expect(await deleteConversationOnServer({ serverUrl: server.serverUrl }, 'conv', () => null, fetch as never)).toEqual(
      { ok: false, error: 'Bridge is not set up; the conversation was not deleted.' },
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('escapes the conversation id into one path segment', async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({ ok: true }))
    await deleteConversationOnServer(server, '../x?y', () => null, fetch as never)
    expect(fetch.mock.calls[0]![0]).toBe('https://bridge.example:3456/api/conversations/..%2Fx%3Fy')
  })
})
