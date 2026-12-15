import type { AgentTreeState } from '../signals/agents'
import { findTeammate, recordTeammateIdle } from './teammate-follow-up'

/** The sender id the Claude team runtime signs its own notices with (for
 *  example `teammate_terminated`). It reports on a teammate; it is never one. */
const TEAM_RUNTIME = 'system'

/** Apply the `<teammate-message>` deliveries in a lead's user record to the
 *  teammates they come from. Returns true when the tree changed. */
export function applyTeammateNotices(tree: AgentTreeState, text: string, timestamp?: string): boolean {
  let changed = false
  const tmRegex = /<teammate-message\s+teammate_id="([^"]+)"[^>]*>([\s\S]*?)<\/teammate-message>/g
  let tmMatch: RegExpExecArray | null
  while ((tmMatch = tmRegex.exec(text)) !== null) {
    const senderId = tmMatch[1]
    if (senderId === TEAM_RUNTIME) continue
    const msgBody = tmMatch[2].trim()
    let msgText = msgBody
    let msgType = ''
    let emittedAt: string | undefined
    try {
      const parsed = JSON.parse(msgBody)
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.type === 'string') msgType = parsed.type
        if (typeof parsed.timestamp === 'string') emittedAt = parsed.timestamp
        msgText = [parsed.summary, parsed.message, msgType].find(v => typeof v === 'string' && v) ?? msgBody
      }
    } catch { /* not json */ }

    let foundAgent = findTeammate(tree, senderId)
    if (foundAgent === null) continue
    // Proof-of-life for an agent whose TeamCreate/Agent tool_use got
    // wiped on replay→live — materialize a standalone entry so the
    // sidebar reflects the agent that CLI is actively talking with.
    if (!foundAgent) {
      foundAgent = {
        id: `synthetic-${senderId}-${Date.now()}`,
        name: senderId,
        inputName: senderId,
        description: '',
        status: 'running',
        messages: [],
        lastSeenAt: timestamp,
      }
      tree.standaloneAgents.set(senderId, foundAgent)
    }
    foundAgent.messages.push({ from: senderId, text: msgText.substring(0, 500), ts: Date.now() })
    foundAgent.lastSeenAt = timestamp || foundAgent.lastSeenAt
    changed = true
    // Two distinct ends: a teammate FINISHED its task (idle_notification,
    // idleReason "available") → done; the lead KICKED it (shutdown/terminated)
    // → terminated. Splitting them is what the "was it disbanded / kicked?"
    // status needs. Without idle_notification a teammate never left "running"
    // once the premature spawn-time done was removed above.
    const isKicked = msgType === 'shutdown_approved' || msgType === 'shutdown_response'
      || msgType === 'teammate_terminated' || msgBody.includes('shutdown_approved')
    if (isKicked) foundAgent.status = 'terminated'
    else if (msgType === 'idle_notification') recordTeammateIdle(foundAgent, emittedAt, timestamp)
  }
  return changed
}
