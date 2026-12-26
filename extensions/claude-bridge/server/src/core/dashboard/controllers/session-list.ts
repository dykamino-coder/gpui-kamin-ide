import path from 'node:path'
import type { Hono } from 'hono'
import { getAllSessions } from '../../pty/session-manager'
import { parseEngineFilter } from '../../stats/engine-filter'
import { denyForeignSubject } from '../authz'
import { rollupBuilding, sweepThrottled } from './stats-freshness'

/** The project folder named in a transcript's path, for rows without a cwd. */
function folderFromPath(filePath: string | null): string | null {
  if (!filePath) return null
  const slug = path.basename(path.dirname(filePath))
  const uuidRe = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
  const matches = slug.match(uuidRe) ?? []
  if (matches.length === 0) return null
  const idx = slug.indexOf(matches[0]!) + matches[0]!.length
  let tail = slug.slice(idx).replace(/^-/, '')
  if (matches.length >= 2) {
    const sessionUuid = matches[matches.length - 1]!
    const sIdx = tail.indexOf(sessionUuid)
    if (sIdx >= 0) tail = tail.slice(0, sIdx).replace(/-+$/, '')
  }
  return tail || null
}

export function registerSessionListRoute(api: Hono): void {
  // ── GET /api/dashboard/tokens/:tokenId/sessions
  //    Per-token sessions list — JOINed against session_tokens.deleted=0
  //    so the list stays consistent with the Sessions counter on the
  //    overview endpoint and with the client's savedSessions sidebar.
  //    Each row carries enough metadata to render a card: human title
  //    (CLI's `summary` entry, or first user message), counts of user /
  //    assistant / compact (summary) entries, total tokens, model.
  //    Served from the per-session rollup level (stats_session_live, looked
  //    up by its `u` index), newest first. `limit` + `before` (the previous
  //    page's last `lastActivityAt`) page the list; `total` is the full count.
  api.get('/api/dashboard/tokens/:tokenId/sessions', async (c) => {
    const denied = denyForeignSubject(c, c.req.param('tokenId'))
    if (denied) return denied
    const { getDb } = await import('../../stats/database/lifecycle')
    sweepThrottled()
    const tokenId = c.req.param('tokenId')
    const building = rollupBuilding()
    if (building) return c.json({ tokenId, sessions: [], total: 0, building })
    const db = await getDb()
    const limitRaw = parseInt(c.req.query('limit') || '0', 10)
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 5000) : 0
    const before = c.req.query('before') || null
    // Live PTY sessions hold the real cwd in memory — use them as a
    // fallback for historical session_tokens rows that pre-date the
    // `cwd` column migration.
    const engine = parseEngineFilter(c.req.query('engine'))
    const liveCwdByConvId = new Map<string, string>()
    for (const ps of getAllSessions()) {
      if (ps.cliConversationId && ps.cwd) liveCwdByConvId.set(ps.cliConversationId, ps.cwd)
    }
    const { userSessionsPage } = await import('../../stats/database/stats-queries')
    const { rows, total } = await userSessionsPage(db, tokenId, { limit, before, engine })

    // All metadata (title, compact_boundaries, last_context,
    // pre_boundary_snapshots, context_tokens) is persisted in
    // session_tokens by the sweeper as JSONL is read incrementally.
    // Endpoint is PURE SQL — no file IO at request time. Download
    // endpoint (`/sessions/:id/jsonl`) handles missing-file 404 itself.

    const sessions = rows.map((r) => ({
      sessionId: r.session_id,
      title: r.session_title,
      folder: r.session_cwd || liveCwdByConvId.get(r.session_id) || folderFromPath(r.file_path),
      startedAt: r.started_at,
      lastActivityAt: r.last_activity_at,
      engines: String(r.engines ?? 'claude')
        .split(',')
        .filter(Boolean)
        .sort(),
      userMessages: Number(r.user_messages ?? 0),
      assistantMessages: Number(r.assistant_messages ?? 0),
      compactCount: Number(r.session_compact_boundaries ?? 0),
      inTokens: Number(r.in_tokens ?? 0),
      cacheReadTokens: Number(r.cache_read_tokens ?? 0),
      cacheWriteTokens: Number(r.cache_write_tokens ?? 0),
      outTokens: Number(r.out_tokens ?? 0),
      contextTokens: Number(r.session_context_tokens ?? r.session_last_context ?? 0),
      model: r.model,
      jsonlPath: r.file_path,
      // We optimistically claim availability when the offset table has
      // a path entry. If the file was rm'd externally, the download
      // endpoint returns 404 — UI will gracefully handle that.
      jsonlAvailable: !!r.file_path,
    }))
    const last = rows.at(-1)
    const next = limit && rows.length === limit && last ? `${last.last_activity_at}|${last.session_id}` : null
    return c.json({ tokenId, sessions, total, next })
  })
}
