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

async function canonical(file: string) {
  const real = await fs.realpath(file).catch(() => undefined)
  return process.platform === 'win32' ? real?.toLowerCase() : real
}

export async function viewed(context: ToolCallContext | undefined, file: string, version: string) {
  const owner = context?.fileOwner
  if (!owner) return
  const chat = context?.fileChat
  const key = await canonical(file)
  if (!key) return
  const record = () => {
    // Ambiguous callers can use the aggregate. Identified callers only use
    // their own reads and those without an identified caller.
    if (chat) store('any:' + chat, key, version)
    store(owner, key, version)
  }
  if (context?.afterRead) context.afterRead(record)
  else record()
}
function store(owner: string, file: string, version: string) {
  const files = readers.get(owner) ?? new Map<string, string>()
  remember(readers, owner, files)
  remember(files, file, version)
}

export async function wasViewed(context: ToolCallContext | undefined, file: string, raw: Buffer) {
  const owner = context?.fileOwner
  if (!owner) return false
  const chat = context?.fileChat
  const key = await canonical(file)
  if (!key) return false
  const hash = fileVersion(raw)
  if (chat === owner) return readers.get('any:' + chat)?.get(key) === hash
  return readers.get(owner)?.get(key) === hash || (!!chat && readers.get(chat)?.get(key) === hash)
}

export async function requireViewed(context: ToolCallContext | undefined, file: string, raw: Buffer) {
  if (context?.fileOwner === undefined) return
  if (!(await wasViewed(context, file, raw)))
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
    await viewed(context, file, version)
  } finally {
    await handle.close()
  }
}
