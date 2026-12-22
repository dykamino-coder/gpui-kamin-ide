// When a reopened session socket tells the webview to re-subscribe
// (`bridge:reconnected`): the server is resuming this session, but the
// webview's event subs may have gone stale during the drop. bridge-shim's
// module-level handler re-subscribes in place (no iframe reload) and re-pulls
// missed entries.

// A reconnect resyncs only if the socket had been open at least this long
// before dropping. Below this, a re-open is startup churn (an initial connect
// retry, an early re-resolve): resyncing would land on the user's first turn.
const RECONNECT_RELOAD_GRACE_MS = 30000
// Minimum gap between two resyncs. A flapping link must not storm re-subs (a
// full reload per flap once froze the window); one resync re-establishes them,
// and a suppressed one is safe: the socket is back and streaming resumes.
const RECONNECT_RELOAD_DEBOUNCE_MS = 60000

export class ReconnectResync {
  /** True once the socket has opened: a later open is a reconnect. */
  private openedBefore = false
  private lastOpenAt = 0
  private lastResyncAt = 0

  constructor(private readonly now: () => number = Date.now) {}

  /** The socket opened. True when the webview should resync now. */
  opened(visible: boolean): boolean {
    const now = this.now()
    const sinceLastOpen = this.lastOpenAt ? now - this.lastOpenAt : Infinity
    this.lastOpenAt = now
    const isReconnect = this.openedBefore
    this.openedBefore = true
    // A hidden tab records the socket opening, but sends no refresh to debounce.
    if (!visible || !isReconnect || sinceLastOpen <= RECONNECT_RELOAD_GRACE_MS || now - this.lastResyncAt <= RECONNECT_RELOAD_DEBOUNCE_MS)
      return false
    this.lastResyncAt = now
    return true
  }
}
