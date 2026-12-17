import type { IDisposable } from 'node-pty'
import type { PtySession } from '../types/pty'
import { VirtualPty } from '../codex/virtual-pty'
import { awaitPtyEnd } from './pty-lifetime'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-stop')

export const KILL_ESCALATE_MS = 3000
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
  options?: { immediate?: boolean; onExit?: (code: number) => void },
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
  const immediate = options?.immediate
  let subscription: IDisposable | undefined
  let escalation: ReturnType<typeof setTimeout> | undefined
  let finished = false
  // Give an interactive CLI time to flush its transcript. Idle handoffs
  // already flushed it and can terminate immediately.
  const deadline = setTimeout(finish, EXIT_GRACE_MS + (immediate ? 0 : KILL_ESCALATE_MS))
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
      if (hard && !immediate) {
        escalation = setTimeout(() => {
          if (session.state === 'exited') return finish()
          try {
            pty.kill(hard)
          } catch {
            finish()
          }
        }, KILL_ESCALATE_MS)
      }
      pty.kill(immediate ? hard : undefined)
    }
  } catch {
    finish()
  }
  return promise
}
