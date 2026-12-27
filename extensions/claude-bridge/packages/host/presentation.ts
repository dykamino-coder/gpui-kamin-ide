import { flushStateWrites } from './state-writer.js'
import { createHash } from 'node:crypto'
import { QuestionLedger } from '@kamin/bridge-client/transcript'
import { registrySupport } from '@kamin/bridge-contracts/agent-preferences'
import { draftOf, type WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import type { ClientFrame, DeliveryScope, HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { endSubmission, obsoleteSubmission, queueWatermark, reconcileReturn, repeatsSpent, retainDeliveryProgress, withoutBridgeContext,
  type QueueEntry, type SubmissionUpdate } from '@kamin/bridge-submissions'
import type { Returned } from './draft-recovery.js'
import { RestoredSubmissions } from './restored-submissions.js'
import { consumeCommitted, SubmissionJournal, type Publish } from './submission-journal.js'
import type { SubmissionStorage } from './submission-state.js'
import { DEFAULT_WINDOW_LIMITS, finished, type DraftRef, type Receipt, type SentDraft, type SubmissionWindow, type WindowLimits } from './submission-window.js'
import { TranscriptReceipts } from './transcript-receipts.js'
const TAB_EVENTS = new Set(['session:activity', 'session:usage', 'session:cost', 'session:title', 'connection-state-changed'])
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
  private journal: SubmissionJournal
  private submissions: SubmissionWindow
  private receipts: TranscriptReceipts
  /** What a restart left unanswered: read from the state, then settled by the disk and the server. */
  readonly restored: RestoredSubmissions

  constructor(private publish: Publish, entries: (tabId: string) => readonly QueueEntry[] = () => [],
    storage?: SubmissionStorage, limits: WindowLimits = DEFAULT_WINDOW_LIMITS, returned?: Returned) {
    this.journal = new SubmissionJournal(publish, storage, limits, returned)
    this.submissions = this.journal.submissions
    this.receipts = new TranscriptReceipts(this.journal, entries)
    this.restored = new RestoredSubmissions(this.journal, this.receipts)
    this.questions = new QuestionLedger((requestId, tabId, kind) => this.publish('workspace:question-resolved', requestId, tabId, kind))
  }

  async flush() {
    // Shutdown covers the draft marker as well as its matching ledger.
    const saved = this.journal.flush()
    return (await flushStateWrites(5000)) && (await saved) !== false && this.journal.flush()
  }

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
      if (!held && this.submissions.identity(args[0], args[1].id) !== undefined) return false
      if (obsoleteSubmission(held?.receipt, args[1])) return false
      // Re-enter once the draft and its marker commit, before settling the receipt.
      const returning = args[1].rejected && drafts?.observe(frame)
      if (returning instanceof Promise) return this.restored.defer(args[1], returning.then(() => this.publish('session:submission', ...args)))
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
      if (!receipt.committed && this.submissions.needsTranscript(args[0])) this.receipts.settle(args[0], this.receipts.entries(args[0]))
      if (receipt.kept !== undefined) this.journal.save()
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
    if (channel === 'session:submission' && Array.isArray(args[1]?.known)) this.restored.serverTracks(args[0], new Set(args[1].known))
    if (channel === 'jsonl-entries' && Array.isArray(args[1]) && this.submissions.needsTranscript(args[0])) {
      this.receipts.settle(args[0], args[1])
    }
    if (channel === 'session:submission' && typeof args[1]?.capable === 'boolean') this.latest.set(`submission-capability:${args[0]}`, frame)
    if (channel === 'mcp-activity' && args[1]?.requestId) {
      const key = `mcp:${args[0]}:${args[1].requestId}`
      if (args[1].status === 'pending') this.latest.set(key, frame)
      else this.latest.delete(key)
    }
    if (channel === 'tab:closed') this.forgetTab(args[0])
  }

  /** Return the unsent draft without retaining a receipt. */
  private refuse(args: unknown[], warning: string): void {
    const tabId = args[0] as string, id = args[2] as string
    this.restored.publishReturn(tabId, endSubmission({ id, text: args[1] as string },
      { end: 'returned', warning, restore: args[3] && typeof args[3] === 'object' ? args[3] as WorkspaceDraft : undefined }), () => {
      const echoed = this.submissions.get(tabId, id)
      if (echoed?.receipt.rejected && !echoed.receipt.kept) this.submissions.remove(echoed)
    })
  }

  /** Return a draft sent to a closed or unrestored chat. */
  refuseForMissingChat(args: unknown[]): void {
    if (typeof args[0] !== 'string' || typeof args[1] !== 'string' || typeof args[2] !== 'string') return
    this.refuse(args, CHAT_MISSING_WARNING)
  }

  accept(frame: ClientFrame, draft?: DraftRef): boolean | Promise<boolean> {
    if (frame.kind === 'invoke') return this.acceptInvoke(frame)
    if (frame.kind !== 'send') return true
    const { channel, args } = frame
    if ((channel === 'session:interrupt' || channel === 'session:escape') && typeof args[0] === 'string' && Array.isArray(args[1])) {
      this.dismissQueue(args[0], args[1].filter((id: unknown) => typeof id === 'string'))
      if (args[1].length) { this.journal.returns.track(args[0]); this.journal.flush() }
    }
    if (channel === 'pty-submit-text' && typeof args[0] === 'string' && typeof args[1] === 'string' && typeof args[2] === 'string') {
      if (!args[2] || args[2].length > 1024) throw new Error('Expected a submission identity')
      const digest = createHash('sha256').update(args[1]).digest('hex')
      const prior = this.submissions.identity(args[0], args[2])
      if (prior !== undefined) {
        if (prior !== digest) throw new Error('Submission identity already used for different text')
        return false
      }
      // Only messages still on their way hold a place.
      const bytes = Buffer.byteLength(args[1])
      const refuse = (warning: string) => { this.refuse(args, warning) }
      const source = sentDraft(args[3])
      if (!this.submissions.hasRoom(bytes + (source ? Buffer.byteLength(source.text) : 0))) {
        refuse(WINDOW_FULL_WARNING)
        return false
      }
      const now = Date.now()
      const receipt: SubmissionUpdate = { id: args[2], text: args[1], state: 'queued', cancelable: true, createdAt: now,
        fallbackQueue: { afterOrd: queueWatermark(this.receipts.entries(args[0])), enqueuedAt: now } }
      const held = this.submissions.add(args[0], args[2], receipt, digest, bytes, draft, source)
      // Persist the duplicate barrier before dispatch. A failed save returns the draft.
      return this.journal.accept(held, () => this.publish('session:submission', held.tabId, receipt), () => refuse(STORAGE_REFUSED_WARNING))
    }
    return this.questions.answer(channel, args)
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
    const pending = this.submissions.of(tabId).filter(({ receipt }) => receipt.state === 'fallback' && receipt.fallbackQueue &&
        !receipt.fallbackQueue.consumed && !receipt.fallbackQueue.dismissed)
    for (const held of pending) {
      held.receipt.fallbackQueue = { ...held.receipt.fallbackQueue!, dismissed: true }
      this.journal.changed(held)
    }
  }

  private forgetTab(tabId: unknown): void {
    this.journal.rows.delete(String(tabId))
    this.engines.delete(String(tabId))
    this.restored.forgetTab(String(tabId))
    for (const [key, frame] of this.latest) if ((frame.args as unknown[])?.[0] === tabId && !GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.journal.returns.delete(String(tabId))
    this.questions.forgetTab(tabId)
    this.submissions.forgetTab(String(tabId))
    this.journal.persist()
  }

  forgetSessions(): void {
    this.questions.forgetSessions()
    this.engines.clear()
    for (const [key, frame] of this.latest) if (!GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.journal.returns.clear()
    this.submissions.clear()
    this.restored.clear()
    this.journal.rows.clear()
    this.journal.persist()
  }

  /** undefined for an ordinary receipt, null once the user resolved it. */
  keptDraft(tabId: string, id: string): WorkspaceDraft | null | undefined {
    const held = this.submissions.get(tabId, id)
    const kept = held?.receipt.kept
    return kept ? this.submissionDraft(tabId, id) : kept
  }

  openQuestions(): HostFrame[] { return this.questions.open() }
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
    const frames: HostFrame[] = only ? [] : [...this.latest.values()].map(frame =>
      frame.channel === 'session:submission' && Array.isArray(frame.args)
        ? { ...frame, args: [frame.args[0], { ...frame.args[1], snapshot: true }] }
        : frame)
    const held = scope ? this.submissions.of(only ? scope.receipts : scope.shown) : this.submissions.all()
    for (const { tabId, receipt } of held) {
      if (!this.journal.writing.has(receipt) && !this.restored.hides(tabId, receipt.id))
        frames.push({ kind: 'event', channel: 'session:submission', args: [tabId, { ...receipt, snapshot: true }] })
    }
    return only ? frames : frames.concat(this.questions.open())
  }
}
