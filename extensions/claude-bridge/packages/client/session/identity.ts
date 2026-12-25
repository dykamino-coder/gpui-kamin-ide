// The conversation a client is bound to and the rules that keep it there
// (INC-2026-0070). A pure state machine: no timers, no I/O. The host feeds it
// server facts and user choices and applies the effects it returns. The
// KaminIDE connection manager and BridgeSession run the same one, so every
// shell resumes, holds and parks a conversation the same way.
//
// Identity announcements are ordered. Within one server session they carry a
// revision. A tab adopts only a revision newer than the one it holds. An
// announcement for another session, an older revision, or the same revision
// with another id is stale and changes nothing. A repeat of the identity the
// tab already holds (same id, same revision) is idempotent: it is acknowledged
// again and nothing else happens. So a late or replayed announcement (the
// server publishing a conversation id while it prepares another engine) never
// moves a tab back to an older conversation. Announcements without a revision
// come only from servers older than revisions and are adopted as they arrive.

/** After this many consecutive establish timeouts or fast resumed exits the user
 *  is OFFERED a fresh conversation. The stored id is never dropped on its own:
 *  a server restart or a slow cold resume of a long transcript looks the same. */
export const MAX_RESUME_FAILURES_BEFORE_FRESH = 3
/** A resume that authenticates and then exits within this window is a ghost
 *  resume (the CLI could not find the conversation). The establish watchdog
 *  cannot see it: it authenticated. */
export const RESUME_LOOP_ALIVE_MS = 8000
/** An engine that started may still be refused by the server (Antigravity asks
 *  for its sign-in, which takes up to 40 s): this long after its start a
 *  refusal is one of the start, not of a chat that worked. */
export const REFUSED_START_MS = 90_000

export type IdentityAction =
  | 'bind'
  | 'send-resume'
  | 'send-create'
  | 'adopt'
  | 'hold'
  | 'resume-not-found'
  | 'establish-timeout'
  | 'rapid-exit'
  | 'resume-parked'
  | 'notice'
  | 'user-new'
  | 'user-retry'
export type IdentityReason =
  | 'none'
  | 'restored'
  | 'discovered'
  | 'confirmed'
  | 'changed'
  | 'establish'
  | 'rapid-exit'
  | 'not-found'

/** One identity decision, for diagnostics. */
export interface IdentityRecord {
  action: IdentityAction
  stored: string | null
  next?: string | null
  reason?: IdentityReason
  count?: number
}

/** The revision stamp of the identity a tab holds: which server session announced it, and when. */
export interface IdentityStamp {
  sessionId: string
  revision: number
}

/** What an announcement did. `ack`: send session:conversation-id-ack with it. */
export type Announcement =
  | { kind: 'adopted'; id: string; previous: string | null; changed: boolean; ack?: IdentityStamp }
  | { kind: 'repeated'; id: string; ack: IdentityStamp }
  | { kind: 'held'; id: string }
  | { kind: 'stale' }

export class ConversationIdentity {
  private id: string | null
  private pendingNew = false
  private holding: { pendingId: string | null } | null = null
  private parkedNow = false
  private rapidExits = 0
  private startedAt = 0
  private noticeShown = false
  private announced: IdentityStamp | null = null

  constructor(
    id: string | null,
    private readonly record: (entry: IdentityRecord) => void = () => {},
    private readonly now: () => number = () => Date.now(),
  ) {
    this.id = id
    this.log('bind', { reason: id ? 'restored' : 'none' })
  }

  /** The conversation this tab is bound to. */
  get conversationId(): string | null {
    return this.id
  }
  set conversationId(id: string | null) {
    this.id = id
  }
  /** The user asked for a new conversation; the next start creates one. */
  get pendingNewConversation(): boolean {
    return this.pendingNew
  }
  set pendingNewConversation(value: boolean) {
    this.pendingNew = value
  }
  /** The server could not resume the stored conversation: the tab keeps its id
   *  and does not adopt the server's fresh one until the user chooses. */
  get hold(): { pendingId: string | null } | null {
    return this.holding
  }
  set hold(value: { pendingId: string | null } | null) {
    this.holding = value
  }
  /** Automatic reconnect waits for the user's choice. */
  get parked(): boolean {
    return this.parkedNow
  }
  set parked(value: boolean) {
    this.parkedNow = value
  }
  /** The stamp of the identity the tab holds (revisioned servers). */
  get stamp(): IdentityStamp | null {
    return this.announced
  }

  /** The conversation the next start resumes; null creates one. */
  resumeTarget(): string | null {
    return this.id && !this.pendingNew ? this.id : null
  }
  /** The conversation a message may wait for across a reconnect. */
  holdFor(intentional: boolean): string | null {
    return this.id && !this.pendingNew && !this.parkedNow && !intentional ? this.id : null
  }

