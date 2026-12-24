import { getDb } from './lifecycle'
import { drainRollup, markRollupSessionsDirty } from './rollup'
import { writeSessionToken } from './session-owners'

/** Takes sessions out of the statistics and the session lists; their events
 *  stay in the history. `content`: what the row holds of the chat's text goes
 *  as well. Returns how many were still listed. */
export async function forgetSessions(ids: readonly string[], content = false): Promise<number> {
  const db = await getDb()
  const text = content ? ', title = NULL, chat_summary = NULL, paged_index = NULL' : ''
  let listed = 0
  for (const id of ids) {
    const row = (
      await db.runAndReadAll('SELECT deleted FROM session_tokens WHERE session_id = ?', [id])
    ).getRowObjects()[0]
    if (!row) continue
    if (!Number(row.deleted ?? 0)) listed++
    // The sweeper may be healing this very row — one writer at a time (write-lock.ts).
    await writeSessionToken(db, id, () =>
      db.run(`UPDATE session_tokens SET deleted = 1${text} WHERE session_id = ?`, [id]),
    )
  }
  if (listed) {
    // The rollup carries the live owner: refresh these sessions at every level now.
    await markRollupSessionsDirty(db, [...ids])
    await drainRollup()
  }
  return listed
}
