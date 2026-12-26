// Ends the connections of a session that ended while they were open.
import type { Duplex } from 'node:stream'
import type { WebSocket } from 'ws'
import { AuthUnavailable, type WorkspaceAuthPolicy } from './auth.js'

interface Open {
  auth: Pick<WorkspaceAuthPolicy, 'validate'>
  /** Each connection with the cookie of its session. */
  sockets: ReadonlyMap<WebSocket, string>
  previewSockets: ReadonlyMap<Duplex, string>
  everyMs: number
  /** Runs before each check. */
  before(): void
}

/** Answers the way to stop. */
export function recheckSessions({ auth, sockets, previewSockets, everyMs, before }: Open): () => void {
  let running = false
  const timer = setInterval(() => {
    if (running) return
    before()
    running = true
    const sessions = new Set([...sockets.values(), ...previewSockets.values()])
    void Promise.all([...sessions].map(async cookie => {
      const ended = await verdict(auth, cookie)
      if (!ended) return
      for (const [socket, id] of sockets) if (id === cookie) socket.close(...ended)
      for (const [socket, id] of previewSockets) if (id === cookie) socket.destroy()
    })).finally(() => { running = false })
  }, everyMs)
  timer.unref()
  return () => clearInterval(timer)
}

/** How to close the connections of the session; none: it is still good. After
 *  4001 a page asks to sign in, after 1013 it connects again by itself. */
async function verdict(auth: Open['auth'], cookie: string): Promise<[code: number, reason: string] | undefined> {
  try {
    return await auth.validate(cookie) ? undefined : [4001, 'Session ended']
  } catch (error) {
    // Nobody confirmed the session, so it cannot go on, whatever the reason.
    console.warn('[workspace] session check failed:', error instanceof Error ? error.message : String(error))
    return error instanceof AuthUnavailable ? [1013, 'Sign-in cannot be checked now'] : [4001, 'Session ended']
  }
}
