import type { ClientFrame, HostFrame } from './protocol.js'
import { createHash } from 'node:crypto'
import type { SubmissionStorage } from './submission-state.js'
import { LOST_RECEIPT_WARNING, lostAfterSnapshot, matchReceiptsToTranscript, matchSubmissionQueue, mergeFallbackQueue, queueRowIdentity, queueWatermark, type QueueEntry, type SubmissionUpdate } from '../../webview/shared/submission-queue.js'

const TAB_EVENTS = new Set(['session:activity', 'session:usage', 'session:title', 'connection-state-changed'])
const GLOBAL_EVENTS = new Set(['tree-update', 'mcp-servers-changed', 'mcp-loading', 'mcp-ready', 'config-ready'])
const QUESTIONS = new Set(['permission-request', 'elicitation-request', 'ask-user-question', 'mcp-elicitation-request'])
/** Each answer channel names the question kind it answers and where its tab is. */
const ANSWERS: Record<string, { question: string; tabArg: number }> = {
  'permission-response': { question: 'permission-request', tabArg: 2 },
  'elicitation-response': { question: 'elicitation-request', tabArg: 3 },
  'ask-user-response': { question: 'ask-user-question', tabArg: 2 },
}
/** Receipts of the recipient: the question left it (answered, cancelled, unknown). */
const RECEIPTS: Record<string, string> = {
  'permission-resolved': 'permission-request',
  'elicitation-resolved': 'elicitation-request',
  'ask-user-resolved': 'ask-user-question',
}
type Question = { frame: HostFrame; kind: string; tabId: string | null; requestId: string; answered: boolean }
/** Receipt status changes are written together: one write per burst. */
export const PERSIST_DELAY_MS = 200
export const STORAGE_REFUSED_WARNING = 'Not sent: the workspace could not save this message first (check its disk space and permissions). ' +
  'Your text is back in the input; send it again once storage works.'

/** Host-owned presentation metadata. Transcripts and execution stay in the
 * shared ConnectionManager; this index never implements an agent handler. */
export class WorkspacePresentation {
  private latest = new Map<string, HostFrame>()
  /** Pending question cards, keyed by kind, tab and request id: ids of
   *  different sessions can repeat. Kept until the recipient's receipt. */
  private questions = new Map<string, Question>()
  private submissions = new Map<string, HostFrame>()
  /** Submission keys of each tab: a tab's batch never visits other tabs. */
  private byTab = new Map<string, Set<string>>()
  private persistTimer: ReturnType<typeof setTimeout> | undefined
  private accepted = new Map<string, { digest: string; bytes: number }>()
  private acceptedBytes = 0
  private consumedQueueRows = new Map<string, Set<string>>()
  private engines = new Map<string, string>()
  private storageFailed = false

  constructor(private publish: (channel: string, ...args: unknown[]) => void,
    private entries: (tabId: string) => readonly QueueEntry[] = () => [],
    private storage?: SubmissionStorage) {}

  restore(tabIds: Set<string>): void {
    const state = this.storage?.load()
    for (const item of state?.submissions ?? []) {
      if (!tabIds.has(item.tabId)) continue
      const receipt = { ...item.receipt, cancelable: false }
      if (!receipt.committed && receipt.state !== 'cancelled' && !receipt.fallbackQueue?.consumed) {
        receipt.state = 'uncertain'
        receipt.warning = 'Workspace host restarted; delivery is uncertain. This message will not be sent again automatically.'
      }
      const key = `${item.tabId}:${receipt.id}`
      this.accepted.set(key, { digest: item.digest, bytes: item.bytes })
      this.acceptedBytes += item.bytes
      this.setSubmission(item.tabId, key, { kind: 'event', channel: 'session:submission', args: [item.tabId, receipt] })
    }
    for (const [tabId, rows] of state?.consumedRows ?? []) if (tabIds.has(tabId)) this.consumedQueueRows.set(tabId, new Set(rows))
  }

