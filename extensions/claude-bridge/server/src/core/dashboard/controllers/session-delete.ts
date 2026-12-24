// DELETE /api/dashboard/sessions/:sessionId?rmFile=1 — the dashboard's delete
// button, and the client's notice after it deleted a conversation itself.
//
// With rmFile=1 the chat goes the way conversation.delete removes it: every
// engine's journal, the archive and the session folders, and never while it is
// open. Then the chat leaves the lists; what it cost stays in the statistics.
// A repeat, or a chat already deleted, finds nothing and answers ok.

import fs from 'node:fs'
import type { Hono } from 'hono'
import { UnifiedLog } from '../../conversation/unified-log'
import { forgetDigest } from '../../engine/transcript-digest'
import { warnLog } from '../../logging'
import { ConversationDeletionError, deletionFailure } from '../../pty/deletion-error'
import { denyForeignUser } from '../authz'

interface Row {
  user_name: string | null
  token_id: string | null
  live: boolean
}

export function registerSessionDeleteRoute(api: Hono): void {
  api.delete('/api/dashboard/sessions/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId')
    const { getDb } = await import('../../stats/database/lifecycle')
    const db = await getDb()
    const row = (
      await db.runAndReadAll(
        `SELECT user_name, token_id, COALESCE(deleted = 0, FALSE) AS live FROM session_tokens WHERE session_id = ?`,
        [sessionId],
      )
    ).getRowObjects()[0] as Row | undefined
    const denied = denyForeignUser(c, row?.user_name ?? undefined)
    if (denied) return denied

    let fileRemoved = false
    if (c.req.query('rmFile') === '1') {
      try {
        fileRemoved = await removeChatFiles(sessionId, row)
      } catch (error) {
        const failure = deletionFailure(error)
        warnLog('dashboard chat deletion failed', { sessionId, code: failure.code, error: String(error) })
        return c.json({ error: failure.error, code: failure.code }, failure.status)
      }
    }
    if (row?.live) {
      const { writeSessionToken } = await import('../../stats/database/session-owners')
      // The sweeper may be healing this very row — one writer at a time (write-lock.ts).
      await writeSessionToken(db, sessionId, () =>
        db.run(`UPDATE session_tokens SET deleted = 1 WHERE session_id = ?`, [sessionId]),
      )
      // The rollup carries whether the chat is live: refresh this session at every level now.
      const { markRollupSessionsDirty, drainRollup } = await import('../../stats/database/rollup')
      await markRollupSessionsDirty(db, [sessionId])
      await drainRollup()
    }
    return c.json({ ok: true, softDeleted: row?.live === true, fileRemoved })
  })
}

/** Whether anything was left to remove. Throws ConversationDeletionError for an open chat. */
async function removeChatFiles(sessionId: string, row: Row | undefined): Promise<boolean> {
  const { deleteSessionByConversationId } = await import('../../pty/session-manager')
  try {
    await deleteSessionByConversationId(sessionId, row?.user_name ?? '', row?.token_id ?? '')
    return true
  } catch (error) {
    if (!(error instanceof ConversationDeletionError) || error.code !== 'not-found') throw error
  }
  return removeStrayTranscript(sessionId)
}

/** A transcript outside its token's session folders (their folder is gone, or
 *  an older layout): only the file the statistics were read from is known. */
async function removeStrayTranscript(sessionId: string): Promise<boolean> {
  const { getDb } = await import('../../stats/database/lifecycle')
  const found = (
    await (
      await getDb()
    ).runAndReadAll(`SELECT file_path FROM jsonl_offsets WHERE file_path LIKE '%/' || ? || '.jsonl' LIMIT 1`, [
      sessionId,
    ])
  ).getRowObjects()[0] as { file_path: string } | undefined
  if (!found || !fs.existsSync(found.file_path)) return false
  const { getAllSessions } = await import('../../pty/session-manager')
  const open = getAllSessions().some(
    (s) =>
      s.cliConversationId === sessionId ||
      s.conversationAliases?.includes(sessionId) ||
      s.conversation?.id === sessionId,
  )
  if (open)
    throw new ConversationDeletionError('active', 'This conversation is open in a chat; close the chat and try again.')
  fs.unlinkSync(found.file_path)
  forgetDigest(found.file_path)
  UnifiedLog.invalidate(found.file_path)
  return true
}
