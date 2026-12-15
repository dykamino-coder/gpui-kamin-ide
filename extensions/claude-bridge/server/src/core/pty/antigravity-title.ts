import path from 'node:path'
import Database from 'better-sqlite3'

/** agy 1.5.20 stores its generated title here, independently of its transcript.
 * Open read-only and close each poll so Bridge never keeps the CLI's DB locked. */
export function antigravityTitle(appDir: string, conversationId: string): string | undefined {
  let db: Database.Database | undefined
  try {
    // A busy CLI writer must not stall every chat. The next title poll retries.
    db = new Database(path.join(appDir, 'conversation_summaries.db'), {
      readonly: true,
      fileMustExist: true,
      timeout: 0,
    })
    const row = db.prepare('SELECT title FROM conversation_summaries WHERE conversation_id = ?').get(conversationId) as
      { title?: unknown } | undefined
    if (typeof row?.title !== 'string') return
    const title = row.title
      .replace(/[\x00-\x1f\x7f]/g, '')
      .trim()
      .slice(0, 256)
    return title || undefined
  } catch {
    // Missing DB/table or a CLI write in progress: try again at the next poll.
    return
  } finally {
    db?.close()
  }
}
