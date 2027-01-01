import type { DeliveryScope, HostFrame, ClientFrame } from '@kamin/bridge-contracts/workspace-protocol'
import type { QueueEntry } from '@kamin/bridge-submissions'
import type { Address } from '../submission-address'
import type { DraftRef } from '../submission-window'
import { WorkspacePresentation } from '../presentation'
import { deliveryKey } from '../submission-state'
import { HostDelivery } from '../host-delivery'
import { ChatFiledStorage, scopeOf, type NativeSubmissionsContext, type WaitingChat } from './submission-files'
export type { NativeSubmissionsContext } from './submission-files'

interface Account {
  active(): boolean
  storage?: ChatFiledStorage
  presentation: WorkspacePresentation
  restored: Set<string>
}

/** The host's receipts, duplicate barrier, terminal queue and open questions. */
export class NativeSubmissions {
  private readonly accounts = new Map<string, Account>()
  private readonly primary: { scope?: string } = {}
  private account: Account
  private changed?: () => void
  recoverBinding?: (tab: string) => void

  constructor(private readonly ctx: NativeSubmissionsContext) {
    this.account = this.open(scopeOf(ctx))
  }

  private open(scope: string): Account {
    const known = this.accounts.get(scope)
    if (known) return known
    const ctx = this.ctx
    const active = () => scope === scopeOf(ctx)
    const storage = ctx.storage ? undefined : new ChatFiledStorage(ctx, this.primary)
    const presentation = new WorkspacePresentation((channel, ...args) => {
      if (active()) ctx.publish(channel, ...args)
    }, ctx.entries, ctx.storage ?? storage, undefined, ctx.returned, ctx.rowsComing)
    presentation.questions.onChange = () => { if (active()) this.changed?.() }
    const port = ctx.delivery
    presentation.journal.chats.load(ctx.storage?.catalog?.())
    const history = ctx.history
    if (history) presentation.journal.history = () => [...history(), ...(storage?.references() ?? [])]
    if (port) presentation.journal.delivery = new HostDelivery(presentation.journal, {
      ...port, target: tab => active() ? port.target(tab) : undefined,
    }, active)
    const account = { active, storage, presentation, restored: new Set<string>() }
    this.accounts.set(scope, account)
    return account
  }

  // The old tab's final handoff still goes to its original journal even
  // after config changes. The next binding starts a distinct presentation.
  private select() {
    if (this.account.active()) return
    this.account.presentation.forgetSessions()
    this.account = this.open(scopeOf(this.ctx))
  }

  record(tab: string) {
    this.select()
    const journal = this.presentation.journal
    if (this.storage) {
      const records = this.storage.catalog()
      if (this.storage.blocked) return
      journal.chats.load(records)
    }
    this.delivery?.key(tab)
    return journal.chats.projection(tab)
  }

  flushRecords() {
    const journal = this.presentation.journal
    return journal.chats.dirty ? journal.save() : true
  }

  pruneRecords() { if (this.account.active()) this.presentation.journal.persist() }

  private get storage() { return this.account.storage }
  private get presentation() { return this.account.presentation }
  get delivery() { return this.presentation.journal.delivery }
  get blocked() { return !!this.storage?.blocked }

  /** The embedder's tabs are back (its own storage): their state comes back. */
  restore(tabIds: Set<string>): Array<{ tabId: string; draft: DraftRef }> {
    const sent = this.presentation.restored.load(tabIds, { awaitDisk: !!this.ctx.transcriptOnDisk })
    for (const tabId of tabIds) this.settleFromDisk(tabId)
    return sent
  }
  /** Chats no tab shows whose messages have no outcome; undefined: the journal cannot be read now. */
  waitingChats(): WaitingChat[] | undefined {
    this.select()
    if (!this.storage) return []
    return this.storage.readable() ? this.storage.waiting() : undefined
  }
  onRestored?: (tabId: string) => void
  private settleFromDisk(tabId: string): void {
    this.onRestored?.(tabId)
    this.delivery?.resume(tabId)
    const read = this.ctx.transcriptOnDisk
    if (!read || !this.presentation.restored.awaitsDisk(tabId)) return
    const account = this.account
    const owner = this.delivery?.key(tabId)
    const settle = (entries?: readonly QueueEntry[]) => {
      if (account !== this.account || !account.active() || owner !== this.delivery?.key(tabId)) return
      this.presentation.restored.settle(tabId, entries ?? [], entries !== undefined)
      // Attach a dormant chat for the server's receipt inventory.
      if (this.presentation.restored.awaitsServer(tabId)) this.ctx.attach?.(tabId)
    }
    // Back to the oldest message in doubt, whatever was written after it.
    const since = Math.min(...this.presentation.journal.receipts(tabId)
      .filter(({ state, committed }) => state === 'uncertain' && !committed).map(({ createdAt }) => createdAt ?? 0))
    try { void read(tabId, since).then(settle, () => settle()) } catch { settle() }
  }

  keptDraft(tabId: string, id: string) { return this.account.active() ? this.presentation.keptDraft(tabId, id) : undefined }
  keptIds(tabId: string) { return this.account.active() ? this.presentation.keptIds(tabId) : [] }
  openQuestions(): HostFrame[] { return this.account.active() ? this.presentation.openQuestions() : [] }
  standingQuestions() { return this.account.active() ? this.presentation.standingQuestions() : [] }
  /** Which cards wait for an answer may have changed. */
  onQuestions(changed: () => void): void { this.changed = changed }
  unsettledQuestions(tabId: string) { return this.account.active() ? this.presentation.unsettledQuestions(tabId) : [] }

