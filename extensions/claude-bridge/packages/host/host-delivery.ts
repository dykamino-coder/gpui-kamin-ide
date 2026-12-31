import { awaitsAnswer, canReturn, closingQueue, inFlight, parkClosed } from './closing-queue.js'
import { DeliveryReturns, type Local } from './delivery-returns.js'
import { canReplay } from '@kamin/bridge-client/session/handoff'
import { RecalledMessages } from './recalled-messages.js'
import type { DeliveryPort, Target, SubmissionJournal } from './submission-journal.js'
import { follow, matches, readdress, submissionAddress, type Address } from './submission-address.js'
import type { Held } from './submission-window.js'
import { deliveryKey, selection } from './submission-state.js'
export type { DeliveryPort } from './submission-journal.js'

/** The offline queue. The socket takes over once the attempted session is on disk. */
export class HostDelivery {
  private readonly windows = new Map<string, { session: string; generation: string }>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly returns: DeliveryReturns
  private readonly preparing = new Set<Held>()
  private readonly waiting = new Set<string>()
  private readonly recalled: RecalledMessages

  constructor(private journal: SubmissionJournal, private port: DeliveryPort, private active: () => boolean) {
    this.returns = new DeliveryReturns(journal, port, active, this)
    this.recalled = new RecalledMessages(journal)
  }

  private target(tab: string) { return this.journal.chats.bind(tab, this.port.target(tab)) }
  closingQueue(tab: string, session: string) { return closingQueue(this.journal, tab, session) }

  capture(tab: string, supplied?: unknown) {
    const target = this.target(tab)
    if (!target) return
    const route = follow({ ...submissionAddress(target, supplied), ...selection(supplied ?? target) }, target)
    const chatKey = this.journal.chats.lookup(route) ?? (!route.conversation && !target.conversation ? target.chatKey : undefined)
    return chatKey ? { ...route, chatKey } : route
  }

  current(tab: string, route: Address) {
    const target = this.target(tab)
    return target && matches(follow(route, target), target)
  }

  belongs(tab: string, route: Address) {
    const key = this.journal.chats.lookup(route)
    return !!key && key === this.key(tab)
  }

  key(tab: string, target = this.target(tab) as Address | undefined): string | undefined {
    return target && (this.journal.chats.lookup(target) ?? (target.conversation ? deliveryKey(target) : undefined))
  }

  address(held: Pick<Held, 'tabId' | 'receipt' | 'delivery'>, target = this.capture(held.tabId)): void {
    if (!target) return
    held.delivery = { ...target }
    held.receipt.requireSubmissionId = true
    held.receipt.actions = ['cancel']
  }

  private local(tab: string): Local[] {
    return this.journal.submissions.of(tab).filter((h): h is Local =>
      !!h.delivery && canReturn(h.delivery) && (!h.delivery.attempt || this.preparing.has(h)) && !h.receipt.committed &&
      h.receipt.state === 'queued' && !this.returns.has(h.delivery))
  }

  async dispatch(tab: string, id: string): Promise<void> {
    const route = this.journal.submissions.get(tab, id)?.delivery
    if (route && this.current(tab, route)) this.port.wake(tab)
    await this.pump(tab)
  }

  waits(tab: string): boolean { return this.local(tab).length > 0 || this.journal.submissions.of(tab).some(awaitsAnswer) }

  resume(tab: string): void {
    const rows = this.journal.submissions.of(tab)
    if (rows.some(awaitsAnswer)) this.waiting.add(tab)
    if (this.local(tab).length) queueMicrotask(() => {
      if (this.local(tab).some(h => !h.delivery.returning && this.current(tab, h.delivery))) this.port.wake(tab)
      void this.pump(tab)
    })
  }

  retry(held: Held, inventory: Parameters<typeof canReplay>[1]): void {
    const route = held.delivery, target = this.target(held.tabId)
    // Inventory can arrive before sync lets us send. Prove replay now and
    // return to the local queue. Only pump may send, once target.session is ready.
    const session = target?.receiptSession ?? target?.session
    if (!route || !target || !session || session !== inventory.sessionId || !matches(follow(route, target), target) ||
        !canReplay(route.attempt, inventory, held.id, route.chatKey ?? route.conversation, target.chatKey ?? target.conversation)) return
    this.windows.set(held.tabId, { session, generation: inventory.receiptWindow! })
    delete Object.assign(route, follow(route, target)).attempt
    Object.assign(held.receipt, { state: 'queued', actions: ['cancel'], cancelable: true, warning: undefined })
    this.journal.changed(held)
  }

  /** The server has it. Taking it back is for the server from here on. */
  arrived(held: Held): void {
    const route = held.delivery!
    route.attempt!.answered = true
    if (!route.returning) return
    delete route.returning
    held.receipt.warning = undefined
    this.journal.changed(held)
  }

  /** The person picked the engine the chat goes on with: what waits here goes there too. */
  picked(tab: string): void {
    const target = this.target(tab)
    if (target && readdress(this.local(tab).map(h => h.delivery).filter(route => this.belongs(tab, route)), target)) this.journal.persist()
  }

  /** The chat has a session, or is on the engine it goes to: only that one is given a message. */
  attached(tab: string, created = true, reason?: string): void {
    const session = this.target(tab)?.session
    if (session && this.waiting.has(tab) && !this.journal.submissions.of(tab).some(inFlight)) this.waiting.delete(tab)
    // The generation comes right after creation; an older server sends none, and gets a first attempt without retry proof.
    if (created && session && !this.windows.has(tab) && this.local(tab).length) setTimeout(() => { void this.pump(tab) }, 1000).unref()
    else void this.pump(tab, reason)
  }

