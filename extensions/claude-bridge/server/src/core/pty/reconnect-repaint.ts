// One repaint for each PTY: another reconnect does not change the original size.
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'
import { registerPtyWork } from './pty-work'
const { setTimeout, clearTimeout } = registeredTimers('core.pty.reconnect-repaint')
const pending = new WeakSet<object>()

export function repaintReattachedPty(session: PtySession): void {
  const pty = session.pty
  if (pending.has(pty)) return
  const { cols, rows } = pty
  if (cols <= 2) return
  let unregister = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    clearTimeout(timer)
    pending.delete(pty)
    unregister()
  }
  try {
    pty.resize(cols - 1, rows)
    pending.add(pty)
    unregister = registerPtyWork(session, 'repaint', stop)
    timer = setTimeout(() => {
      stop()
      // A new size from the person or another process cancels the old repaint.
      if (session.pty !== pty || session.state !== 'running' || pty.cols !== cols - 1 || pty.rows !== rows) return
      try {
        pty.resize(cols, rows)
      } catch {
        /* The PTY has ended already. */
      }
    }, 150)
  } catch {
    stop()
  }
}
