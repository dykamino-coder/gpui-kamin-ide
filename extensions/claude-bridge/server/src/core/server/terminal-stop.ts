import type { IPty } from 'node-pty'
import { warnLog } from '../logging'
import { IDLE_KILL_ESCALATE_MS } from '../pty/session-stop'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.server.terminal-stop')

export const TERMINAL_STOP_GRACE_MS = 5000

/** Own the stop deadline until the PTY exits or the server shuts down.
 * Windows kill already closes the console. Calling it again can reach a
 * recycled process ID. POSIX gets at most one escalation to SIGKILL. */
export function terminalStop(pty: Pick<IPty, 'kill' | 'pid'>, platform = process.platform) {
  let phase: 'running' | 'waiting' | 'forced' | 'done' = 'running'
  let timer: ReturnType<typeof setTimeout> | undefined

  function finish() {
    phase = 'done'
    clearTimeout(timer)
    timer = undefined
  }

  function send(force: boolean) {
    try {
      if (force && platform !== 'win32') pty.kill('SIGKILL')
      else pty.kill()
    } catch {
      // Exit may already be in flight. Only onExit releases the account.
    }
  }

  function request(force: boolean, graceMs?: number) {
    phase = force || platform === 'win32' ? 'forced' : 'waiting'
    // Arm first: kill can synchronously deliver onExit and clear this timer.
    arm(graceMs)
    send(force)
  }

  function arm(graceMs = TERMINAL_STOP_GRACE_MS) {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (phase === 'waiting') {
        warnLog('Terminal process ignored the stop request; killing it', { pid: pty.pid })
        request(true)
      } else if (phase === 'forced') {
        warnLog('Terminal exit not confirmed after forced termination', { pid: pty.pid })
      }
    }, graceMs)
    timer.unref?.()
  }

  return {
    finish,
    disconnect() {
      if (phase === 'running') request(false)
    },
    shutdown() {
      // The process gets the same request, with the wait a server shutdown can afford.
      if (phase === 'running') request(false, IDLE_KILL_ESCALATE_MS)
      else if (phase === 'waiting') arm(IDLE_KILL_ESCALATE_MS)
    },
  }
}
