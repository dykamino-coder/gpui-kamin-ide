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
      const state = await verdict(auth, cookie)
      if (state === 'valid') return
      // An admitted page can still use the local workspace while Bridge is
      // down. Preview tunnels continue to require a positive recheck.
      if (state === 'ended') {
        for (const [socket, id] of sockets) if (id === cookie) socket.close(4001, 'Session ended')
      }
      for (const [socket, id] of previewSockets) if (id === cookie) socket.destroy()
    })).finally(() => { running = false })
  }, everyMs)
  timer.unref()
  return () => clearInterval(timer)
}

async function verdict(auth: Open['auth'], cookie: string): Promise<'valid' | 'ended' | 'unavailable'> {
  try {
    return await auth.validate(cookie) ? 'valid' : 'ended'
  } catch (error) {
    if (error instanceof AuthUnavailable) return 'unavailable'
    console.warn('[workspace] session check failed')
    return 'ended'
  }
}
