// One resync at a time per view, judged as a whole. A view that missed frames
// gets one catch-up; the frames of that catch-up do not start another one when
// the view refuses them, and a single frame the view takes does not re-arm
// anything: only a catch-up the view took completely does. A catch-up it
// refused is repeated after a growing pause, and after MAX_FAILURES the view is
// reported as not responding (the user reloads it) instead of being fed
// snapshots forever (the resync storm of 10.12: a page that missed one batch
// was sent every chat's receipts every 4 s and never caught up).

/** Refused catch-ups in a row before the view is reported as not responding:
 *  with the pauses below about a minute, longer than a heavy turn keeps a
 *  slow page behind (a refused frame waited 10 s for the page first). */
export const MAX_FAILURES = 6
/** Pause before the first repeat; doubles with each refusal. */
export const FIRST_PAUSE_MS = 2000

interface State {
  /** A catch-up was asked for and has not been judged yet. */
  running: boolean
  /** Frames were missed after the running catch-up began. */
  dirty: boolean
  failures: number
  timer?: ReturnType<typeof setTimeout>
  /** Reported as not responding: nothing more until it reloads or is shown again. */
  stalled: boolean
}

/** The frames of one catch-up to one view. */
export interface ResyncRun {
  /** The panel is still showing the document that requested these frames. */
  current(): boolean
  /** Count a frame handed to the view's queue. */
  sent(): void
  /** Its delivery result. */
  settled(accepted: boolean): void
  /** All of the catch-up's frames are queued. */
  produced(): void
}

export class ViewResyncs<V extends object> {
  private readonly states = new Map<V, State>()

  constructor(
    /** Start a catch-up of these views (it calls `begin` for each when it runs). */
    private readonly start: (views: V[], shown: boolean) => void,
    /** The view refused MAX_FAILURES catch-ups in a row. */
    private readonly onStalled: (view: V) => void,
    private readonly timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout },
    /** The view has taken all it missed. */
    private readonly onCurrent?: (view: V) => void,
  ) {}

  private state(view: V): State {
    let state = this.states.get(view)
    if (!state) this.states.set(view, state = { running: false, dirty: false, failures: 0, stalled: false })
    return state
  }

  /** The view missed a frame a catch-up repeats, or was shown with a gap. */
  need(view: V, shown = false): void {
    const state = this.state(view)
    if (state.stalled) return
    if (state.running || state.timer) { state.dirty = true; return }
    this.launch([view], shown)
  }

  /** A coalesced request may outlive the page that asked for it. */
  requested(view: V): boolean {
    return this.states.get(view)?.running === true
  }

  /** Reported as not responding: it waits for a reload or a reveal. */
  stalled(view: V): boolean {
    return this.states.get(view)?.stalled === true
  }

  private launch(views: V[], shown = false): void {
    for (const view of views) {
      const state = this.state(view)
      state.running = true
      state.dirty = false
    }
    this.start(views, shown)
  }

  /** The catch-up of `view` runs now: its frames report to the returned run. */
  begin(view: V): ResyncRun {
    const state = this.state(view)
    state.running = true
    let pending = 0
    let refused = false
    let produced = false
    let judged = false
    const judge = (): void => {
      if (judged || !produced || pending > 0) return
      judged = true
      if (this.states.get(view) === state) this.finish(view, state, !refused)
    }
    return {
      current: () => this.states.get(view) === state,
      sent: () => { pending++ },
      settled: (accepted) => { pending--; if (!accepted) refused = true; judge() },
      produced: () => { produced = true; judge() },
    }
  }

  private finish(view: V, state: State, accepted: boolean): void {
    state.running = false
    if (accepted) {
      state.failures = 0
      if (state.dirty) this.launch([view])
      else this.onCurrent?.(view)
      return
    }
    state.failures++
    if (state.failures >= MAX_FAILURES) {
      state.stalled = true
      state.dirty = false
      this.onStalled(view)
      return
    }
    const pause = FIRST_PAUSE_MS * 2 ** (state.failures - 1)
    state.timer = this.timers.set(() => {
      state.timer = undefined
      if (this.states.get(view) === state && !state.stalled) this.launch([view])
    }, pause)
  }

  /** Forget this run and its retries. On hide the caller carries any
   *  outstanding gap across to the next reveal. */
  reset(view: V): boolean {
    const state = this.states.get(view)
    if (state?.timer) this.timers.clear(state.timer)
    this.states.delete(view)
    return !!(state?.running || state?.timer || state?.stalled)
  }

  forget(view: V): void { this.reset(view) }
}
