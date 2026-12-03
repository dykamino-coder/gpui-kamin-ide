// A durable admission precedes every task's side effect. Offers are journal
// lookups, including after a server restart; an uncertain execution is never
// repeated. A result is saved before it enters the acknowledged transport.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { bridgeStatePath } from '../bridge-state'
import type { McpOutcome } from './mcp-result-outbox'

export const EXECUTOR_LIMITS = { bytes: 64 * 1024 * 1024, resultBytes: 512 * 1024 }
type Entry = { owner: string; requestId: string; state: 'running' | 'completed' | 'acknowledged'; outcome?: McpOutcome; acknowledgedAt?: number }
export type ExecutionClaim = { state: 'new' | 'running' | 'indeterminate' | 'acknowledged' } | { state: 'completed'; outcome: McpOutcome }

export class McpExecutorJournal {
  private tail: Promise<unknown> = Promise.resolve()
  private entries = new Map<string, Entry>()
  private active = new Map<string, (() => void) | undefined>()
  private unsaved = new Map<string, McpOutcome>()
  private unreadable = new Set<string>()
  private loaded = false
  private identity?: string
  constructor(private directory: string, private now = Date.now) {}
  private key(owner: string, id: string): string { return createHash('sha256').update(JSON.stringify([owner, id])).digest('hex') }
  private run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => { await this.load(); return work() })
    // Only the serialization tail handles rejection; every operation's caller
    // receives the error and retries without admitting a side effect.
    this.tail = result.catch(() => {})
    return result
  }
  private async write(name: string, value: unknown, exclusive = false): Promise<boolean> {
    const target = path.join(this.directory, name)
    const temporary = target + '.' + process.pid + '.' + randomUUID() + '.tmp'
    const file = await fs.open(temporary, 'wx', 0o600)
    try {
      try { await file.writeFile(JSON.stringify(value)); await file.sync() } finally { await file.close() }
      if (exclusive) {
        // Publish a complete, synced receipt without replacing another process's
        // claim. A random temporary file alone does not exclude other hosts.
        try { await fs.link(temporary, target) } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
          throw error
        }
      } else await fs.rename(temporary, target)
      if (process.platform !== 'win32') {
        const directory = await fs.open(this.directory, 'r')
        try { await directory.sync() } finally { await directory.close() }
      }
      return true
    } finally {
      await fs.unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
    }
  }
  private async removeAbandonedWrites(): Promise<void> {
    for (const name of await fs.readdir(this.directory)) {
      const temporary = /^(?:identity|[a-f0-9]{64})\.json\.(?:(\d+)\.)?[a-f0-9-]{36}\.tmp$/.exec(name)
      if (!temporary) continue
      if (temporary[1]) {
        try { process.kill(Number(temporary[1]), 0); continue } catch (error) {
          // Another live writer keeps its staging file. Permission denial is
          // also evidence of a live process; other failures reach the caller.
          if ((error as NodeJS.ErrnoException).code === 'EPERM') continue
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      }
      // Pre-PID staging names have no recoverable owner. They cannot be a
      // receipt: only the exclusively published final key authorizes work.
      await fs.unlink(path.join(this.directory, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }
  private async load(): Promise<void> {
    if (this.loaded) return
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
    await this.removeAbandonedWrites()
    try { this.identity = JSON.parse(await fs.readFile(path.join(this.directory, 'identity.json'), 'utf8')) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      await this.write('identity.json', randomUUID(), true)
      this.identity = JSON.parse(await fs.readFile(path.join(this.directory, 'identity.json'), 'utf8'))
    }
    if (typeof this.identity !== 'string' || !/^[a-f0-9-]{36}$/.test(this.identity)) throw new Error('Invalid MCP executor identity')
    const entries = new Map<string, Entry>()
    for (const name of await fs.readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      this.unreadable.add(name.slice(0, -5))
    }
    this.entries = entries
    this.loaded = true
    await this.retryReads()
  }
  private async retryReads(): Promise<void> {
    for (const key of this.unreadable) {
      const name = key + '.json'
      try {
      if ((await fs.stat(path.join(this.directory, name))).size > EXECUTOR_LIMITS.resultBytes + 4096) throw new Error('MCP executor receipt exceeds capacity')
      const entry = JSON.parse(await fs.readFile(path.join(this.directory, name), 'utf8')) as Entry
      if (!entry || typeof entry.owner !== 'string' || typeof entry.requestId !== 'string' || this.key(entry.owner, entry.requestId) + '.json' !== name || !['running', 'completed', 'acknowledged'].includes(entry.state) || (entry.state === 'completed' && !entry.outcome)) throw new Error('Invalid MCP executor receipt')
        this.entries.set(key, entry)
        this.unreadable.delete(key)
      } catch (error) {
        // A missing/unreadable receipt is never evidence that execution did not
        // happen. Reserve its slot and retry without blocking other owners.
        console.warn('[Bridge] MCP executor receipt unavailable; execution remains unresolved', { name, error })
      }
    }
  }
  id(): Promise<string> { return this.run(async () => this.identity!) }
  private async lookup(key: string): Promise<ExecutionClaim | undefined> {
    if (this.unreadable.has(key)) {
      await this.retryReads()
      if (this.unreadable.has(key)) return { state: 'indeterminate' }
    }
    const pending = this.unsaved.get(key)
    if (pending) await this.saveOutcome(key, pending.taskOwner!, pending.requestId, pending)
    const existing = this.entries.get(key)
    if (existing?.state === 'acknowledged') return { state: 'acknowledged' }
    if (existing?.state === 'completed') return { state: 'completed', outcome: existing.outcome! }
    if (existing) return { state: this.active.has(key) ? 'running' : 'indeterminate' }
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
  claim(owner: string, requestId: string): Promise<ExecutionClaim> {
    return this.run(async () => {
      const key = this.key(owner, requestId)
      const existing = await this.lookup(key)
      if (existing) return existing
      const reservation = EXECUTOR_LIMITS.resultBytes + 4096
      let temporaryBytes = 0
      for (const name of await fs.readdir(this.directory)) {
        if (!name.endsWith('.tmp')) continue
        try { temporaryBytes += (await fs.stat(path.join(this.directory, name))).size } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
      const reserved = [...this.entries.values()].reduce((bytes, entry) => bytes + (entry.state === 'running' ? reservation : Buffer.byteLength(JSON.stringify(entry))), this.unreadable.size * reservation + temporaryBytes)
      if (reserved + reservation > EXECUTOR_LIMITS.bytes) throw new Error('MCP executor journal is full; awaiting acknowledgement or available storage')
      const entry: Entry = { owner, requestId, state: 'running' }
      if (!await this.write(key + '.json', entry, true)) {
        this.unreadable.add(key)
        return await this.lookup(key) ?? { state: 'indeterminate' }
      }
      this.entries.set(key, entry)
      this.active.set(key, undefined)
      return { state: 'new' }
    })
  }
  attachCancellation(owner: string, id: string, cancel: () => void): void { this.active.set(this.key(owner, id), cancel) }
  cancel(owner: string, id: string): void { this.active.get(this.key(owner, id))?.() }
  abandon(owner: string, id: string): void { this.active.delete(this.key(owner, id)) }
  private async saveOutcome(key: string, owner: string, requestId: string, outcome: McpOutcome): Promise<McpOutcome> {
    const entry: Entry = { owner, requestId, state: 'completed', outcome }
    await this.write(key + '.json', entry)
    this.entries.set(key, entry)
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
      const saved = this.unsaved.get(key) ?? boundedOutcome({ ...outcome, taskOwner: owner, executorId: this.identity })
      this.unsaved.set(key, saved)
      return this.saveOutcome(key, owner, outcome.requestId, saved)
    })
  }
  acknowledge(owner: string, id: string): Promise<void> {
    return this.run(async () => {
      const key = this.key(owner, id)
      const previous = this.entries.get(key)
      if (!previous || previous.state !== 'completed' || previous.acknowledgedAt !== undefined) return
      // Keep the deduplication fact after releasing the result bytes. A stale
      // offer must never re-execute, even after the server evicts its result.
      const entry: Entry = { owner, requestId: id, state: 'acknowledged', acknowledgedAt: this.now() }
      await this.write(key + '.json', entry)
      this.entries.set(key, entry)
    })
  }
  pending(owner: string): Promise<Entry[]> {
    return this.run(async () => {
      await this.retryReads()
      for (const [key, outcome] of this.unsaved) {
        if (outcome.taskOwner === owner) await this.saveOutcome(key, owner, outcome.requestId, outcome)
      }
      return [...this.entries.values()].filter(entry => entry.owner === owner && entry.state !== 'running').map(entry => structuredClone(entry))
    })
  }
  forget(owner: string, id: string): Promise<void> {
    return this.run(async () => {
      const key = this.key(owner, id)
      if (this.entries.get(key)?.state !== 'acknowledged') return
      await fs.unlink(path.join(this.directory, key + '.json')).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (process.platform !== 'win32') {
        const directory = await fs.open(this.directory, 'r')
        try { await directory.sync() } finally { await directory.close() }
      }
      this.entries.delete(key)
    })
  }
}

function boundedOutcome(outcome: McpOutcome): McpOutcome {
  if (outcome.type === 'mcp:denied') return { ...outcome, reason: outcome.reason.slice(0, 1024) }
  if (Buffer.byteLength(JSON.stringify(outcome.result) ?? '') <= EXECUTOR_LIMITS.resultBytes - 4096) return outcome
  const result = outcome.result as { isError?: boolean; exitCode?: number; content?: unknown }
  const text = typeof outcome.result === 'string' ? outcome.result : JSON.stringify(result.content ?? result)
  return { ...outcome, result: { isError: result.isError, exitCode: result.exitCode, outputTruncated: true, content: [{ type: 'text', text: Buffer.from(text).subarray(0, (EXECUTOR_LIMITS.resultBytes - 8192) / 6).toString('utf8') + '\n[Output truncated; execution outcome preserved.]' }] } }
}

const journals = new Map<string, McpExecutorJournal>()
export function mcpExecutorJournal(): McpExecutorJournal {
  const directory = bridgeStatePath('mcp-executor')
  let journal = journals.get(directory)
  if (!journal) { journal = new McpExecutorJournal(directory); journals.set(directory, journal) }
  return journal
}
