import { randomUUID } from 'node:crypto'
import type { AgentEngineId } from '../../shared/agent-events'
import type { PtySession } from '../pty/types'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { trySendToClient } from '../pty/session-io'
import { conversationIdentityStamp } from '../pty/session-conversation-identity'
import type { HookNotice } from './hook-capabilities'
import { UnifiedLog } from '../conversation/unified-log'
import { unifiedLogPath } from '../conversation/conversation'
import type { RegisteredHook } from './types'

export function queueHookExecutionNotice(sessionId: string, hook: RegisteredHook, reason: string): void {
  const key = JSON.stringify(['execution', hook.id, reason])
  let queue = pending.get(sessionId)
  if (!queue) pending.set(sessionId, (queue = new Map()))
  if (!queue.has(key))
    queue.set(key, {
      type: 'system',
      uuid: randomUUID(),
      timestamp: new Date().toISOString(),
      content: `Hook ${hook.event} (${JSON.stringify(hook.source)}): ${reason}.`,
    })
}

// A refresh replaces registry ids, not the user's session. Keep notification
// identity separate so reconnects and repeated syncs do not repeat warnings.
const pending = new Map<string, Map<string, JsonlEntry>>()
const reported = new Map<string, Set<string>>()

export function queueConfigurationNotice(session: Pick<PtySession, 'id'>, source: string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error)
  const key = JSON.stringify(['configuration', source, reason])
  if (reported.get(session.id)?.has(key)) return
  let queue = pending.get(session.id)
  if (!queue) pending.set(session.id, (queue = new Map()))
  if (!queue.has(key))
    queue.set(key, {
      type: 'system',
      uuid: randomUUID(),
      timestamp: new Date().toISOString(),
      content: `Configuration component ${source} was excluded: ${reason}. Chat remains available.`,
    })
}

export function queueSessionEndNotice(sessionId: string, outcome: string): void {
  let queue = pending.get(sessionId)
  if (!queue) pending.set(sessionId, (queue = new Map()))
  if (!queue.has('session-end-result'))
    queue.set('session-end-result', {
      type: 'system',
      uuid: randomUUID(),
      timestamp: new Date().toISOString(),
      content: `SessionEnd: ${outcome}.`,
    })
}

export function queueHookNotices(sessionId: string, engine: AgentEngineId, notices: HookNotice[]): void {
  for (const notice of notices) {
    const key = JSON.stringify([engine, notice])
    if (reported.get(sessionId)?.has(key)) continue
    let queue = pending.get(sessionId)
    if (!queue) pending.set(sessionId, (queue = new Map()))
    const source =
      notice.source.kind === 'plugin'
        ? `plugin ${notice.source.pluginId}`
        : notice.source.kind === 'project'
          ? `project ${notice.source.projectPath}`
          : notice.source.kind
    if (!queue.has(key))
      queue.set(key, {
        type: 'system',
        uuid: randomUUID(),
        timestamp: new Date().toISOString(),
        content: `Hook ${notice.event} (${source}) will not run on ${engine}: ${notice.reason}. Chat remains available.`,
      })
  }
}

export function flushHookNotices(session: PtySession): void {
  const queue = pending.get(session.id)
  if (!queue?.size) return
  // Persist before delivery: a closed tab, sleeping client or replacement
  // socket must still see the result when it next opens this conversation.
  if (session.conversation) {
    try {
      UnifiedLog.of(unifiedLogPath(session.conversation)).append([...queue.values()])
    } catch (error) {
      console.warn('Could not persist hook notices; retained for retry', session.id, error)
    }
  }
  if (!session.ws) return
  let seen = reported.get(session.id)
  if (!seen) reported.set(session.id, (seen = new Set()))
  for (const [key, entry] of queue) {
    if (seen.has(key)) continue
    if (
      trySendToClient(session.ws, {
        type: 'jsonl:entries',
        sessionId: session.id,
        ...conversationIdentityStamp(session),
        entries: [entry],
        replay: true,
      }) === 'sent'
    )
      seen.add(key)
  }
}

// Session-local service notices are replayed with stable UUIDs, never imported
// into a native model's conversation. A fresh chat need not have a file yet.
export function hookNoticeEntries(sessionId: string): JsonlEntry[] {
  return [...(pending.get(sessionId)?.values() ?? [])]
}

export function clearHookNotices(sessionId: string): void {
  pending.delete(sessionId)
  reported.delete(sessionId)
}
