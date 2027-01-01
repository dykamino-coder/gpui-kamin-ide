// Service notices about the user's hooks and configuration. Everything a
// session start learns about declarations it cannot honour is ONE collapsed
// conversation entry (subtype hook_summary), identical for every engine; its
// UUID is derived from the conversation and the set, so a repeated start with
// the same set (a switch back and forth, a reconnect) never shows it twice.
import { createHash, randomUUID } from 'node:crypto'
import { runtimeCounter } from '../utils/runtime-counters'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { trySendToClient } from '../pty/session-io'
import { conversationIdentityStamp } from '../pty/session-conversation-identity'
import type { HookNotice } from './hook-capabilities'
import { UnifiedLog } from '../conversation/unified-log'
import { unifiedLogPath } from '../conversation/conversation-ref'
import type { HookSource, RegisteredHook } from './types'
import type { HookSummaryItem, SessionNotices } from './hook-notice-types'
import { errorText } from '@kamin/bridge-contracts/error-text'
import { plural } from '@kamin/bridge-contracts/number-format'
export type { HookSummaryItem } from './hook-notice-types'

export const HOOK_SUMMARY_SUBTYPE = 'hook_summary'

const sessions = new Map<string, SessionNotices>()
runtimeCounter('hookNoticeSessions', () => sessions.size)
/** The session an engine switch started (its own id) → the notices of the
 *  chat it continues. Without it the joining engine's start set lived apart
 *  from the hold below and was written before the switch marker. */
const continuing = new Map<string, string>()
/** The sessions that use one chat's notices, its first session included. */
const holders = new Map<string, Set<string>>()

function keyOf(sessionId: string): string {
  return continuing.get(sessionId) ?? sessionId
}

/** A session started by an engine switch takes over the notices of the chat
 *  it replaces, before its engine queues anything: one summary per switch,
 *  held until the leaving engine settles, whatever the session ids. */
export function continueHookNotices(sessionId: string, replacedId: string): void {
  const key = keyOf(replacedId)
  continuing.set(sessionId, key)
  const users = holders.get(key) ?? new Set([key])
  users.add(sessionId)
  holders.set(key, users)
}

function notices(sessionId: string): SessionNotices {
  sessionId = keyOf(sessionId)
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
        flushed: new Set(),
      }),
    )
  return state
}

export function sourceLabel(source: HookSource): string {
  if (source.kind === 'plugin') return `plugin ${source.pluginId}`
  if (source.kind === 'project') return 'project'
  return source.kind
}

function itemKey(item: HookSummaryItem): string {
  return JSON.stringify([item.kind, item.event ?? '', item.source, item.reason, item.engine ?? ''])
}

function addItem(state: SessionNotices, item: HookSummaryItem): void {
  const key = itemKey(item)
  if (!state.items.has(key)) state.items.set(key, item)
}

/** An engine switch starts: the joining engine's declarations replace the
 * leaving one's, and the summary is held until the leaving instance settles
 * its SessionEnd (releaseHookSummary). Stored entries stay deduplicated. */
export function holdHookSummary(sessionId: string): void {
  const state = notices(sessionId)
  state.items.clear()
  state.flushed.clear()
  state.engine = undefined
  state.held = true
}

/** The leaving instance settled (or the switch was abandoned): the summary of
 * this switch is due now, dated after the switch marker. */
export function releaseHookSummary(sessionId: string): void {
  const state = sessions.get(keyOf(sessionId))
  if (!state?.held) return
  state.held = false
  state.timestamp = new Date().toISOString()
}

/** The switch was abandoned before the leaving engine stopped: nothing of the joining one is written. */
export function abandonHookSummary(sessionId: string): void {
  const state = sessions.get(keyOf(sessionId))
  if (!state?.held) return
  state.held = false
  state.items.clear()
  state.flushed.clear()
  state.engine = undefined
}

/** A user SessionEnd hook of an ending instance did not finish. It becomes an
 * item of the collapsed summary, never a standalone chat line. */
export function queueSessionEndItem(
  sessionId: string,
  engine: AgentEngineId | undefined,
  hook: RegisteredHook,
  reason: string,
): void {
  addItem(notices(sessionId), {
    kind: 'session-end',
    event: hook.event,
    source: sourceLabel(hook.source),
    reason,
    ...(engine ? { engine } : {}),
  })
}

/** Declarations the engine of this session start cannot honour. */
export function queueHookNotices(sessionId: string, engine: AgentEngineId, list: HookNotice[]): void {
  const state = notices(sessionId)
  state.engine = engine
  for (const notice of list)
    addItem(state, { kind: 'hook', event: notice.event, source: sourceLabel(notice.source), reason: notice.reason })
}

export function queueConfigurationNotice(session: Pick<PtySession, 'id'>, source: string, error: unknown): void {
  const reason = errorText(error)
  addItem(notices(session.id), { kind: 'component', source, reason })
}

/** A hook Bridge ran failed or gave no receipt: one entry per hook and kind of failure in a session,
 *  or per `occasion` where each one is news of its own. `record` is the CLI's own record of this
 *  failure: a client that shows the entry leaves that record out. */
