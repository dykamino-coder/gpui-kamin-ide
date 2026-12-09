// Joins a message its host sent in parts (extension/src/webview-parts.ts): a
// KaminIDE page takes at most 1 MiB in one post, a reply or a draft can be
// larger. Parts of one message arrive in order; a message whose parts stop
// coming (its view was hidden, the post refused) is replaced by the next ones.

/** Messages being joined at once; an older unfinished one is dropped. */
const OPEN = 4
/** At most 512 parts (128 MiB of text) per message. */
const MAX_PARTS = 512

interface Part { kind: 'part'; key: string; index: number; count: number; data: string }

const isPart = (value: unknown): value is Part => {
  const part = value as Part | null
  return !!part && typeof part === 'object' && part.kind === 'part' && typeof part.key === 'string' &&
    Number.isSafeInteger(part.count) && part.count > 1 && part.count <= MAX_PARTS &&
    Number.isSafeInteger(part.index) && part.index >= 0 && part.index < part.count && typeof part.data === 'string'
}

/** Returns a receiver that consumes parts and hands every joined message (and
 *  every other frame) to `deliver`. */
export function joinParts(deliver: (frame: unknown) => void): (frame: unknown) => void {
  const open = new Map<string, { count: number; data: string[] }>()
  return (frame) => {
    if ((frame as { kind?: unknown } | null)?.kind !== 'part') {
      deliver(frame)
      return
    }
    if (!isPart(frame)) return
    let message = open.get(frame.key)
    if (!message) {
      if (frame.index !== 0) return
      message = { count: frame.count, data: [] }
      open.set(frame.key, message)
      while (open.size > OPEN) open.delete(open.keys().next().value!)
    }
    if (frame.count !== message.count || frame.index !== message.data.length) {
      open.delete(frame.key)
      return
    }
    message.data.push(frame.data)
    if (message.data.length < message.count) return
    open.delete(frame.key)
    let joined: unknown
    try {
      joined = JSON.parse(message.data.join(''))
    } catch {
      return
    }
    deliver(joined)
  }
}
