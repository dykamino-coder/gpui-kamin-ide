// Deletes a conversation on the Bridge server by the client's API token, with
// or without an open chat (DELETE /api/conversations/:id). The WebSocket
// protocol authenticates only by starting a session, so a deletion through a
// tab's connection failed whenever no chat happened to be connected, e.g.
// right after start. Every delete action of the client goes through here.
//
// The server answers with a `code`: `not-found` means nothing of the
// conversation is left in this token's namespace (deleted by an earlier
// attempt whose answer was lost, or gone otherwise), so the local entry may
// go; `active`, `engine` and `server` keep it.

import type { DeletionResult } from './ws/connection-manager'

export interface DeletionServer {
  serverUrl?: string
  token?: string
}

/** A tab connection: the only way to delete on a server without the route. */
export interface DeletionConnection {
  deleteConversationData(conversationId: string): Promise<DeletionResult>
}

/** Below KaminIDE's 60 s limit on the command (crates/ws REQUEST_TIMEOUT), so
 *  the shell never reports "not confirmed" for a deletion that then lands
 *  locally. A server that finishes later answers the repeat with not-found. */
export const DELETION_TIMEOUT_MS = 45_000

/** An older server's refusal for a conversation it no longer holds. */
const LEGACY_NOT_FOUND = 'Conversation not found in caller token namespace'

export interface ConversationTabs {
  listTabs(): { id: string }[]
  getTab(tabId: string): { conversationId?: string | null } | undefined
  disconnectTab(tabId: string, reason: 'delete'): void
  closeTab(tabId: string): void
  getFirstConnection(): DeletionConnection | null | undefined
}

/** End the CLI before DELETE, but keep the transcript, draft and retry action
 *  until the server confirms. Never close a replacement tab after the await. */
export async function deleteConversationWithTabs(
  server: DeletionServer,
  conversationId: string,
  tabs: ConversationTabs | null,
  ownerId?: string,
): Promise<DeletionResult> {
  if (!conversationId) return { ok: false, error: 'Missing conversation id.' }
  if (!tabs || !server.token || !server.serverUrl) return deleteConversationOnServer(server, conversationId)
  const targets = new Map<string, { conversationId?: string | null }>()
  for (const { id } of tabs.listTabs()) {
    const tab = tabs.getTab(id)
    if (tab && (tab.conversationId === conversationId || id === ownerId)) targets.set(id, tab)
  }
  for (const id of targets.keys()) tabs.disconnectTab(id, 'delete')
  const result = await deleteConversationOnServer(server, conversationId, () => tabs.getFirstConnection() ?? null)
  if (result.ok) {
    for (const [id, tab] of targets) {
      if (tabs.getTab(id) === tab && (!tab.conversationId || tab.conversationId === conversationId)) tabs.closeTab(id)
    }
  }
  return result
}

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
      return { ok: false, error: 'The server did not confirm the deletion in time; try again.' }
    return { ok: false, error: 'The Bridge server could not be reached; the conversation was not deleted.' }
  }
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  const answer = body && typeof body === 'object' ? (body as { ok?: unknown; error?: unknown; code?: unknown }) : {}
  if (response.ok && answer.ok === true) return { ok: true }
  if (response.status === 404 && answer.code === 'not-found') return { ok: true }
  if (typeof answer.error === 'string') return { ok: false, error: answer.error }
  // A server older than the route answers its plain 404: only a chat's
  // connection can delete there.
  if (response.status === 404) {
    const conn = connection()
    if (!conn) return { ok: false, error: 'This Bridge server deletes only from an open chat; open one or update the server.' }
    const result = await conn.deleteConversationData(conversationId)
    return result.error === LEGACY_NOT_FOUND ? { ok: true } : result
  }
  return { ok: false, error: `The server refused the deletion (HTTP ${String(response.status)}); the conversation was not deleted.` }
}