export function queueHookExecutionNotice(
  sessionId: string,
  hook: Pick<RegisteredHook, 'event' | 'source' | 'matcher'>,
  outcome: string,
  detail: string,
  occasion = '',
  record?: string,
): void {
  const state = notices(sessionId)
  const key = JSON.stringify(['execution', hook.event, sourceLabel(hook.source), hook.matcher ?? '', outcome, occasion])
  if (state.single.has(key)) return
  const text = detail.trim().slice(0, 400)
  state.single.set(key, {
    type: 'system',
    level: 'warning', // stays in view, outside the folded steps
    uuid: randomUUID(),
    timestamp: new Date().toISOString(),
    content: `Hook ${hook.event} (${sourceLabel(hook.source)}) ${outcome}${text ? `: ${text}` : ''}.`,
    ...(record ? { hookRecord: record } : {}),
  })
}

function stableUuid(...parts: string[]): string {
  const h = createHash('sha256').update(JSON.stringify(parts)).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

interface Summary {
  entry: JsonlEntry
  keys: string[]
}

/** The start set is always shown whole (its UUID dedupes a repeated start);
 * SessionEnd items already stored are not repeated. A later SessionEnd of an
 * instance whose start set is stored (closing the chat) is its own entry. */
function summaryEntry(state: SessionNotices, scope: string): Summary | undefined {
  if (state.held) return undefined
  const all = [...state.items.entries()]
  const pending = all.filter(([key]) => !state.flushed.has(key))
  if (!pending.length) return undefined
  const startPending = pending.some(([, item]) => item.kind !== 'session-end')
  const chosen = all
    .filter(([key, item]) => (item.kind === 'session-end' ? !state.flushed.has(key) : startPending))
    .sort(([a], [b]) => a.localeCompare(b))
  const items = chosen.map(([, item]) => item)
  const hooks = items.filter((item) => item.kind === 'hook').length
  const ended = items.filter((item) => item.kind === 'session-end')
  const components = items.length - hooks - ended.length
  const parts = [
    ...(hooks ? [`${plural(hooks, 'hook')} will not run${state.engine ? ` on ${state.engine}` : ''}`] : []),
    ...(components ? [`${plural(components, 'configuration component')} not fully loaded`] : []),
    ...(ended.length
      ? [
          `${plural(ended.length, 'SessionEnd hook')} did not finish${ended[0]?.engine ? ` on ${ended[0]?.engine}` : ''}`,
        ]
      : []),
  ]
  return {
    keys: chosen.map(([key]) => key),
    entry: {
      type: 'system',
      subtype: HOOK_SUMMARY_SUBTYPE,
      // A SessionEnd outcome is an event of its own: the same text at a later
      // switch is new information, so its time is part of the identity.
      uuid: stableUuid(scope, state.engine ?? '', JSON.stringify(items), ended.length ? state.timestamp : ''),
      timestamp: state.timestamp,
      engine: state.engine ?? ended[0]?.engine,
      hookSummary: items,
      // A client without the collapsed view shows this one block as plain text.
      content: [
        `${parts.join('; ')}. Chat remains available.`,
        ...items.map((item) => `- ${item.event ? `${item.event} (${item.source})` : item.source}: ${item.reason}`),
      ].join('\n'),
    } as JsonlEntry,
  }
}

function withSummary(state: SessionNotices, scope: string): { entries: JsonlEntry[]; summary?: Summary } {
  const summary = summaryEntry(state, scope)
  return { summary, entries: [...(summary ? [summary.entry] : []), ...state.single.values()] }
}

export function flushHookNotices(
  session: Pick<PtySession, 'id' | 'conversation'> & { ws: PtySession['ws'] | null },
  identity = conversationIdentityStamp(session),
): void {
  const state = sessions.get(keyOf(session.id))
  if (!state) return
  state.scope = session.conversation?.id ?? session.id
  const { entries, summary } = withSummary(state, state.scope)
  if (!entries.length) return
  // Persist before delivery: whoever opens this conversation next must see the
  // result. A row the conversation already holds was shown with its history.
  let fresh = entries
  if (session.conversation) {
    try {
      const log = UnifiedLog.of(unifiedLogPath(session.conversation))
      if (log.later(() => flushHookNotices(session, identity))) return // kept in `state` until then
      fresh = entries.filter((entry) => !log.has(entry.uuid as string))
      log.append(fresh)
      for (const entry of entries) state.persisted.add(entry.uuid as string)
      for (const key of summary?.keys ?? []) state.flushed.add(key)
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
        ...identity,
        entries: [entry],
        replay: true,
      }) === 'sent'
    )
      state.delivered.add(uuid)
  }
}

// Notices the conversation log does not hold (no unified log, or a failed write)
// are replayed with stable UUIDs, never imported into a model's conversation.
export function hookNoticeEntries(sessionId: string): JsonlEntry[] {
  const key = keyOf(sessionId)
  const state = sessions.get(key)
  if (!state) return []
  return withSummary(state, state.scope ?? key).entries.filter((entry) => !state.persisted.has(entry.uuid as string))
}

/** A session ends. The chat's notices go only with its last session: a
 *  replaced one leaves them to the session that continues the chat. */
export function clearHookNotices(sessionId: string): void {
  const key = keyOf(sessionId)
  continuing.delete(sessionId)
  const users = holders.get(key)
  users?.delete(sessionId)
  if (users?.size) return
  holders.delete(key)
  sessions.delete(key)
}
