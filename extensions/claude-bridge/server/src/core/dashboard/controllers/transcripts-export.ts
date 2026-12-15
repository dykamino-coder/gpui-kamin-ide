// ============================================================================
// Bulk transcript export — list + byte-range fetch of every JSONL a token owns
// ============================================================================
//
// The Bridge settings "Download all session logs" button drives this: it lists
// the caller's transcripts, then pulls each file in byte-range batches (so a
// multi-MB transcript never rides one request and can't hit the single-shot
// download timeout). The client writes each to <chosen-folder>/<id>.jsonl.
//
// Match the caller's token at its settings path prefix, including histories
// whose settings were reaped. If the CLI truncated that prefix we need the
// caller's surviving settings to identify the transcript.

import { SESSIONS_BASE } from '../../pty/session-paths'
import { projectOwner } from '../../conversation/project-owner'
import type { Context, Hono } from 'hono'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { resolveToken } from '../../auth/tokens'
import { projectsDir } from '../../conversation/native-paths'

const PROJECTS_DIR = projectsDir()
/** Hard ceiling on a single range request, so a bad `len` can't ask the server
 *  to buffer an arbitrary slice. The client batches well under this. */
const MAX_RANGE_LEN = 8 * 1024 * 1024

/** Resolve the caller's tokenId. Prefers the middleware-stamped value (dashboard
 *  auth enabled), falls back to resolving the Bearer header directly so the
 *  endpoint also works when dashboard auth is off. Null → not a valid token. */
async function callerTokenId(c: Context): Promise<string | null> {
  const fromCtx = c.get('apiTokenId') as string | undefined
  if (fromCtx) return fromCtx
  const auth = c.req.header('authorization')
  if (!auth?.startsWith('Bearer ')) return null
  // Async: a token created/renamed a moment ago is read from the DB, not missed.
  return (await resolveToken(auth.slice(7)))?.tokenId ?? null
}

interface OwnedTranscript {
  size: number
  filePath: string
  dev: number
  ino: number
}

/** Every JSONL the token owns → conversationId, byte size, and absolute path.
 *  Scans `projects/` directly (not the settingsDirs, which get reaped) so orphaned
 *  transcripts still surface. Deduped by conversationId. */
async function listTokenTranscripts(tokenId: string): Promise<Map<string, OwnedTranscript>> {
  const out = new Map<string, OwnedTranscript>()
  let dirs: fs.Dirent[]
  try {
    dirs = await fsp.readdir(PROJECTS_DIR, { withFileTypes: true })
  } catch {
    return out
  }
  const owner = await projectOwner(SESSIONS_BASE, tokenId)
  for (const d of dirs) {
    if (!d.isDirectory() || !owner.owns(d.name)) continue
    const slugDir = path.join(PROJECTS_DIR, d.name)
    let files: string[]
    try {
      files = await fsp.readdir(slugDir)
    } catch {
      continue
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue
      const conversationId = f.slice(0, -'.jsonl'.length)
      if (out.has(conversationId)) continue
      const filePath = path.join(slugDir, f)
      try {
        const st = await fsp.lstat(filePath)
        if (st.isFile()) out.set(conversationId, { size: st.size, filePath, dev: st.dev, ino: st.ino })
      } catch {
        /* vanished between readdir and stat */
      }
    }
  }
  return out
}

// Short-TTL cache of the (now `projects/`-wide) enumeration: the range endpoint
// re-checks ownership on EVERY 4MB batch, so a multi-MB transcript would otherwise
// re-scan the whole projects tree dozens of times. 10s is far shorter than an
// export runs but long enough to serve a file's batches from one scan; the set
// doesn't change mid-export.
const LIST_TTL_MS = 10_000
const listCache = new Map<string, { at: number; map: Map<string, OwnedTranscript> }>()

async function listTokenTranscriptsCached(tokenId: string): Promise<Map<string, OwnedTranscript>> {
  const now = Date.now()
  const hit = listCache.get(tokenId)
  if (hit && now - hit.at < LIST_TTL_MS) return hit.map
  const map = await listTokenTranscripts(tokenId)
  listCache.set(tokenId, { at: now, map })
  while (listCache.size > 50) {
    const oldest = listCache.keys().next().value
    if (oldest === undefined) break
    listCache.delete(oldest)
  }
  return map
}

export function registerTranscriptExportRoutes(api: Hono): void {
  // GET /api/dashboard/transcripts — list every transcript the caller's token
  // owns, so the client can loop over them. `{ conversationId, size }` only.
  api.get('/api/dashboard/transcripts', async (c) => {
    const tokenId = await callerTokenId(c)
    if (!tokenId) return c.json({ error: 'Authentication required' }, 401)
    const map = await listTokenTranscriptsCached(tokenId)
    const transcripts = [...map.entries()].map(([conversationId, v]) => ({ conversationId, size: v.size }))
    return c.json({ transcripts })
  })

  // GET /api/dashboard/transcripts/:conversationId?offset=N&len=M — one byte
  // range of a transcript the caller owns. Batching lives on the client: it
  // walks offset→size in MAX_RANGE_LEN-bounded requests and appends each slice.
  api.get('/api/dashboard/transcripts/:conversationId', async (c) => {
    const tokenId = await callerTokenId(c)
    if (!tokenId) return c.json({ error: 'Authentication required' }, 401)
    const conversationId = c.req.param('conversationId')
    // Ownership check BEFORE touching the filesystem for reads: only files the
    // token owns are ever served.
    const owned = (await listTokenTranscriptsCached(tokenId)).get(conversationId)
    if (!owned) return c.json({ error: 'Not found' }, 404)

    const offset = Math.max(0, Number.parseInt(c.req.query('offset') ?? '0', 10) || 0)
    const reqLen = Number.parseInt(c.req.query('len') ?? String(MAX_RANGE_LEN), 10)
    const len = Math.min(MAX_RANGE_LEN, Number.isFinite(reqLen) && reqLen > 0 ? reqLen : MAX_RANGE_LEN)
    const fd = await fsp.open(owned.filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)).catch(() => null)
    if (!fd) return c.json({ error: 'Transcript unavailable' }, 404)
    try {
      // The enumeration is cached. Recheck the open file before serving
      // any bytes, including a zero-length range.
      const current = await fd.stat()
      if (!current.isFile() || current.dev !== owned.dev || current.ino !== owned.ino || current.size < owned.size)
        return c.json({ error: 'Transcript changed during export' }, 409)
      const buf = Buffer.allocUnsafe(Math.max(0, Math.min(len, owned.size - offset)))
      for (let read = 0; read < buf.length;) {
        const { bytesRead } = await fd.read(buf, read, buf.length - read, offset + read)
        if (!bytesRead) return c.json({ error: 'Incomplete transcript range' }, 409)
        read += bytesRead
      }
      return new Response(buf, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson', 'X-Total-Size': String(owned.size) },
      })
    } finally {
      await fd.close()
    }
  })
}
