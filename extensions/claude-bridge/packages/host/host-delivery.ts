import { endSubmission, withoutBridgeContext } from '@kamin/bridge-submissions'
import type { SubmissionJournal } from './submission-journal.js'
import type { Held, SentDraft } from './submission-window.js'
import type { Delivery } from './submission-state.js'

type Target = Pick<Delivery, 'conversation' | 'engine' | 'cwd'> & { session: string | undefined }
export interface DeliveryPort {
  owner?(): () => boolean
  target(tab: string): Target | undefined
  wake(tab: string): void
  send(tab: string, text: string, id: string, source?: SentDraft): boolean
  steer(tab: string, id: string): void
  restore(tab: string, items: SentDraft[], ids: string[]): boolean | Promise<boolean>
  rescue(cwd: string): string
}

type Local = Held & { delivery: Delivery }
function matches(route: Delivery, target: Target) {
  return route.conversation === target.conversation && route.engine === target.engine && route.cwd === target.cwd
}

/** The journal itself is the offline queue. Only the authenticated socket
 * takes ownership, after the attempted session is on disk. */
export class HostDelivery {
  private readonly windows = new Map<string, { session: string; generation: string }>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly returning = new Set<Held>()
  private readonly preparing = new Set<Held>()
  private readonly waiting = new Set<string>()
  private readonly owners = new Map<string, () => boolean>()

  constructor(private journal: SubmissionJournal, private port: DeliveryPort) {}

  address(held: Held): void {
    const target = this.port.target(held.tabId)
    if (!target) return
    if (this.port.owner) this.owners.set(held.tabId, this.port.owner())
    const { conversation, engine, cwd } = target
    held.delivery = { conversation, engine, cwd }
    held.receipt.actions = ['cancel']
  }

  private local(tab: string): Local[] {
    return this.journal.submissions.of(tab).filter((h): h is Local =>
      !!h.delivery && (!h.delivery.attempt || this.preparing.has(h)) && !h.receipt.committed &&
      h.receipt.state === 'queued' && !this.returning.has(h) && !this.journal.writing.has(h.receipt))
  }

  /** False consumes the page frame. Only unaddressed messages use ordinary IPC. */
  async dispatch(tab: string, id: string): Promise<boolean> {
    if (typeof id !== 'string') return true
    const held = this.journal.submissions.get(tab, id)
    if (!held?.delivery) return !!held
    this.port.wake(tab)
    await this.pump(tab)
    return false
  }

  resume(tab: string): void {
    const rows = this.journal.submissions.of(tab)
    if (this.port.owner) this.owners.set(tab, this.port.owner())
    if (rows.some(h => h.delivery?.attempt?.window && !h.delivery.attempt.answered && !h.receipt.fallbackQueue?.dismissed &&
      h.receipt.state === 'uncertain' && !h.receipt.committed))
      this.waiting.add(tab)
    if (this.local(tab).length) queueMicrotask(() => {
      const target = this.port.target(tab)
      if (target && this.local(tab).some(h => !h.delivery.returning && matches(h.delivery, target))) this.port.wake(tab)
      void this.pump(tab)
    })
  }

  /** Only an uninterrupted server inventory for this exact attempt can
   * turn absence into proof that the server never took the message. */
  retry(held: Held, session?: string, window?: string): void {
    const route = held.delivery
    const attempt = route?.attempt
    const target = this.port.target(held.tabId)
    if (!route?.conversation || !attempt || attempt.answered || !window || attempt.window !== window ||
        attempt.session !== session || !target || session !== target.session || !matches(route, target)) return
    this.windows.set(held.tabId, { session, generation: window })
    delete route.attempt
    Object.assign(held.receipt, { state: 'queued', actions: ['cancel'], cancelable: true, warning: undefined })
    this.journal.changed(held)
  }

  settled(tab: string): void {
    this.waiting.delete(tab)
    void this.pump(tab)
  }

  closed(tab: string): void {
    this.windows.delete(tab)
    this.waiting.delete(tab)
    const rows = this.local(tab)
    const owner = this.owners.get(tab)
    this.owners.delete(tab)
    if (!rows.length || owner?.() === false) return
    const next = this.port.rescue(rows[0]!.delivery.cwd)
    if (this.port.owner) this.owners.set(next, this.port.owner())
    const moved = rows.map(h => {
      const copy = this.journal.submissions.add(next, h.id, { ...h.receipt }, h.digest, h.bytes, undefined, h.source)
      copy.delivery = { ...h.delivery, returning: true }
      delete copy.delivery.attempt
      this.journal.submissions.remove(h)
      return copy as Local
    })
    void this.restore(next, moved)
  }

