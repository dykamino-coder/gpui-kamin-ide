import { deflateRawSync } from 'node:zlib'

/** A zip with one file, laid out as the release of the GitHub connector. */
export function githubArchive(name: string, bytes: Buffer) {
  const entry = Buffer.from(name)
  const data = deflateRawSync(bytes)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(entry.length, 26)
  const directory = Buffer.alloc(46)
  directory.writeUInt32LE(0x02014b50)
  directory.writeUInt16LE(8, 10)
  directory.writeUInt32LE(data.length, 20)
  directory.writeUInt32LE(bytes.length, 24)
  directory.writeUInt16LE(entry.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(local.length + entry.length + data.length, 16)
  return Buffer.concat([local, entry, data, directory, entry, end])
}