  private setSubmission(tabId: string, key: string, frame: HostFrame): void {
    this.submissions.set(key, frame)
    let keys = this.byTab.get(tabId)
    if (!keys) this.byTab.set(tabId, keys = new Set())
    keys.add(key)
  }

  private deleteSubmission(tabId: string, key: string): void {
    this.submissions.delete(key)
    const keys = this.byTab.get(tabId)
    if (keys?.delete(key) && !keys.size) this.byTab.delete(tabId)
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
      this.storage.save({ submissions: [...this.accepted].map(([key, identity]) => {
        const [tabId, receipt] = this.submissions.get(key)!.args as [string, SubmissionUpdate & { text: string }]
        return { tabId, ...identity, receipt }
      }), consumedRows: [...this.consumedQueueRows].map(([tab, rows]) => [tab, [...rows]]) })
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
    if (QUESTIONS.has(channel)) {
      const global = channel === 'mcp-elicitation-request'
      const request = global ? args[0] : args[1]
      const tabId = global ? null : typeof args[0] === 'string' ? args[0] : null
      if (request && typeof request.requestId === 'string')
        this.questions.set(questionKey(channel, tabId, request.requestId),
          { frame, kind: channel, tabId, requestId: request.requestId, answered: false })
    }
    if (RECEIPTS[channel] && typeof args[1]?.requestId === 'string')
      this.resolve(questionKey(RECEIPTS[channel], typeof args[0] === 'string' ? args[0] : null, args[1].requestId))
    if (channel === 'session:submission' && args[1]?.id) {
      const key = `${args[0]}:${args[1].id}`
      const previous = this.submissions.get(key)?.args as unknown[] | undefined
      const receipt = { ...(previous?.[1] as SubmissionUpdate), ...args[1] }
      // The text is the submission's identity (persisted with its digest).
      // A server may report the engine's input instead — the user's text plus
      // a hidden history block after an engine switch — and that must not
      // replace what the user sent.
      const identity = (previous?.[1] as SubmissionUpdate | undefined)?.text
      if (typeof identity === 'string') receipt.text = identity
      if ((previous?.[1] as SubmissionUpdate)?.committed) receipt.committed = true
      receipt.fallbackQueue = mergeFallbackQueue((previous?.[1] as SubmissionUpdate)?.fallbackQueue, args[1].fallbackQueue)
      // The server saw the CLI complete this terminal command (SessionStart after
      // /resume, /clear, /compact); no transcript row will ever show it.
      if (receipt.state === 'fallback' && receipt.committed && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)
        receipt.fallbackQueue = { ...receipt.fallbackQueue, consumed: true }
      this.setSubmission(String(args[0]), key, { ...frame, args: [args[0], receipt] })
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
      else {
        this.latest.delete(key)
        if (['completed', 'denied'].includes(args[1].status))
          this.resolve(questionKey('permission-request', args[0], args[1].requestId))
      }
    }
    if (channel === 'tab:closed') this.forgetTab(args[0])
    if (channel === 'mcp-elicitation-resolved') this.resolve(questionKey('mcp-elicitation-request', null, args[0]))
  }

  private reconcileCommitted(tabId: string, entries: readonly QueueEntry[]): void {
    const uuids = new Set(entries.map(entry => entry.uuid).filter(Boolean))
    if (!uuids.size) return
    for (const receipt of this.pendingFor(tabId)) {
      if (!receipt.uuid || receipt.committed || !uuids.has(receipt.uuid)) continue
      // Commit before broadcasting: the process-owned observer sees this event
      // recursively, and replicas may receive it before the original receipt.
      receipt.committed = true
      this.publish('session:submission', tabId, receipt)
    }
  }

