// A durable admission precedes every task's side effect. Offers are journal
// lookups, including after a server restart; an uncertain execution is never
// repeated. A result is saved before it enters the acknowledged transport.
import { DURABLE_RESULT_BYTES, EXECUTOR_LIMITS } from './mcp-pipeline.js'
import { ReceiptIndex, readReceipt, receiptKey, reservationBytes, type JournalStore, type Receipt as Entry } from './mcp-receipts.js'
import { utf8Length } from '../session/mcp-results.js'
import type { McpOutcome } from './mcp-types.js'

// lost: claimed by a process that is gone (the app was closed or restarted mid-run); its result can never come.
export type ExecutionClaim = { state: 'new' | 'running' | 'indeterminate' | 'lost' | 'acknowledged' } | { state: 'completed'; outcome: McpOutcome }

export class McpExecutorJournal {
  private tail: Promise<unknown> = Promise.resolve()
  private entries: ReceiptIndex
  private active = new Map<string, (() => void) | undefined>()
  private unsaved = new Map<string, McpOutcome>()
  private unreadable = new Set<string>()
  private loaded = false
  private identity?: string
  private readonly byteLength: (text: string) => number
  constructor(private store: JournalStore, private now = Date.now) {
    this.byteLength = store.byteLength ? (text) => store.byteLength!(text) : utf8Length
    this.entries = new ReceiptIndex(this.byteLength)
  }
  private key(owner: string, id: string): string { return receiptKey(this.store, owner, id) }
  private run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => { await this.load(); return work() })
    // Only the serialization tail handles rejection; every operation's caller
    // receives the error and retries without admitting a side effect.
    this.tail = result.catch(() => {})
    return result
  }
  private async load(): Promise<void> {
    if (this.loaded) return
    await this.store.open()
    let identity = await this.store.read('identity.json')
    if (identity === undefined) {
      await this.store.write('identity.json', JSON.stringify(this.store.uuid()), true)
      identity = await this.store.read('identity.json')
    }
    this.identity = JSON.parse(identity ?? 'null')
    if (typeof this.identity !== 'string' || !/^[a-f0-9-]{36}$/.test(this.identity)) throw new Error('Invalid MCP executor identity')
    for (const name of await this.store.list()) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      this.unreadable.add(name.slice(0, -5))
    }
    this.loaded = true
    await this.retryReads()
  }
  private async persist(key: string, entry: Entry, exclusive = false): Promise<boolean> {
    const json = JSON.stringify(entry)
    if (!await this.store.write(key + '.json', json, exclusive)) return false
    this.entries.set(key, entry, json)
    return true
  }
  private async retryReads(keys: Iterable<string> = this.unreadable): Promise<void> {
    // Limit in-flight payloads to eight receipts. Publish in directory order
    // even when a later file finishes first, without queuing the entire journal.
    const iterator = keys[Symbol.iterator]()
    for (;;) {
      const batch: string[] = []
      while (batch.length < 8) {
        const next = iterator.next()
        if (next.done) break
        batch.push(next.value)
      }
      if (!batch.length) return
      const reads = await Promise.all(batch.map(key => readReceipt(this.store, key, this.identity!)))
      for (const [i, key] of batch.entries()) {
        const value = reads[i]
        if (!value) { this.entries.delete(key); continue }
        this.entries.set(key, value.entry, value.json)
        this.unreadable.delete(key)
      }
    }
  }
  id(): Promise<string> { return this.run(async () => this.identity!) }
  private async lookup(key: string): Promise<ExecutionClaim | undefined> {
    if (this.unreadable.has(key)) {
      await this.retryReads([key])
      if (this.unreadable.has(key)) return { state: 'indeterminate' }
    }
    const pending = this.unsaved.get(key)
    if (pending) await this.saveOutcome(key, pending.taskOwner!, pending.requestId, pending)
    const existing = this.entries.get(key)
    if (existing?.state === 'acknowledged') return { state: 'acknowledged' }
    if (existing?.state === 'completed') return { state: 'completed', outcome: existing.outcome! }
    if (existing) return { state: this.active.has(key) ? 'running' : this.lost(existing) ? 'lost' : 'indeterminate' }
    return undefined
  }
  status(owner: string, requestId: string): Promise<ExecutionClaim> {
    return this.run(async () => {
      const key = this.key(owner, requestId)
      // Another process may have published the outcome since our last read.
      if (!this.active.has(key) && !this.unsaved.has(key)) this.unreadable.add(key)
      return await this.lookup(key) ?? { state: 'indeterminate' }
    })
  }
  /** A run another process claimed and that process is gone: nothing can finish it. */
  private lost(entry: Entry): boolean {
    return entry.state === 'running' && entry.runner !== undefined && entry.runner !== this.store.runner?.() && this.store.runnerGone?.(entry.runner) === true
  }
  /** `rerunLost`: the server re-offers a lost run of a tool that only reads; it runs again here. */
  claim(owner: string, requestId: string, rerunLost = false): Promise<ExecutionClaim> {
    return this.run(async () => {
      const key = this.key(owner, requestId)
      const existing = await this.lookup(key)
      if (existing?.state === 'lost' && rerunLost) {
        await this.persist(key, { owner, requestId, state: 'running', ...this.runnerField() })
        this.active.set(key, undefined)
        return { state: 'new' }
      }
      if (existing) return existing
      const reservation = reservationBytes()
      let temporaryBytes = 0
      for (const name of await this.store.list()) {
        if (name.endsWith('.tmp')) temporaryBytes += await this.store.size(name) ?? 0
      }
      const reserved = this.entries.bytes + this.unreadable.size * reservation + temporaryBytes
      if (reserved + reservation > EXECUTOR_LIMITS.bytes) throw new Error('MCP executor journal is full; awaiting acknowledgement or available storage')
      const entry: Entry = { owner, requestId, state: 'running', ...this.runnerField() }
      if (!await this.persist(key, entry, true)) {
        this.unreadable.add(key)
        return await this.lookup(key) ?? { state: 'indeterminate' }
      }
      this.active.set(key, undefined)
      return { state: 'new' }
    })
  }
  private runnerField(): { runner?: number } { return this.store.runner ? { runner: this.store.runner() } : {} }
  attachCancellation(owner: string, id: string, cancel: () => void): void { this.active.set(this.key(owner, id), cancel) }
  cancel(owner: string, id: string): void { this.active.get(this.key(owner, id))?.() }
  abandon(owner: string, id: string): void { this.active.delete(this.key(owner, id)) }
  private async saveOutcome(key: string, owner: string, requestId: string, outcome: McpOutcome): Promise<McpOutcome> {
    const entry: Entry = { owner, requestId, state: 'completed', outcome }
    await this.persist(key, entry)
    this.unsaved.delete(key)
    this.active.delete(key)
    return outcome
  }
  complete(owner: string, outcome: McpOutcome): Promise<McpOutcome> {
    return this.run(async () => {
      const key = this.key(owner, outcome.requestId)
      const entry = this.entries.get(key)
      if (!entry) throw new Error('MCP executor result has no admission receipt')
      if (entry.state === 'acknowledged') throw new Error('MCP executor result was already acknowledged')
      if (entry.state === 'completed') return entry.outcome!
      const saved = this.unsaved.get(key) ?? boundedOutcome({ ...outcome, taskOwner: owner, executorId: this.identity }, this.byteLength)
      this.unsaved.set(key, saved)
      return this.saveOutcome(key, owner, outcome.requestId, saved)
    })
  }
  acknowledge(owner: string, id: string): Promise<void> {
    return this.run(async () => {
      const key = this.key(owner, id)
      if (this.entries.state(key) !== 'completed') return
      // Keep the deduplication fact after releasing the result bytes. A stale
      // offer must never re-execute, even after the server evicts its result.
      const entry: Entry = { owner, requestId: id, state: 'acknowledged', acknowledgedAt: this.now() }
      await this.persist(key, entry)
    })
  }
  pending(owner: string): Promise<Entry[]> {
    return this.run(async () => {
      await this.retryReads()
      for (const [key, outcome] of this.unsaved) {
        if (outcome.taskOwner === owner) await this.saveOutcome(key, owner, outcome.requestId, outcome)
      }
      return this.entries.pending(owner)
    })
  }
  forget(owner: string, id: string): Promise<void> {
    return this.run(async () => {
      const key = this.key(owner, id)
      if (this.entries.state(key) !== 'acknowledged') return
      await this.store.remove(key + '.json')
      this.entries.delete(key)
    })
  }
}

