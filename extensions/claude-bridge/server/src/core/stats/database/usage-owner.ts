// Whose usage a transcript row is. A subagent writes its own transcript and has no
// session_tokens row: its usage belongs to the owner of the chat that started it.
// Chats, messages and context are counted on the chat's own rows only.

import type { DuckDBConnection } from '@duckdb/node-api'
import { ENGINE_CAPABILITIES } from '@kamin/bridge-contracts/engine-capabilities'

/** Engines whose subagents' usage is not already in a cost the engine states itself. */
const COUNTED = Object.entries(ENGINE_CAPABILITIES).flatMap(([id, can]) => (can.agentsInOwnCost === false ? [id] : []))

/** The session whose owner pays for a row of `jsonl_accounting_events`; NULL: nobody's yet. */
export function usageOwner(row: string): string {
  return `CASE WHEN ${row}.parent_session_id IS NULL THEN ${row}.session_id
    WHEN ${row}.engine IN (${COUNTED.map((id) => `'${id}'`).join(', ')}) THEN ${row}.parent_session_id END`
}

/** A chat's owner changed: recompute the chat and the subagents already in the rollup.
 *  A subagent not there yet is queued by its own rows. */
export async function markOwnerDirty(db: DuckDBConnection, sessionId: string): Promise<void> {
  await db.run(
    `INSERT INTO stats_rollup_dirty SELECT $1 UNION
      SELECT session_id FROM stats_rollup WHERE session_key = $1 ON CONFLICT DO NOTHING`,
    [sessionId],
  )
}
