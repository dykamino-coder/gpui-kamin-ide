// SessionCore: the protocol state machine of one session socket for a host
// with its own views and policy (the KaminIDE tab). CoreBase owns the link,
// the desk, the identity and the refusals that hold a reconnect; this half
// decides what the protocol frames mean. The host (CoreHost) shows it.
import { CoreBase, type Frame } from './core-base.js'
import type { ReceiptFrame } from './desk.js'
import type { SessionSocket } from '../transport/socket.js'

const DEFERRED_LIMIT = 256

export class SessionCore<S extends SessionSocket, M extends { type: string }> extends CoreBase<S, M> {
  /** History frames stamped with an identity revision the tab has not adopted yet. */
  private deferred: M[] = []

  /** The protocol frames the core owns. Returns the frame for the host, or
   *  undefined when it was consumed here. */
  receive(frame: M): M | undefined {
    const msg = frame as unknown as Frame
    if (msg.type === 'session:handoff') {
      if (msg.sessionId === this.handoffWait?.sessionId) this.handoffWait?.finish(msg.transferable as string[] | undefined, true)
      return undefined
    }
    if (msg.type === 'session:closed') {
      if (!msg.sessionId || msg.sessionId === this.handoffWait?.sessionId) this.handoffWait?.finish(undefined, true)
      return undefined
    }
    if (msg.type === 'session:closing') return undefined
    // A live refusal keeps its draft here before anything else forgets it:
    // the view that sent it may no longer exist.
    if (msg.type === 'session:submission') frame = this.desk.receipt(msg as unknown as ReceiptFrame) as unknown as M
    if (msg.type === 'session:resume-not-found' || (msg.type === 'session:created' && msg.resumeNotFound)) {
      // Old servers ignored the opt-in and already spawned: end the temporary
      // CLI before exposing any authenticated state, output, or identity.
      if (msg.type === 'session:created') this.sendRaw({ type: 'session:end' })
      this.identity.pendingNewConversation = false
      this.notFound()
      return undefined
    }
    return frame
  }

  /** A history frame stamped with an identity revision: true when it must wait
   *  (a newer identity, or a session the tab is not told about yet) or be
   *  dropped (an older revision or another conversation). A woken chat's new
   *  session streams before session:restarted names it: dropped, those rows
   *  were missing from the view. Waiting frames of a session the tab left go. */
  holdsHistory(frame: M & { revision?: unknown; sessionId?: unknown; conversationId?: unknown }): boolean {
    if (frame.revision === undefined) return false
    const revision = frame.revision as number
    if (typeof frame.sessionId !== 'string' || !Number.isSafeInteger(revision) || revision < 1) return true
    const current = this.identity.stamp
    const held = this.host.sessionId()
    if (frame.sessionId !== held || !current || current.sessionId !== frame.sessionId || revision > current.revision) {
      this.deferred = this.deferred.filter((f) => (f as { sessionId?: unknown }).sessionId === frame.sessionId || (f as { sessionId?: unknown }).sessionId === held)
      this.deferred.push(frame)
      if (this.deferred.length > DEFERRED_LIMIT) this.deferred.shift()
      return true
    }
    return revision !== current.revision || frame.conversationId !== this.identity.conversationId
  }

  /** After an identity announcement: the history that waited for it, in order. */
  releaseHistory(dispatch: (frame: M) => void): void {
    // Frames of a session the tab does not hold yet keep waiting for it.
    const held = this.host.sessionId()
    const ours = (frame: M) => (frame as { sessionId?: unknown }).sessionId === held
    const deferred = this.deferred.filter(ours)
    this.deferred = this.deferred.filter((frame) => !ours(frame))
    for (const frame of deferred) dispatch(frame)
  }

  /** The confirmed session is the one the last confirmed socket had (a reattach). */
  sameSession(): boolean {
    const sessionId = this.host.sessionId()
    return sessionId !== undefined && sessionId === this.authenticatedSessionId
  }

  /** The session is confirmed: re-send what an earlier socket of the same
   *  session may have lost, then (after `before`) what waited. */
  reattached(before?: () => void): void {
    this.desk.reattach(this.sameSession())
    this.authenticatedSessionId = this.host.sessionId()
    before?.()
    // The chat is back: what waited goes out, in order, into the same conversation only.
    this.desk.flush(this.identity.hold ? null : this.identity.conversationId)
  }

  /** session:exit: one fast resumed exit too many parks the reconnect loop and
   *  offers the choice; the stored id is never dropped (INC-2026-0070). */
  exited(): void {
    if (!this.identity.exited()) return
    this.link.cancelReconnect() // an earlier exit's pending retry must not slip past the park
    this.offer('rapid-exit')
  }

  /** A session:created that resumed (or freshly created) as requested. */
  confirmed(): void {
    if (this.identity.confirmed().startedNew) this.host.conversationReset('started-new')
    this.host.closeChoice()
  }

  /** The server reported conversation `id` for this tab's live session. Returns
   *  whether the tab adopted it. Stale and repeated announcements change nothing. */
  adopt(id: string, revision?: number, sessionId?: string): boolean {
    const outcome = this.identity.announce(id, { revision, sessionId }, this.host.sessionId())
    if (outcome.kind === 'stale') return false
    if (outcome.kind === 'repeated') {
      this.send({ type: 'session:conversation-id-ack', conversationId: id, ...outcome.ack })
      return false
    }
    if (outcome.kind === 'held') {
      try {
        this.host.detached(id)
      } catch {
        /* history only */
      }
      return false
    }
    // A DIFFERENT conversation must not keep writing into the old one's records.
    if (outcome.changed) this.host.conversationReset('changed')
    this.host.adopted(id)
    if (outcome.ack) this.send({ type: 'session:conversation-id-ack', conversationId: id, ...outcome.ack })
    return true
  }

  /** The server could not find the stored conversation. The stored id is kept
   *  (a recreated container may miss its volume; a later resume can succeed). */
  private notFound(): void {
    this.identity.notFound()
    this.host.conversationReset('not-found')
    this.link.clearEstablish()
    this.link.cancelReconnect()
    this.host.showNotFound()
  }
}
