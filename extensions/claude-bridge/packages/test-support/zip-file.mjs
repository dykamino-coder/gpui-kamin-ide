// A zip archive as packers write it: the files, their list and the end. The
// quirks make the broken ones a test needs.
import { crc32, deflateRawSync } from 'node:zlib'

export function zipFile(files) {
  const parts = [], list = []
  let at = 0
  for (const [name, value] of Object.entries(files)) {
    const [text, quirks] = typeof value === 'string' ? [value, {}] : value
    const data = Buffer.from(text), title = Buffer.from(name)
    const body = quirks.stored ? data : deflateRawSync(data)
    const common = Buffer.alloc(26)
    common.writeUInt16LE(20, 0)
    common.writeUInt16LE(quirks.flags ?? 0, 2)
    common.writeUInt16LE(quirks.stored ? 0 : 8, 4)
    common.writeUInt32LE(quirks.crc ?? crc32(data), 10)
    common.writeUInt32LE(body.length, 14)
    common.writeUInt32LE(quirks.size ?? data.length, 18)
    common.writeUInt16LE(title.length, 22)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(((quirks.mode ?? 0) << 16) >>> 0, 6)
    tail.writeUInt32LE(at, 10)
    list.push(Buffer.from('PK\x01\x02'), Buffer.from([20, 3]), common, tail, title)
    const file = Buffer.concat([Buffer.from('PK\x03\x04'), common, title, body])
    parts.push(file)
    at += file.length
  }
  const entries = Buffer.concat(list), count = Object.keys(files).length
  const end = Buffer.alloc(18)
  end.writeUInt16LE(count, 4)
  end.writeUInt16LE(count, 6)
  end.writeUInt32LE(entries.length, 8)
  end.writeUInt32LE(at, 12)
  return Buffer.concat([...parts, entries, Buffer.from('PK\x05\x06'), end])
}
