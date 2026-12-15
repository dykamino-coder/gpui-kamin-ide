import { endSubmission, obsoleteSubmission, reconcileReturn } from '../../webview/shared/submission-lifecycle.js'
import { TranscriptClaims } from './transcript-claims.js'
import { PendingReturns, type Returned } from './draft-recovery.js'
import type { ClientFrame, DeliveryScope, HostFrame } from './protocol.js'
import { createHash } from 'node:crypto'
import type { SubmissionStorage } from './submission-state.js'
import { DEFAULT_WINDOW_LIMITS, finished, SubmissionWindow, type DraftRef, type Held, type Receipt, type SentDraft, type WindowLimits } from './submission-window.js'
import { registrySupport } from '../../webview/shared/agent-preferences.js'
import { QuestionLedger } from '../../webview/shared/question-ledger.js'
import { withoutBridgeContext } from '../../webview/shared/bridge-context.js'
import { draftOf, type WorkspaceDraft } from '../../webview/shared/workspace-draft.js'
import { LOST_RECEIPT_WARNING, lostAfterSnapshot, matchReceiptsToTranscript, mergeFallbackQueue, queueWatermark, needsTextMatch, type QueueEntry, type SubmissionUpdate } from '../../webview/shared/submission-queue.js'

function consumeCommitted(receipt: Receipt): void {
  if (receipt.state === 'fallback' && receipt.committed && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)
    receipt.fallbackQueue = { ...receipt.fallbackQueue, consumed: true }
}

function trackPending(tabs: Map<string, Set<string>>, tabId: string, id: string): void {
  const ids = tabs.get(tabId)
  if (ids) ids.add(id)
  else tabs.set(tabId, new Set([id]))
}
const TAB_EVENTS = new Set(['session:activity', 'session:usage', 'session:title', 'connection-state-changed'])
const GLOBAL_EVENTS = new Set(['tree-update', 'mcp-servers-changed', 'mcp-loading', 'mcp-ready', 'config-ready'])
/** Receipt status changes are written together: one write per burst. */
export const PERSIST_DELAY_MS = 200
export const STORAGE_REFUSED_WARNING = 'Not sent: the workspace could not save this message first (check its disk space and permissions). ' +
  'Your text is back in the input; send it again once storage works.'
export const CHAT_MISSING_WARNING = 'Not sent: this chat is not open in Bridge right now. ' +
  'Your text is back in the input; send it again once the chat is back.'
export const WINDOW_FULL_WARNING = 'Not sent: too many messages are still on their way in this workspace. ' +
  'Your text is back in the input; send it again once some of them are answered.'
