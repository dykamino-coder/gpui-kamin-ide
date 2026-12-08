// ============================================================================
// Conversation deletion over HTTP, authorised by the caller's API token.
// A client deletes a conversation without an open chat: the WebSocket
// session protocol authenticates only by starting a session (a CLI), so a
// deletion from a sidebar right after start had no connection to go through.
// The same token namespace rule as `session:delete-data` applies
// (deleteSessionByConversationId).
// ============================================================================

import { Hono } from 'hono'
import { resolveToken } from '../auth/tokens'
import { debugLog, warnLog } from '../logging'
import { deleteSessionByConversationId } from './session-core'

const NOT_OWNED = 'Conversation not found in caller token namespace'

export function createConversationRoutes(): Hono {
  const api = new Hono()
  api.delete('/api/conversations/:conversationId', async (c) => {
    const auth = c.req.header('Authorization') ?? ''
    const resolved = auth.startsWith('Bearer ') ? await resolveToken(auth.slice(7)) : null
    if (!resolved) {
      warnLog('Session data deletion refused: unauthenticated request')
      return c.json({ error: 'Authentication required to delete session data' }, 401)
    }
    const conversationId = c.req.param('conversationId')
    try {
      await deleteSessionByConversationId(conversationId, resolved.userName, resolved.tokenId)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      warnLog('Failed to delete session data', { conversationId, error: message })
      return c.json({ error: message }, message === NOT_OWNED ? 404 : 409)
    }
    debugLog('Session data deleted', { conversationId })
    return c.json({ ok: true as const })
  })
  return api
}
