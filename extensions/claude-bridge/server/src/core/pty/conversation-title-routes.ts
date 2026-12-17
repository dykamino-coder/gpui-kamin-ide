// Native IDE names are persisted in the same transcript records as /rename.
import fs from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { resolveToken } from '../auth/tokens'
import { projectsDir, transcriptPathOf } from '../conversation/native-paths'
import { projectOwner } from '../conversation/project-owner'
import { unifiedLogPath } from '../conversation/conversation'
import { UnifiedLog } from '../conversation/unified-log'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { findSessionByConversation } from './session-core'
import { SESSIONS_BASE } from './session-settings'
import { publishSessionTitle } from './session-io'
import { getSessionTitleState, sanitizeSessionTitle } from './session-title'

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
    const session = findSessionByConversation(owner.tokenId, id)
    const record =
      source === 'custom'
        ? { type: 'custom-title', customTitle: title, sessionId: id }
        : { type: 'ai-title', aiTitle: title, nativeSaved: true, sessionId: id }
    if (session) {
      // A server title echoed through the native store must not become a rename.
      // Cached names can fill missing history, but cannot demote engine/user titles.
      const current = getSessionTitleState(session)
      if (
        source === 'saved' &&
        current &&
        (current.title === title || !['fallback', 'prompt', 'saved'].includes(current.source))
      ) {
        return c.json({ ok: true as const })
      }
      const file = session.conversation
        ? unifiedLogPath(session.conversation)
        : transcriptPathOf(session.settingsDir, session.cliConversationId || id)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      if (session.conversation) UnifiedLog.of(file).append([record as unknown as JsonlEntry])
      else fs.appendFileSync(file, JSON.stringify(record) + '\n')
      publishSessionTitle(session, title, source)
      return c.json({ ok: true as const })
    }
    // Rename a saved, closed chat without starting its engine. Only owned slugs
    // can be touched; opening without O_CREAT cannot resurrect a deleted chat.
    const owned = await projectOwner(SESSIONS_BASE, owner.tokenId)
    const root = projectsDir()
    const dirs = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : []
    for (const dir of dirs) {
      if (!dir.isDirectory() || !owned.owns(dir.name)) continue
      let fd: number
      try {
        fd = fs.openSync(path.join(root, dir.name, `${id}.jsonl`), fs.constants.O_APPEND | fs.constants.O_WRONLY)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      try {
        fs.writeSync(fd, JSON.stringify(record) + '\n')
      } finally {
        fs.closeSync(fd)
      }
      return c.json({ ok: true as const })
    }
    return c.json({ error: 'Conversation not found' }, 404)
  })
  return api
}
