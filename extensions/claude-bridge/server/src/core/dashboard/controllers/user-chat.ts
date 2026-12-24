// The prompts a user sent, from the request log (pty/session-stats-recorder.ts).
import type { Hono } from 'hono'
import { warnLog } from '../../logging'
import { getDb } from '../../stats/database/lifecycle'
import { denyForeignUser } from '../authz'

/** The user's newest `limit` rows; `own`: only what the user typed. */
async function userRequests(userName: string, limit: number, own = false) {
  const db = await getDb()
  const rows = (
    await db.runAndReadAll(
      `SELECT * FROM requests WHERE user_name = ? ${own ? 'AND is_user_request = 1' : ''}
       ORDER BY timestamp DESC LIMIT ?`,
      [userName, limit],
    )
  ).getRowObjects() as Array<Record<string, unknown>>
  return rows.map((row) => ({
    id: row.id,
    timestamp: row.timestamp,
    endpoint: row.endpoint,
    method: row.method || 'POST',
    model: row.model || '',
    userName: row.user_name,
    durationMs: Number(row.duration_ms ?? 0),
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    cacheReadTokens: Number(row.cache_read_tokens ?? 0),
    cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
    toolsUsed: toolNames(row.tools_used as string),
    status: row.status || 'success',
    statusCode: Number(row.status_code ?? 200),
    error: row.error || undefined,
    isUserRequest: Number(row.is_user_request) === 1,
    userMessage: row.user_message || undefined,
    sessionKey: row.session_key || undefined,
  }))
}

function toolNames(json: string | null | undefined): string[] {
  if (!json) return []
  try {
    return JSON.parse(json)
  } catch (error) {
    warnLog('stats user metadata JSON invalid', { error: error instanceof Error ? error.name : 'parse failed' })
    return []
  }
}

export function registerUserChatRoutes(api: Hono): void {
  // GET /api/dashboard/users/:userName/requests — recent requests for a user
  api.get('/api/dashboard/users/:userName/requests', async (c) => {
    const userName = c.req.param('userName')
    const denied = denyForeignUser(c, userName)
    if (denied) return denied
    return c.json(await userRequests(userName, parseInt(c.req.query('limit') || '50', 10)))
  })

  // GET /api/dashboard/user-chat/:userName -- user messages only (for chat export)
  api.get('/api/dashboard/user-chat/:userName', async (c) => {
    const userName = c.req.param('userName')
    const denied = denyForeignUser(c, userName)
    if (denied) return denied
    return c.json(await userRequests(userName, parseInt(c.req.query('limit') || '500', 10), true))
  })
}