  observe(channel: string, args: any[]): void {
    const [tab, item] = args
    if (typeof tab !== 'string') return
    if (channel === 'tab:closed') return this.closed(tab)
    if (channel === 'session:submission') {
      if (Array.isArray(item?.known)) {
        // The server cannot list a message still on this host. A view must
        // not mark it lost when applying the same snapshot.
        const local = this.local(tab)
        if (local.length) item.known = [...new Set([...item.known, ...local.map(h => h.id)])]
      }
      if (item?.receiptWindow && item.sessionId)
        this.windows.set(tab, { session: item.sessionId, generation: item.receiptWindow })
      if (item?.id && item.sessionId) {
        const attempt = this.journal.submissions.get(tab, item.id)?.delivery?.attempt
        if (attempt) attempt.answered = true
      }
    }
    if (channel === 'connection-state-changed' || channel === 'session-restarted') {
      if (item?.resumeNotFound) {
        for (const h of this.local(tab)) h.delivery.returning = true
        this.waiting.delete(tab)
      }
      const session = this.port.target(tab)?.session
      if (session && this.waiting.has(tab) && !this.journal.submissions.of(tab).some(h =>
        h.delivery?.attempt?.session === session && h.receipt.state === 'uncertain')) this.waiting.delete(tab)
      void this.pump(tab)
    }
  }

  control(channel: string, args: unknown[]): Promise<boolean> | undefined {
    const [tab, id, action] = args
    if (typeof tab !== 'string') return
    if (channel === 'session:escape') {
      const rows = this.local(tab)
      const session = this.port.target(tab)?.session
      if (rows.length) return this.restore(tab, rows).then(() => !!session && this.port.target(tab)?.session === session)
    }
    if (channel !== 'submission-action') return
    const held = this.local(tab).find(row => row.id === id)
    if (!held) return
    if (action === 'cancel') return this.restore(tab, [held]).then(() => false)
    if (action === 'steer') {
      held.delivery.steer = true
      return Promise.resolve(this.journal.save()).then(() => false)
    }
    return Promise.resolve(false)
  }

  private async restore(tab: string, rows: Local[]): Promise<void> {
    for (const h of rows) {
      this.returning.add(h)
      h.delivery.returning = true
      delete h.delivery.attempt
    }
    try {
      // A stop before the draft write must resume the return, never the send.
      if (!await this.journal.save()) return
      if (this.owners.get(tab)?.() === false || !this.port.target(tab)) return
      const drafts = rows.map(h => h.source ?? { text: withoutBridgeContext(h.receipt.text!), attachments: [] })
      if (!await this.port.restore(tab, drafts, rows.map(h => h.id))) return
      this.journal.returns.track(tab)
      for (const h of rows) {
        if (this.journal.submissions.get(h.tabId, h.id) !== h) continue
        Object.assign(h.receipt, endSubmission(h.receipt, { end: 'withdrawn' }))
        this.journal.changed(h)
      }
      await this.journal.save()
    } finally {
      for (const h of rows) this.returning.delete(h)
    }
  }

  private pump(tab: string): Promise<void> | undefined {
    if (this.waiting.has(tab) || !this.local(tab).length || this.owners.get(tab)?.() === false) return
    const previous = this.running.get(tab)
    if (previous) return previous.then(() => this.pump(tab))
    const target = this.port.target(tab)
    if (!target) return
    const rows = this.local(tab)
    const changed = rows.filter(h => h.delivery.returning || !matches(h.delivery, target) ||
      (!h.delivery.conversation && !target.session))
    if (!changed.length && !target.session) return
    const work = changed.length ? this.restore(tab, changed) : this.transmit(tab, target, rows)
    const done = work.finally(() => this.running.delete(tab))
    this.running.set(tab, done)
    return changed.length && rows.length > changed.length ? done.then(() => this.pump(tab)) : done
  }

  private async transmit(tab: string, target: Target, rows: Local[]) {
    const session = target.session!
    const proof = this.windows.get(tab)
    for (const h of rows) {
      this.preparing.add(h)
      h.delivery.attempt = { session, ...(proof?.session === session ? { window: proof.generation } : {}) }
    }
    const saved = await this.journal.save()
    let disconnected = false
    for (const h of rows) {
      this.preparing.delete(h)
      const current = this.port.target(tab)
      if (!saved || disconnected || !current || h.delivery.returning || current.session !== session || !matches(h.delivery, current) ||
          this.returning.has(h) || h.receipt.state !== 'queued' || this.journal.submissions.get(tab, h.id) !== h) {
        delete h.delivery.attempt
        if (!saved) this.journal.giveBack(h, 'Not sent. Could not save the delivery attempt.')
        continue
      }
      if (this.port.send(tab, h.receipt.text!, h.id, h.source)) {
        h.delivery.attempt!.sent = true
        if (h.delivery.steer) this.port.steer(tab, h.id)
      } else if (!h.delivery.attempt?.answered) {
        // The socket took nothing. An explicit refusal already owns the
        // draft, even while its asynchronous return is still in progress.
        delete h.delivery.attempt
        disconnected = true
      }
    }
    if (!disconnected || !await this.journal.save()) this.journal.persist()
  }
}
