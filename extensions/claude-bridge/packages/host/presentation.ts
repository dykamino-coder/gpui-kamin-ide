import { createHash } from 'node:crypto'
import { QuestionLedger } from '@kamin/bridge-client/transcript'
import { registrySupport } from '@kamin/bridge-contracts/agent-preferences'
import { draftOf, type WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import type { ClientFrame, DeliveryScope, HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { obsoleteSubmission, queueWatermark, reconcileReturn, repeatsSpent, retainDeliveryProgress, withoutBridgeContext,
  type QueueEntry, type SubmissionUpdate } from '@kamin/bridge-submissions'
import type { Returned } from './draft-recovery.js'
import { RestoredSubmissions } from './restored-submissions.js'
import { consumeCommitted, SubmissionJournal, type Publish } from './submission-journal.js'
import type { SubmissionStorage } from './submission-state.js'
import { DEFAULT_WINDOW_LIMITS, finished, type DraftRef, type Receipt, type SentDraft, type SubmissionWindow, type WindowLimits } from './submission-window.js'
import { TranscriptReceipts } from './transcript-receipts.js'
const TAB_EVENTS = new Set(['session:activity', 'session:stop', 'session:usage', 'session:cost', 'session:title', 'connection-state-changed'])
const GLOBAL_EVENTS = new Set(['mcp-servers-changed', 'mcp-loading', 'mcp-ready', 'config-ready'])
export const STORAGE_REFUSED_WARNING = 'Not sent: the workspace could not save this message first (check its disk space and permissions). ' +
  'Send it again once storage works.'
export const CHAT_MISSING_WARNING = 'Not sent: this chat is not open in Bridge right now. ' +
  'Send it again once the chat is back.'
export const WINDOW_FULL_WARNING = 'Not sent: too many messages are still on their way in this workspace. ' +
  'Send it again once some of them are answered.'
/** What a refused message returns to the input: the composer's text and
 *  attachments the page sent with it (previews are not kept). */
function sentDraft(value: unknown): SentDraft | undefined {
  const checked = draftOf(value)
  if (!checked) return undefined
  return { text: checked.draft.text, attachments: checked.draft.attachments.map(({ path, name, ext }) => ({ path, name, ext })) }
}

/** Host-owned presentation metadata. Transcripts and execution stay in the
 * shared ConnectionManager; this index never implements an agent handler. */
export class WorkspacePresentation {
  private latest = new Map<string, HostFrame>()
  readonly questions: QuestionLedger
  private engines = new Map<string, string>()
  readonly journal: SubmissionJournal
  private submissions: SubmissionWindow
  private receipts: TranscriptReceipts
  /** What a restart left unanswered: read from the state, then settled by the disk and the server. */
  readonly restored: RestoredSubmissions

  constructor(private publish: Publish, entries: (tabId: string) => readonly QueueEntry[] = () => [],
    storage?: SubmissionStorage, limits: WindowLimits = DEFAULT_WINDOW_LIMITS, returned?: Returned, rowsComing?: (tabId: string) => boolean) {
    this.journal = new SubmissionJournal(publish, storage, limits, returned)
    this.submissions = this.journal.submissions
    this.receipts = new TranscriptReceipts(this.journal, entries, rowsComing)
    this.restored = new RestoredSubmissions(this.journal, this.receipts)
    this.questions = new QuestionLedger((requestId, tabId, kind) => this.publish('workspace:question-resolved', requestId, tabId, kind))
  }

  flush() { return this.journal.drain(5000) }
  /** False suppresses an obsolete receipt in live views as well as snapshots. */
  observe(frame: HostFrame, drafts?: { observe(frame: HostFrame): unknown }): false | void {
    if (frame.kind !== 'event' || typeof frame.channel !== 'string' || !Array.isArray(frame.args)) return
    const { channel, args } = frame
    if (GLOBAL_EVENTS.has(channel) || (channel === 'agent-preferences' && registrySupport(args[1]) !== null)) this.latest.set(channel, frame)
    if (TAB_EVENTS.has(channel)) this.latest.set(`${channel}:${args[0]}`, frame)
    this.questions.observe(channel, args)
    if (channel === 'session:submission' && args[1]?.id) {
      let held = this.submissions.get(args[0], args[1].id)
      if (held?.receipt === args[1]) return
      if (!held && this.submissions.identity(args[0], args[1].id) !== undefined) return args[1].left ? undefined : false
      if (obsoleteSubmission(held?.receipt, args[1])) return false
      // Re-enter once the draft and its marker commit, before settling the receipt.
      if (args[1].rejected && held?.delivery?.attempt) held.delivery.attempt.answered = true
      const returning = args[1].rejected && drafts?.observe(frame)
      if (returning instanceof Promise) return this.journal.defer(args[1], returning.then(() => {
        if (held === this.submissions.get(args[0], args[1].id)) this.publish('session:submission', ...args)
      }))
      held = this.submissions.get(args[0], args[1].id)
      this.restored.answered(args[0], args[1].id)
      const previous = held?.receipt
      const engine = this.engines.get(args[0])
      const receipt: Receipt = { ...(engine ? { engine } : {}), ...previous, ...args[1] }
      // Late server frames cannot undo a local refusal or replace the original text.
      if (previous?.kept !== undefined && args[1].kept === undefined) return false
      const identity = previous?.text
      if (typeof identity === 'string') receipt.text = identity
      retainDeliveryProgress(previous, receipt)
      consumeCommitted(receipt)
      if (receipt.rejected && !receipt.kept) reconcileReturn(receipt, this.journal.returns.track(args[0])?.lookup(receipt.id))
      if (held) this.submissions.update(held, receipt)
      else this.submissions.add(args[0], args[1].id, receipt)
      if (!receipt.committed) this.receipts.arrived(args[0])
      if (receipt.kept !== undefined) this.journal.commit()
      else this.journal.persist()
      if (repeatsSpent(previous, args[1], receipt)) return false
    }
    if (channel === 'tab:created' && typeof args[0]?.id === 'string' && typeof args[0]?.engine === 'string') {
      this.engines.set(args[0].id, args[0].engine)
    }
    if (channel === 'tab:list-changed' && Array.isArray(args[0])) {
      for (const tab of args[0]) {
        if (typeof tab?.id === 'string' && typeof tab?.engine === 'string') {
          const before = this.engines.get(tab.id)
          this.engines.set(tab.id, tab.engine)
          if (before && before !== tab.engine) this.endQueueOnEngineSwitch(tab.id)
        }
      }
    }
    if (channel === 'session-restarted' && typeof args[1]?.engine === 'string') {
      const tabId = String(args[0])
      const before = this.engines.get(tabId)
      this.engines.set(tabId, args[1].engine)
      if (before && before !== args[1].engine) this.endQueueOnEngineSwitch(tabId)
    }
    if (channel === 'session:submission' && Array.isArray(args[1]?.known)) this.restored.serverTracks(args[0], new Set(args[1].known), args[1])
    this.receipts.observe(channel, args)
    if (channel === 'session:submission' && typeof args[1]?.capable === 'boolean') this.latest.set(`submission-capability:${args[0]}`, frame)
    if (channel === 'mcp-activity' && args[1]?.requestId) {
      const key = `mcp:${args[0]}:${args[1].requestId}`
      if (args[1].status === 'pending') this.latest.set(key, frame)
      else this.latest.delete(key)
    }
    this.journal.delivery?.observe(channel, args)
    if (channel === 'tab:closed') this.forgetTab(args[0])
  }

  readRows(tabId: string, rows: readonly QueueEntry[], withheld = false): void {
    this.receipts.read(tabId, rows, withheld)
  }

  /** Return a draft sent to a closed or unrestored chat. */
  refuseForMissingChat(args: unknown[]): void {
    if (args.slice(0, 3).every(arg => typeof arg === 'string') && args.length > 2) this.journal.refuse(args, CHAT_MISSING_WARNING)
  }

  accept(frame: ClientFrame, draft?: DraftRef): boolean | Promise<boolean> {
    if (frame.kind === 'invoke') return this.acceptInvoke(frame)
    if (frame.kind !== 'send') return true
    const { channel, args } = frame
    if ((channel === 'session:interrupt' || channel === 'session:escape') && typeof args[0] === 'string' && Array.isArray(args[1])) {
      this.dismissQueue(args[0], args[1].filter((id: unknown) => typeof id === 'string'))
      if (args[1].length) { this.journal.returns.track(args[0]); this.journal.flush() }
    }
    return channel === 'pty-submit-text' ? this.acceptSubmission(args, draft) : this.questions.answer(channel, args)
  }

  acceptSubmission(args: unknown[], draft?: DraftRef, card?: import('./submission-state.js').Delivery['card']): boolean | Promise<boolean> {
    const [tab, text, id] = args
    if (typeof tab !== 'string' || typeof text !== 'string' || typeof id !== 'string') return true
    if (!id || id.length > 1024) throw new Error('Expected a submission identity')
    const digest = createHash('sha256').update(text).digest('hex')
    const prior = this.journal.prior(tab, id, args[4], digest)
    if (prior !== undefined) {
      if (prior !== digest) throw new Error('Submission identity already used for different text')
      return false
    }
    const bytes = Buffer.byteLength(text)
    const refuse = (warning: string) => { this.journal.refuse(args, warning); return false }
    const source = sentDraft(args[3])
    if (!this.journal.hasRoom(bytes + (source ? Buffer.byteLength(source.text) : 0))) return refuse(WINDOW_FULL_WARNING)
    const now = Date.now()
    const receipt: SubmissionUpdate & { text: string } = { id, text, state: 'queued', cancelable: true, createdAt: now,
      fallbackQueue: { afterOrd: queueWatermark(this.receipts.entries(tab)), enqueuedAt: now } }
    return this.journal.accept({ tabId: tab, digest, receipt, bytes, draft, source }, args[4], () => refuse(STORAGE_REFUSED_WARNING), card)
  }

  acceptInvoke(frame: { kind: 'invoke'; channel: string; args: readonly unknown[] }): boolean {
    if (frame.kind === 'invoke' && frame.channel === 'workspace:queue-dismiss') {
      const [tabId, ids] = frame.args
      if (typeof tabId !== 'string' || !Array.isArray(ids) || ids.length > 256 ||
          ids.some(id => typeof id !== 'string' || !id || id.length > 1024)) throw new Error('Expected queue item IDs')
      this.dismissQueue(tabId, ids)
    }
    return true
  }

  private dismissQueue(tabId: string, ids: string[]): void {
    for (const id of new Set(ids)) {
      const held = this.submissions.get(tabId, id)
      const receipt = held?.receipt
      if (!held || !receipt?.fallbackQueue || receipt.fallbackQueue.consumed || receipt.fallbackQueue.dismissed) continue
      // This clears the queue that is shown; it does not confirm that the CLI cancelled a delivery.
      receipt.fallbackQueue = { ...receipt.fallbackQueue, dismissed: true }
      this.journal.changed(held)
    }
  }

  /** The chat moved to the other agent: the previous CLI is gone with what it
   *  had queued, and the replay re-tags positions, so rows that answered these
   *  items can no longer be matched. Every page drops them from its queue. */
  private endQueueOnEngineSwitch(tabId: string): void {
    this.journal.rows.delete(tabId)
    const pending = this.submissions.of(tabId).filter(({ delivery, receipt }) => !delivery && receipt.state === 'fallback' && receipt.fallbackQueue &&
        !receipt.fallbackQueue.consumed && !receipt.fallbackQueue.dismissed)
    for (const held of pending) {
      held.receipt.fallbackQueue = { ...held.receipt.fallbackQueue!, dismissed: true }
      this.journal.changed(held)
    }
  }

  private forgetTab(tabId: unknown): void {
    this.receipts.forget(String(tabId))
    this.engines.delete(String(tabId))
    this.restored.forgetTab(String(tabId))
    for (const [key, frame] of this.latest) if ((frame.args as unknown[])?.[0] === tabId && !GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.journal.returns.delete(String(tabId))
    this.questions.forgetTab(tabId)
    this.journal.leave(String(tabId))
    this.submissions.forgetTab(String(tabId), !!this.journal.delivery)
    this.journal.persist()
  }

  forgetSessions(): void {
    this.questions.forgetSessions()
    this.engines.clear()
    for (const [key, frame] of this.latest) if (!GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.journal.returns.clear()
    this.journal.disconnect()
    this.restored.clear()
    this.receipts.forget()
    this.journal.persist()
  }

  keptDraft(tabId: string, id: string): WorkspaceDraft | null | undefined {
    const kept = this.submissions.get(tabId, id)?.receipt.kept
    return kept ? this.submissionDraft(tabId, id) : kept
  }
  /** The refused messages of a tab that wait for the user. */
  keptIds(tabId: string): string[] { return this.submissions.of(tabId).filter(({ receipt }) => receipt.kept).map(({ id }) => id) }
  openQuestions(): HostFrame[] { return this.questions.open() }
  standingQuestions() { return this.questions.standing() }
  unsettledQuestions(tabId: string) { return this.questions.unsettled(tabId) }

  submissionDraft(tabId: string, id: string, queuedOnly = false): WorkspaceDraft | undefined {
    const held = this.submissions.get(tabId, id)
    if (!held) return undefined
    const receipt = held.receipt as Receipt & { restore?: unknown }
    if (queuedOnly && (receipt.state !== 'fallback' || !receipt.fallbackQueue || finished(receipt))) return undefined
    const restored = draftOf(held.source ?? receipt.restore)
    if (restored && !restored.unrestored.length) return restored.draft
    return typeof receipt.text === 'string' ? { text: withoutBridgeContext(receipt.text), attachments: [] } : undefined
  }

  snapshot(scope?: DeliveryScope): HostFrame[] {
    const only = scope && 'receipts' in scope
    // What is known of a Stop goes before the activity, which alone would say that it was lost.
    const stopFirst = (a: HostFrame, b: HostFrame) => Number(b.channel === 'session:stop') - Number(a.channel === 'session:stop')
    const frames: HostFrame[] = only ? [] : [...this.latest.values()].sort(stopFirst).map(frame =>
      frame.channel === 'session:submission' && Array.isArray(frame.args)
        ? { ...frame, args: [frame.args[0], { ...frame.args[1], snapshot: true }] }
        : frame)
    const held = scope ? this.submissions.of(only ? scope.receipts : scope.shown) : this.submissions.all()
    for (const { tabId, receipt } of held) {
      if (!this.restored.hides(tabId, receipt.id))
        frames.push({ kind: 'event', channel: 'session:submission', args: [tabId, { ...receipt, snapshot: true }] })
    }
    return only ? frames : frames.concat(this.questions.open())
  }
}
