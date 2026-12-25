// The moment a session's MCP client has read the gateway's tool list
// (mcp-http-handler.ts, tools/list). A driver that makes its CLI connect to the
// gateway waits for it instead of guessing how long the connection takes.
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.mcp-tools-listed')

const waiters = new WeakMap<PtySession, Set<() => void>>()
const listedSessions = new WeakSet<PtySession>()

export function noteMcpToolsListed(session: PtySession): void {
  listedSessions.add(session)
  const pending = waiters.get(session)
  if (!pending) return
  waiters.delete(session)
  for (const listed of pending) listed()
}

/** True once the session's client has listed the gateway's tools: at once when
 *  it already did, else when it does within `timeoutMs`. False after the limit
 *  or when `signal` aborts; nothing is kept waiting after either. */
export function whenMcpToolsListed(session: PtySession, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
  if (listedSessions.has(session)) return Promise.resolve(true)
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    let pending = waiters.get(session)
    if (!pending) waiters.set(session, (pending = new Set()))
    const settle = (listed: boolean) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      waiters.get(session)?.delete(done)
      resolve(listed)
    }
    const done = () => settle(true)
    const abort = () => settle(false)
    const timer = setTimeout(abort, timeoutMs)
    timer.unref?.()
    signal?.addEventListener('abort', abort, { once: true })
    pending.add(done)
  })
}
