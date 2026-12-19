// Tool calls the CLI is still waiting on, by session and JSON-RPC request id.
// A user interrupt ends the turn inside the CLI but says nothing to the client
// host, so the command it started kept running to its natural end
// (INC-2026-0096). This registry is what turns "the turn was stopped" into a
// cancellation of exactly those calls.
import type { PtySession } from '../types/pty'
import { interruptPendingForSession } from './session-mcp-call'
import { errorLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.mcp-foreground-calls')

type RpcId = string | number
interface ForegroundCall {
  sessionId: string
  rpcId: RpcId | undefined
  cancel: () => void
}

const calls = new Set<ForegroundCall>()
const released = new Set<() => void>()

/** Registers a call for the time the CLI awaits its answer; returns the release.
 *  A call is released once its answer is produced and handed to its stream. */
export function trackForegroundCall(sessionId: string, rpcId: RpcId | undefined, cancel: () => void): () => void {
  const call: ForegroundCall = { sessionId, rpcId, cancel }
  calls.add(call)
  return () => {
    calls.delete(call)
    for (const check of [...released]) check()
  }
}

/** Settles when no call of the session awaits its answer any more and the
 *  answers had one turn of the event loop to be written, or after `boundMs`. */
export function foregroundCallsAnswered(sessionId: string, boundMs: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      released.delete(check)
      clearTimeout(bound)
      setImmediate(resolve)
    }
    const check = (): void => {
      if (![...calls].some((call) => call.sessionId === sessionId)) done()
    }
    const bound = setTimeout(done, boundMs)
    released.add(check)
    check()
  })
}

/** Cancels the awaited calls of a session, or only the one the CLI named in
 *  `notifications/cancelled`. Returns how many were cancelled. */
export function cancelForegroundCalls(sessionId: string, rpcId?: RpcId): number {
  let cancelled = 0
  for (const call of [...calls]) {
    if (call.sessionId !== sessionId || (rpcId !== undefined && call.rpcId !== rpcId)) continue
    calls.delete(call)
    cancelled++
    try {
      call.cancel()
    } catch (error) {
      errorLog('Foreground cancellation failed', { sessionId, rpcId: call.rpcId, error: String(error) })
    }
  }
  return cancelled
}

/** User pressed Stop: nothing consumes the results of this session's running
 *  tool calls any more, so stop them on the client host. Explicit background
 *  tasks are not awaited by a request and keep running, as in the native CLI. */
export function interruptSessionToolCalls(session: PtySession): number {
  return cancelForegroundCalls(session.id) + interruptPendingForSession(session)
}
