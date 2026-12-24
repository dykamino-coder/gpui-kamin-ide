import { randomUUID } from 'node:crypto'
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { sendToClient } from './session-io'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.compaction-progress')

// Terminal delivery and Codex RPC do not necessarily cross the HTTP stream
// scanner. Reuse its content-free marker, never a persisted assistant row.
/** A lost CLI hook must not suppress all future activity on this tab. A long
 *  chat compacts for minutes, and the indicator must outlast that. */
const LOST_HOOK_MS = 15 * 60_000

interface Progress {
  owner: object
  id: string
  timer?: NodeJS.Timeout
}
const active = new WeakMap<PtySession, Progress>()

function publish(session: PtySession, id: string, running: boolean): void {
  try {
    sendToClient(session.ws, {
      type: 'streaming:entry',
      sessionId: session.id,
      entry: {
        type: 'assistant',
        uuid: `stream:${id}`,
        timestamp: new Date().toISOString(),
        engine: session.engine ?? 'claude',
        message: { id, role: 'assistant', content: [] },
        __compaction: true,
        __streaming: running,
      },
    })
  } catch {
    // A transient status must never interrupt delivery of the durable command receipt.
  }
}

/** `limitMs` 0: the engine always tells the end (codex's turn), however late. */
export function beginCompaction(session: PtySession, owner: object, limitMs = LOST_HOOK_MS): void {
  if (active.get(session)?.owner === owner) return
  endCompaction(session)
  const id = 'compact:' + randomUUID()
  const timer = limitMs ? setTimeout(() => endCompaction(session, owner), limitMs) : undefined
  timer?.unref?.()
  active.set(session, { owner, id, timer })
  publish(session, id, true)
}

export function endCompaction(session: PtySession, owner?: object): void {
  const progress = active.get(session)
  if (!progress || (owner && progress.owner !== owner)) return
  clearTimeout(progress.timer)
  active.delete(session)
  publish(session, progress.id, false)
}

export function resendCompaction(session: PtySession): void {
  const progress = active.get(session)
  if (progress) publish(session, progress.id, true)
}
