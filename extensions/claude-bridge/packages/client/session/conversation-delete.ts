// Deleting a conversation on a Bridge server by the client's API token, with
// or without an open chat (DELETE /api/conversations/:id). The server answers
// with a `code`: `not-found` means nothing of the conversation is left in this
// token's namespace (an earlier attempt whose answer was lost), so the client
// may forget it; `active`, `engine` and `server` keep it. A server older than
// the route answers a plain 404 as well: only there a chat's connection is the
// way to delete, so the two 404s are told apart by that code.
import { bridgeHttpBase, deadline, runtimeFetch, type HttpFetch } from '../transport/http.js'

export interface DeletionResult {
  ok: boolean
  error?: string
}

export interface DeletionServer {
  serverUrl?: string | undefined
  token?: string | undefined
}

/** A chat connection: the only way to delete on a server without the route. */
export interface DeletionConnection {
  deleteConversationData(conversationId: string): Promise<DeletionResult>
}

/** Below KaminIDE's 60 s limit on the command, so the shell never reports
 *  "not confirmed" for a deletion that then lands locally. A server that
 *  finishes later answers the repeat with not-found. */
export const HTTP_DELETION_TIMEOUT_MS = 45_000

/** An older server's refusal for a conversation it no longer holds. */
const LEGACY_NOT_FOUND = 'Conversation not found in caller token namespace'

export async function deleteConversationOnServer(
  server: DeletionServer,
  conversationId: string,
  connection: () => DeletionConnection | null = () => null,
  fetch: HttpFetch = runtimeFetch(),
): Promise<DeletionResult> {
  if (!server.serverUrl || !server.token) return { ok: false, error: 'Bridge is not set up; the conversation was not deleted.' }
  const limit = deadline(HTTP_DELETION_TIMEOUT_MS)
  let status: number
  let body: unknown = null
  try {
    const response = await fetch(`${bridgeHttpBase(server.serverUrl)}/api/conversations/${encodeURIComponent(conversationId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${server.token}` },
      signal: limit.signal,
    })
    status = response.status
    try {
      body = JSON.parse(await response.text())
    } catch {
      body = null
    }
    if (response.ok && (body as { ok?: unknown } | null)?.ok === true) return { ok: true }
  } catch (error) {
    // A host's transport may report its own deadline the way AbortSignal.timeout does.
    if (limit.timedOut() || (error as { name?: unknown } | null)?.name === 'TimeoutError') return { ok: false, error: 'The server did not confirm the deletion in time; try again.' }
    return { ok: false, error: 'The Bridge server could not be reached; the conversation was not deleted.' }
  } finally {
    limit.clear()
  }
  const answer = body && typeof body === 'object' ? (body as { error?: unknown; code?: unknown }) : {}
  if (status === 404 && answer.code === 'not-found') return { ok: true }
  if (typeof answer.error === 'string') return { ok: false, error: answer.error }
  if (status === 404) {
    const conn = connection()
    if (!conn) return { ok: false, error: 'This Bridge server deletes only from an open chat; open one or update the server.' }
    const result = await conn.deleteConversationData(conversationId)
    return result.error === LEGACY_NOT_FOUND ? { ok: true } : result
  }
  return { ok: false, error: `The server refused the deletion (HTTP ${String(status)}); the conversation was not deleted.` }
}
