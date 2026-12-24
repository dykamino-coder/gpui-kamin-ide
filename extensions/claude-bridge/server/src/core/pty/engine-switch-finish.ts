// The end of an engine switch: the leaving engine lets go of the client, and
// the joining one takes the chat over.
import type { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { type commitSwitch, unifiedLogPath } from '../conversation/conversation'
import { saveManifest, type ConversationManifest } from '../conversation/manifest'
import { recordCompactLink } from './compact-links'
import { noteRetiring } from './conversation-sync'
import type { SwitchPlan, SwitchTarget } from './engine-switch-target'
import { closeToolNotificationStream } from './mcp-tool-notify'
import { conversationIdentityStamp } from './session-conversation-identity'
import { retireSessionQueues, type RetiredSubmissions } from './session-exit-queue'
import { continueFrom } from './session-history-preview'
import { publishSessionTitle, sendToClient } from './session-io'
import { rejectPendingForSession } from './session-mcp-call'
import { sessions } from './session-registry'
import { deriveSessionTitleAsync } from './session-rename'
import { retireSwitchedSession } from './session-retire'
import { carrySessionTitle } from './session-title'
import { forgetSwitchTurn } from './switch-turn'

interface Handover {
  old: PtySession
  session: PtySession
  ws: WS
  plan: SwitchPlan
  /** The manifest before the switch; null: the chat's first one. */
  known: ConversationManifest | null
  committed: ReturnType<typeof commitSwitch> | null
  /** The client keeps the chat it shows across the switch. */
  keepHistory: boolean
  /** Where the leaving engine's records stopped reaching the client. */
  shownEnd: Parameters<typeof continueFrom>[0]
  sourceStopped: boolean
}

export function handOverChat(step: Handover): { carried: RetiredSubmissions; historyKept: boolean } {
  const { old, session, ws, plan, known, committed } = step
  const sessionId = old.id
  // The leaving engine stops talking to the client. Its queue goes with it: what it never got moves on,
  // what it got unconfirmed goes back to the user (session-ws reports both).
  const carried = retireSessionQueues(old)
  old.isRestarting = true
  old.outputDebounce?.dispose()
  // A client that keeps its chat gets the joining watcher where the leaving one stopped in the same
  // unified log: no reload of what it shows. Otherwise (a first switch changes the file) it replays.
  const kept =
    step.keepHistory && known && old.jsonlWatcher?.getFilePath() === unifiedLogPath(known)
      ? continueFrom(step.shownEnd)
      : undefined
  old.jsonlWatcher?.stop()
  old.statusLineWatcher?.stop()
  if (old.streamingProxy) {
    void old.streamingProxy.stop().catch(() => {})
    old.streamingProxy = undefined
  }
  rejectPendingForSession(sessionId, 'Engine switch')
  closeToolNotificationStream(sessionId)
  sessions.delete(sessionId)
  forgetSwitchTurn(sessionId)
  lifecycleLog('session_destroy', { sessionId, reason: 'engine_switch', ageMs: Date.now() - old.createdAt.getTime() })
  if (plan && committed && !kept) {
    // Clients and dashboards that still hold the chat's first id land here.
    if (!known && plan.from.nativeId) recordCompactLink(plan.from.nativeId, committed.id)
    sendToClient(ws, {
      type: 'jsonl:status',
      ...conversationIdentityStamp(session),
      status: 'watching',
      compacted: true,
    })
  }
  session.continuedHistory = kept
  session.attachTranscript?.()
  carrySessionTitle(old, session, publishSessionTitle)
  if (!session.sessionTitle && plan) {
    // Non-blocking fallback (rank 0): yields at once to the engine's own title (e.g. agy summary DB).
    void deriveSessionTitleAsync(session).then((initial) => {
      if (initial && session.state === 'running' && !session.sessionTitle) {
        publishSessionTitle(session, initial, 'fallback')
      }
    })
  }
  const stopped = step.sourceStopped ? Promise.resolve() : retireSwitchedSession(old)
  // Its native store is not synced until the process is gone.
  noteRetiring(old.settingsDir, stopped)
  void stopped.catch((err) => warnLog('Switched-away engine did not stop cleanly', { sessionId, error: String(err) }))
  return { carried, historyKept: !!kept }
}

/** The target owns its durable segment: never replace a failed final append with a hidden user turn. */
export async function keepPendingDelivery(
  sessionId: string,
  target: SwitchTarget,
  plan: SwitchPlan,
  failure: unknown,
): Promise<string> {
  let notice = `Native continuation is pending; sending is paused: ${String(failure)}`
  warnLog('Engine switch: final native delivery pending', { sessionId, error: String(failure) })
  const { committed } = target
  if (plan && committed) {
    plan.segment.nativeDelivery ??= { from: plan.segment.syncedTo ?? 0 }
    try {
      committed.segments[committed.active] = plan.segment
      saveManifest(committed)
    } catch (error) {
      warnLog('Engine switch: pending delivery could not be persisted', { sessionId, error: String(error) })
    }
  }
  if (!target.registered) {
    try {
      await target.reopen()
    } catch (error) {
      target.session.state = 'exited'
      notice += ` Reopening the native session failed: ${String(error)}`
    }
  }
  return notice
}