  /** The start frame went out. */
  starting(): void {
    this.startedAt = 0
    this.log(this.resumeTarget() ? 'send-resume' : 'send-create')
  }
  /** An engine runs for this tab now: a new one, or one it reattached to. */
  running(): void {
    this.startedAt = this.now()
  }
  /** session:created confirmed the identity asked for. `startedNew`: the tab
   *  left its conversation for the new one the user asked for. */
  confirmed(): { startedNew: boolean } {
    const startedNew = this.pendingNew
    if (startedNew) {
      this.id = null
      this.pendingNew = false
    }
    // The fresh conversation that ran while held is no longer in this tab.
    if (this.holding?.pendingId) this.log('hold', { next: null, reason: 'confirmed' })
    this.holding = null
    this.parkedNow = false
    this.noticeShown = false
    return { startedNew }
  }
  /** session:exit. True when this was one fast exit too many, of a stored
   *  conversation or of a new chat: the host stops reconnecting. */
  exited(): boolean {
    if (!this.failedStart(RESUME_LOOP_ALIVE_MS)) return false
    this.parkedNow = true
    this.log('resume-parked', { reason: 'rapid-exit' })
    return true
  }
  /** The server ended the session with an error it may not repeat. True when
   *  it was one refused start too many. A refusal before any engine ran (a
   *  busy or restarting server) is not one: the growing pause is for those. */
  refused(): boolean {
    return this.failedStart(REFUSED_START_MS)
  }
  /** The engine ended. True when it was the last allowed one in a row to end within its start. */
  private failedStart(within: number): boolean {
    if (!this.startedAt) return false
    const alive = this.now() - this.startedAt
    this.startedAt = 0
    if (alive >= within) {
      this.rapidExits = 0 // a session that ran a while is not a loop
      return false
    }
    this.rapidExits += 1
    this.log('rapid-exit', { count: this.rapidExits })
    if (this.rapidExits < MAX_RESUME_FAILURES_BEFORE_FRESH) return false
    this.rapidExits = 0
    return true
  }
  /** The server could not find the stored conversation. The id stays (a
   *  recreated container may be missing its volume); the tab holds and parks. */
  notFound(): void {
    this.rapidExits = 0
    this.pendingNew = false
    this.holding = { pendingId: null }
    this.parkedNow = true
    this.log('resume-not-found', { reason: 'not-found' })
  }
  /** The session did not establish `failures` times in a row. True when the
   *  host should offer the choice now. */
  establishTimedOut(failures: number): boolean {
    this.log('establish-timeout', { count: failures })
    return !!this.id && failures >= MAX_RESUME_FAILURES_BEFORE_FRESH
  }
  /** True the first time in a resume episode: show the choice once. */
  offer(reason: 'establish' | 'rapid-exit'): boolean {
    if (this.noticeShown) return false
    this.noticeShown = true
    this.log('notice', { reason })
    return true
  }

  /** session:conversation-id. `current`: the server session the tab is in now. */
  announce(id: string, stamp: { revision?: number | undefined; sessionId?: string | undefined }, current: string | undefined): Announcement {
    const { revision, sessionId } = stamp
    if (revision !== undefined) {
      if (!sessionId || sessionId !== current || !Number.isSafeInteger(revision) || revision < 1) return { kind: 'stale' }
      const held = this.announced?.sessionId === sessionId ? this.announced.revision : 0
      if (revision < held) return { kind: 'stale' }
      if (revision === held) return id === this.id ? { kind: 'repeated', id, ack: { sessionId, revision } } : { kind: 'stale' }
    }
    if (this.holding) {
      this.holding.pendingId = id
      this.log('hold', { next: id, reason: 'not-found' })
      return { kind: 'held', id }
    }
    const previous = this.id
    this.log('adopt', { next: id, reason: !previous ? 'discovered' : previous === id ? 'confirmed' : 'changed' })
    this.id = id
    const ack = revision !== undefined && sessionId ? { sessionId, revision } : undefined
    if (ack) this.announced = ack
    return { kind: 'adopted', id, previous, changed: !!previous && previous !== id, ...(ack ? { ack } : {}) }
  }

  /** The user chose a new conversation. False when one is already pending. */
  startNew(): boolean {
    if (this.pendingNew) return false
    this.log('user-new')
    this.pendingNew = true
    this.reopen()
    return true
  }
  /** The user chose to resume the stored conversation again. */
  retry(): void {
    this.log('user-retry')
    this.pendingNew = false
    this.reopen()
  }

  private reopen(): void {
    this.parkedNow = false
    this.noticeShown = false
    this.rapidExits = 0
  }

  private log(action: IdentityAction, extra: Omit<IdentityRecord, 'action' | 'stored'> = {}): void {
    try {
      this.record({ action, stored: this.id, ...extra })
    } catch {
      /* diagnostics never affect the session */
    }
  }
}
