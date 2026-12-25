import type { IDisposable } from 'node-pty'
import type { PtySession } from '../types/pty'
import { VirtualPty } from '../codex/virtual-pty'
import { awaitPtyEnd } from './pty-lifetime'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-stop')

export const KILL_ESCALATE_MS = 3000
/** The same, for a CLI with no turn running: its transcript is on disk, so it
 *  only has to end what it is writing (its saved sign-in, for one). */
export const IDLE_KILL_ESCALATE_MS = 1000
const EXIT_GRACE_MS = 1000

// Native Windows PTYs terminate on the first kill. A named signal may
// throw asynchronously. Virtual PTYs handle signals inside their driver.
export function hardKillSignal(session: PtySession): 'SIGKILL' | undefined {
  return process.platform === 'win32' && !(session.pty instanceof VirtualPty) ? undefined : 'SIGKILL'
}

// Refusal, disconnect, engine retirement and shutdown can overlap. The
// process is the identity here: a resumed session may have the same chat ID.
const stops = new WeakMap<PtySession['pty'], Promise<void>>()

export function killPtyAndWait(
  session: PtySession,
  options?: { idle?: boolean; onExit?: (code: number) => void },
): Promise<void> {
  const { pty } = session
  const pending = stops.get(pty)
  if (pending) return pending
  // Every stop ends when the PTY's owner has ended its process tree (bounded).
  if (session.state === 'exited') return awaitPtyEnd(pty, 'exited session')

  let resolve!: () => void
  const exited = new Promise<void>((done) => {
    resolve = done
  })
  const promise = exited.then(() => awaitPtyEnd(pty, `session ${session.id}`))
  stops.set(pty, promise)
  const hard = hardKillSignal(session)
  const escalateMs = options?.idle ? IDLE_KILL_ESCALATE_MS : KILL_ESCALATE_MS
  let subscription: IDisposable | undefined
  let escalation: ReturnType<typeof setTimeout> | undefined
  let finished = false
  // Every CLI is asked to end first and gets time to finish its writes.
  const deadline = setTimeout(finish, EXIT_GRACE_MS + escalateMs)
  function finish() {
    if (finished) return
    finished = true
    clearTimeout(deadline)
    clearTimeout(escalation)
    subscription?.dispose()
    resolve()
  }
  try {
    subscription = pty.onExit((event) => {
      if (finished) return
      finish()
      // A failed kill or the stop deadline must never count as a real exit.
      if (event && options?.onExit) {
        session.state = 'exited'
        options.onExit(event.exitCode)
      }
    })
    if (finished) subscription.dispose()
    else {
      if (hard) {
        escalation = setTimeout(() => {
          if (session.state === 'exited') return finish()
          try {
            pty.kill(hard)
          } catch {
            finish()
          }
        }, escalateMs)
      }
      pty.kill()
    }
  } catch {
    finish()
  }
  return promise
}
