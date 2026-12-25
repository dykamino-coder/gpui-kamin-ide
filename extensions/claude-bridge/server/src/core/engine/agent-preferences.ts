// Per-user (per Bridge token) "main agent": the engine new chats open with.
// Stored in DuckDB user_agent_settings, cached briefly like the streaming
// settings. No row means the default engine. A stored engine this server does
// not run (written by another server version) is a preference, not a chat: the
// user gets the default, and the mismatch is logged instead of hidden.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { warnLog } from '../logging'
import { getDb } from '../stats/database/lifecycle'
import { ReadCache } from '../utils/read-cache'
import { DEFAULT_AGENT_ENGINE, parseEngineId } from './engines'

export function storedDefaultEngine(value: unknown): AgentEngineId {
  const parsed = parseEngineId(value)
  if (parsed.kind === 'known') return parsed.engine
  if (parsed.kind === 'unknown') warnLog('Stored main agent is not an engine of this server', { engine: parsed.value })
  return DEFAULT_AGENT_ENGINE
}

const cache = new ReadCache<AgentEngineId>(60_000)

export async function getDefaultEngine(tokenId: string): Promise<AgentEngineId> {
  try {
    return await cache.get(tokenId, async () => {
      const db = await getDb()
      const rows = await db.runAndReadAll(`SELECT default_engine FROM user_agent_settings WHERE token_id = ?`, [
        tokenId,
      ])
      return storedDefaultEngine(rows.getRowObjects()[0]?.default_engine)
    })
  } catch (error) {
    warnLog('Main agent could not be read, using the default', { error: String(error) })
    return DEFAULT_AGENT_ENGINE
  }
}

export async function setDefaultEngine(tokenId: string, engine: AgentEngineId): Promise<void> {
  const db = await getDb()
  await db.run(
    `INSERT INTO user_agent_settings (token_id, default_engine, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT (token_id) DO UPDATE SET
       default_engine = excluded.default_engine,
       updated_at = excluded.updated_at`,
    [tokenId, engine, new Date().toISOString()],
  )
  cache.set(tokenId, engine)
}

export function invalidateDefaultEngineCache(): void {
  cache.forget()
}
