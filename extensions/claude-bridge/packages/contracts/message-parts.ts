// A host bounds one message to its page: a KaminIDE page takes at most 1 MiB in
// one post (WebviewPostQueue), a browser socket 16 MiB in one frame. Any
// message can be larger (a draft, a reply, a turn's transcript records): the
// rule is its size, never its channel. A larger message goes in parts, one
// after another, and the page's transport joins them before anyone sees it
// (browser-client/src/transport.ts). Small messages go as they are.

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
