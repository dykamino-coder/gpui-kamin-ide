import type { ClientFrame, HostFrame } from './protocol.js'
import { createHash } from 'node:crypto'
import type { SubmissionStorage } from './submission-state.js'
import { DEFAULT_WINDOW_LIMITS, SubmissionWindow, type DraftRef, type Held, type Receipt, type SentDraft, type WindowLimits } from './submission-window.js'
import { QuestionLedger } from '../../webview/shared/question-ledger.js'
import { withoutBridgeContext } from '../../webview/shared/bridge-context.js'
import { draftOf, type WorkspaceDraft } from '../../webview/shared/workspace-draft.js'
import { LOST_RECEIPT_WARNING, lostAfterSnapshot, matchReceiptsToTranscript, matchSubmissionQueue, mergeFallbackQueue, queueRowIdentity, queueWatermark, type QueueEntry, type SubmissionUpdate } from '../../webview/shared/submission-queue.js'

const awaitKey = (tabId: string, id: string): string => `${tabId}\u0000${id}`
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
  /** Pending question cards, kept until the recipient's receipt (the same
   *  ledger the KaminIDE host keeps). */
  private questions: QuestionLedger
  /** Submissions by tab and id; its accept budget counts unfinished ones only. */
  private submissions: SubmissionWindow
  private persistTimer: ReturnType<typeof setTimeout> | undefined
  private consumedQueueRows = new Map<string, Set<string>>()
  private engines = new Map<string, string>()
  private storageFailed = false
  /** Restored receipts not yet checked against the transcript on disk. */
  private awaitingDisk = new Set<string>()
  /** Restored messages without a confirmation, not settled yet: each is
   *  settled once by what is known of it (settleUnconfirmed). */
  private unsettled = new Set<string>()
  /** The ids the server listed at its last attach, per tab. */
  private serverKnown = new Map<string, ReadonlySet<string>>()
  /** Per tab, the time the transcript read from disk starts at: a message
   *  older than that cannot be found in it, so its absence proves nothing. */
  private diskFrom = new Map<string, number>()

  constructor(private publish: (channel: string, ...args: unknown[]) => void,
    private entries: (tabId: string) => readonly QueueEntry[] = () => [],
    private storage?: SubmissionStorage,
    limits: WindowLimits = DEFAULT_WINDOW_LIMITS) {
    this.submissions = new SubmissionWindow(limits)
    this.questions = new QuestionLedger((requestId, tabId, kind) => this.publish('workspace:question-resolved', requestId, tabId, kind))
  }

  /** Brings back the state of these tabs. Returns the composer drafts their
   *  accepted messages were sent from: a draft still holding one of them was
   *  not cleared before the host stopped, and the ledger wins over it.
   *  `awaitDisk`: the embedder will settle these tabs against the transcript it
   *  keeps on disk (`settleRestored`); until then their uncertain receipts are
   *  shown to no view. They still bar a second delivery. */
  restore(tabIds: Set<string>, options?: { awaitDisk?: boolean }): Array<{ tabId: string; draft: DraftRef }> {
    const state = this.storage?.load()
    const sent: Array<{ tabId: string; draft: DraftRef }> = []
    for (const item of state?.submissions ?? []) {
      if (!tabIds.has(item.tabId)) continue
      if (item.draft) sent.push({ tabId: item.tabId, draft: item.draft })
      const receipt = { ...item.receipt, cancelable: false }
      // Its own time, so the restored row stays where it was sent (a record
      // from before receipts carried one: the time it was queued).
      receipt.createdAt ??= receipt.fallbackQueue?.enqueuedAt
      const uncertain = !receipt.committed && receipt.state !== 'cancelled' && !receipt.fallbackQueue?.consumed
      if (uncertain) {
        receipt.state = 'uncertain'
        receipt.warning = 'Workspace host restarted; delivery is uncertain. This message will not be sent again automatically.'
      }
      this.submissions.add(item.tabId, receipt.id, receipt, item.digest, item.bytes, item.draft, item.source)
      if (uncertain) this.unsettled.add(awaitKey(item.tabId, receipt.id))
      if (uncertain && options?.awaitDisk) this.awaitingDisk.add(awaitKey(item.tabId, receipt.id))
    }
    for (const [tabId, rows] of state?.consumedRows ?? []) if (tabIds.has(tabId)) this.consumedQueueRows.set(tabId, new Set(rows))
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
    const prefix = awaitKey(tabId, '')
    if (!known || [...this.awaitingDisk].some(key => key.startsWith(prefix))) return
    if (![...this.unsettled].some(key => key.startsWith(prefix))) return
    this.reconcileTranscript(tabId, this.entries(tabId))
    let refused = false
    for (const key of [...this.unsettled]) {
      if (!key.startsWith(prefix)) continue
      this.unsettled.delete(key)
      const held = this.submissions.get(tabId, key.slice(prefix.length))
      if (!held || held.receipt.committed || held.receipt.state !== 'uncertain' || known.has(held.id)) continue
      // Sent before the part of the transcript that was read: it stays unconfirmed.
      if ((held.receipt.createdAt ?? 0) < (this.diskFrom.get(tabId) ?? -Infinity)) continue
      this.publish('session:submission', tabId, { id: held.id, text: held.receipt.text, state: 'cancelled', rejected: true,
        cancelable: false, warning: NEVER_SENT_WARNING, ...(held.source ? { restore: held.source } : {}) })
      this.submissions.retire(held)
      refused = true
    }
    // Written at once: a second restart must not give the text back again.
    if (refused) this.save()
  }

  /** Restored messages of this tab wait for the server's list (its chat has
   *  not attached since the restart): the embedder attaches it to settle them. */
  awaitsServer(tabId: string): boolean {
    const prefix = awaitKey(tabId, '')
    return !this.serverKnown.has(tabId) && [...this.unsettled].some(key => key.startsWith(prefix))
  }

  /** The restored receipts of a tab meet the transcript the embedder keeps on
   *  disk: what it shows is settled as it would be by a replay, and only what
   *  it does not show is then shown as uncertain. */
  settleRestored(tabId: string, entries: readonly QueueEntry[]): void {
    const ids = [...this.awaitingDisk].filter(key => key.startsWith(awaitKey(tabId, ''))).map(key => key.slice(awaitKey(tabId, '').length))
    if (!ids.length) return
    for (const id of ids) this.awaitingDisk.delete(awaitKey(tabId, id))
    const times = entries.map(entry => Date.parse(String(entry.timestamp ?? ''))).filter(Number.isFinite)
    if (times.length) this.diskFrom.set(tabId, Math.min(...times))
    this.reconcileCommitted(tabId, entries)
    this.reconcileFallback(tabId, entries)
    this.reconcileTranscript(tabId, entries)
    for (const id of ids) {
      const held = this.submissions.get(tabId, id)
      if (held && !held.receipt.committed) this.changed(held)
    }
    this.persist()
    this.settleUnconfirmed(tabId)
  }

  /** A status change: written with the others of its burst. A crash before
   *  that write loses only detail a restart marks uncertain anyway (the
   *  identity barrier of every accepted submission reached disk before its
   *  dispatch). */
  private persist(): void {
    if (!this.storage || this.persistTimer) return
    this.persistTimer = setTimeout(() => { this.persistTimer = undefined; this.save() }, PERSIST_DELAY_MS)
    this.persistTimer.unref?.()
  }

  /** Writes what is pending now (shutdown, tests). */
  flush(): void {
    if (this.persistTimer) this.save()
  }

  /** Writes the whole state now; false when storage refused it. A refused
   *  write is retried by the next one; nothing stays blocked by it. */
  private save(): boolean {
    clearTimeout(this.persistTimer)
    this.persistTimer = undefined
    if (!this.storage) return true
    try {
      const submissions = [...this.submissions.all()].filter(held => held.digest !== undefined).map(held =>
        ({ tabId: held.tabId, digest: held.digest!, bytes: held.bytes, receipt: held.receipt as SubmissionUpdate & { text: string },
          ...(held.draft ? { draft: held.draft } : {}), ...(held.source ? { source: held.source } : {}) }))
      this.storage.save({ submissions, consumedRows: [...this.consumedQueueRows].map(([tab, rows]) => [tab, [...rows]]),
        settled: this.submissions.droppedIdentities() })
    } catch {
      if (!this.storageFailed) console.warn('Could not persist workspace submission state; new submissions are refused until it can be saved')
      this.storageFailed = true
      return false
    }
    if (this.storageFailed) console.warn('Workspace submission state saved again; submissions accepted')
    this.storageFailed = false
    return true
  }

  observe(frame: HostFrame): void {
    if (frame.kind !== 'event' || typeof frame.channel !== 'string' || !Array.isArray(frame.args)) return
    const { channel, args } = frame
    if (GLOBAL_EVENTS.has(channel)) this.latest.set(channel, frame)
    if (TAB_EVENTS.has(channel)) this.latest.set(`${channel}:${args[0]}`, frame)
    this.questions.observe(channel, args)
    if (channel === 'session:submission' && args[1]?.id) {
      // Views have now been told about it: it is no longer kept from them.
      this.awaitingDisk.delete(awaitKey(String(args[0]), String(args[1].id)))
      const held = this.submissions.get(args[0], args[1].id)
      const previous = held?.receipt
      const receipt: Receipt = { ...previous, ...args[1] }
      // The text is the submission's identity (persisted with its digest).
      // A server may report the engine's input instead — the user's text plus
      // a hidden history block after an engine switch — and that must not
      // replace what the user sent.
      const identity = previous?.text
      if (typeof identity === 'string') receipt.text = identity
      if (previous?.committed) receipt.committed = true
      receipt.fallbackQueue = mergeFallbackQueue(previous?.fallbackQueue, args[1].fallbackQueue)
      // The server saw the CLI complete this terminal command (SessionStart after
      // /resume, /clear, /compact); no transcript row will ever show it.
      if (receipt.state === 'fallback' && receipt.committed && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)
        receipt.fallbackQueue = { ...receipt.fallbackQueue, consumed: true }
      if (held) this.submissions.update(held, receipt)
      else this.submissions.add(args[0], args[1].id, receipt)
      if (!receipt.committed) this.reconcileCommitted(args[0], this.entries(args[0]))
      if (args[1].state === 'fallback') this.reconcileFallback(args[0], this.entries(args[0]))
      if (!receipt.committed) this.reconcileTranscript(args[0], this.entries(args[0]))
      this.persist()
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
    if (channel === 'jsonl-entries' && Array.isArray(args[1])) {
      this.reconcileCommitted(args[0], args[1])
      this.reconcileFallback(args[0], args[1])
      if (this.reconcileTranscript(args[0], args[1])) this.persist()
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
    const uuids = new Set(entries.map(entry => entry.uuid).filter(Boolean))
    if (!uuids.size) return
    for (const held of this.submissions.of(tabId)) {
      const receipt = held.receipt
      if (!receipt.uuid || receipt.committed || !uuids.has(receipt.uuid)) continue
      // Commit before broadcasting: the process-owned observer sees this event
      // recursively, and replicas may receive it before the original receipt.
      receipt.committed = true
      this.changed(held)
    }
  }

  private pendingFor(tabId: string): SubmissionUpdate[] {
    return this.submissions.of(tabId).map(held => held.receipt)
  }

  /** A receipt changed in place: recount its window place, then tell every view. */
  private changed(held: Held): void {
    this.submissions.update(held, held.receipt)
    this.publish('session:submission', held.tabId, held.receipt)
  }

  private heldReceipt(tabId: string, receipt: SubmissionUpdate): Held | undefined {
    return this.submissions.get(tabId, receipt.id)
  }

  /** Receipts the server can no longer settle (restart, lost read receipt,
   *  host restore) are committed by the prompt the CLI wrote after them. */
  private reconcileTranscript(tabId: string, entries: readonly QueueEntry[]): boolean {
    const receipts = this.pendingFor(tabId)
    if (!entries.length || !receipts.some(receipt => !receipt.committed && !receipt.uuid)) return false
    const used = this.consumedQueueRows.get(tabId) ?? new Set<string>()
    // Rows a stored UUID already claims stay out of the match, but are not persisted.
    const claimed = new Set(used)
    for (const receipt of receipts) if (receipt.uuid) claimed.add(`uuid:${receipt.uuid}`)
    const matches = matchReceiptsToTranscript(receipts.map(receipt => ({ ...receipt,
      afterOrd: receipt.fallbackQueue?.afterOrd ?? -1 })), entries, claimed)
    if (!matches.length) return false
    this.consumedQueueRows.set(tabId, used)
    for (const { id, entry } of matches) {
      const identity = queueRowIdentity(entry)
      if (identity) used.add(identity)
      const held = this.submissions.get(tabId, id)!
      held.receipt.committed = true // before publish: the observer sees it recursively
      this.changed(held)
    }
    return true
  }

  /** Reattach snapshot: pending receipts the server process does not track
   *  will never be updated again; stop offering Cancel for them. */
  private applyKnownSnapshot(tabId: string, known: ReadonlySet<string>): void {
    const lost = this.pendingFor(tabId).filter(receipt => lostAfterSnapshot(receipt, known))
    for (const receipt of lost) {
      Object.assign(receipt, { state: 'uncertain', cancelable: false, warning: LOST_RECEIPT_WARNING })
      this.changed(this.heldReceipt(tabId, receipt)!)
    }
    if (this.reconcileTranscript(tabId, this.entries(tabId)) || lost.length) this.persist()
    this.serverKnown.set(tabId, known)
    this.settleUnconfirmed(tabId)
  }
  /** A message refused before it goes anywhere: its text (and the composer
   *  draft it was sent from) goes back to the sender's input, and nothing of it
   *  stays here. */
  private refuse(args: unknown[], warning: string): void {
    this.publish('session:submission', args[0], { id: args[2], text: args[1],
      state: 'cancelled', rejected: true, cancelable: false, warning,
      ...(args[3] && typeof args[3] === 'object' ? { restore: args[3] } : {}) })
    const echoed = this.submissions.get(args[0] as string, args[2] as string)
    if (echoed) this.submissions.remove(echoed) // nothing of a refused send stays in memory
  }

  /** A message for a chat this host does not have (closed, or not restored
   *  yet): it cannot be filed or delivered, so it is refused with its text
   *  given back rather than dropped. */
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
      if (!this.submissions.hasRoom(bytes)) {
        refuse(WINDOW_FULL_WARNING)
        return false
      }
      const now = Date.now()
      const receipt: SubmissionUpdate = { id: args[2], text: args[1], state: 'queued', cancelable: true, createdAt: now,
        fallbackQueue: { afterOrd: queueWatermark(this.entries(args[0])), enqueuedAt: now } }
      const held = this.submissions.add(args[0], args[2], receipt, digest, bytes, draft, sentDraft(args[3]))
      // The duplicate barrier must reach disk BEFORE handler dispatch. Without
      // it the message is not sent: the user sees why, gets the text back in
      // the input, and the next send retries the save (no restart needed).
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
    if (pending.length) this.persist()
  }

  private reconcileFallback(tabId: string, entries: readonly QueueEntry[]): void {
    const pending = this.submissions.of(tabId).map(held => held.receipt)
      .filter(receipt => receipt.state === 'fallback' && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)
    const used = this.consumedQueueRows.get(tabId) ?? new Set<string>()
    const matches = matchSubmissionQueue(pending.map(receipt => ({ id: receipt.id, content: receipt.text ?? '',
      afterOrd: receipt.fallbackQueue!.afterOrd, enqueuedAt: receipt.fallbackQueue!.enqueuedAt })), entries, used)
    if (!matches.length) return
    this.consumedQueueRows.set(tabId, used)
    for (const { item, entry } of matches) {
      const identity = queueRowIdentity(entry)
      if (identity) used.add(identity)
      const held = this.submissions.get(tabId, item.id)!
      // Публикация проходит через observer повторно; committed marker ставится
      // до неё, чтобы sync и рекурсивный broadcast не воскресили legacy queue.
      held.receipt.fallbackQueue = { ...held.receipt.fallbackQueue!, consumed: true }
      this.changed(held)
    }
  }

  private forgetTab(tabId: unknown): void {
    this.consumedQueueRows.delete(String(tabId))
    this.engines.delete(String(tabId))
    for (const key of this.awaitingDisk) if (key.startsWith(awaitKey(String(tabId), ''))) this.awaitingDisk.delete(key)
    for (const key of this.unsettled) if (key.startsWith(awaitKey(String(tabId), ''))) this.unsettled.delete(key)
    this.serverKnown.delete(String(tabId))
    this.diskFrom.delete(String(tabId))
    for (const [key, frame] of this.latest) if ((frame.args as unknown[])?.[0] === tabId && !GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.questions.forgetTab(tabId)
    this.submissions.forgetTab(String(tabId))
    this.persist()
  }

  forgetSessions(): void {
    this.questions.forgetAll()
    for (const [key, frame] of this.latest) if (!GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.submissions.clear()
    this.awaitingDisk.clear()
    this.unsettled.clear()
    this.serverKnown.clear()
    this.diskFrom.clear()
    this.consumedQueueRows.clear()
    this.persist()
  }

  /** The question cards still waiting for an answer, oldest first. */
  openQuestions(): HostFrame[] {
    return this.questions.open()
  }

  /** A message's whole draft by id: views get only a preview of a long one
   *  and ask for the rest when the user edits or takes it back. */
  submissionDraft(tabId: string, id: string): WorkspaceDraft | undefined {
    const receipt = this.submissions.get(tabId, id)?.receipt as (Receipt & { restore?: unknown }) | undefined
    if (!receipt) return undefined
    const restored = draftOf(receipt.restore)
    if (restored && !restored.unrestored.length) return restored.draft
    return typeof receipt.text === 'string' ? { text: withoutBridgeContext(receipt.text), attachments: [] } : undefined
  }

  snapshot(): HostFrame[] {
    const receipts: HostFrame[] = [...this.submissions.all()]
      .filter(held => !this.awaitingDisk.has(awaitKey(held.tabId, held.receipt.id)))
      .map(held => ({ kind: 'event', channel: 'session:submission', args: [held.tabId, held.receipt] }))
    const open: HostFrame[] = this.questions.open()
    return [...this.latest.values(), ...receipts, ...open].map(frame =>
      frame.channel === 'session:submission' && Array.isArray(frame.args)
        ? { ...frame, args: [frame.args[0], { ...frame.args[1], snapshot: true }] }
        : frame)
  }
}
