// Binds the project session tools to an authenticated PtySession: builds the
// caller context from the session (never from tool arguments) and writes the
// access log — caller, tool, outcome, target ref and size, never content.

import { infoLog, warnLog } from '../logging'
import { conversationRef, lifecycleLog } from '../logging/lifecycle'
import { getAllSessions } from '../pty/session-manager'
import type { PtySession } from '../types/pty'
import type { CallerContext, LiveConversation } from './scope'
import { projectsDir } from '../conversation/native-paths'
import { runProjectSessionTool, type AccessRecord, type McpToolResult, type ProjectSessionToolName } from './tools'

/** The folder suffix is lossy. A transcript must also belong to the exact
 * client path. Live ids cover the interval before the watcher commits them. */
async function projectConversations(
  tokenId: string,
  cwd: string,
  live: LiveConversation[],
): Promise<Set<string> | null> {
  const ids = new Set(live.flatMap((chat) => chat.ids))
  const pending = [...ids]
  try {
    const { getDb } = await import('../stats/database/lifecycle')
    const db = await getDb()
    const liveClause = pending.length ? ` OR session_id IN (${pending.map(() => '?').join(',')})` : ''
    const result = await db.runAndReadAll(
      `SELECT session_id, token_id = ? AND deleted = 0 AND (NULLIF(cwd, '') IS NULL OR cwd = ?) AS allowed
       FROM session_tokens WHERE (token_id = ? AND COALESCE(cwd, '') = ?)${liveClause}`,
      [tokenId, cwd, tokenId, cwd, ...pending],
    )
    for (const row of result.getRowObjects()) {
      if (typeof row.session_id !== 'string') continue
      if (row.allowed === true) ids.add(row.session_id)
      else ids.delete(row.session_id)
    }
  } catch {
    // A resumed chat may report its new cwd. Only the index knows its original owner.
    return null
  }
  return ids
}

/** Settings and archive modules are loaded on first use: the MCP handler is
 *  imported by light-weight tests that never run these tools. */
export async function callerContext(session: PtySession): Promise<CallerContext | null> {
  const { SESSIONS_BASE, sanitizeDirName } = await import('../pty/session-paths')
  const { archiveRoot } = await import('../pty/transcript-archive')
  const cwd = session.cwd || ''
  const live = getAllSessions()
    .filter((s) => s.tokenId === session.tokenId && (s.cwd || '') === cwd && s.state !== 'exited')
    .map((s) => ({
      ids: [s.conversation?.id, s.cliConversationId, ...(s.conversationAliases ?? [])].filter((v): v is string => !!v),
      attached: !s.detachedAt && s.ws?.readyState === 1,
    }))
  const ids = await projectConversations(session.tokenId, cwd, live)
  if (!ids) return null
  let archive: string | null
  try {
    archive = archiveRoot()
  } catch {
    archive = null
  }
  return {
    tokenId: session.tokenId,
    cwd,
    conversationIds: ids,
    settingsDir: session.settingsDir,
    selfIds: [session.cliConversationId, ...(session.conversationAliases ?? [])].filter((v): v is string => !!v),
    live,
    sessionsBase: SESSIONS_BASE,
    projectsDir: projectsDir(),
    archiveRoot: archive,
    sanitizeDirName,
  }
}

export async function runForSession(
  session: PtySession,
  name: ProjectSessionToolName,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<McpToolResult> {
  const log = (r: AccessRecord): void => {
    const ref = r.conversationId ? conversationRef(r.conversationId) : undefined
    const fields = {
      user: session.userName,
      tokenId: session.tokenId,
      sessionId: session.id,
      tool: r.tool,
      outcome: r.outcome,
      conversationRef: ref,
      self: r.self,
      bytes: r.bytes,
      entries: r.entries,
      error: r.error,
    }
    if (r.outcome === 'ok') infoLog('Project session access', fields)
    else warnLog('Project session access refused', fields)
    lifecycleLog('project_session_access', {
      sessionId: session.id,
      tokenId: session.tokenId,
      tool: r.tool,
      outcome: r.outcome,
      conversationId: r.conversationId,
      self: r.self,
      bytes: r.bytes,
      entries: r.entries,
    })
  }
  const ctx = await callerContext(session)
  if (!ctx) {
    log({ tool: name, outcome: 'error', bytes: 0, error: 'project history index unavailable' })
    return {
      isError: true,
      content: [{ type: 'text', text: 'Project history temporarily unavailable. Retry shortly.' }],
    }
  }
  return runProjectSessionTool(name, args, { ...ctx, signal }, log)
}
