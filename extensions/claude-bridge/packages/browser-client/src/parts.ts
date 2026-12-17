import { MAX_BUFFER } from './socket-limits.js'
import { MAX_PARTS, PART_CHARS, type MessagePart } from '@kamin/bridge-contracts/message-parts'

/** Messages being joined at once; an older unfinished one is dropped. */
const OPEN = 4

const isPart = (value: unknown): value is MessagePart => {
  const part = value as MessagePart | null
  return !!part && typeof part === 'object' && part.kind === 'part' && typeof part.key === 'string' && part.key.length > 0 && part.key.length <= 128 &&
    Number.isSafeInteger(part.count) && part.count > 1 && part.count <= MAX_PARTS &&
    Number.isSafeInteger(part.index) && part.index >= 0 && part.index < part.count && typeof part.data === 'string' && part.data.length <= PART_CHARS
}

/** Returns a receiver that consumes parts and hands every joined message (and
 *  every other frame) to `deliver`. */
export function joinParts(deliver: (frame: unknown) => void, invalid?: () => void, source: 'port' | 'socket' = 'port'): (frame: unknown) => void {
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
