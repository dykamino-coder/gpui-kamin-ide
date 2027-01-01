// Tells from session:activity that a session has finished its work.
//
// Fires `onIdle` only on a real working→idle transition, debounced so a
// quick dip-then-resume doesn't trigger a "finished" toast. Also requires
// that we saw a real working spell within the last minute — otherwise the
// initial idle on connection would spam toasts.

import type { TurnBounds } from '../session/stopped-turn.js'

const DEBOUNCE_MS = 500
/** How long an idle state GUESSED from the console title must last to end the
 *  turn on a server that also reports the CLI's hooks.
 *
 *  Such a state cannot be ignored: some setups report the end of a turn in no
 *  other way, and the notification would never come (BR-23). So the source of the
 *  state decides only HOW LONG to wait. A flicker between two agents goes back
 *  to work within a fraction of a second; the real end of a turn stays. */
const OSC_CONFIRM_MS = 4_000
const RECENT_WORK_WINDOW_MS = 60_000
// After a (re)connect the server replays cached status, which can include a
// stale `isWorking:true` for an already-idle session; the immediate working→idle
// that follows would fire a bogus "Session finished" toast on plain session open.
// Suppress idle FIRING (not tracking) for a short window after `armSettle()`.
//
// The replay of a LARGE session takes tens of seconds, longer than this window.
// So it lasts UNTIL replayComplete (noteReplayComplete), with a hard cap, and
// a little longer for the statuses that come right after it.
const SETTLE_MS = 4_000
const SETTLE_HARD_CAP_MS = 60_000
const POST_REPLAY_GRACE_MS = 1_500

export class SessionIdleTracker {
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private lastWorkingAt = 0
  private wasWorking = false
  private settleUntil = 0
  private awaitingReplaySince = 0
  /** The server reports the CLI's own events (`UserPromptSubmit`/`Stop`). It
   *  decides ONLY how long a guessed idle state must last: one event that came
   *  does not mean that the event of the turn's end will come too. */
  private hookSeen = false
  /** The person stopped the running turn. Work the console still shows after
   *  that is the end of the same turn; only a new one is told of again: the one
   *  the transcript begins after the stop, the one the CLI's own event opens
   *  once this one was idle, or the one after this one has settled. `typed`:
   *  by a key of the console, which a panel or an editor there can take for
   *  itself; an answer that ends the turn says so. `cut`: the connection was
   *  replaced since, and work after that says that the stop did not arrive. */
  private stop: { idle: boolean; written: boolean; typed: boolean; cut?: boolean } | null = null

  /** What the work was, as far as the CLI's events and the transcript say. */
  private work: 'turn' | 'command' | undefined

  /** `command`: the console ran one of its own commands, no turn has ended. */
  constructor(private onIdle: (rawTitle: string, status: 'completed' | 'interrupted' | 'command') => void) {}

  /** The person stopped the turn: its end is no news to them. */
  stopped(typed = false): void {
    if (!this.wasWorking) return
    this.stop ??= { idle: false, written: false, typed }
    this.stop.cut = false
    if (!typed) this.stop.typed = false
  }

  /** Typed in the console: Ctrl+C and Escape stop the turn there. */
  typed(data: string): void {
    if (data.includes('\x03') || data === '\x1b') this.stopped(true)
  }

  /** What the transcript says of the turns. A message that waited for the stop
   *  begins its turn with no idle between; the message of the stopped turn can
   *  come later than the person's Stop, but not later than the written one. */
  read({ stopped, started, finished }: TurnBounds, work?: 'turn' | 'command'): void {
    if (work && this.work !== 'turn') this.work = work
    if (stopped) this.stopped()
    else if (finished && this.stop?.typed) this.stop = null
    if (stopped && this.stop) this.stop.written = true
    if (started && (this.stop?.written || this.stop?.idle)) this.stop = null
  }

  /** Call on every socket (re)open — starts a window during which an idle
   *  transition won't fire a toast (covers the attach-replay blip). */
  armSettle(): void {
    this.settleUntil = Date.now() + SETTLE_MS
    this.awaitingReplaySince = Date.now()
    if (this.stop) this.stop.cut = true
  }

  /** The server has ended the replay: wait only for the statuses right after it. */
  noteReplayComplete(): void {
    this.awaitingReplaySince = 0
    this.settleUntil = Math.max(this.settleUntil, Date.now() + POST_REPLAY_GRACE_MS)
  }

  private settleActive(): boolean {
    if (Date.now() < this.settleUntil) return true
    return (
      this.awaitingReplaySince > 0
      && Date.now() - this.awaitingReplaySince < SETTLE_HARD_CAP_MS
    )
  }

  /**
    *  `hookDriven`: the state comes from the CLI's own event, not from a guess by
    *  the console title.
    *
    *  BR-23: a title that flickers from working to idle while Agent Teams run is
    *  not the end of the turn, and it gave several "Session finished" before the
    *  ONE `Stop` of the main turn. On a server that reports the CLI's events a
    *  guessed idle state therefore has to last longer.
   */
  track(rawTitle: string | undefined, isWorking: boolean, hookDriven = false, consoleSnapshot = false): void {
    if (hookDriven) this.hookSeen = true
    if (isWorking) {
      if (this.stop?.cut || (hookDriven && this.stop?.idle)) this.stop = null
      // A busy composer may be running only a local command, even one that
      // leaves no row. A live prompt or answer in read() confirms a turn.
      if (consoleSnapshot) this.work ??= 'command'
      else if (hookDriven) this.work = 'turn'
      this.lastWorkingAt = Date.now()
      this.wasWorking = true
      if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null }
      return
    }
    if (!this.wasWorking) return
    if (this.stop) this.stop.idle = true
    // The CLI's own event is certain: the usual debounce is enough. A guessed idle
    // state has to LAST on a server that reports events: any return to work stops
    // the timer above, so a flicker inside a turn gives no toast.
    const wait = this.hookSeen && !hookDriven ? OSC_CONFIRM_MS : DEBOUNCE_MS
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.wasWorking) return
      this.wasWorking = false // consume the working spell either way
      const status = this.stop ? 'interrupted' : this.work === 'command' ? 'command' : 'completed'
      this.stop = null
      this.work = undefined
      if (this.settleActive()) return // attach-replay blip — not a real turn
      if (Date.now() - this.lastWorkingAt > RECENT_WORK_WINDOW_MS) return
      this.onIdle(rawTitle ?? '', status)
    }, wait)
  }

  /** Stops the timer when the tab or the session closes. It would tell of the end
   *  of a session whose tab is gone, and a click on that toast leads nowhere. */
  dispose(): void {
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null }
    this.wasWorking = false
    this.stop = null
    this.work = undefined
  }
}
