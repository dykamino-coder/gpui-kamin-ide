// Which session an MCP request belongs to, and whether it may act for it.
import crypto from 'node:crypto'
import type { Context } from 'hono'
import { warnLog } from '../logging'
import type { PtySession } from '../types/pty'
import { jsonRpcError } from './mcp-request'
import { resolveMcpEndpoint } from './mcp-tasks'
import { getSession } from './session-manager'

/** Constant-time string equality for the bearer-token check. A length mismatch
 *  short-circuits (the expected `Bearer <uuid>` length is fixed, so this leaks
 *  nothing useful); equal-length inputs go through crypto.timingSafeEqual. */
function timingSafeEqualStr(actual: string | undefined, expected: string): boolean {
  if (typeof actual !== 'string') return false
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

/** The session of the route's id with the right bearer, or the refusal. The id
 *  is the session's own or that of the durable endpoint its tasks live under. */
export function authorizedSession(c: Context, refusedLog: string): PtySession | Response {
  const id = c.req.param('sessionId')
  if (!id) return c.json(jsonRpcError(undefined, -32000, 'sessionId is required'), 400)
  const session = getSession(id) ?? resolveMcpEndpoint(id)
  if (!session) return c.json(jsonRpcError(undefined, -32000, `Session ${id} not found`), 404)
  // Prevents external access to tool endpoints.
  const { mcpEndpoint } = session
  const authorization = c.req.header('authorization')
  if (!timingSafeEqualStr(authorization, `Bearer ${mcpEndpoint?.id === id ? mcpEndpoint.token : session.mcpToken}`)) {
    warnLog(refusedLog, { sessionId: session.id, hasAuth: !!authorization })
    return c.json(jsonRpcError(undefined, -32000, 'Unauthorized'), 401)
  }
  // A session in its teardown window keeps answering only its own SessionEnd
  // hook relay; tool calls would target a CLI that is already exiting.
  if (session.teardown) return c.json(jsonRpcError(undefined, -32000, `Session ${session.id} is shutting down`), 409)
  return session
}