  settled(tab: string): void { this.waiting.delete(tab); void this.pump(tab) }

  disconnected(tab: string): void { this.windows.delete(tab); this.waiting.add(tab) }

  closed(tab: string): void {
    this.journal.chats.close(tab)
    this.windows.delete(tab)
    this.waiting.delete(tab)
    void this.returns.rescue(this.local(tab))
  }

  observe(channel: string, args: any[]): void {
    const [tab, item] = args
    if (typeof tab !== 'string') return
    if (channel === 'tab:closed') {
      parkClosed(this.journal, tab)
      return this.closed(tab)
    }
    if (channel === 'session:submission') {
      if (item?.turnInterrupted) this.recalled.hold(tab)
      if (Array.isArray(item?.known)) {
        // A server snapshot must not mark messages this host still answers for as lost:
        // the ones that wait here, and one that went out while the list was on its way.
        const ours = this.journal.submissions.of(tab).filter(h =>
          h.delivery && !h.delivery.attempt?.answered && !h.receipt.committed && h.receipt.state === 'queued')
        if (ours.length) item.known = [...new Set([...item.known, ...ours.map(h => h.id)])]
      }
      if (item?.receiptWindow && item.sessionId) {
        this.windows.set(tab, { session: item.sessionId, generation: item.receiptWindow })
        void this.pump(tab)
      }
      if (item?.id && item.sessionId) {
        const route = this.journal.submissions.get(tab, item.id)?.delivery
        if (route?.attempt) {
          route.attempt.answered = true
          delete route.returning
        }
      }
    }
    if (channel === 'connection-state-changed' || channel === 'session-restarted') {
      if (item?.resumeNotFound) {
        for (const h of this.local(tab)) h.delivery.returning = true
        this.waiting.delete(tab)
      }
      // A refused pick: its reason goes with what comes back.
      const refused = item?.engineNotice && !item.sessionId && !item.leaving && this.local(tab).some(h => !this.current(tab, h.delivery))
      if (refused) item.returns = true
      this.attached(tab, !!item?.sessionId, refused ? item.engineNotice : undefined)
    }
  }

  control(channel: string, args: unknown[]): Promise<boolean> | undefined {
    const [tab, id, action] = args
    if (typeof tab !== 'string') return
    if (channel === 'session:escape') {
      const rows = this.local(tab)
      const session = this.target(tab)?.session
      const lost = this.recalled.take(tab, session, this.waiting.has(tab))
      if (!lost.length && !rows.length) return
      return (lost.length ? this.recalled.recall(lost) : Promise.resolve())
        .then(() => rows.length ? this.returns.restore(tab, rows, { asked: true }) : undefined)
        .then(() => !!session && this.target(tab)?.session === session)
    }
    if (channel !== 'submission-action') return
    const held = this.local(tab).find(row => row.id === id)
    const lost = action === 'cancel' ? this.recalled.take(tab, this.target(tab)?.session, this.waiting.has(tab), id as string) : []
    if (lost.length) return this.recalled.recall(lost).then(() => false)
    if (!held) return
    if (action === 'cancel') return this.returns.restore(tab, [held], { asked: true }).then(() => false)
    if (action === 'steer') {
      held.delivery.steer = true
      return Promise.resolve(this.journal.save()).then(() => false)
    }
    return Promise.resolve(false)
  }

  private pump(tab: string, reason?: string): Promise<void> | undefined {
    if (!this.local(tab).length || !this.active()) return
    const previous = this.running.get(tab)
    if (previous) return previous.then(() => this.pump(tab, reason))
    const target = this.target(tab)
    if (!target) return
    const rows = this.local(tab)
    const orphaned = rows.filter(h => !this.belongs(tab, h.delivery))
    if (orphaned.length) return this.returns.rescue(orphaned)?.then(() => this.pump(tab))
    const changed = rows.filter(h => h.delivery.returning || !matches(h.delivery, target) ||
      (!h.delivery.chatKey && !h.delivery.conversation && !target.session))
    if (!changed.length && (!target.session || this.waiting.has(tab))) return
    const work = changed.length ? this.returns.restore(tab, changed, { reason, asked: this.recalled.all(changed) }) : this.transmit(tab, target, rows)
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
      const current = this.target(tab)
      if (!saved || disconnected || !current || h.delivery.returning || current.session !== session || !matches(h.delivery, current) ||
          this.returns.has(h.delivery) || h.receipt.state !== 'queued' || this.journal.submissions.get(tab, h.id) !== h) {
        delete h.delivery.attempt
        if (!saved) this.journal.giveBack(h, 'Not sent. Could not save the delivery attempt.')
        continue
      }
      if (this.port.send(tab, h.receipt.text!, h.id, h.source)) {
        h.delivery.attempt!.sent = true
        if (h.delivery.steer) this.port.steer(tab, h.id)
      } else if (!h.delivery.attempt?.answered) {
        // An explicit refusal already owns the draft while its return is in progress.
        delete h.delivery.attempt
        disconnected = true
      }
    }
    if (!disconnected || !await this.journal.save()) this.journal.persist()
    if (!this.current(tab, target) && this.local(tab).length) void this.pump(tab)
  }
}
