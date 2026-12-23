// Whether a turn of this tab waits for its server. A turn whose session was
// answered by another one was cut, not finished: the tab keeps that until the
// new session has lasted, or a chat whose server stopped a moment later (it
// still took the reconnect) would be left asleep with its turn cut. What the
// new session says of itself does not count: a starting CLI is busy, then idle.
import { STABLE_RESET_MS } from '../transport/policy.js'

export class OpenTurn {
  private session: string | null = null
  private working = false
  /** When another session took the place of the one that worked, and when that one's socket dropped. */
  private cut: { at: number; droppedAt: number | null } | null = null

  get open(): boolean {
    return this.working || (!!this.cut && (this.cut.droppedAt ?? Date.now()) - this.cut.at < STABLE_RESET_MS)
  }

  receive(msg: { type: string; sessionId?: unknown; isWorking?: unknown; hibernation?: unknown }): void {
    const from = typeof msg.sessionId === 'string' ? msg.sessionId : this.session
    // The server replaced the session itself (a model change): nothing was cut.
    if (msg.type === 'session:restarted') {
      this.session = from
      this.end()
    } else if (msg.type === 'session:created' || msg.type === 'session:started') this.answeredBy(from)
    else if (msg.type === 'session:activity' && typeof msg.isWorking === 'boolean') {
      this.answeredBy(from)
      if (msg.hibernation === 'asleep') this.end()
      else this.working = msg.isWorking
    }
  }

  /** The socket closed without this side asking. */
  dropped(): void {
    if (this.cut && this.cut.droppedAt === null) this.cut.droppedAt = Date.now()
  }

  private answeredBy(session: string | null): void {
    if (session === this.session) return
    // Each session that answers has to last by itself.
    if (this.session !== null && this.open) this.cut = { at: Date.now(), droppedAt: null }
    else this.cut = null
    this.session = session
    this.working = false
  }

  private end(): void {
    this.working = false
    this.cut = null
  }
}
