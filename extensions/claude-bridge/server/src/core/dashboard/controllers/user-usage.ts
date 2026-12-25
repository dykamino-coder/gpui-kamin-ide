// GET /api/dashboard/stats: what each user really used, from the stats rollup.

import type { DuckDBConnection } from '@duckdb/node-api'
import { rollupReady } from '../../stats/database/rollup-source'
import { readSessionOwners } from '../../stats/database/session-owners'
import { engineRollupStats, userCostRows } from '../../stats/database/stats-queries'

interface ModelTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}
export interface UserUsage {
  /** Model responses per user; its keys are the dashboard's list of users. */
  userRequests: Record<string, number>
  userTokens: Record<string, { input: number; output: number }>
  userModelTokens: Record<string, Record<string, ModelTokens>>
  /** API errors recorded for all users. */
  errors: number
}

export async function userUsage(db: DuckDBConnection): Promise<UserUsage> {
  const [row] = (await db.runAndReadAll('SELECT COUNT(*) AS n FROM api_errors')).getRowObjects()
  const usage: UserUsage = { userRequests: {}, userTokens: {}, userModelTokens: {}, errors: Number(row?.n ?? 0) }
  // While the one-time build runs only the users themselves are known.
  if (!rollupReady()) {
    for (const owner of readSessionOwners()) usage.userRequests[owner.user_name] = 0
    return usage
  }
  for (const [user, { engines }] of Object.entries(await engineRollupStats(db, { rosterOnly: true }))) {
    if (!user) continue
    const all = Object.values(engines)
    usage.userRequests[user] = all.reduce((sum, e) => sum + e.assistantMessages, 0)
    usage.userTokens[user] = {
      input: all.reduce((sum, e) => sum + e.inTokens, 0),
      output: all.reduce((sum, e) => sum + e.outTokens, 0),
    }
  }
  for (const r of await userCostRows(db)) {
    if (!r.model) continue
    const models = (usage.userModelTokens[r.key] ??= {})
    const tokens = (models[r.model] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
    tokens.input += r.input_tokens
    tokens.output += r.output_tokens
    tokens.cacheRead += r.cache_read_tokens
    tokens.cacheWrite += r.cache_write_tokens
  }
  return usage
}
