// Prompts at the start: a limited listener and one write, both owned by the PTY.
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { registerPtyWork } from './pty-work'
const { setTimeout, clearTimeout } = registeredTimers('core.pty.startup-auto-response')

export function startupAutoResponse(session: PtySession, write: () => void): void {
  const pty = session.pty
  let accumulated = ''
  let disposed = false
  let responses = 0
  let response: ReturnType<typeof setTimeout> | undefined
  let unregister = () => {}
  const deadline = setTimeout(stop, 30_000)
  const input = pty.onData((data) => {
    if (disposed) return
    if (session.pty !== pty || session.state !== 'running') return stop()
    accumulated += data
    // The final prompt is checked before the startup prompt that was found is cleared.
    if (accumulated.includes('\n> ') || accumulated.includes('\n❯ ')) return stop()
    if (
      response === undefined &&
      responses < 3 &&
      (accumulated.includes('Enter to confirm') ||
        accumulated.includes('Use high effort') ||
        accumulated.includes('Use medium effort'))
    ) {
      responses++
      accumulated = ''
      response = setTimeout(() => {
        response = undefined
        if (session.pty !== pty || session.state !== 'running') return stop()
        try {
          write()
        } finally {
          if (responses >= 3) stop()
        }
      }, 200)
    }
    if (accumulated.length > 4096) accumulated = accumulated.slice(-2048)
  })
  function stop() {
    if (disposed) return
    disposed = true
    clearTimeout(deadline)
    clearTimeout(response)
    response = undefined
    accumulated = ''
    input.dispose()
    unregister()
  }
  unregister = registerPtyWork(session, 'startup', stop)
}
