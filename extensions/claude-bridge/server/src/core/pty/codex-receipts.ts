import fs from 'node:fs/promises'

/** Durable rollout receipts, indexed once and then by appended bytes. Reads
 * yield between chunks; a missing receipt never restarts a full-file scan. */
export class CodexReceipts {
  private files = new Map<string, { identity: string; offset: number; ids: Set<string> }>()
  bytesRead = 0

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
        this.files.set(file, state)
      }
      // Bound retained indexes without changing durable idempotency.
      this.files.delete(file)
      this.files.set(file, state)
      if (this.files.size > 64) this.files.delete(this.files.keys().next().value!)
      const buffer = Buffer.alloc(64 * 1024)
      let pending = Buffer.alloc(0)
      let position = state.offset
      while (position < stat.size) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - position), position)
        if (!bytesRead) break
        this.bytesRead += bytesRead
        position += bytesRead
        pending = Buffer.concat([pending, buffer.subarray(0, bytesRead)])
        let start = 0
        for (let end = pending.indexOf(10); end >= 0; end = pending.indexOf(10, start)) {
          try {
            const row = JSON.parse(pending.subarray(start, end).toString('utf8'))
            if (row.type === 'response_item' && typeof row.payload?.id === 'string') state.ids.add(row.payload.id)
          } catch {
            /* malformed journal rows carry no accepted item */
          }
          start = end + 1
        }
        state.offset = position - (pending.length - start)
        pending = pending.subarray(start)
      }
      // An incomplete final row is read again after its terminating newline.
      return state.ids
    } finally {
      await handle.close()
    }
  }
}

export const codexReceipts = new CodexReceipts()
