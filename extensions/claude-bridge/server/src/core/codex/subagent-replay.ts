// A replay owns only the suffix. A live prefix can contain usage and
// notices that thread/items/list never returns. Keep those lines verbatim.
import type { FileHandle } from 'node:fs/promises'
import { readJsonlLines } from '../pty/jsonl-lines'

type Row = { uuid?: string; type?: string; subtype?: string }

function item(row: Row) {
  return row.type === 'user' || row.type === 'assistant' || row.subtype === 'compact_boundary'
}

async function* durable(file: string, signal?: AbortSignal) {
  for await (const line of readJsonlLines(file, { signal })) {
    let row: Row
    try {
      row = JSON.parse(line.text)
    } catch (error) {
      if (!line.terminated) return
      throw error
    }
    // An interrupted final marker is regenerated only after a complete replay.
    if (!line.terminated && row.subtype === 'session_exited') return
    yield { row, text: line.text }
  }
}

/** Compare stable item ids in order, retaining the exact original rows. A
 * stale page may end early. In that case leave the file alone and retry.
 * Hold only the next saved row and one output batch. */
export async function stageReplay(
  handle: FileHandle,
  existing: string | undefined,
  projected: AsyncIterable<object>,
  signal?: AbortSignal,
) {
  let batch = ''
  let bytes = 0
  let deadline = performance.now() + 8
  async function append(line: string) {
    batch += line + '\n'
    bytes += Buffer.byteLength(line) + 1
    if (bytes >= 65536 || performance.now() >= deadline) {
      await handle.writeFile(batch)
      batch = ''
      bytes = 0
      deadline = performance.now() + 8
    }
  }
  const prefix = existing && durable(existing, signal)
  let next: Row | undefined
  let copied = false
  async function advance() {
    next = undefined
    if (!prefix) return
    while (true) {
      const saved = await prefix.next()
      if (saved.done) return
      const { row, text } = saved.value
      await append(text)
      copied = true
      if (item(row)) {
        next = row
        return
      }
    }
  }
  try {
    await advance()
    for await (const value of projected) {
      const row = value as Row
      if (row.subtype === 'session_started' && copied) continue
      if (next) {
        if (!row.uuid || next.uuid !== row.uuid) throw new Error('Child history does not cover the saved prefix')
        await advance()
      } else await append(JSON.stringify(row))
    }
    if (next) throw new Error('Child history ended before the saved prefix')
    if (batch) await handle.writeFile(batch)
    await handle.sync()
  } finally {
    if (prefix) await prefix.return()
  }
}
