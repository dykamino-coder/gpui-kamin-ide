// What a thinking block of Claude is. Its journal keeps in blocks of one type both
// what the model reasoned and the notes on its work between tool calls. The API
// names the kind in the readable head of the block's signature, before the sealed
// part: protobuf fields 2 (envelope), 1 (head), 8 (kind). The CLI reads it there too.

const KIND_PATH = [2, 1, 8]
/** Base64 characters that hold the head; a whole signature is 1-7 KB. */
const HEAD_CHARACTERS = 256

/** Undefined for a signature of another shape: such a block is ordinary thinking. */
export function thinkingKind(signature: unknown): string | undefined {
  if (typeof signature !== 'string') return undefined
  const bytes = Buffer.from(signature.slice(0, HEAD_CHARACTERS), 'base64')
  let at = 0
  let end = bytes.length
  const varint = (): number => {
    let value = 0
    for (let scale = 1; at < end; scale *= 128) {
      const byte = bytes[at++]!
      value += (byte & 127) * scale
      if (byte < 128) return value
    }
    return NaN
  }
  for (const field of KIND_PATH) {
    for (;;) {
      const key = varint()
      const wire = key % 8
      if (wire === 0) varint()
      else if (wire !== 2) return undefined
      else {
        const length = varint()
        if (Number.isNaN(length)) return undefined
        if (Math.floor(key / 8) === field) {
          end = Math.min(end, at + length)
          break
        }
        at += length
      }
    }
  }
  return bytes.toString('latin1', at, end)
}
