import { delivered, endSubmission, LOST_RECEIPT_WARNING, lostAfterSnapshot, reconcileReturn, type QueueEntry } from '@kamin/bridge-submissions'
import { ConnectedSessions } from './connected-sessions.js'
import { acceptObserved } from './submission-lifetime.js'
import type { SubmissionJournal } from './submission-journal.js'
import type { DurableSubmission } from './submission-state.js'
import type { DraftRef } from './submission-window.js'
import type { TranscriptReceipts } from './transcript-receipts.js'

export const NEVER_SENT_WARNING = 'Not sent: the workspace stopped before this message reached the agent, ' +
  'and neither the server nor the chat has it.'

function track(tabs: Map<string, Set<string>>, tabId: string, id: string): void {
  const ids = tabs.get(tabId)
  if (ids) ids.add(id)
  else tabs.set(tabId, new Set([id]))
}

/** Submissions a restart left without an answer. */
export class RestoredSubmissions {
  /** Restored receipts not yet checked against the transcript on disk. */
  private awaitingDisk = new Map<string, Set<string>>()
  /** Restored messages awaiting confirmation (settleUnconfirmed). */
  private unsettled = new Map<string, Set<string>>()
  /** The ids the server listed at its last attach, per tab. */
  private serverKnown = new Map<string, ReadonlySet<string>>()
  private proof = new Map<string, { sessionId?: string; receiptWindow?: string; known: string[] }>()
  /** Earliest entry on disk. Older messages cannot be ruled out. */
  private diskFrom = new Map<string, number>()
  private bindings = new Map<string, string>()
  private sessions: ConnectedSessions

  constructor(private journal: SubmissionJournal, private receipts: TranscriptReceipts) {
    this.sessions = new ConnectedSessions(journal, this.unsettled, this.serverKnown, (tab, sessionId) => this.serverTracks(tab, new Set(), { sessionId }))
  }

  /** Restore the duplicate barrier first. Await the transcript before showing uncertain receipts. */
  load(tabIds: Set<string>, options?: { awaitDisk?: boolean }): Array<{ tabId: string; draft: DraftRef }> {
    const state = this.journal.load()
    for (const [tabId, rows] of state?.consumedRows ?? []) if (tabIds.has(tabId)) this.journal.rows.set(tabId, new Set(rows))
    if (state?.submissions.length) for (const id of tabIds) this.journal.returns.track(id)
    this.journal.submissions.restoreDropped((state?.settled ?? []).filter(([tabId]) => this.journal.delivery || tabIds.has(tabId)))
    return this.attach(tabIds, state?.submissions ?? [], !!options?.awaitDisk)
  }

