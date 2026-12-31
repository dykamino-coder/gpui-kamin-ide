// Native IDE names are persisted in the same transcript records as /rename.
import fs from 'node:fs'
import { appendRecord, appendRecordTo } from '../conversation/journal-record'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { resolveToken } from '../auth/tokens'
import { transcriptPathOf } from '../conversation/native-paths'
import { projectOwner } from '../conversation/project-owner'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { UnifiedLog } from '../conversation/unified-log'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { findSessionByConversation } from './session-core'
import { SESSIONS_BASE } from './session-settings'
import { publishSessionTitle } from './session-io'
import { getSessionTitleState, sanitizeSessionTitle } from './session-title'
import { findSavedTranscript } from '../stats/saved-transcript'

/** Null when the chat was deleted meanwhile. */
async function openToAppend(file: string): Promise<fsp.FileHandle | null> {
  try {
    return await fsp.open(file, fs.constants.O_APPEND | fs.constants.O_RDWR)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export function createConversationTitleRoutes(): Hono {
  const api = new Hono()
  const route = '/api/conversations/:conversationId/title'
  api.use(route, bodyLimit({ maxSize: 4096 }))
  api.put(route, async (c) => {
    const auth = c.req.header('Authorization') ?? ''
    const owner = auth.startsWith('Bearer ') ? await resolveToken(auth.slice(7)) : null
    if (!owner) return c.json({ error: 'Authentication required' }, 401)
    const id = c.req.param('conversationId')
    const body: unknown = await c.req.json().catch(() => null)
    const raw = body && typeof body === 'object' && 'title' in body ? body.title : null
    const source = body && typeof body === 'object' && 'source' in body ? body.source : 'custom'
    const title = sanitizeSessionTitle(raw)
    if (
      !/^[a-zA-Z0-9_-]{1,128}$/.test(id) ||
      !title ||
      typeof raw !== 'string' ||
      raw.length > 256 ||
      (source !== 'custom' && source !== 'saved')
    ) {
      return c.json({ error: 'Invalid conversation title' }, 400)
    }
    // 'saved' is an IDE name the person did not type: its automatic "Session N"
    // or this server's title echoed back. 1.0.182 candidate clients still send
    // it; it is answered and dropped, so it can never pin a chat's title.
    if (source === 'saved') return c.json({ ok: true as const })
    const session = findSessionByConversation(owner.tokenId, id)
    // A client sends the names it keeps each time it starts: a name the chat
    // already has adds no record to its transcript.
    const named = session && getSessionTitleState(session)
    if (named?.source === 'custom' && named.title === title) return c.json({ ok: true as const })
    const record = { type: 'custom-title', customTitle: title, sessionId: id }
    if (session) {
      const file = session.conversation
        ? unifiedLogPath(session.conversation)
        : transcriptPathOf(session.settingsDir, session.cliConversationId || id)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      if (session.conversation) UnifiedLog.of(file).append([record as unknown as JsonlEntry])
      else appendRecord(file, record)
      publishSessionTitle(session, title, 'custom')
      return c.json({ ok: true as const })
    }
    // Rename a saved, closed chat without starting its engine. Only owned slugs
    // can be touched; opening without O_CREAT cannot resurrect a deleted chat.
    const saved = await findSavedTranscript(id, await projectOwner(SESSIONS_BASE, owner.tokenId))
    if (saved?.customTitle === title) return c.json({ ok: true as const })
    const file = saved && (await openToAppend(saved.file))
    if (file) {
      try {
        appendRecordTo(file.fd, record)
      } finally {
        await file.close()
      }
      return c.json({ ok: true as const })
    }
    return c.json({ error: 'Conversation not found' }, 404)
  })
  return api
}
