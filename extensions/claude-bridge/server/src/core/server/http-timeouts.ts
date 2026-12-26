import type { Server } from 'node:http'

// Callers keep idle connections in a pool and may send the next POST just as
// the server closes one: that request is lost and is not safe to repeat. So the
// caller has to close first. Node's fetch (undici) keeps an idle connection for
// at most 10 minutes whatever the server allows; this is one minute longer.
// It bounds what an idle forwarder can hold: such a caller never closes.
export const IDLE_CONNECTION_MS = 11 * 60_000

/** Time limits of the server's HTTP connections. */
export function setHttpTimeouts(server: Server): void {
  // An MCP elicitation or tool call hangs for as long as the user decides;
  // Node's default (300 s) kills it mid-wait. Neither limit counts idle time
  // between requests, and `keepAliveTimeout` never counts a running one.
  server.requestTimeout = 0
  server.timeout = 0
  server.headersTimeout = 60_000
  server.keepAliveTimeout = IDLE_CONNECTION_MS
}