function boundedOutcome(outcome: McpOutcome, byteLength: (text: string) => number): McpOutcome {
  if (outcome.type === 'mcp:denied') return { ...outcome, reason: outcome.reason.slice(0, 1024) }
  const value = outcome.result
  const result = value as { isError?: boolean; exitCode?: number; content?: unknown }
  // A string's JSON includes at least its UTF-16 length plus two quotes.
  // Skip both large copies when that lower bound already exceeds the limit.
  let text: string
  if (typeof value === 'string' && value.length + 2 > DURABLE_RESULT_BYTES) {
    text = value
  } else {
    const json = JSON.stringify(value) ?? ''
    if (byteLength(json) <= DURABLE_RESULT_BYTES) return outcome
    text = typeof value === 'string' ? value : result.content == null ? json : JSON.stringify(result.content)
  }
  // Reserve room for metadata and worst-case JSON escaping. encodeInto stops
  // at a whole code point and the decoded prefix never retains the full result.
  const buffer = new Uint8Array(Math.floor((EXECUTOR_LIMITS.resultBytes - 8192) / 6))
  const { written } = new TextEncoder().encodeInto(text, buffer)
  const head = new TextDecoder().decode(buffer.subarray(0, written))
  return {
    ...outcome,
    result: {
      ...(result.isError !== undefined && { isError: result.isError }),
      ...(result.exitCode !== undefined && { exitCode: result.exitCode }),
      outputTruncated: true,
      content: [{ type: 'text', text: head + '\n[Output truncated; execution outcome preserved.]' }],
    },
  }
}
