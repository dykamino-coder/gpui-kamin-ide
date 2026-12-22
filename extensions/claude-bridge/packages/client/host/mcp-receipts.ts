// The receipts of the durable task executor and the store they live in. A
// receipt is published once, exclusively, under a key of (owner, request id).
import { EXECUTOR_LIMITS } from './mcp-pipeline.js'
import { utf8Length } from '../session/mcp-results.js'
import type { McpOutcome } from './mcp-types.js'

/** Durable files of one journal directory (names only, never paths). */
export interface JournalStore {
  /** Creates the directory and removes staging files whose writer is gone. */
  open(): Promise<void>
  list(): Promise<string[]>
  /** The file's text; undefined when it does not exist. */
  read(name: string): Promise<string | undefined>
  /** The file's size; undefined when it does not exist. */
  size(name: string): Promise<number | undefined>
  /** Writes and syncs a complete file. An exclusive write never replaces an
   *  existing file and returns false when one exists. */
  write(name: string, json: string, exclusive: boolean): Promise<boolean>
  /** Removes the file durably; a missing file is not an error. */
  remove(name: string): Promise<void>
  /** Hex SHA-256 of the text. */
  hash(text: string): string
  /** This process, named in the receipts it claims; and whether a claiming process is gone for good. */
  runner?(): number
  runnerGone?(runner: number): boolean
  /** A new random UUID. */
  uuid(): string
  /** The runtime's native UTF-8 length, when it has one. */
  byteLength?(text: string): number
}

export type Receipt = {
  owner: string
  requestId: string
  state: 'running' | 'completed' | 'acknowledged'
  /** The process that claimed it (JournalStore.runner). */
  runner?: number
  outcome?: McpOutcome
  acknowledgedAt?: number
}

type Stored = Pick<Receipt, 'owner' | 'state'> & { json: string; bytes: number }

export function reservationBytes(): number {
  return EXECUTOR_LIMITS.resultBytes + 4096
}

export function receiptKey(store: Pick<JournalStore, 'hash'>, owner: string, id: string): string {
  return store.hash(JSON.stringify([owner, id]))
}

export async function readReceipt(store: JournalStore, key: string, identity: string) {
  const name = key + '.json'
  try {
    const size = await store.size(name)
    if (size === undefined) throw new Error('MCP executor receipt is missing')
    if (size > reservationBytes()) throw new Error('MCP executor receipt exceeds capacity')
    // Account for the JSON payload, excluding padding left by older writers.
    const json = (await store.read(name) ?? '').trim()
    const entry = JSON.parse(json) as Receipt
    if (!entry || typeof entry.owner !== 'string' || typeof entry.requestId !== 'string' ||
        receiptKey(store, entry.owner, entry.requestId) !== key || !['running', 'completed', 'acknowledged'].includes(entry.state) ||
        (entry.state === 'completed' && (entry.outcome?.requestId !== entry.requestId ||
          entry.outcome.taskOwner !== entry.owner || entry.outcome.executorId !== identity))) {
      throw new Error('Invalid MCP executor receipt')
    }
    return { entry, json }
  } catch (error) {
    // Keep the reservation: a read failure does not prove the task never ran.
    console.warn('[Bridge] MCP executor receipt unavailable; execution remains unresolved', { name, error })
    return undefined
  }
}

/** One immutable copy of the published JSON. Charge once per revision,
 *  materialize results only for the owner that needs to replay them. */
export class ReceiptIndex {
  private records = new Map<string, Stored>()
  private total = 0
  constructor(private readonly byteLength: (text: string) => number = utf8Length) {}

  get bytes(): number { return this.total }

  set(key: string, entry: Receipt, json: string): void {
    const bytes = entry.state === 'running' ? reservationBytes() : this.byteLength(json)
    this.total += bytes - (this.records.get(key)?.bytes ?? 0)
    this.records.set(key, { owner: entry.owner, state: entry.state, json, bytes })
  }

  delete(key: string): void {
    this.total -= this.records.get(key)?.bytes ?? 0
    this.records.delete(key)
  }

  state(key: string): Receipt['state'] | undefined { return this.records.get(key)?.state }

  get(key: string): Receipt | undefined {
    const record = this.records.get(key)
    return record && JSON.parse(record.json)
  }

  pending(owner: string): Receipt[] {
    const pending: Receipt[] = []
    for (const record of this.records.values()) {
      if (record.owner === owner && record.state !== 'running') pending.push(JSON.parse(record.json))
    }
    return pending
  }
}
