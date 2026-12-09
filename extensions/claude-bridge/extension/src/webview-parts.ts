// A KaminIDE page takes at most 1 MiB in one post (WebviewPostQueue). A reply
// or a draft can be larger: a draft holds what the server takes (megabytes),
// and an invoke reply carries it back. Such a message goes in parts, one after
// another, and the page's transport joins them before anyone sees it
// (browser-client/src/transport.ts). Small messages go as they are.

/** Characters of serialized message in one part: at most 3 UTF-8 bytes each,
 *  so a part stays under the 1 MiB post limit with its envelope. */
export const PART_CHARS = 256 * 1024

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
  if (json === undefined || json.length <= partChars) return [msg]
  const key = `${Date.now().toString(36)}-${++serial}`
  const count = Math.ceil(json.length / partChars)
  const parts: MessagePart[] = []
  for (let index = 0; index < count; index++)
    parts.push({ kind: 'part', key, index, count, data: json.slice(index * partChars, (index + 1) * partChars) })
  return parts
}
