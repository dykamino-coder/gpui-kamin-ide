// A sleeping chat on its socket, and what the client's messages change in it for
// the engine that starts next.
import type { SleepingSessionEnd } from '../hooks/sleeping-session-end'
import type { SleepReason } from '../logging/lifecycle-fields'
import type { PtySession } from '../types/pty'
import type { ClientToServerMsg } from '../types/ws'
import type { SleepingChat } from './session-wake'

/** What stays of the stopped session: enough to respawn it. `done` settles once
 *  its teardown finished. */
export interface Asleep {
  session: SleepingChat
  done: Promise<void>
  cols: number
  rows: number
  pendingEnd: SleepingSessionEnd
}

/** Record the cause and the idle time before the process gives up its session. */
export function sleepDetails(session: PtySession, reason: SleepReason) {
  return {
    reason,
    sessionId: session.id,
    idleMs: Date.now() - session.lastActivityAt.getTime(),
    conversationId: session.cliConversationId ?? undefined,
  }
}

/** What a message without a CLI changes for the wake. */
export function rememberInSleep(sleeping: Asleep, msg: ClientToServerMsg): void {
  const { session } = sleeping
  if (msg.type === 'session:resize' && msg.cols > 0 && msg.rows > 0) {
    sleeping.cols = msg.cols
    sleeping.rows = msg.rows
  } else if (msg.type === 'mcp:register-external-tools' && Array.isArray(msg.tools)) {
    session.registeredTools = msg.tools
  } else if (msg.type === 'mcp:register-external-content') {
    session.registeredResources = Array.isArray(msg.resources) ? msg.resources : []
    session.registeredResourceTemplates = Array.isArray(msg.resourceTemplates) ? msg.resourceTemplates : []
    session.registeredPrompts = Array.isArray(msg.prompts) ? msg.prompts : []
  } else if (msg.type === 'session:update-base-prompt' && typeof msg.basePrompt === 'string') {
    session.launchConfig = { ...(session.launchConfig ?? {}), basePrompt: msg.basePrompt }
  }
}