  attach(tabIds: Set<string>, incoming: DurableSubmission[], awaitDisk: boolean) {
    const delivery = this.journal.delivery
    const owners = new Map<string, string>()
    for (const tab of tabIds) {
      const key = delivery?.key(tab)
      if (key) owners.set(key, tab)
    }
    this.journal.submissions.takeFor(owners, incoming)
    const sent: Array<{ tabId: string; draft: DraftRef }> = []
    const rescued = new Set<string>()
    for (const item of incoming) {
      const target = item.delivery?.returnTo
      if (target && this.journal.returns.track(target)?.lookup(item.receipt.id) === 'queue') {
        Object.assign(item.receipt, endSubmission(item.receipt, { end: 'withdrawn' }))
        this.journal.submissions.park(item)
        this.journal.persist()
        continue
      }
      if (delivery && (item.delivery?.chatKey || item.delivery?.conversation)) {
        const key = delivery.key(item.tabId, item.delivery)!
        const owner = tabIds.has(item.tabId) && delivery.key(item.tabId) === key ? item.tabId : owners.get(key)
        if (owner) item.tabId = owner
        else if (item.delivery.attempt || item.tabId === key || item.receipt.committed || item.receipt.state === 'cancelled') {
          this.journal.submissions.park(item)
          continue
        } else if (tabIds.has(item.tabId) && !delivery.belongs(item.tabId, item.delivery)) {
          // An unsent prompt can only return to a separate draft, never the replacement conversation.
          item.tabId = key
        }
      }
      // Membership can reach disk before the closing tab's journal. Never
      // attach its prompts to whichever conversation happens to be active.
      if (!tabIds.has(item.tabId)) {
        const route = item.delivery
        if (!route || route.attempt || !this.journal.delivery || item.receipt.state !== 'queued' || item.receipt.committed) {
          if (route) this.journal.submissions.park(item)
          continue
        }
        rescued.add(item.tabId)
        delete item.draft
        route.returning = true
      }
      if (!item.delivery?.chatKey && item.delivery?.conversation === '') item.delivery.returning = true
      if (item.draft) sent.push({ tabId: item.tabId, draft: item.draft })
      acceptObserved(this.journal, item)
      // Older hosts filed a delivered message with its doubt still on it.
      const receipt = { ...item.receipt, ...(item.receipt.committed ? delivered(item.receipt) : {}), cancelable: false, ...(item.delivery ? { requireSubmissionId: true } : {}) }
      const returned = this.journal.returns.get(item.tabId)?.lookup(receipt.id)
      reconcileReturn(receipt, returned)
      if (item.delivery && returned === 'queue') Object.assign(receipt, endSubmission(receipt, { end: 'withdrawn' }))
      receipt.createdAt ??= receipt.fallbackQueue?.enqueuedAt
      const local = item.delivery && !item.delivery.attempt && receipt.state === 'queued' && !receipt.committed
      if (local) Object.assign(receipt, { cancelable: true, actions: ['cancel'] })
      const uncertain = !local && !receipt.committed && receipt.state !== 'cancelled' && !receipt.fallbackQueue?.consumed
      if (uncertain) Object.assign(receipt, endSubmission(receipt, { end: 'unconfirmed',
        warning: 'Workspace host restarted; delivery is uncertain. This message will not be sent again automatically.' }))
      this.journal.submissions.add(item.tabId, receipt.id, receipt, item.digest, item.bytes, item.draft, item.source, item.delivery)
      if (uncertain && !receipt.fallbackQueue?.dismissed) track(this.unsettled, item.tabId, receipt.id)
      if (uncertain && awaitDisk) track(this.awaitingDisk, item.tabId, receipt.id)
    }
    if (!awaitDisk) queueMicrotask(() => { for (const tabId of tabIds) this.settleUnconfirmed(tabId) })
    // The workspace starts saving membership once all restored tabs are open.
    for (const tab of rescued) queueMicrotask(() => this.journal.delivery?.closed(tab))
    return sent
  }

  /** The local mirror and the live inventory must both have had their say. */
  private settleUnconfirmed(tabId: string): void {
    const known = this.serverKnown.get(tabId)
    const ids = this.unsettled.get(tabId)
    if (!known || !ids || this.awaitsDisk(tabId)) return
    this.receipts.byText(tabId, this.receipts.entries(tabId))
    let refused = false
    this.unsettled.delete(tabId)
    for (const id of ids) {
      const held = this.journal.submissions.get(tabId, id)
      if (!held || held.receipt.committed || held.receipt.state !== 'uncertain' || known.has(held.id)) continue
      if (held.delivery) {
        const proof = this.proof.get(tabId)
        if (proof && this.diskFrom.get(tabId) !== Infinity) this.journal.delivery?.retry(held, proof)
        continue
      }
      // Sent before the part of the transcript that was read: it stays unconfirmed.
      if ((held.receipt.createdAt ?? 0) < (this.diskFrom.get(tabId) ?? -Infinity)) continue
      this.journal.giveBack(held, NEVER_SENT_WARNING)
      refused = true
    }
    // Written at once: a second restart must not give the text back again.
    if (refused) this.journal.commit()
    this.journal.delivery?.settled(tabId)
  }

  /** Restored messages of this tab wait for the server's list (its chat has
   *  not attached since the restart): the embedder attaches it to settle them. */
  awaitsServer(tabId: string): boolean {
    return !this.serverKnown.has(tabId) && this.unsettled.has(tabId)
  }

  awaitsDisk(tabId: string): boolean { return this.awaitingDisk.has(tabId) }

  /** Only receipts absent from the local transcript remain uncertain. */
  settle(tabId: string, entries: readonly QueueEntry[], readable = true): void {
    const ids = this.awaitingDisk.get(tabId)
    if (!ids) return
    this.awaitingDisk.delete(tabId)
    let earliest = Infinity
    for (const entry of entries) {
      const time = Date.parse(String(entry.timestamp ?? ''))
      if (time < earliest) earliest = time
    }
    if (Number.isFinite(earliest) || !readable) this.diskFrom.set(tabId, earliest)
    this.receipts.settle(tabId, entries)
    for (const id of ids) {
      const held = this.journal.submissions.get(tabId, id)
      if (held && !held.receipt.committed) this.journal.changed(held)
    }
    this.journal.persist()
    this.settleUnconfirmed(tabId)
  }

