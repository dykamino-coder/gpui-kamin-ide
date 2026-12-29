// The end of an engine switch: the leaving engine lets go of the client, and
// the joining one takes the chat over.
import type { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import type { commitSwitch } from '../conversation/switch-commit'
import type { ConversationManifest } from '../conversation/manifest'
import { recordCompactLink } from './compact-links'
import { noteRetiring } from './conversation-sync'
import type { SwitchPlan } from './engine-switch-target'
import { conversationIdentityStamp } from './session-conversation-identity'
import type { RetiredSubmissions } from './session-exit-queue'
import { publishSessionTitle, sendToClient } from './session-io'
import { deriveSessionTitleAsync } from './session-rename'
import type { SwitchSource } from './switch-source'

interface Handover {
  source: SwitchSource
  session: PtySession
  ws: WS
  plan: SwitchPlan
  /** The manifest before the switch; null: the chat's first one. */
  known: ConversationManifest | null
  committed: ReturnType<typeof commitSwitch> | null
  /** The client keeps the chat it shows across the switch. */
  keepHistory: boolean
  sourceStopped: boolean
}

export function handOverChat(step: Handover): { carried: RetiredSubmissions; historyKept: boolean } {
  const { source, session, ws, plan, known, committed } = step
  // The leaving engine stops talking to the client.
  const { carried, history } = source.release(session, step.keepHistory, known)
  if (plan && committed && !history) {
    // Clients and dashboards that still hold the chat's first id land here.
    if (!known && plan.from.nativeId) recordCompactLink(plan.from.nativeId, committed.id)
    sendToClient(ws, {
      type: 'jsonl:status',
      ...conversationIdentityStamp(session),
      status: 'watching',
      compacted: true,
    })
  }
  session.continuedHistory = history
  session.attachTranscript?.()
  if (!session.sessionTitle && plan) {
    // Non-blocking fallback (rank 0): yields at once to the engine's own title (e.g. agy summary DB).
    void deriveSessionTitleAsync(session).then((initial) => {
      if (initial && session.state === 'running' && !session.sessionTitle) {
        publishSessionTitle(session, initial, 'fallback')
      }
    })
  }
  const stopped = step.sourceStopped ? Promise.resolve() : source.stop()
  // Its native store is not synced until the process is gone.
  noteRetiring(source.chat.settingsDir, stopped)
  void stopped.catch((err) =>
    warnLog('Switched-away engine did not stop cleanly', { sessionId: source.chat.id, error: String(err) }),
  )
  return { carried, historyKept: !!history }
}
