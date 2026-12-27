import { canReturn, closingQueue, parkClosed } from './closing-queue.js'
import { confirmReturns } from './submission-lifetime.js'
import { canReplay } from '@kamin/bridge-client/session/handoff'
import { withoutBridgeContext } from '@kamin/bridge-submissions'
import type { DeliveryPort, Target, SubmissionJournal } from './submission-journal.js'
import { matches, submissionAddress, type Address, type Held } from './submission-window.js'
import { bySelection, deliveryKey, selection, type Delivery } from './submission-state.js'
export type { DeliveryPort } from './submission-journal.js'

type Local = Held & { delivery: Delivery }

/** The journal itself is the offline queue. Only the authenticated socket
 * takes ownership, after the attempted session is on disk. */
export class HostDelivery {
  private readonly windows = new Map<string, { session: string; generation: string }>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly returning = new WeakSet<Delivery>()
  private readonly preparing = new Set<Held>()
  private readonly waiting = new Set<string>()

  constructor(private journal: SubmissionJournal, private port: DeliveryPort, private active: () => boolean) {}

  private target(tab: string) { return this.journal.chats.bind(tab, this.port.target(tab)) }
  closingQueue(tab: string, session: string) {
    return closingQueue(this.journal, tab, session)
  }

  capture(tab: string, supplied?: unknown) {
    const target = this.target(tab)
    if (!target) return
    const route = { ...submissionAddress(target, supplied), ...selection(supplied ?? target) }
    const chatKey = this.journal.chats.lookup(route) ?? (!route.conversation && !target.conversation ? target.chatKey : undefined)
    return chatKey ? { ...route, chatKey } : route
  }