  /** A disconnect ends the sessions, but cannot settle deliveries. */
  forgetSessions(): void { this.presentation.forgetSessions() }

  /** Every frame the host sends its views. */
  observe(frame: HostFrame, drafts?: { observe(frame: HostFrame): void }): false | void {
    if (!this.account.active() && frame.channel !== 'tab:closed') return
    if (frame.kind === 'event' && typeof frame.channel === 'string' && Array.isArray(frame.args))
      this.presentation.restored.observe(frame.channel, frame.args, id => this.settleFromDisk(id), !!this.ctx.transcriptOnDisk)
    return this.presentation.observe(frame, drafts)
  }

  /** Rows of a chat off screen: no view is sent them. */
  withheldRows(tabId: string, rows: readonly QueueEntry[]): void {
    if (this.account.active()) this.presentation.readRows(tabId, rows, true)
  }

  /** False stops a duplicate or refused frame before dispatch. */
  accept(frame: ClientFrame | { kind: string; channel: string; args: unknown[] }, draft?: DraftRef): boolean | Promise<boolean> {
    if (frame.kind === 'send' && frame.channel === 'pty-submit-text' && typeof frame.args?.[0] === 'string' && !this.ready(frame.args[0])) return false
    return this.presentation.accept(frame as ClientFrame, draft)
  }

  decision(tab: string, id: string) {
    const held = this.presentation.journal.submissions.get(tab, id)
    return held?.delivery?.card
  }
  /** A message for a chat this host does not have: its text goes back. */
  refuseForMissingChat(args: unknown[]): void { this.presentation.refuseForMissingChat(args) }

  /** The terminal-queue items a view removed (workspace:queue-dismiss). */
  dismissQueue(tabId: string, ids: unknown): void {
    this.presentation.acceptInvoke({ kind: 'invoke', channel: 'workspace:queue-dismiss', args: [tabId, ids] })
  }

  /** One durable entry for pages and host-created messages. No composer is touched for a host send. */
  async submitMessage(tab: string, text: string, id: string,
    composer?: { source: unknown; address?: Address; draft: DraftRef | undefined; accepted(): void; card?: import('../submission-state').Delivery['card'] }): Promise<boolean> {
    if (!this.ready(tab) || !this.ctx.delivery?.target(tab)) return false
    const account = this.account, delivery = this.delivery
    if (!delivery) return false
    const args = [tab, text, id, composer?.source, composer?.address]
    if (!await this.presentation.acceptSubmission(args, composer?.draft, composer?.card)) return false
    if (account.active()) composer?.accepted()
    await delivery.dispatch(tab, id)
    return true
  }

  private ready(tab: string) {
    this.select()
    if (this.storage && (this.delivery || this.blocked)) (this.recoverBinding ?? this.bound).call(this, tab)
    return !this.blocked
  }

  /** The chat owns its accepted drafts even when the tab changes. */
  bound(tabId: string): DraftRef[] {
    this.select()
    this.record(tabId)
    if (this.blocked) return []
    if (this.presentation.restored.rebind(tabId, !!this.ctx.transcriptOnDisk)) this.settleFromDisk(tabId)
    if (!this.storage) return []
    if (!this.storage.readable()) return []
    const chat = this.ctx.chat(tabId)
    const key = this.delivery?.key(tabId)
    if (this.account.restored.has(key ?? chat)) return []
    this.account.restored.add(key ?? chat)
    this.storage.restoring = new Map([[chat, tabId]])
    if (key) this.storage.restoring.set(key, tabId)
    const old = this.delivery?.capture(tabId)
    if (old?.conversation) this.storage.restoring.set(deliveryKey({ ...old, chatKey: undefined }), tabId)
    try {
      return this.restore(new Set([tabId])).map(item => item.draft)
    } finally {
      this.storage.restoring = undefined
    }
  }

  /** Has the host taken this message? Reads run behind the original send,
   * including a reservation still waiting for disk. Closed chats have no
   * visible draft but still have an owner or a durable outcome. */
  async admission(tab: string, id: string, address?: Address) {
    const ready = this.ready(tab), account = this.account
    const journal = account.presentation.journal
    const pending = journal.reservations.busy
    if (pending) await pending
    if (!ready || !account.active()) throw new Error('Workspace submission journal unavailable')
    const key = address && journal.delivery?.key(tab, address)
    const legacy = address?.conversation && deliveryKey({ ...address, chatKey: undefined })
    const known = () => {
      for (const row of journal.submissions.all())
        if (row.digest && row.receipt.id === id && (!key || (row.delivery && journal.delivery?.key(tab, row.delivery) === key))) return true
      for (const row of journal.parked)
        if (row.receipt.id === id && (!key || row.tabId === key || row.tabId === legacy)) return true
      return journal.submissions.droppedIdentities().some(([owner, prior]) =>
        id === prior && (!key || key === owner || legacy === owner || owner === tab))
    }
    return { admitted: known() }
  }

  submissionDraft(tabId: string, id: string, queuedOnly = false): ReturnType<WorkspacePresentation['submissionDraft']> {
    if (!this.account.active()) return
    return this.presentation.submissionDraft(tabId, id, queuedOnly)
  }

  snapshot(scope?: DeliveryScope): HostFrame[] {
    return this.account.active() ? this.presentation.snapshot(scope) : []
  }

  /** Writes what is pending now (shutdown). */
  async flush() {
    const results = await Promise.all([...this.accounts.values()].map(owner => owner.presentation.flush()))
    return results.every(Boolean)
  }
}
