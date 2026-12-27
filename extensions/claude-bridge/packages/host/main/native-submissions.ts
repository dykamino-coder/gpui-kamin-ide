// Browser tabs survive a restart. Native tabs get new ids, so their
// receipts are filed by chat and restored when a tab binds to that chat.
import { keepUnreadable } from './durable-file'
import type { DeliveryScope, HostFrame, ClientFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { boundClaims } from '@kamin/bridge-client/transcript'
import { WorkspacePresentation } from '../presentation'
import { HostDelivery, type DeliveryPort } from '../host-delivery'
import {
  deliveryKey, WorkspaceSubmissionState,
  type Settled, type SubmissionState, type SubmissionStorage,
} from '../submission-state'
import type { QueueEntry } from '@kamin/bridge-submissions'
import type { Address, DraftRef } from '../submission-window'

/** Same scope as the drafts: the profile's server and token. */
const NATIVE_ROOT = 'kaminide-native'

export interface NativeSubmissionsContext {
  delivery?: DeliveryPort
  storageDir: () => string
  config: () => { serverUrl?: string; token?: string }
  /** Every view hears a receipt (session:submission) and a resolved question. */
  publish: (channel: string, ...args: unknown[]) => void
  /** The tab's transcript rows the receipts are settled against. */
  entries: (tabId: string) => readonly QueueEntry[]
  returned?: import('../draft-recovery').Returned
  chat: (tabId: string) => string
  /** The scope the state is filed under besides server and token. */
  root?: string
  /** Storage the embedder keeps by tab and restores at once (`restore`): the
   *  browser host, whose tab ids outlive a restart. Without it the state is
   *  filed by chat and a chat's comes back when a tab is bound to it. */
  storage?: SubmissionStorage
  /** Settle restored receipts against the local mirror before showing them. */
  transcriptOnDisk?: (tabId: string) => Promise<readonly QueueEntry[]>
  /** Attaches a dormant tab to its conversation, as the user's first act in
   *  it does: restored unconfirmed messages are settled by the server's list. */
  attach?: (tabId: string) => void
}

const empty = (): SubmissionState => ({ submissions: [], consumedRows: [] })

/** The stored state, by chat. Chats no tab shows yet stay as they were. */
class ChatFiledStorage implements SubmissionStorage {
  private dormant: SubmissionState | undefined
  private scope = ''
  private store: WorkspaceSubmissionState | undefined
  /** chat → tab of the restore in progress. */
  restoring: Map<string, string> | undefined

  constructor(private readonly ctx: NativeSubmissionsContext) {}

  private file(): WorkspaceSubmissionState {
    const { serverUrl = '', token = '' } = this.ctx.config()
    const scope = JSON.stringify([serverUrl, token])
    if (!this.store || scope !== this.scope) {
      this.scope = scope
      this.store = new WorkspaceSubmissionState(this.ctx.storageDir(), this.ctx.root ?? NATIVE_ROOT, serverUrl, token)
      this.dormant = undefined
    }
    return this.store
  }

  blocked = false

  private stored(): SubmissionState {
    const file = this.file()
    if (!this.dormant) {
      this.dormant = file.load(keepUnreadable)
      // Older attempts were filed by the tab's chat key.
      for (const item of this.dormant.submissions) {
        if (item.delivery?.conversation && (item.delivery.attempt || item.receipt.committed || item.receipt.state === 'cancelled'))
          item.tabId = deliveryKey(item.delivery)
      }
    }
    return this.dormant
  }

  readable(): boolean {
    try { this.stored(); this.blocked = false }
    catch { this.blocked = true }
    return !this.blocked
  }

  /** The records of the chats being restored, under their tab ids; they leave
   *  the dormant set (the presentation holds them from now on). */
  load(): SubmissionState {
    const dormant = this.stored()
    const tabOf = this.restoring
    if (!tabOf?.size) return empty()
    const mine = (chat: string) => tabOf.has(chat)
    const barrier = (key: string) => mine(key) || key.startsWith('conversation-')
    const out: SubmissionState = {
      submissions: dormant.submissions
        .filter((item) => mine(item.tabId))
        .map((item) => ({ ...item, tabId: tabOf.get(item.tabId)! })),
      consumedRows: dormant.consumedRows.filter(([chat]) => mine(chat)).map(([chat, rows]) => [tabOf.get(chat)!, rows]),
      settled: (dormant.settled ?? [])
        .filter(([chat]) => barrier(chat))
        .map(([chat, ...entry]): Settled => [chat.startsWith('conversation-') ? chat : tabOf.get(chat)!, ...entry]),
    }
    this.dormant = {
      submissions: dormant.submissions.filter((item) => !mine(item.tabId)),
      consumedRows: dormant.consumedRows.filter(([chat]) => !mine(chat)),
      settled: (dormant.settled ?? []).filter(([chat]) => !barrier(chat)),
    }
    return out
  }

  save(state: SubmissionState): Promise<void> {
    if (this.blocked) throw new Error('Waiting to read the submission journal')
    const dormant = this.stored()
    // Session keys are hashed. Resolve once per tab, only for this write.
    const keys = new Map<string, string>()
    const chat = (tabId: string) => {
      if (tabId.startsWith('conversation-')) return tabId
      if (!keys.has(tabId)) keys.set(tabId, this.ctx.chat(tabId))
      return keys.get(tabId)!
    }
    const submissions = state.submissions.map(item => ({ ...item, tabId: item.delivery?.attempt && item.delivery.conversation ? item.tabId : chat(item.tabId) }))
    const consumedRows = state.consumedRows.map(([tabId, rows]): [string, string[]] => [chat(tabId), rows])
    const settled = (state.settled ?? []).map(([tabId, ...entry]): Settled => [chat(tabId), ...entry])
    // Only load() can transfer dormant identities to the active ledger.
    const held = new Set(keys.values())
    return this.file().save({
      submissions: [...submissions, ...dormant.submissions],
      consumedRows: boundClaims([...dormant.consumedRows.filter(([key]) => !held.has(key)), ...consumedRows]),
      settled: [...settled, ...(dormant.settled ?? [])],
    })
  }
}

/** The host's receipts, duplicate barrier, terminal queue and open questions. */
export class NativeSubmissions {
  private readonly storage: ChatFiledStorage | undefined
  private readonly presentation: WorkspacePresentation
  recoverBinding?: (tab: string) => void
  get blocked() { return !!this.storage?.blocked }
  private readonly restored = new Set<string>()
  readonly delivery?: HostDelivery

  constructor(private readonly ctx: NativeSubmissionsContext) {
    this.storage = ctx.storage ? undefined : new ChatFiledStorage(ctx)
    this.presentation = new WorkspacePresentation(ctx.publish, ctx.entries, ctx.storage ?? this.storage, undefined, ctx.returned)
    const journal = this.presentation.journal
    if (ctx.delivery) this.delivery = journal.delivery = new HostDelivery(journal, ctx.delivery)
  }

  /** The embedder's tabs are back (its own storage): their state comes back. */
  restore(tabIds: Set<string>): Array<{ tabId: string; draft: DraftRef }> {
    const sent = this.presentation.restored.load(tabIds, { awaitDisk: !!this.ctx.transcriptOnDisk })
    for (const tabId of tabIds) this.settleFromDisk(tabId)
    return sent
  }
  onRestored?: (tabId: string) => void
  private settleFromDisk(tabId: string): void {
    this.onRestored?.(tabId)
    this.delivery?.resume(tabId)
    const read = this.ctx.transcriptOnDisk
    if (!read || !this.presentation.restored.awaitsDisk(tabId)) return
    const owner = this.delivery?.key(tabId)
    const settle = (entries?: readonly QueueEntry[]) => {
      if (owner !== this.delivery?.key(tabId)) return
      this.presentation.restored.settle(tabId, entries ?? [], entries !== undefined)
      // Attach a dormant chat for the server's receipt inventory.
      if (this.presentation.restored.awaitsServer(tabId)) this.ctx.attach?.(tabId)
    }
    try { void read(tabId).then(settle, () => settle()) } catch { settle() }
  }

  keptDraft(tabId: string, id: string) { return this.presentation.keptDraft(tabId, id) }
  keptIds(tabId: string) { return this.presentation.keptIds(tabId) }
  openQuestions(): HostFrame[] { return this.presentation.openQuestions() }
  /** Which cards wait for an answer may have changed. */
  onQuestions(changed: () => void): void { this.presentation.questions.onChange = changed }
  unsettledQuestions(tabId: string) { return this.presentation.unsettledQuestions(tabId) }

  /** A disconnect ends the sessions, but cannot settle deliveries. */
  forgetSessions(): void { this.presentation.forgetSessions() }

  /** Every frame the host sends its views. */
  observe(frame: HostFrame, drafts?: { observe(frame: HostFrame): void }): false | void {
    if (frame.kind === 'event' && typeof frame.channel === 'string' && Array.isArray(frame.args))
      this.presentation.restored.observe(frame.channel, frame.args, id => this.settleFromDisk(id), !!this.ctx.transcriptOnDisk)
    return this.presentation.observe(frame, drafts)
  }

  /** False stops a duplicate or refused frame before dispatch. */
  accept(frame: ClientFrame | { kind: string; channel: string; args: unknown[] }, draft?: DraftRef): boolean | Promise<boolean> {
    if (frame.kind === 'send' && frame.channel === 'pty-submit-text' && typeof frame.args?.[0] === 'string' && !this.ready(frame.args[0])) return false
    return this.presentation.accept(frame as ClientFrame, draft)
  }

  decision(tab: string, id: string) {
    const held = this.presentation.journal.submissions.get(tab, id)
    return held && !this.presentation.journal.writing.has(held.receipt) ? held.delivery?.card : undefined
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
    if (!this.delivery || !this.ctx.delivery?.target(tab) || !this.ready(tab)) return false
    const args = [tab, text, id, composer?.source, composer?.address]
    if (!await this.presentation.acceptSubmission(args, composer?.draft, composer?.card)) return false
    composer?.accepted()
    await this.delivery.dispatch(tab, id)
    return true
  }

  private ready(tab: string) {
    if (this.storage && (this.delivery || this.blocked)) (this.recoverBinding ?? this.bound).call(this, tab)
    return !this.blocked
  }

  /** The chat owns its accepted drafts even when the tab changes. */
  bound(tabId: string): DraftRef[] {
    if (this.presentation.restored.rebind(tabId, !!this.ctx.transcriptOnDisk)) this.settleFromDisk(tabId)
    if (!this.storage) return []
    if (!this.storage.readable()) return []
    const chat = this.ctx.chat(tabId)
    const key = this.delivery?.key(tabId)
    if (this.restored.has(key ?? chat)) return []
    this.restored.add(key ?? chat)
    this.storage.restoring = new Map([[chat, tabId]])
    if (key) this.storage.restoring.set(key, tabId)
    try {
      return this.restore(new Set([tabId])).map(item => item.draft)
    } finally {
      this.storage.restoring = undefined
    }
  }

  submissionDraft(tabId: string, id: string, queuedOnly = false): ReturnType<WorkspacePresentation['submissionDraft']> {
    return this.presentation.submissionDraft(tabId, id, queuedOnly)
  }

  snapshot(scope?: DeliveryScope): HostFrame[] { return this.presentation.snapshot(scope) }

  /** Writes what is pending now (shutdown). */
  flush() { return this.presentation.flush() }
}
