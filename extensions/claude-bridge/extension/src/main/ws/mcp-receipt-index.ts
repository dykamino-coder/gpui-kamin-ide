import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { EXECUTOR_LIMITS } from './mcp-result-limits'
import type { McpOutcome } from './mcp-result-outbox'

export type Receipt = {
  owner: string
  requestId: string
  state: 'running' | 'completed' | 'acknowledged'
  outcome?: McpOutcome
  acknowledgedAt?: number
}

type Stored = Pick<Receipt, 'owner' | 'state'> & { json: string; bytes: number }

export function reservationBytes(): number {
  return EXECUTOR_LIMITS.resultBytes + 4096
}

export function receiptKey(owner: string, id: string): string {
  return createHash('sha256').update(JSON.stringify([owner, id])).digest('hex')
}

export async function readReceipt(directory: string, key: string, identity: string) {
  const name = key + '.json'
  try {
    const file = path.join(directory, name)
    if ((await fs.stat(file)).size > reservationBytes()) throw new Error('MCP executor receipt exceeds capacity')
    // Account for the JSON payload, excluding padding left by older writers.
    const json = (await fs.readFile(file, 'utf8')).trim()
    const entry = JSON.parse(json) as Receipt
    if (!entry || typeof entry.owner !== 'string' || typeof entry.requestId !== 'string' ||
        receiptKey(entry.owner, entry.requestId) !== key || !['running', 'completed', 'acknowledged'].includes(entry.state) ||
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

  get bytes(): number { return this.total }

  set(key: string, entry: Receipt, json: string): void {
    const bytes = entry.state === 'running' ? reservationBytes() : Buffer.byteLength(json)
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
