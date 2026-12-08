// Deletes a conversation on the Bridge server by the client's API token, with
// or without an open chat (DELETE /api/conversations/:id). The WebSocket
// protocol authenticates only by starting a session, so a deletion through a
// tab's connection failed whenever no chat happened to be connected, e.g.
// right after start. Every delete action of the client goes through here.

import type { DeletionResult } from './ws/connection-manager'

export interface DeletionServer {
  serverUrl?: string
  token?: string
}

/** A tab connection: the only way to delete on a server without the route. */
export interface DeletionConnection {
  deleteConversationData(conversationId: string): Promise<DeletionResult>
}

/** The server deletes every engine's copy; an engine home may take a while. */
export const DELETION_TIMEOUT_MS = 60_000

/** Same origin as the session WebSocket (connection-manager.ts connect). */
export function bridgeHttpBase(serverUrl: string): string {
  return serverUrl
    .trim()
    .replace(/^ws/i, 'http')
    .replace(/\/+$/, '')
    .replace(/\/ws\/session$/, '')
    .replace(/\/\/localhost(?=[:/]|$)/i, '//127.0.0.1')
}

export async function deleteConversationOnServer(
  server: DeletionServer,
  conversationId: string,
  connection: () => DeletionConnection | null = () => null,
  fetchImpl: typeof fetch = fetch,
): Promise<DeletionResult> {
  if (!server.serverUrl || !server.token) return { ok: false, error: 'Bridge is not set up; the conversation was not deleted.' }
  let response: Response
  try {
    response = await fetchImpl(`${bridgeHttpBase(server.serverUrl)}/api/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${server.token}` },
      signal: AbortSignal.timeout(DELETION_TIMEOUT_MS),
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError')
      return { ok: false, error: 'The server did not confirm the deletion; check the conversation and try again.' }
    return { ok: false, error: 'The Bridge server could not be reached; the conversation was not deleted.' }
  }
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  const answer = body && typeof body === 'object' ? (body as { ok?: unknown; error?: unknown }) : {}
  if (response.ok && answer.ok === true) return { ok: true }
  if (typeof answer.error === 'string') return { ok: false, error: answer.error }
  // A server older than the route answers its plain 404: only a chat's
  // connection can delete there.
  if (response.status === 404) {
    const conn = connection()
    if (conn) return conn.deleteConversationData(conversationId)
    return { ok: false, error: 'This Bridge server deletes only from an open chat; open one or update the server.' }
  }
  return { ok: false, error: `The server refused the deletion (HTTP ${String(response.status)}); the conversation was not deleted.` }
}
