// The moment a session's MCP client has read the gateway's tool list
// (mcp-http-handler.ts, tools/list). A driver that makes its CLI connect to the
// gateway waits for it instead of guessing how long the connection takes.
import type { PtySession } from './types'

const waiters = new WeakMap<PtySession, Set<() => void>>()

export function noteMcpToolsListed(session: PtySession): void {
  const pending = waiters.get(session)
  if (!pending) return
  waiters.delete(session)
  for (const listed of pending) listed()
}

/** True when the session's client lists the gateway's tools within `timeoutMs`
 *  of this call, false when it does not. */
export function whenMcpToolsListed(session: PtySession, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let pending = waiters.get(session)
    if (!pending) waiters.set(session, (pending = new Set()))
    const listed = () => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      waiters.get(session)?.delete(listed)
      resolve(false)
    }, timeoutMs)
    timer.unref?.()
    pending.add(listed)
  })
}
