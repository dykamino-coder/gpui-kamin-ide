import { runtimeCounter } from '../utils/runtime-counters'

// Bounded acknowledgement history contains IDs only, never tool payloads.
// A lost ack must not turn a settled result into an unknown-request failure.
export const settledResults = new Map<string, { sessionId: string; expires: number }>()
runtimeCounter('settledMcpResults', () => settledResults.size)
const RESULT_ACK_TTL_MS = 120_000
const RESULT_ACK_MAX = 4096

// Check expiry by key and cap retained IDs without scanning unrelated sessions.
export function rememberResult(requestId: string, sessionId: string): void {
  const now = Date.now()
  // Equal TTLs keep the oldest entries first. Stop at the first live ID.
  for (const [id, entry] of settledResults) {
    if (entry.expires > now && settledResults.size < RESULT_ACK_MAX) break
    settledResults.delete(id)
  }
  settledResults.set(requestId, { sessionId, expires: now + RESULT_ACK_TTL_MS })
}
