import type { PtySession } from '../types/pty'
import { permissionCheck, takeTaskPermission } from '../hooks/permission-request'
import { pendingMcpCalls } from './session-mcp-call'
import { mcpTasks } from './mcp-tasks'
import { sendToClient } from './session-io'

// Only IDs cross the wire. Resolve the tool and input from the call the
// authenticated socket received. Repeated offers during execution share
// the original response and cannot race it with a spurious refusal.
// A reconnect may redeliver the same pending object to another socket.
// Keep duplicate suppression local to the delivery that started the check.
const checksBySocket = new WeakMap<PtySession['ws'], WeakMap<object, 'running' | 'done'>>()

export async function checkMcpPermission(session: PtySession, id: string): Promise<void> {
  if (typeof id !== 'string' || !id || id.length > 256) return
  const ws = session.ws
  const reply = (reason?: string) => {
    if (ws === session.ws) sendToClient(ws, { type: 'mcp:permission-result', requestId: id, ask: !reason, reason })
  }
  const inactive = 'Permission request is no longer active'
  let finish: (() => void) | undefined
  try {
    const pending = pendingMcpCalls.get(id)
    if (pending) {
      if (pending.sessionId !== session.id || pending.deliveredTo !== ws) return reply(inactive)
      let checked = checksBySocket.get(ws)
      if (!checked) checksBySocket.set(ws, (checked = new WeakMap()))
      if (checked.get(pending) === 'running') return
      if (checked.has(pending)) return reply(inactive)
      checked.set(pending, 'running')
      finish = () => {
        checked.set(pending, 'done')
      }
      const active = () => pendingMcpCalls.get(id) === pending && pending.deliveredTo === ws && !session.teardown
      const reason = await permissionCheck(session, pending.toolName, pending.input, id, active)
      return reply(active() ? reason : inactive)
    }
    const owner = session.mcpEndpoint?.id
    if (!owner) return reply(inactive)
    const claim = takeTaskPermission(session, id)
    if (claim === 'running') return
    if (!claim) return reply(inactive)
    finish = claim
    const connected = () => !session.teardown && session.mcpEndpoint?.id === owner && session.ws === ws
    const task = await mcpTasks.permissionSnapshot(owner, id, true)
    if (!task?.input || !connected()) return reply(inactive)
    // Recheck between commands as well as after the last one. Only the
    // initial snapshot needs a copy of the tool arguments.
    const active = async () => connected() && !!(await mcpTasks.permissionSnapshot(owner, id, false)) && connected()
    const check = permissionCheck(session, task.toolName, task.input, id, active)
    const reason = check && (await check)
    reply(connected() ? reason : inactive)
  } catch {
    reply('Permission request could not be verified')
  } finally {
    finish?.()
  }
}
