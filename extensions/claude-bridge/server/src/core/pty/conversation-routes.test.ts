import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const h = vi.hoisted(() => ({
  resolve: vi.fn(async (bearer: string) =>
    bearer === 'owner-token' ? { userName: 'owner', tokenId: 'owner-id' } : null,
  ),
  deleteData: vi.fn(async (..._args: unknown[]) => undefined),
}))
vi.mock('../auth/tokens', () => ({ resolveToken: h.resolve }))
vi.mock('./session-core', () => ({ deleteSessionByConversationId: h.deleteData }))

import { contractMiddleware } from '../api/registry'
import { createConversationRoutes } from './conversation-routes'

const CONV = '11111111-2222-3333-4444-555555555555'

function app(): Hono {
  const server = new Hono()
  server.use('*', contractMiddleware)
  server.route('/', createConversationRoutes())
  return server
}

async function remove(headers: Record<string, string> = {}) {
  const response = await app().request(`/api/conversations/${CONV}`, { method: 'DELETE', headers })
  return { status: response.status, body: (await response.json()) as unknown }
}

beforeEach(() => {
  h.deleteData.mockReset()
  h.deleteData.mockResolvedValue(undefined)
})

describe('DELETE /api/conversations/:conversationId', () => {
  it('needs no open chat: the API token alone authorises the deletion in its own namespace', async () => {
    expect(await remove({ Authorization: 'Bearer owner-token' })).toEqual({ status: 200, body: { ok: true } })
    expect(h.deleteData).toHaveBeenCalledExactlyOnceWith(CONV, 'owner', 'owner-id')
  })

  it('refuses a request without a known token before touching any data', async () => {
    const attempts: Record<string, string>[] = [
      {},
      { Authorization: 'Bearer stranger' },
      { Authorization: 'Basic b3duZXI6cA==' },
    ]
    for (const headers of attempts) {
      const result = await remove(headers)
      expect(result.status).toBe(401)
      expect(result.body).toEqual({ error: 'Authentication required to delete session data', code: 'unauthorized' })
    }
    expect(h.deleteData).not.toHaveBeenCalled()
  })

  it('answers each outcome with a code the client acts on, and no server detail', async () => {
    const { ConversationDeletionError } = await import('./deletion-error')
    const busy = Object.assign(
      new Error("EBUSY: resource busy or locked, rmdir '/home/bridge/.claude/session-env/x'"),
      {
        code: 'EBUSY',
      },
    )
    const cases: [unknown, number, { error: string; code: string }][] = [
      [new ConversationDeletionError('not-found', 'gone'), 404, { error: 'gone', code: 'not-found' }],
      [new ConversationDeletionError('active', 'close the chat'), 409, { error: 'close the chat', code: 'active' }],
      [new ConversationDeletionError('engine', 'codex kept it'), 503, { error: 'codex kept it', code: 'engine' }],
      [busy, 500, { error: 'The server could not finish deleting this conversation; try again.', code: 'server' }],
    ]
    for (const [error, status, body] of cases) {
      h.deleteData.mockRejectedValueOnce(error)
      expect(await remove({ Authorization: 'Bearer owner-token' })).toEqual({ status, body })
    }
  })
})

it('reports skipped native identities without returning private paths', async () => {
  h.deleteData.mockResolvedValueOnce({ ids: [CONV], skipped: 1 } as never)
  expect(await remove({ Authorization: 'Bearer owner-token' })).toEqual({ status: 200, body: { ok: true, skipped: 1 } })
})
