// Who listens for a session's tool-list changes (mcp-tool-notify.ts streams).
//
// At most ONE stream per MCP client of a session: a new GET of that client
// replaces (closes) its previous one, so resources stay bounded across
// reconnects. A session can have several clients on its endpoint (codex
// reaches it as `bridge` and `bridge_interactive`, the second with
// `?client=interactive`, config-toml.ts); each gets a change on its own stream,
// never the same client twice (spec). Sharing one stream made codex's two
// clients replace each other about once a second, the change reaching only the
// last. A change while a client has no stream (between reconnects) is kept as
// one pending flag per session and client, flushed when its next stream opens;
// the flags are capped, and every session terminal path (exit/finalize,
// destroy, restart, shutdown) forgets them.
import { warnLog } from '../logging'
import { runtimeCounter } from '../utils/runtime-counters'

/** Upper bound on undelivered flags without a stream. Only live sessions add to
 *  it and every terminal path removes them, so the cap is a guard against a
 *  missed cleanup, not a normal limit. */
export const MAX_PENDING_SESSIONS = 1024

/** Outcome of one change announcement. */
export type NotifyResult = 'sent' | 'coalesced' | 'pending' | 'dropped'

export interface NotificationStream {
  readonly id: number
  /** Announce a change: send now if the reader has room, else coalesce. */
  notify(): 'sent' | 'coalesced' | 'closed'
  task(task: Record<string, unknown>, delivered?: () => Promise<void>): void
  close(): void
}

/** Session id → MCP client ('' the default client, e.g. 'interactive') → stream. */
const streams = new Map<string, Map<string, NotificationStream>>()
runtimeCounter('mcpStreamSessions', () => streams.size)
runtimeCounter('mcpStreams', () => [...streams.values()].reduce((sum, bucket) => sum + bucket.size, 0))
/** The clients each session's endpoint has had a stream for. */
const clients = new Map<string, Set<string>>()
/** Undelivered changes, one flag per session and client. */
const pending = new Set<string>()
const flagKey = (sessionId: string, client: string) => `${sessionId}\u0000${client}`
const ofSession = (sessionId: string, key: string) => key.startsWith(`${sessionId}\u0000`)

export function markPending(sessionId: string, client: string, reason: string): 'pending' | 'dropped' {
  const key = flagKey(sessionId, client)
  if (pending.has(key)) return 'pending'
  if (pending.size >= MAX_PENDING_SESSIONS) {
    warnLog('MCP tools/list_changed dropped: pending cap reached', { sessionId, reason, cap: MAX_PENDING_SESSIONS })
    return 'dropped'
  }
  pending.add(key)
  return 'pending'
}

/** Whether the client owed a change; it is delivered now. */
export const takePending = (sessionId: string, client: string): boolean => pending.delete(flagKey(sessionId, client))

/** A new stream of the client is coming: its earlier one closes first. */
export function replaceStream(sessionId: string, client: string): void {
  streams.get(sessionId)?.get(client)?.close()
  clients.set(sessionId, (clients.get(sessionId) ?? new Set()).add(client))
}

export function addStream(sessionId: string, client: string, stream: NotificationStream): void {
  streams.set(sessionId, (streams.get(sessionId) ?? new Map()).set(client, stream))
}

export function removeStream(sessionId: string, client: string, id: number): void {
  const own = streams.get(sessionId)
  if (own?.get(client)?.id === id) own.delete(client)
  if (own && !own.size) streams.delete(sessionId)
}

export function notifyTaskChanged(
  sessionId: string,
  task: Record<string, unknown>,
  delivered?: () => Promise<void>,
): void {
  for (const stream of streams.get(sessionId)?.values() ?? []) stream.task(task, delivered)
}

/** Announce `notifications/tools/list_changed` to each client of the session
 *  the endpoint has served (else its default one): `sent` — written to a live
 *  stream; `coalesced` — the reader is behind and already owes one
 *  notification; `pending` — no stream, flushed when the next one opens;
 *  `dropped` — no stream and the pending cap is reached (logged). The result
 *  is the best of the clients'. */
export function notifyToolListChanged(sessionId: string): NotifyResult {
  const results = [...(clients.get(sessionId) ?? [''])].map((client): NotifyResult => {
    const result = streams.get(sessionId)?.get(client)?.notify()
    if (result !== 'sent' && result !== 'coalesced') return markPending(sessionId, client, 'no-stream')
    pending.delete(flagKey(sessionId, client))
    return result
  })
  return (['sent', 'coalesced', 'pending'] as const).find((r) => results.includes(r)) ?? 'dropped'
}

/** Close the session's streams and forget its pending state. Every session
 *  terminal path calls it: destroy, exit/finalize, restart and shutdown. */
export function closeToolNotificationStream(sessionId: string): void {
  for (const stream of [...(streams.get(sessionId)?.values() ?? [])]) stream.close()
  for (const key of pending) if (ofSession(sessionId, key)) pending.delete(key)
  clients.delete(sessionId)
}

export function hasToolNotificationStream(sessionId: string): boolean {
  return !!streams.get(sessionId)?.size
}

export function hasPendingToolNotification(sessionId: string): boolean {
  return [...pending].some((key) => ofSession(sessionId, key))
}

/** Diagnostics/tests: number of undelivered flags. */
export function pendingToolNotificationCount(): number {
  return pending.size
}