  current(tab: string, route: Address) {
    const target = this.target(tab)
    return target && matches(route, target)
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
      h.receipt.state === 'queued' && !this.returning.has(h.delivery))
  }

  async dispatch(tab: string, id: string): Promise<void> {
    const route = this.journal.submissions.get(tab, id)?.delivery
    if (route && this.current(tab, route)) this.port.wake(tab)
    await this.pump(tab)
  }

  resume(tab: string): void {
    const rows = this.journal.submissions.of(tab)
    if (rows.some(h => h.delivery?.attempt?.window && !h.delivery.attempt.answered && !h.receipt.fallbackQueue?.dismissed &&
      h.receipt.state === 'uncertain' && !h.receipt.committed))
      this.waiting.add(tab)
    if (this.local(tab).length) queueMicrotask(() => {
      const target = this.target(tab)
      if (target && this.local(tab).some(h => !h.delivery.returning && matches(h.delivery, target))) this.port.wake(tab)
      void this.pump(tab)
    })
  }

  retry(held: Held, inventory: Parameters<typeof canReplay>[1]): void {
    const route = held.delivery
    const target = this.target(held.tabId)
    if (!route || !target || target.session !== inventory.sessionId || !matches(route, target) ||
        !canReplay(route.attempt, inventory, held.id, route.chatKey ?? route.conversation, target.chatKey ?? target.conversation)) return
    this.windows.set(held.tabId, { session: target.session!, generation: inventory.receiptWindow! })
    delete route.attempt
    Object.assign(held.receipt, { state: 'queued', actions: ['cancel'], cancelable: true, warning: undefined })
    this.journal.changed(held)
  }

  settled(tab: string): void { this.waiting.delete(tab); void this.pump(tab) }

  disconnected(tab: string): void { this.windows.delete(tab); this.waiting.add(tab) }

  closed(tab: string): void {
    this.journal.chats.close(tab)
    this.windows.delete(tab)
    this.waiting.delete(tab)
    void this.rescue(this.local(tab))
  }

  private rescue(rows: Local[]): Promise<void> | undefined {
    if (!rows.length || !this.active()) return
    return Promise.all(bySelection(rows).map(group => {
      const { cwd, engine, model, effort } = group[0]!.delivery
      return this.restore(this.port.rescue({ cwd, engine, model, effort }), group, true)
    })).then(() => {})
  }

  observe(channel: string, args: any[]): void {
    const [tab, item] = args
    if (typeof tab !== 'string') return
    if (channel === 'tab:closed') {
      parkClosed(this.journal, tab)
      return this.closed(tab)
    }
    if (channel === 'session:submission') {
      if (Array.isArray(item?.known)) {
        // A server snapshot must not mark messages still on this host as lost.
        const local = this.local(tab)
        if (local.length) item.known = [...new Set([...item.known, ...local.map(h => h.id)])]
      }
      if (item?.receiptWindow && item.sessionId) {
        this.windows.set(tab, { session: item.sessionId, generation: item.receiptWindow })
        void this.pump(tab)
      }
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
      const session = this.target(tab)?.session
      if (session && this.waiting.has(tab) && !this.journal.submissions.of(tab).some(h =>
        h.delivery?.attempt?.session === session && !h.delivery.attempt.answered)) this.waiting.delete(tab)
      // A restored local send needs the generation announced immediately after creation.
      // Older servers send no generation. Let them take a first attempt without retry proof.
      if (session && item?.sessionId && !this.windows.has(tab) && this.local(tab).length)
        setTimeout(() => { void this.pump(tab) }, 1000).unref()
      else void this.pump(tab)
    }
  }

  control(channel: string, args: unknown[]): Promise<boolean> | undefined {
    const [tab, id, action] = args
    if (typeof tab !== 'string') return
    if (channel === 'session:escape') {
      const rows = this.local(tab)
      const session = this.target(tab)?.session
      if (rows.length) return this.restore(tab, rows).then(() => !!session && this.target(tab)?.session === session)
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

  private async restore(tab: string, rows: Local[], separate = false): Promise<void> {
    const destination = this.capture(tab)
    if (!destination) return
    if (!separate && rows.some(h => !this.belongs(tab, h.delivery))) return this.rescue(rows)
    // The original row owns the source throughout the operation. Only
    // the destination for the draft changes when we open a recovery tab.
    for (const h of rows) {
      this.returning.add(h.delivery)
      h.delivery.returning = true
      h.delivery.returnTo = this.port.draftOwner?.(tab) ?? tab
      delete h.delivery.attempt
      if (separate) this.journal.detach(h)
    }
    try {
      if (!await this.journal.save() || !this.active()) return
      if (!this.belongs(tab, destination)) {
        if (!separate) await this.rescue(rows)
        return
      }
      const drafts = rows.map(h => h.source ?? { text: withoutBridgeContext(h.receipt.text!), attachments: [] })
      if (!await this.port.restore(tab, drafts, rows.map(h => h.id))) return
      if (this.active() && this.belongs(tab, destination)) {
        if (separate) {
          const { engine, model, effort } = rows[0]!.delivery
          this.port.notice?.(tab, 'The original chat closed. Check this draft before sending.', { engine, model, effort })
        } else if (rows.some(h => h.delivery.engine !== destination.engine))
          this.port.notice?.(tab, 'The engine changed. Your queued messages are back in the input.')
        this.journal.returns.track(tab)
      }
      confirmReturns(this.journal, new Set(rows.map(h => h.delivery)))
      await this.journal.save()
    } finally {
      for (const h of rows) this.returning.delete(h.delivery)
    }
  }

  private pump(tab: string): Promise<void> | undefined {
    if (!this.local(tab).length || !this.active()) return
    const previous = this.running.get(tab)
    if (previous) return previous.then(() => this.pump(tab))
    const target = this.target(tab)
    if (!target) return
    const rows = this.local(tab)
    const orphaned = rows.filter(h => !this.belongs(tab, h.delivery))
    if (orphaned.length) return this.rescue(orphaned)?.then(() => this.pump(tab))
    const changed = rows.filter(h => h.delivery.returning || !matches(h.delivery, target) ||
      (!h.delivery.chatKey && !h.delivery.conversation && !target.session))
    if (!changed.length && (!target.session || this.waiting.has(tab))) return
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
      const current = this.target(tab)
      if (!saved || disconnected || !current || h.delivery.returning || current.session !== session || !matches(h.delivery, current) ||
          this.returning.has(h.delivery) || h.receipt.state !== 'queued' || this.journal.submissions.get(tab, h.id) !== h) {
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
