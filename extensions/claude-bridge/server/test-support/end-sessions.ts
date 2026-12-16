import { eventBus } from '../src/core/events/bus'
import { destroySession, sessions } from '../src/core/pty/session-core'

/** Destruction includes SessionEnd delivery and release of the settings dir. */
export async function endTestSessions() {
  await Promise.all(
    [...sessions.keys()].map(
      (id) =>
        new Promise<void>((resolve) => {
          const off = eventBus.on('session:destroyed', (event) => {
            if ((event.data as { sessionId: string }).sessionId !== id) return
            off()
            resolve()
          })
          destroySession(id)
        }),
    ),
  )
}
