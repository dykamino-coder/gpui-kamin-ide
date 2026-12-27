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
  if (context?.afterRead) {
    context.afterRead(() => viewed({ fileOwner: owner }, file, version))
    return
  }
  const files = readers.get(owner) ?? new Map<string, string>()
  remember(readers, owner, files)
  remember(files, file, version)
}

export function wasViewed(context: ToolCallContext | undefined, file: string, raw: Buffer) {
  const seen = context?.fileOwner && readers.get(context.fileOwner)?.get(file)
  return !!seen && seen === fileVersion(raw)
}

export function requireViewed(context: ToolCallContext | undefined, file: string, raw: Buffer) {
  // Direct, non-agent filesystem clients have no session. The MCP executor
  // supplies an empty owner for unidentifiable callers, including older servers.
  const owner = context?.fileOwner
  if (owner === undefined) return
  if (!owner) throw new Error('Cannot identify this agent. Use Read again from an identified conversation before overwriting.')
  if (!wasViewed(context, file, raw))
    throw new Error('File unread, incomplete or changed. Use Read on the current file in this conversation, then retry.')
}