export const NEVER_SENT_WARNING = 'Not sent: the workspace stopped before this message reached the agent, ' +
  'and neither the server nor the chat has it. Your text is back in the input.'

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
  private questions: QuestionLedger
  /** Submissions by tab and id; its accept budget counts unfinished ones only. */
  private submissions: SubmissionWindow
  private persistTimer: ReturnType<typeof setTimeout> | undefined
  private consumedQueueRows = new TranscriptClaims()
  private engines = new Map<string, string>()
  private storageFailed = false
  /** Restored receipts not yet checked against the transcript on disk. */
  private awaitingDisk = new Map<string, Set<string>>()
  /** Restored messages awaiting confirmation (settleUnconfirmed). */
  private unsettled = new Map<string, Set<string>>()
  /** The ids the server listed at its last attach, per tab. */
  private serverKnown = new Map<string, ReadonlySet<string>>()
  /** Earliest entry on disk. Older messages cannot be ruled out. */
  private diskFrom = new Map<string, number>()

  private readonly returns: PendingReturns
  constructor(private publish: (channel: string, ...args: unknown[]) => void,
    private entries: (tabId: string) => readonly QueueEntry[] = () => [],
    private storage?: SubmissionStorage,
    limits: WindowLimits = DEFAULT_WINDOW_LIMITS, returned?: Returned) {
    this.returns = new PendingReturns(returned)
    // A native UUID still owns its transcript row after the receipt is evicted.
    // Keep that evidence in the same bounded, durable ledger as text matches.
    this.submissions = new SubmissionWindow(limits, (tabId, uuid) => {
      this.consumedQueueRows.remember(tabId, [{ entry: { type: 'user', uuid } }])
    })
    this.questions = new QuestionLedger((requestId, tabId, kind) => this.publish('workspace:question-resolved', requestId, tabId, kind))
  }

  /** Restore the duplicate barrier first. Await the transcript before showing uncertain receipts. */
  restore(tabIds: Set<string>, options?: { awaitDisk?: boolean }): Array<{ tabId: string; draft: DraftRef }> {
    const state = this.storage?.load()
    for (const [tabId, rows] of state?.consumedRows ?? []) if (tabIds.has(tabId)) this.consumedQueueRows.set(tabId, new Set(rows))
    if (state?.submissions.length) for (const id of tabIds) this.returns.track(id)
    const sent: Array<{ tabId: string; draft: DraftRef }> = []
    for (const item of state?.submissions ?? []) {
      if (!tabIds.has(item.tabId)) continue
      if (item.draft) sent.push({ tabId: item.tabId, draft: item.draft })
      const receipt = { ...item.receipt, cancelable: false }
      reconcileReturn(receipt, this.returns.get(item.tabId)?.lookup(receipt.id))
      receipt.createdAt ??= receipt.fallbackQueue?.enqueuedAt
      const uncertain = !receipt.committed && receipt.state !== 'cancelled' && !receipt.fallbackQueue?.consumed
      if (uncertain) Object.assign(receipt, endSubmission(receipt, { end: 'unconfirmed',
        warning: 'Workspace host restarted; delivery is uncertain. This message will not be sent again automatically.' }))
      this.submissions.add(item.tabId, receipt.id, receipt, item.digest, item.bytes, item.draft, item.source)
      if (uncertain && !receipt.fallbackQueue?.dismissed) trackPending(this.unsettled, item.tabId, receipt.id)
      if (uncertain && options?.awaitDisk) trackPending(this.awaitingDisk, item.tabId, receipt.id)
    }
    // Finished messages whose receipts were dropped still block a replay.
    this.submissions.restoreDropped((state?.settled ?? []).filter(([tabId]) => tabIds.has(tabId)))
    // After the caller has cleared the returned drafts (a draft still holding a
    // message must be emptied before an unsent one is given back into it).
    if (!options?.awaitDisk) queueMicrotask(() => { for (const tabId of tabIds) this.settleUnconfirmed(tabId) })
    return sent
  }

  /** A restored message without a confirmation is settled by what is known
   *  of it, never by sending it again. Once the transcript on disk is read and
   *  the server has listed what it tracks: the transcript or the server has it
   *  -> it was delivered (its row settles from them); neither has it -> it
   *  never left, so it is refused like any unsent message: the text goes back
   *  into the input, once, and the row goes. Until then it stays unconfirmed. */
  private settleUnconfirmed(tabId: string): void {
    const known = this.serverKnown.get(tabId)
    const ids = this.unsettled.get(tabId)
    if (!known || !ids || this.awaitsDisk(tabId)) return
    this.reconcileTranscript(tabId, this.entries(tabId))
    let refused = false
    this.unsettled.delete(tabId)
    for (const id of ids) {
      const held = this.submissions.get(tabId, id)
      if (!held || held.receipt.committed || held.receipt.state !== 'uncertain' || known.has(held.id)) continue
      // Sent before the part of the transcript that was read: it stays unconfirmed.
      if ((held.receipt.createdAt ?? 0) < (this.diskFrom.get(tabId) ?? -Infinity)) continue
      this.publish('session:submission', tabId, endSubmission({ id: held.id, text: held.receipt.text },
        { end: 'returned', warning: NEVER_SENT_WARNING, restore: held.source }))
      if (!held.receipt.kept) this.submissions.retire(held)
      refused = true
    }
    // Written at once: a second restart must not give the text back again.
    if (refused) this.save()
  }

  /** Restored messages of this tab wait for the server's list (its chat has
   *  not attached since the restart): the embedder attaches it to settle them. */
  awaitsServer(tabId: string): boolean {
    return !this.serverKnown.has(tabId) && this.unsettled.has(tabId)
  }

  awaitsDisk(tabId: string): boolean {
    return this.awaitingDisk.has(tabId)
  }

  /** Only receipts absent from the local transcript remain uncertain. */
  settleRestored(tabId: string, entries: readonly QueueEntry[]): void {
    const ids = this.awaitingDisk.get(tabId)
    if (!ids) return
    this.awaitingDisk.delete(tabId)
    let earliest = Infinity
    for (const entry of entries) {
      const time = Date.parse(String(entry.timestamp ?? ''))
      if (time < earliest) earliest = time
    }
    if (Number.isFinite(earliest)) this.diskFrom.set(tabId, earliest)
    this.reconcileCommitted(tabId, entries)
    this.reconcileTranscript(tabId, entries)
    for (const id of ids) {
      const held = this.submissions.get(tabId, id)
      if (held && !held.receipt.committed) this.changed(held)
    }
    this.persist()
    this.settleUnconfirmed(tabId)
  }

  /** Retry one failed batch while idle. Explicit flush still retries on shutdown. */
  private persist(retry = false): void {
    if (!this.storage || this.persistTimer) return
    this.persistTimer = setTimeout(() => { if (!this.save() && !retry) this.persist(true) }, retry ? 1_000 : PERSIST_DELAY_MS)
    this.persistTimer.unref?.()
  }

  flush(): void {
    if (this.persistTimer || this.storageFailed) this.save()
  }

  /** A failed write retains pending returns until the next successful write. */
  private save(): boolean {
    clearTimeout(this.persistTimer)
    this.persistTimer = undefined
    if (!this.storage) return true
    try {
      const submissions = [...this.submissions.all()].filter(held => held.digest !== undefined).map(held =>
        ({ tabId: held.tabId, digest: held.digest!, bytes: held.bytes, receipt: held.receipt as SubmissionUpdate & { text: string },
          ...(held.draft ? { draft: held.draft } : {}), ...(held.source ? { source: held.source } : {}) }))
      this.storage.save({ submissions, consumedRows: this.consumedQueueRows.snapshot(),
        settled: this.submissions.droppedIdentities() })
    } catch {
      if (!this.storageFailed) console.warn('Could not persist workspace submission state; new submissions are refused until it can be saved')
      this.storageFailed = true
      return false
    }
    if (this.storageFailed) console.warn('Workspace submission state saved again; submissions accepted')
    this.returns.saved()
    this.storageFailed = false
    return true
  }

  /** False suppresses an obsolete receipt in live views as well as snapshots. */
  observe(frame: HostFrame, drafts?: { observe(frame: HostFrame): void }): false | void {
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
      // Returning a refusal can synchronously publish a kept-draft notice.
      if (drafts && args[1].rejected) {
        drafts.observe(frame)
        held = this.submissions.get(args[0], args[1].id)
      }
      const pending = this.awaitingDisk.get(args[0])
      if (pending?.delete(args[1].id) && pending.size === 0) this.awaitingDisk.delete(args[0])
      const previous = held?.receipt
      const receipt: Receipt = { ...previous, ...args[1] }
      // Late server frames cannot undo a local refusal or replace the original text.
      if (previous?.kept !== undefined && args[1].kept === undefined) return false
      const identity = previous?.text
      if (typeof identity === 'string') receipt.text = identity
      if (previous?.committed) receipt.committed = true
      receipt.fallbackQueue = mergeFallbackQueue(previous?.fallbackQueue, args[1].fallbackQueue)
      consumeCommitted(receipt)
      if (receipt.rejected && !receipt.kept) reconcileReturn(receipt, this.returns.track(args[0])?.lookup(receipt.id))
      if (held) this.submissions.update(held, receipt)
      else this.submissions.add(args[0], args[1].id, receipt)
      if (!receipt.committed && this.submissions.needsTranscript(args[0])) {
        const entries = this.entries(args[0])
        this.reconcileCommitted(args[0], entries)
        this.reconcileTranscript(args[0], entries)
      }
      if (receipt.kept !== undefined) this.save()
      else this.persist()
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
    if (channel === 'session:submission' && Array.isArray(args[1]?.known)) this.applyKnownSnapshot(args[0], new Set(args[1].known))
    if (channel === 'jsonl-entries' && Array.isArray(args[1]) && this.submissions.needsTranscript(args[0])) {
      this.reconcileCommitted(args[0], args[1])
      this.reconcileTranscript(args[0], args[1])
    }
    if (channel === 'session:submission' && typeof args[1]?.capable === 'boolean') this.latest.set(`submission-capability:${args[0]}`, frame)
    if (channel === 'mcp-activity' && args[1]?.requestId) {
      const key = `mcp:${args[0]}:${args[1].requestId}`
      if (args[1].status === 'pending') this.latest.set(key, frame)
      else this.latest.delete(key)
    }
    if (channel === 'tab:closed') this.forgetTab(args[0])
  }

  private reconcileCommitted(tabId: string, entries: readonly QueueEntry[]): void {
    const waiting = this.submissions.waitingForRows(tabId)
    if (!waiting || !entries.length) return
    const wanted = new Set<string>()
    for (const { receipt } of waiting) if (receipt.uuid && !receipt.committed) wanted.add(receipt.uuid)
    if (!wanted.size) return
    // Bound scratch space by outstanding submissions, never by transcript size.
    const found = new Set<string>()
    for (const { uuid } of entries) {
      if (uuid && wanted.has(uuid)) found.add(uuid)
      if (found.size === wanted.size) break
    }
    if (!found.size) return
    // Publish in submission order. Settling an earlier item can evict a later one.
    for (const held of this.submissions.of(tabId)) {
      const receipt = held.receipt
      if (!receipt.uuid || receipt.committed || !found.has(receipt.uuid)) continue
      if (this.submissions.get(tabId, held.id) !== held) continue
      receipt.committed = true
      this.changed(held)
    }
  }

  private pendingFor(tabId: string): SubmissionUpdate[] {
    return this.submissions.of(tabId).map(held => held.receipt)
  }

  /** A receipt changed in place: recount its window place, then tell every view. */
  private changed(held: Held): void {
    consumeCommitted(held.receipt)
    this.submissions.update(held, held.receipt)
    this.persist()
    this.publish('session:submission', held.tabId, held.receipt)
  }

  private claimedRows(receipts: SubmissionUpdate[], used: Set<string>): Set<string> {
    const claimed = new Set(used)
    for (const receipt of receipts) if (receipt.uuid) claimed.add(`uuid:${receipt.uuid}`)
    return claimed
  }
  /** One transcript cursor for lost receipts and terminal sends in submission order. */
  private reconcileTranscript(tabId: string, entries: readonly QueueEntry[]): void {
    if (!entries.length || !this.awaitingText(tabId)) return
    const receipts = this.pendingFor(tabId)
    const used = this.consumedQueueRows.get(tabId) ?? new Set<string>()
    const matches = matchReceiptsToTranscript(receipts, entries, this.claimedRows(receipts, used), 'host')
    if (!matches.length) return
    // Settling one receipt may evict a dismissed match. Its row stays claimed.
    this.consumedQueueRows.remember(tabId, matches)
    for (const { id } of matches) {
      const held = this.submissions.get(tabId, id)
      if (!held) continue
      if (held.receipt.state === 'fallback')
        held.receipt.fallbackQueue = { ...held.receipt.fallbackQueue!, consumed: true }
      else held.receipt.committed = true
      this.changed(held)
    }
  }

  /** Reattach snapshot: pending receipts the server process does not track
   *  will never be updated again; stop offering Cancel for them. */
  private applyKnownSnapshot(tabId: string, known: ReadonlySet<string>): void {
    const lost = this.pendingFor(tabId).filter(receipt => lostAfterSnapshot(receipt, known))
    for (const receipt of lost) {
      Object.assign(receipt, endSubmission(receipt, { end: 'unconfirmed', warning: LOST_RECEIPT_WARNING }))
      this.changed(this.submissions.get(tabId, receipt.id)!)
    }
    if (this.awaitingText(tabId)) this.reconcileTranscript(tabId, this.entries(tabId))
    this.serverKnown.set(tabId, known)
    this.settleUnconfirmed(tabId)
  }
  /** Return the unsent draft without retaining a receipt. */
  private refuse(args: unknown[], warning: string): void {
    this.publish('session:submission', args[0], endSubmission({ id: args[2] as string, text: args[1] as string },
      { end: 'returned', warning, restore: args[3] && typeof args[3] === 'object' ? args[3] as WorkspaceDraft : undefined }))
    const echoed = this.submissions.get(args[0] as string, args[2] as string)
    if (echoed) this.submissions.remove(echoed) // nothing of a refused send stays in memory
  }

  /** Return a draft sent to a closed or unrestored chat. */
  refuseForMissingChat(args: unknown[]): void {
    if (typeof args[0] !== 'string' || typeof args[1] !== 'string' || typeof args[2] !== 'string') return
    this.refuse(args, CHAT_MISSING_WARNING)
  }

  /** Called once at host ingress. Never re-send accepted submissions on attach. */
  accept(frame: ClientFrame, draft?: DraftRef): boolean {
    if (frame.kind === 'invoke' && frame.channel === 'workspace:queue-dismiss') {
      const [tabId, ids] = frame.args
      if (typeof tabId !== 'string' || !Array.isArray(ids) || ids.length > 256 ||
          ids.some(id => typeof id !== 'string' || !id || id.length > 1024)) throw new Error('Expected queue item IDs')
      this.dismissQueue(tabId, ids)
      return true
    }
    if (frame.kind !== 'send') return true
    const { channel, args } = frame
    if ((channel === 'session:interrupt' || channel === 'session:escape') && typeof args[0] === 'string' && Array.isArray(args[1])) {
      this.dismissQueue(args[0], args[1].filter((id: unknown) => typeof id === 'string'))
      if (args[1].length) { this.returns.track(args[0]); this.flush() }
    }
    if (channel === 'pty-submit-text' && typeof args[0] === 'string' && typeof args[1] === 'string' && typeof args[2] === 'string') {
      if (!args[2] || args[2].length > 1024) throw new Error('Expected a submission identity')
      const digest = createHash('sha256').update(args[1]).digest('hex')
      const prior = this.submissions.identity(args[0], args[2])
      if (prior !== undefined) {
        if (prior !== digest) throw new Error('Submission identity already used for different text')
        return false
      }
      // Only messages still on their way hold a place. When the window is
      // full the send is refused before it goes anywhere: the text returns
      // to the sender's input, and nothing of it stays here.
      const bytes = Buffer.byteLength(args[1])
      const refuse = (warning: string) => { this.refuse(args, warning) }
      const source = sentDraft(args[3])
      if (!this.submissions.hasRoom(bytes + (source ? Buffer.byteLength(source.text) : 0))) {
        refuse(WINDOW_FULL_WARNING)
        return false
      }
      const now = Date.now()
      const receipt: SubmissionUpdate = { id: args[2], text: args[1], state: 'queued', cancelable: true, createdAt: now,
        fallbackQueue: { afterOrd: queueWatermark(this.entries(args[0])), enqueuedAt: now } }
      const held = this.submissions.add(args[0], args[2], receipt, digest, bytes, draft, source)
      // Persist the duplicate barrier before dispatch. A failed save returns the draft.
      if (!this.save()) {
        this.submissions.remove(held) // the refusal is this identity's first receipt
        refuse(STORAGE_REFUSED_WARNING)
        return false
      }
      this.publish('session:submission', args[0], receipt)
    }
    return this.questions.answer(channel, args)
  }

  private dismissQueue(tabId: string, ids: string[]): void {
    for (const id of new Set(ids)) {
      const held = this.submissions.get(tabId, id)
      const receipt = held?.receipt
      if (!held || !receipt?.fallbackQueue || receipt.fallbackQueue.consumed || receipt.fallbackQueue.dismissed) continue
      // Это сброс отображаемой очереди, не подтверждение отмены доставки CLI.
      receipt.fallbackQueue = { ...receipt.fallbackQueue, dismissed: true }
      this.changed(held)
    }
  }

  /** The chat moved to the other agent: the previous CLI is gone with what it
   *  had queued, and the replay re-tags positions, so rows that answered these
   *  items can no longer be matched. Every page drops them from its queue. */
  private endQueueOnEngineSwitch(tabId: string): void {
    this.consumedQueueRows.delete(tabId)
    const pending = this.submissions.of(tabId).filter(({ receipt }) => receipt.state === 'fallback' && receipt.fallbackQueue &&
        !receipt.fallbackQueue.consumed && !receipt.fallbackQueue.dismissed)
    for (const held of pending) {
      held.receipt.fallbackQueue = { ...held.receipt.fallbackQueue!, dismissed: true }
      this.changed(held)
    }
  }

  private awaitingText(tabId: string): boolean {
    const waiting = this.submissions.waitingForRows(tabId)
    if (waiting) for (const held of waiting) if (needsTextMatch(held.receipt, 'host')) return true
    return false
  }

  private forgetTab(tabId: unknown): void {
    this.consumedQueueRows.delete(String(tabId))
    this.engines.delete(String(tabId))
    this.awaitingDisk.delete(String(tabId))
    this.unsettled.delete(String(tabId))
    this.serverKnown.delete(String(tabId))
    this.diskFrom.delete(String(tabId))
    for (const [key, frame] of this.latest) if ((frame.args as unknown[])?.[0] === tabId && !GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.returns.delete(String(tabId))
    this.questions.forgetTab(tabId)
    this.submissions.forgetTab(String(tabId))
    this.persist()
  }

  forgetSessions(): void {
    this.questions.forgetSessions()
    this.engines.clear()
    for (const [key, frame] of this.latest) if (key === 'tree-update' || !GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.returns.clear()
    this.submissions.clear()
    this.awaitingDisk.clear()
    this.unsettled.clear()
    this.serverKnown.clear()
    this.diskFrom.clear()
    this.consumedQueueRows.clear()
    this.persist()
  }

  /** undefined for an ordinary receipt, null once the user resolved it. */
  keptDraft(tabId: string, id: string): WorkspaceDraft | null | undefined {
    const held = this.submissions.get(tabId, id)
    const kept = held?.receipt.kept
    return kept ? this.submissionDraft(tabId, id) : kept
  }

  openQuestions(): HostFrame[] { return this.questions.open() }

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
      if (!this.awaitingDisk.get(tabId)?.has(receipt.id))
        frames.push({ kind: 'event', channel: 'session:submission', args: [tabId, { ...receipt, snapshot: true }] })
    }
    return only ? frames : frames.concat(this.questions.open())
  }
}
