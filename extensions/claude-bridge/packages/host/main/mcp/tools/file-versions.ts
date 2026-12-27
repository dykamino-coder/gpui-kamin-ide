import fs from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { sameRevision } from '../../../bounded-file'
import { createHash } from 'node:crypto'
import type { ToolCallContext } from '../tool-context'

// Bound both dimensions. Eviction and a host restart both require a new Read.
const readers = new Map<string, Map<string, string>>()
export function fileVersion(...parts: Buffer[]): string {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest('hex')
}

function remember<K, V>(lru: Map<K, V>, key: K, value: V) {
  lru.delete(key)
  lru.set(key, value)
  if (lru.size > 256) lru.delete(lru.keys().next().value!)
}

export function viewed(context: ToolCallContext | undefined, file: string, version: string) {
  const owner = context?.fileOwner
  if (!owner) return
  const chat = context?.fileChat
  if (context?.afterRead) {
    context.afterRead(() => viewed({ fileOwner: owner, ...(chat && { fileChat: chat }) }, file, version))
    return
  }
  // Keep an aggregate for ambiguous calls. An identified caller consults
  // only its own reads and reads for which no identity was available.
  if (chat) store('any:' + chat, file, version)
  store(owner, file, version)
}
function store(owner: string, file: string, version: string) {
  const files = readers.get(owner) ?? new Map<string, string>()
  remember(readers, owner, files)
  remember(files, file, version)
}

export function wasViewed(context: ToolCallContext | undefined, file: string, raw: Buffer) {
  const owner = context?.fileOwner
  if (!owner) return false
  const chat = context?.fileChat
  const hash = fileVersion(raw)
  if (chat === owner) return readers.get('any:' + chat)?.get(file) === hash
  return readers.get(owner)?.get(file) === hash || (!!chat && readers.get(chat)?.get(file) === hash)
}

export function requireViewed(context: ToolCallContext | undefined, file: string, raw: Buffer) {
  if (context?.fileOwner === undefined) return
  if (!wasViewed(context, file, raw))
    throw new Error('File unread or changed. Use Read on the current file in this conversation, then retry.')
}

// The streaming reader may have stopped before EOF. Hash the whole revision
// once, in bounded memory, so an edit outside that window is detected too.
const streamed = new Map<string, { stat: Stats; hash: string }>()
export async function viewedRange(context: ToolCallContext, file: string, stat: Stats) {
  const hit = streamed.get(file)
  if (hit && sameRevision(hit.stat, stat)) return viewed(context, file, hit.hash)
  const handle = await fs.open(file, 'r')
  try {
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(128 * 1024)
    for (let pos = 0; pos < stat.size;) {
      context.signal?.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, stat.size - pos), pos)
      if (!bytesRead) return
      hash.update(buffer.subarray(0, bytesRead))
      pos += bytesRead
    }
    if (!sameRevision(stat, await handle.stat())) return
    const version = hash.digest('hex')
    remember(streamed, file, { stat, hash: version })
    viewed(context, file, version)
  } finally {
    await handle.close()
  }
}