  private pendingFor(tabId: string): SubmissionUpdate[] {
    return [...this.byTab.get(tabId) ?? []].map(key => (this.submissions.get(key)!.args as [string, SubmissionUpdate])[1])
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
      const receipt = receipts.find(receipt => receipt.id === id)!
      receipt.committed = true // before publish: the observer sees it recursively
      this.publish('session:submission', tabId, receipt)
    }
    return true
  }

  /** Reattach snapshot: pending receipts the server process does not track
   *  will never be updated again; stop offering Cancel for them. */
  private applyKnownSnapshot(tabId: string, known: ReadonlySet<string>): void {
    const lost = this.pendingFor(tabId).filter(receipt => lostAfterSnapshot(receipt, known))
    for (const receipt of lost) {
      Object.assign(receipt, { state: 'uncertain', cancelable: false, warning: LOST_RECEIPT_WARNING })
      this.publish('session:submission', tabId, receipt)
    }
    if (this.reconcileTranscript(tabId, this.entries(tabId)) || lost.length) this.persist()
  }
  /** Called once at host ingress. Never re-send accepted submissions on attach. */
  accept(frame: ClientFrame): boolean {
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
      const key = `${args[0]}:${args[2]}`
      const digest = createHash('sha256').update(args[1]).digest('hex')
      const prior = this.accepted.get(key)
      if (prior !== undefined) {
        if (prior.digest !== digest) throw new Error('Submission identity already used for different text')
        return false
      }
      // Never evict an identity and then silently execute a duplicate. Bound
      // process memory by rejecting new identities at the limit instead.
      const bytes = Buffer.byteLength(args[1])
      if (this.accepted.size >= 10000 || this.acceptedBytes + bytes > 32 * 1024 * 1024) throw new Error('Submission limit reached; end a session before sending more')
      this.accepted.set(key, { digest, bytes })
      this.acceptedBytes += bytes
      const receipt: SubmissionUpdate = { id: args[2], text: args[1], state: 'queued', cancelable: true,
        fallbackQueue: { afterOrd: queueWatermark(this.entries(args[0])), enqueuedAt: Date.now() } }
      this.setSubmission(args[0], key, { kind: 'event', channel: 'session:submission', args: [args[0], receipt] })
      // The duplicate barrier must reach disk BEFORE handler dispatch. Without
      // it the message is not sent: the user sees why, gets the text back in
      // the input, and the next send retries the save (no restart needed).
      if (!this.save()) {
        this.accepted.delete(key)
        this.acceptedBytes -= bytes
        this.deleteSubmission(args[0], key) // the refusal is this identity's first receipt
        this.publish('session:submission', args[0], { id: args[2], text: args[1], state: 'cancelled', rejected: true,
          cancelable: false, warning: STORAGE_REFUSED_WARNING })
        this.deleteSubmission(args[0], key) // nothing of a refused send stays in memory
        return false
      }
      this.publish('session:submission', args[0], receipt)
    }
    if (ANSWERS[channel]) {
      const { question, tabArg } = ANSWERS[channel]
      return this.answer(question, typeof args[tabArg] === 'string' ? args[tabArg] : undefined, args[0])
    }
    if (channel.startsWith('mcp-elicitation-response:'))
      return this.answer('mcp-elicitation-request', null, channel.slice('mcp-elicitation-response:'.length))
    return true
  }

  private dismissQueue(tabId: string, ids: string[]): void {
    for (const id of new Set(ids)) {
      const receipt = (this.submissions.get(`${tabId}:${id}`)?.args as [string, SubmissionUpdate] | undefined)?.[1]
      if (!receipt?.fallbackQueue || receipt.fallbackQueue.consumed || receipt.fallbackQueue.dismissed) continue
      // Это сброс отображаемой очереди, не подтверждение отмены доставки CLI.
      receipt.fallbackQueue = { ...receipt.fallbackQueue, dismissed: true }
      this.publish('session:submission', tabId, receipt)
    }
  }

  /** The chat moved to the other agent: the previous CLI is gone with what it
   *  had queued, and the replay re-tags positions, so rows that answered these
   *  items can no longer be matched. Every page drops them from its queue. */
  private endQueueOnEngineSwitch(tabId: string): void {
    this.consumedQueueRows.delete(tabId)
    const pending = this.pendingFor(tabId).filter(receipt => receipt.state === 'fallback' && receipt.fallbackQueue &&
      !receipt.fallbackQueue.consumed && !receipt.fallbackQueue.dismissed)
    for (const receipt of pending) {
      receipt.fallbackQueue = { ...receipt.fallbackQueue!, dismissed: true }
      this.publish('session:submission', tabId, receipt)
    }
    if (pending.length) this.persist()
  }

  private reconcileFallback(tabId: string, entries: readonly QueueEntry[]): void {
    const pending = this.pendingFor(tabId)
      .filter(receipt => receipt.state === 'fallback' && receipt.fallbackQueue && !receipt.fallbackQueue.consumed)
    if (!pending.length) return
    const used = this.consumedQueueRows.get(tabId) ?? new Set<string>()
    const matches = matchSubmissionQueue(pending.map(receipt => ({ id: receipt.id, content: receipt.text ?? '',
      afterOrd: receipt.fallbackQueue!.afterOrd, enqueuedAt: receipt.fallbackQueue!.enqueuedAt })), entries, used)
    if (!matches.length) return
    this.consumedQueueRows.set(tabId, used)
    for (const { item, entry } of matches) {
      const identity = queueRowIdentity(entry)
      if (identity) used.add(identity)
      const receipt = pending.find(receipt => receipt.id === item.id)!
      // Публикация проходит через observer повторно; committed marker ставится
      // до неё, чтобы sync и рекурсивный broadcast не воскресили legacy queue.
      receipt.fallbackQueue = { ...receipt.fallbackQueue!, consumed: true }
      this.publish('session:submission', tabId, receipt)
    }
  }

  /** The first answer to a pending question goes to its recipient; the card
   *  stays (out of new snapshots) until the recipient's receipt. A repeated
   *  answer, from this page or another, is not forwarded. Without a tab (an
   *  older client) the answer belongs to the one question of that id. */
  private answer(kind: string, tabId: string | null | undefined, requestId: unknown): boolean {
    if (typeof requestId !== 'string') return false
    const question = tabId !== undefined ? this.questions.get(questionKey(kind, tabId, requestId))
      : [...this.questions.values()].find(q => q.kind === kind && q.requestId === requestId)
    if (!question || question.answered) return false
    question.answered = true
    return true
  }

  private resolve(key: string): boolean {
    const question = this.questions.get(key)
    if (!question) return false
    this.questions.delete(key)
    this.publish('workspace:question-resolved', question.requestId, question.tabId, question.kind)
    return true
  }

  private forgetTab(tabId: unknown): void {
    const rows = this.consumedQueueRows.delete(String(tabId))
    this.engines.delete(String(tabId))
    for (const [key, frame] of this.latest) if ((frame.args as unknown[])?.[0] === tabId && !GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    for (const [key, question] of this.questions) if (question.tabId === tabId) this.resolve(key)
    const id = String(tabId)
    for (const key of this.byTab.get(id) ?? []) {
      this.submissions.delete(key)
      const value = this.accepted.get(key)
      if (value) { this.acceptedBytes -= value.bytes; this.accepted.delete(key) }
    }
    if (this.byTab.delete(id) || rows) this.persist()
  }

  forgetSessions(): void {
    for (const id of [...this.questions.keys()]) this.resolve(id)
    for (const [key, frame] of this.latest) if (!GLOBAL_EVENTS.has(String(frame.channel))) this.latest.delete(key)
    this.submissions.clear()
    this.byTab.clear()
    this.accepted.clear()
    this.acceptedBytes = 0
    this.consumedQueueRows.clear()
    this.persist()
  }

  snapshot(): HostFrame[] {
    const open = [...this.questions.values()].filter(question => !question.answered).map(question => question.frame)
    return [...this.latest.values(), ...this.submissions.values(), ...open].map(frame =>
      frame.channel === 'session:submission' && Array.isArray(frame.args)
        ? { ...frame, args: [frame.args[0], { ...frame.args[1], snapshot: true }] }
        : frame)
  }
}

function questionKey(channel: string, tabId: unknown, requestId: string): string {
  return JSON.stringify([channel, typeof tabId === 'string' ? tabId : null, requestId])
}
