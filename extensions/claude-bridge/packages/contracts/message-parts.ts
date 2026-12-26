// A host bounds one message to its page: a KaminIDE page takes at most 1 MiB in
// one post (WebviewPostQueue), a browser socket 16 MiB in one frame. Any
// message can be larger (a draft, a reply, a turn's transcript records): the
// rule is its size, never its channel. A larger message goes in parts, one
// after another, and the page's transport joins them before anyone sees it
// (browser-client/src/transport.ts). Small messages go as they are.
import { MAX_BUFFER } from './socket-limits.js'

/** Characters of serialized message in one part: at most 3 UTF-8 bytes each,
 *  so a part stays under the 1 MiB post limit with its envelope. */
export const PART_CHARS = 256 * 1024
export const MAX_PARTS = 512

export interface MessagePart {
  kind: 'part'
  key: string
  index: number
  count: number
  data: string
}

/** Several small messages in one post, in their order; the page's transport
 *  hands them on one by one. Only for a page that says it reads them. */
export interface MessagePack {
  kind: 'pack'
  frames: unknown[]
}
/** Characters of the messages in one pack, about: it stays a small message. */
export const PACK_CHARS = 64 * 1024

export const packOf = (frames: unknown[]): MessagePack => ({ kind: 'pack', frames })

const isPack = (value: unknown): value is MessagePack =>
  (value as MessagePack | null)?.kind === 'pack' && Array.isArray((value as MessagePack).frames)

let serial = 0

/** The posts that carry `msg`: itself when it fits in one, else its parts. */
export function postsFor(msg: unknown, partChars = PART_CHARS): unknown[] {
  const json = JSON.stringify(msg)
  return json === undefined ? [msg] : partsOf(json, partChars) ?? [msg]
}

/** The parts of an already serialized message, or null when it fits in one. */
export function partsOf(json: string, partChars = PART_CHARS): MessagePart[] | null {
  if (!Number.isSafeInteger(partChars) || partChars <= 0 || partChars > PART_CHARS) throw new RangeError('Invalid part size')
  if (json.length <= partChars) return null
  const key = `${Date.now().toString(36)}-${++serial}`
  const count = Math.ceil(json.length / partChars)
  // A message the receiver cannot assemble must not be acknowledged as delivered.
  if (count > MAX_PARTS) return []
  const parts: MessagePart[] = []
  for (let index = 0; index < count; index++)
    parts.push({ kind: 'part', key, index, count, data: json.slice(index * partChars, (index + 1) * partChars) })
  return parts
}

// Joining the parts again, on both sides (the page's transport and the workspace socket).
/** Messages being joined at once; an older unfinished one is dropped. */
const OPEN = 4

const isPart = (value: unknown): value is MessagePart => {
  const part = value as MessagePart | null
  return !!part && typeof part === 'object' && part.kind === 'part' && typeof part.key === 'string' && part.key.length > 0 && part.key.length <= 128 &&
    Number.isSafeInteger(part.count) && part.count > 1 && part.count <= MAX_PARTS &&
    Number.isSafeInteger(part.index) && part.index >= 0 && part.index < part.count && typeof part.data === 'string' && part.data.length <= PART_CHARS
}

/** Returns a receiver that consumes parts and packs, and hands every message of
 *  them (and every other frame) to `receive`. */
export function joinParts(receive: (frame: unknown) => void, invalid?: () => void, source: 'port' | 'socket' = 'port'): (frame: unknown) => void {
  const deliver = (frame: unknown) => {
    if (isPack(frame)) for (const each of frame.frames) receive(each)
    else receive(frame)
  }
  const open = new Map<string, { count: number; data: string[]; chars: number }>()
  const reject = () => { open.clear(); invalid?.() }
  return (frame) => {
    if ((frame as { kind?: unknown } | null)?.kind !== 'part') {
      // The workspace queues every part synchronously. No event may overtake one.
      if (source === 'socket' && open.size) return reject()
      deliver(frame)
      return
    }
    if (!isPart(frame)) return reject()
    let message = open.get(frame.key)
    if (!message) {
      if (source === 'socket' && open.size) return reject()
      if (frame.index !== 0) return
      message = { count: frame.count, data: [], chars: 0 }
      open.set(frame.key, message)
      while (open.size > OPEN) open.delete(open.keys().next().value!)
    }
    if (frame.count !== message.count || frame.index !== message.data.length) {
      open.delete(frame.key)
      return invalid?.()
    }
    // A UTF-16 code unit needs at least one wire byte. Reject impossible
    // replies before materializing the joined string. Native posts can be larger.
    message.chars += frame.data.length
    if (source === 'socket' && message.chars > MAX_BUFFER) return reject()
    message.data.push(frame.data)
    if (message.data.length < message.count) return
    open.delete(frame.key)
    let joined: unknown
    try {
      joined = JSON.parse(message.data.join(''))
    } catch {
      return invalid?.()
    }
    deliver(joined)
  }
}
