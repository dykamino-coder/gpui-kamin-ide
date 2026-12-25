import fsp from 'node:fs/promises'
import type { Context, Hono } from 'hono'
import { warnLog } from '../../logging'
import { denyForeignUser } from '../authz'
import { issueJsonlDownload, jsonlAttachment, jsonlExportCaller, JsonlExportBusy } from '../jsonl-download'

/** Resolve the owning user_name for a sessionId (session_tokens is the
 *  authoritative owner map). Returns undefined if unknown. */
async function sessionOwner(sessionId: string): Promise<string | undefined> {
  const { getDb } = await import('../../stats/database/lifecycle')
  const db = await getDb()
  const row = (
    await db.runAndReadAll(`SELECT user_name FROM session_tokens WHERE session_id = ? LIMIT 1`, [sessionId])
  ).getRowObjects()[0] as { user_name?: string } | undefined
  return row?.user_name
}

export function registerSessionJsonlRoutes(api: Hono): void {
  // Preserve the authenticated fetch API, now with a bounded byte stream.
  const jsonlPath = async (c: Context, sessionId: string): Promise<string | Response> => {
    const denied = denyForeignUser(c, await sessionOwner(sessionId))
    if (denied) return denied
    const { getDb } = await import('../../stats/database/lifecycle')
    const db = await getDb()
    const row = (
      await db.runAndReadAll(`SELECT file_path FROM jsonl_offsets WHERE file_path LIKE '%/' || ? || '.jsonl' LIMIT 1`, [
        sessionId,
      ])
    ).getRowObjects()[0] as { file_path: string } | undefined
    return row?.file_path ?? c.json({ error: 'JSONL not available — file deleted' }, 404)
  }
  const attachment = async (c: Context, requireGrant: boolean) => {
    const sessionId = c.req.param('sessionId')!
    if (requireGrant && c.get('jsonlDownloadSession') !== sessionId)
      return c.json({ error: 'Download authorization required' }, 401)
    // Ownership is rechecked when the one-use grant is consumed, not only issued.
    const resolved = await jsonlPath(c, sessionId)
    if (resolved instanceof Response) return resolved
    try {
      return await jsonlAttachment(
        resolved,
        sessionId,
        c.get('jsonlExportCaller') ?? jsonlExportCaller(c),
        c.req.raw.signal,
      )
    } catch (error) {
      if (error instanceof JsonlExportBusy) return c.json({ error: error.message }, 429)
      warnLog('dashboard JSONL export failed', { error: String(error) })
      return c.json({ error: 'JSONL not available — file deleted or unreadable' }, 404)
    }
  }
  api.get('/api/dashboard/sessions/:sessionId/jsonl', (c) => attachment(c, false))
  api.get('/api/dashboard/sessions/:sessionId/jsonl-download', (c) => attachment(c, true))
  api.post('/api/dashboard/sessions/:sessionId/jsonl-download', async (c) => {
    const sessionId = c.req.param('sessionId')
    const resolved = await jsonlPath(c, sessionId)
    if (resolved instanceof Response) return resolved
    try {
      if (!(await fsp.stat(resolved)).isFile()) throw new Error('not a file')
    } catch (error) {
      warnLog('dashboard JSONL download unavailable', { error: String(error) })
      return c.json({ error: 'JSONL not available — file deleted' }, 404)
    }
    const url = issueJsonlDownload(c, sessionId)
    if (!url) return c.json({ error: 'Export busy; try again shortly' }, 429)
    c.header('Cache-Control', 'no-store')
    return c.json({ url })
  })
}
