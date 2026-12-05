// Service notices about the user's hooks and configuration. Everything a
// session start learns about declarations it cannot honour is ONE collapsed
// conversation entry (subtype hook_summary), identical for every engine; its
// UUID is derived from the conversation and the set, so a repeated start with
// the same set (a switch back and forth, a reconnect) never shows it twice.
import { createHash, randomUUID } from 'node:crypto'
import type { AgentEngineId } from '../../shared/agent-events'
import type { PtySession } from '../pty/types'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { trySendToClient } from '../pty/session-io'
import { conversationIdentityStamp } from '../pty/session-conversation-identity'
import type { HookNotice } from './hook-capabilities'
import { UnifiedLog } from '../conversation/unified-log'
import { unifiedLogPath } from '../conversation/conversation'
import type { HookSource, RegisteredHook } from './types'

export const HOOK_SUMMARY_SUBTYPE = 'hook_summary'

export interface HookSummaryItem {
  kind: 'hook' | 'component'
  /** The hook event; absent for a configuration component. */
  event?: string
  source: string
  reason: string
}

interface SessionNotices {
  engine?: AgentEngineId
  items: Map<string, HookSummaryItem>
  timestamp: string
  /** Single notices: execution failures and a SessionEnd outcome. */
  single: Map<string, JsonlEntry>
  /** UUIDs stored in the conversation log or delivered on this session. */
  persisted: Set<string>
  delivered: Set<string>
  /** The conversation (else session) the summary UUID is derived from. */
  scope?: string
}

const sessions = new Map<string, SessionNotices>()

function notices(sessionId: string): SessionNotices {
  let state = sessions.get(sessionId)
  if (!state)
    sessions.set(
      sessionId,
      (state = {
        items: new Map(),
        timestamp: new Date().toISOString(),
        single: new Map(),
        persisted: new Set(),
        delivered: new Set(),
      }),
    )
  return state
}

export function sourceLabel(source: HookSource): string {
  if (source.kind === 'plugin') return `plugin ${source.pluginId}`
  if (source.kind === 'project') return 'project'
  return source.kind
}

function addItem(state: SessionNotices, item: HookSummaryItem): void {
  const key = JSON.stringify([item.kind, item.event ?? '', item.source, item.reason])
  if (!state.items.has(key)) state.items.set(key, item)
}

/** Declarations the engine of this session start cannot honour. */
export function queueHookNotices(sessionId: string, engine: AgentEngineId, list: HookNotice[]): void {
  const state = notices(sessionId)
  state.engine = engine
  for (const notice of list)
    addItem(state, { kind: 'hook', event: notice.event, source: sourceLabel(notice.source), reason: notice.reason })
}

export function queueConfigurationNotice(session: Pick<PtySession, 'id'>, source: string, error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error)
  addItem(notices(session.id), { kind: 'component', source, reason })
}

/** A hook Bridge ran failed or gave no receipt. One entry per hook and kind
 * of failure for the session: a hook failing on every turn is one notice. */
export function queueHookExecutionNotice(
  sessionId: string,
  hook: RegisteredHook,
  outcome: string,
  detail: string,
): void {
  const state = notices(sessionId)
  const key = JSON.stringify(['execution', hook.event, sourceLabel(hook.source), hook.matcher ?? '', outcome])
  if (state.single.has(key)) return
  const text = detail.trim().slice(0, 400)
  state.single.set(key, {
    type: 'system',
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
    content: `Hook ${hook.event} (${sourceLabel(hook.source)}) ${outcome}${text ? `: ${text}` : ''}.`,
  })
}

/** Only an outcome the user must act on is shown; success is silent. */
export function queueSessionEndNotice(sessionId: string, outcome: string): void {
  if (outcome === 'success') return
  const state = notices(sessionId)
  if (!state.single.has('session-end-result'))
    state.single.set('session-end-result', {
      type: 'system',
      uuid: randomUUID(),
      timestamp: new Date().toISOString(),
      content:
        outcome === 'unacknowledged'
          ? 'SessionEnd hooks gave no receipt; whether they ran is unknown.'
          : 'A SessionEnd hook failed.',
    })
}

function stableUuid(...parts: string[]): string {
  const h = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function summaryEntry(state: SessionNotices, scope: string): JsonlEntry | undefined {
  if (!state.items.size) return undefined
  const items = [...state.items.values()].sort((a, b) =>
    JSON.stringify([a.kind, a.event, a.source, a.reason]).localeCompare(
      JSON.stringify([b.kind, b.event, b.source, b.reason]),
    ),
  )
  const hooks = items.filter((item) => item.kind === 'hook').length
  const components = items.length - hooks
  const parts = [
    ...(hooks ? [`${plural(hooks, 'hook')} will not run${state.engine ? ` on ${state.engine}` : ''}`] : []),
    ...(components ? [`${plural(components, 'configuration component')} skipped`] : []),
  ]
  return {
    type: 'system',
    subtype: HOOK_SUMMARY_SUBTYPE,
    uuid: stableUuid(scope, state.engine ?? '', JSON.stringify(items)),
    timestamp: state.timestamp,
    engine: state.engine,
    hookSummary: items,
    // A client without the collapsed view shows this one block as plain text.
    content: [
      `${parts.join('; ')}. Chat remains available.`,
      ...items.map((item) => `- ${item.event ? `${item.event} (${item.source})` : item.source}: ${item.reason}`),
    ].join('\n'),
  } as JsonlEntry
}

function entriesOf(state: SessionNotices, scope: string): JsonlEntry[] {
  const summary = summaryEntry(state, scope)
  return [...(summary ? [summary] : []), ...state.single.values()]
}

export function flushHookNotices(session: PtySession): void {
  const state = sessions.get(session.id)
  if (!state) return
  state.scope = session.conversation?.id ?? session.id
  const entries = entriesOf(state, state.scope)
  if (!entries.length) return
  // Persist before delivery: a closed tab, sleeping client or replacement
  // socket must still see the result when it next opens this conversation.
  // A row the conversation already holds was shown with its history.
  let fresh = entries
  if (session.conversation) {
    try {
      const log = UnifiedLog.of(unifiedLogPath(session.conversation))
      fresh = entries.filter((entry) => !log.has(entry.uuid as string))
      log.append(fresh)
      for (const entry of entries) state.persisted.add(entry.uuid as string)
    } catch (error) {
      console.warn('Could not persist hook notices; retained for retry', session.id, error)
    }
  }
  if (!session.ws) return
  for (const entry of fresh) {
    const uuid = entry.uuid as string
    if (state.delivered.has(uuid)) continue
    if (
      trySendToClient(session.ws, {
        type: 'jsonl:entries',
        sessionId: session.id,
        ...conversationIdentityStamp(session),
        entries: [entry],
        replay: true,
      }) === 'sent'
    )
      state.delivered.add(uuid)
  }
}

// Notices the conversation log does not hold (a chat without a unified log, or
// a failed write) are replayed with stable UUIDs, never imported into a native
// model's conversation. A fresh chat need not have a file yet.
export function hookNoticeEntries(sessionId: string): JsonlEntry[] {
  const state = sessions.get(sessionId)
  if (!state) return []
  return entriesOf(state, state.scope ?? sessionId).filter((entry) => !state.persisted.has(entry.uuid as string))
}

export function clearHookNotices(sessionId: string): void {
  sessions.delete(sessionId)
}