  observe(channel: string, args: any[], settle: (id: string) => void, awaitDisk: boolean) {
    if (!this.journal.delivery) return
    const [id, state] = args
    if (this.sessions.lost(channel, id, state)) this.disconnected(id)
    const bind = (tab: string) => { if (tab && this.rebind(tab, awaitDisk)) settle(tab) }
    if (channel === 'tab:created') bind(id?.id)
    if (channel === 'tab:list-changed' && Array.isArray(id)) for (const tab of id) bind(tab.id)
    if (channel === 'session-restarted') bind(id)
  }

  rebind(tab: string, awaitDisk: boolean): boolean {
    const route = this.journal.delivery?.capture(tab)
    if (!route?.chatKey) return false
    const key = route.chatKey, binding = JSON.stringify([key, route.engine, route.conversation])
    if (this.bindings.get(tab) === binding && !this.journal.parked.size) return false
    this.bindings.set(tab, binding)
    let moved = false
    for (const held of this.journal.submissions.of(tab)) {
      if (!held.delivery || this.journal.delivery?.current(tab, held.delivery)) continue
      if (!held.delivery.attempt?.sent && held.receipt.state === 'queued') moved = true
      else if (!this.journal.delivery?.belongs(tab, held.delivery)) this.journal.detach(held)
    }
    if (![...this.journal.parked].some(item => item.tabId === key)) return moved
    this.forgetTab(tab)
    this.bindings.set(tab, binding)
    this.attach(new Set([tab]), [], awaitDisk)
    return true
  }
  disconnected(tabId: string): void {
    for (const tabs of [this.sessions, this.serverKnown, this.proof]) tabs.delete(tabId)
    for (const held of this.journal.submissions.of(tabId)) {
      const attempt = held.delivery?.attempt
      if (!attempt?.sent || attempt.answered || held.receipt.committed || held.receipt.state === 'cancelled') continue
      track(this.unsettled, tabId, held.id)
      // No receipt window means no replay can precede new messages. Older
      // peers may never send an inventory, so only a replayable send waits.
      if (attempt.window) this.journal.delivery?.disconnected(tabId)
    }
  }

  /** Reattach snapshot: pending receipts the server process does not track
   *  will never be updated again; stop offering Cancel for them. */
  serverTracks(tabId: string, known: ReadonlySet<string>, proof: { sessionId?: string; receiptWindow?: string } = {}): void {
    this.proof.set(tabId, { ...proof, known: [...known] })
    const lost = this.journal.receipts(tabId).filter(receipt => {
      const route = this.journal.submissions.get(tabId, receipt.id)?.delivery
      if (route?.attempt && known.has(receipt.id)) this.journal.delivery?.arrived(this.journal.submissions.get(tabId, receipt.id)!)
      const pending = route?.attempt?.sent && (route.attempt.answered || this.unsettled.get(tabId)?.has(receipt.id))
      return (!route || pending) && lostAfterSnapshot(receipt, known)
    })
    for (const receipt of lost) {
      Object.assign(receipt, endSubmission(receipt, { end: 'unconfirmed', warning: LOST_RECEIPT_WARNING }))
      this.journal.changed(this.journal.submissions.get(tabId, receipt.id)!)
    }
    this.receipts.byText(tabId, this.receipts.entries(tabId))
    this.serverKnown.set(tabId, known)
    this.settleUnconfirmed(tabId)
  }

  /** Not shown yet: the transcript on disk may already have it. */
  hides(tabId: string, id: string): boolean {
    return !!this.awaitingDisk.get(tabId)?.has(id)
  }

  /** A receipt of this message arrived: it no longer waits for the disk. */
  answered(tabId: string, id: string): void {
    const waiting = this.awaitingDisk.get(tabId)
    if (waiting?.delete(id) && waiting.size === 0) {
      this.awaitingDisk.delete(tabId)
      // Let presentation apply the receipt before releasing later sends.
      queueMicrotask(() => this.settleUnconfirmed(tabId))
    }
  }

  forgetTab(tabId: string): void {
    for (const tabs of this.all()) tabs.delete(tabId)
  }

  clear(): void {
    for (const tabs of this.all()) tabs.clear()
  }

  private all(): Array<Map<string, unknown>> {
    return [this.awaitingDisk, this.unsettled, this.serverKnown, this.diskFrom, this.proof, this.bindings, this.sessions]
  }
}
