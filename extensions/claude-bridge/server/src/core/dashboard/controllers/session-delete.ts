import type { Hono } from 'hono'
import { warnLog } from '../../logging'
import { conversationOf, removeOrphanTranscript } from '../../pty/conversation-removal'
import { ConversationDeletionError, deletionFailure } from '../../pty/deletion-error'
import { forgetSessions } from '../../stats/database/forget-sessions'
import { getDb } from '../../stats/database/lifecycle'
import { denyForeignUser } from '../authz'

async function rowOf(sql: string, sessionId: string): Promise<Record<string, unknown> | undefined> {
  const db = await getDb()
  return (await db.runAndReadAll(sql, [sessionId])).getRowObjects()[0]
}

/** DELETE /api/dashboard/sessions/:sessionId?rmFile=1
 *
 *  Takes the session out of the lists and counters; what it cost stays in the
 *  statistics. With `rmFile=1` the chat itself is deleted first, by the same
 *  deletion its owner has: transcripts, archived copy, subagents, attachments
 *  and prompts, for every engine of the chat. A failed deletion leaves the
 *  session listed, so it can be repeated. A client that has just deleted its
 *  chat calls this too and finds nothing left. 404: the server has never
 *  listed such a session and holds no transcript of it. */
export function registerSessionDeleteRoute(api: Hono): void {
  api.delete('/api/dashboard/sessions/:sessionId', async (c) => {
    const sessionId = c.req.param('sessionId')
    const owner = await rowOf('SELECT user_name, token_id FROM session_tokens WHERE session_id = ?', sessionId)
    const user = owner?.user_name ? String(owner.user_name) : undefined
    const denied = denyForeignUser(c, user)
    if (denied) return denied
    const unknown = () => c.json({ error: 'There is no such chat on the server.', code: 'not-found' }, 404)
    if (c.req.query('rmFile') !== '1') {
      if (!owner) return unknown()
      return c.json({
        ok: true,
        softDeleted: (await forgetSessions([sessionId])) > 0,
        fileRemoved: false,
        removed: [sessionId],
      })
    }

    const tokenId = String(owner?.token_id ?? '')
    const { id } = await conversationOf(tokenId, sessionId)
    let ids = [sessionId]
    let skipped = 0
    let fileRemoved = true
    try {
      const { deleteSessionByConversationId } = await import('../../pty/session-core')
      const result = await deleteSessionByConversationId(id, user ?? '', tokenId)
      ids = result.ids
      skipped = result.skipped
    } catch (error) {
      try {
        if (!(error instanceof ConversationDeletionError) || error.code !== 'not-found') throw error
        const file = await rowOf(
          `SELECT file_path FROM jsonl_offsets WHERE ends_with(file_path, '/' || ? || '.jsonl') LIMIT 1`,
          sessionId,
        )
        fileRemoved = await removeOrphanTranscript(tokenId, sessionId, file && String(file.file_path))
      } catch (fault) {
        const failure = deletionFailure(fault)
        warnLog('Dashboard session deletion failed', { sessionId, code: failure.code, error: String(fault) })
        return c.json({ error: failure.error, code: failure.code }, failure.status)
      }
    }
    const softDeleted = (await forgetSessions(ids, true)) > 0
    if (!owner && !softDeleted && !fileRemoved) return unknown()
    return c.json({ ok: true, softDeleted, fileRemoved, removed: ids, ...(skipped ? { skipped } : {}) })
  })
}
