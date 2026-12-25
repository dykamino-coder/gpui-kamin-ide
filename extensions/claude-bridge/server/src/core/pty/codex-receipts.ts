import fs from 'node:fs/promises'
import { JsonlCarry } from './jsonl-lines'

/** Durable rollout receipts, indexed once and then by appended bytes. Reads
 * yield between chunks; a missing receipt never restarts a full-file scan. */
export class CodexReceipts {
  private files = new Map<string, { identity: string; offset: number; ids: Set<string> }>()
  bytesRead = 0

  constructor(private readonly prefix = '') {}

  async read(file: string): Promise<ReadonlySet<string>> {
    let handle
    try {
      handle = await fs.open(file, 'r')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.files.delete(file)
      return new Set()
    }
    try {
      const stat = await handle.stat()
      const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
      let state = this.files.get(file)
      if (!state || state.identity !== identity || stat.size < state.offset) {
        state = { identity, offset: 0, ids: new Set() }
      }
      // Bound retained indexes without changing durable idempotency.
      this.files.delete(file)
      this.files.set(file, state)
      if (this.files.size > 64) this.files.delete(this.files.keys().next().value!)
      if (stat.size === state.offset) return state.ids
      const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, stat.size - state.offset))
      const pending = new JsonlCarry()
      let position = state.offset
      while (position < stat.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - position), position)
        if (!bytesRead) break
        this.bytesRead += bytesRead
        position += bytesRead
        const chunk = buffer.subarray(0, bytesRead)
        let start = 0
        for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
          const line = chunk.subarray(start, end)
          start = end + 1
          // Plain Codex rows dominate large histories. A split line or a JSON
          // unicode escape could hide the prefix, so always decode those.
          if (this.prefix && !pending.length && !line.includes(this.prefix) && !line.includes('\\u')) continue
          const text = pending.finish(line)
          try {
            const row = JSON.parse(text)
            if (
              row.type === 'response_item' &&
              typeof row.payload?.id === 'string' &&
              row.payload.id.startsWith(this.prefix)
            )
              state.ids.add(row.payload.id)
          } catch {
            /* malformed journal rows carry no accepted item */
          }
        }
        pending.append(chunk.subarray(start))
        state.offset = position - pending.length
      }
      // An incomplete final row is read again after its terminating newline.
      return state.ids
    } finally {
      await handle.close()
    }
  }
}

export const BRIDGE_RECEIPT_PREFIX = 'bridge-'
export const codexReceipts = new CodexReceipts(BRIDGE_RECEIPT_PREFIX)
