// The body of an upload, read within the limits the publishing client keeps.
import crypto from 'node:crypto'
import type { Context } from 'hono'
import { SYNC_MAX_BODY_BYTES, SYNC_MAX_NODES } from '@kamin/bridge-contracts/component-limits'
import { isRecord } from '@kamin/bridge-contracts/is-record'

const MAX_STRING_BYTES = 1024 * 1024

export interface Upload<T> {
  body: T
  /** SHA-256 of the text as sent: the publishing client asks by it whether its
   *  content is here already, and the same text onto its own tree is not written again. */
  digest: string
}

/** Rejects with what the client is told; "too large" is its own status. */
export async function readSnapshot<T>(c: Context): Promise<Upload<T>> {
  const declared = Number(c.req.header('Content-Length') || 0)
  if (Number.isFinite(declared) && declared > SYNC_MAX_BODY_BYTES) throw new Error('Sync payload too large')
  const stream = c.req.raw.body
  if (!stream) throw new Error('Invalid JSON body')
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > SYNC_MAX_BODY_BYTES) {
      await reader.cancel()
      throw new Error('Sync payload too large')
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(merged))
  } catch {
    throw new Error('Invalid JSON body')
  }
  validateSnapshotShape(parsed)
  return { body: parsed as T, digest: crypto.createHash('sha256').update(merged).digest('hex') }
}

function validateSnapshotShape(root: unknown): void {
  if (!isRecord(root)) throw new Error('Invalid sync snapshot')
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }]
  let nodes = 0
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!
    if (++nodes > SYNC_MAX_NODES || depth > 20) throw new Error('Sync snapshot is too complex')
    if (typeof value === 'string') {
      if (Buffer.byteLength(value, 'utf-8') > MAX_STRING_BYTES)
        throw new Error('Sync snapshot contains an oversized value')
      continue
    }
    if (!value || typeof value !== 'object') continue
    if (Array.isArray(value)) {
      for (const child of value) stack.push({ value: child, depth: depth + 1 })
    } else {
      for (const [key, child] of Object.entries(value)) {
        if (Buffer.byteLength(key, 'utf-8') > 4_096) throw new Error('Sync snapshot contains an oversized key')
        stack.push({ value: child, depth: depth + 1 })
      }
    }
  }
}
