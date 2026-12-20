// Per-session counters of how the engine reads the gateway's tool catalog, for
// the tool schema A/B (config/tool-schemas.ts once it lands; owner plan task 6).
// The gateway counts what passes through it: tools/list answers and their size,
// list_changed announcements, and calls refused because the session does not
// offer the tool (a stale or invented schema). Engine-side discovery steps (tool
// search, schema-file reads) are counted from the transcript by the A/B harness.
// In memory only: the counters end with the session object.
import { debugLog } from '../logging'

export interface ToolSchemaCounters {
  /** tools/list answers sent. */
  listings: number
  /** Bytes of all tools/list results sent, and of the last one. */
  listedBytes: number
  lastListBytes: number
  /** notifications/tools/list_changed announcements. */
  listChanged: number
  /** tools/call refused: the tool is not in the session's catalog (removed, renamed or
   *  a built-in the host no longer declares). */
  refused: number
}

const ZERO: ToolSchemaCounters = { listings: 0, listedBytes: 0, lastListBytes: 0, listChanged: 0, refused: 0 }
const counters = new WeakMap<object, ToolSchemaCounters>()

function of(session: object): ToolSchemaCounters {
  let entry = counters.get(session)
  if (!entry) counters.set(session, (entry = { ...ZERO }))
  return entry
}

export function toolSchemaCounters(session: object): ToolSchemaCounters {
  return { ...(counters.get(session) ?? ZERO) }
}

export function countToolsListed(session: object, tools: readonly unknown[]): void {
  const entry = of(session)
  entry.listings++
  entry.lastListBytes = Buffer.byteLength(JSON.stringify(tools))
  entry.listedBytes += entry.lastListBytes
}

/** Every gateway request outcome passes here (mcp-request.ts logMcpRequest). */
export function countMcpOutcome(session: object, method: string, status: 'ok' | 'error', error?: string): void {
  if (status === 'error' && method.startsWith('tools/call:') && error?.startsWith('Unknown tool:'))
    of(session).refused++
}

export function countToolListChanged(session: { id: string }, reason: string, count: number, delivery: unknown): void {
  of(session).listChanged++
  debugLog('MCP tools/list_changed', { sessionId: session.id, reason, count, delivery })
}
