// Один импульс перерисовки на PTY: повторный reconnect не меняет исходный размер.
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
      // Новая геометрия пользователя и замена процесса отменяют старую перерисовку.
      if (session.pty !== pty || session.state !== 'running' || pty.cols !== cols - 1 || pty.rows !== rows) return
      try {
        pty.resize(cols, rows)
      } catch {
        /* PTY уже завершился. */
      }
    }, 150)
  } catch {
    stop()
  }
}
