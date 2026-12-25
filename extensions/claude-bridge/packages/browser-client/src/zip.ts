// The files of a zip archive, read with what a browser has. The host checks the
// names and the sizes once more, so this only has to tell a broken archive.
export interface ZipFile {
  /** With `/` between folders, as the archive has it. */
  path: string
  size: number
  read(): Promise<Uint8Array<ArrayBuffer>>
}

const END = 0x06054b50, ENTRY = 0x02014b50, LOCAL = 0x04034b50
const broken = (why: string) => new Error(`The archive cannot be read: ${why}.`)

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n
})
function crc32(bytes: Uint8Array): number {
  let crc = -1
  for (const byte of bytes) crc = CRC[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return ~crc >>> 0
}

const view = async (zip: Blob, from: number, to: number) => new DataView(await zip.slice(from, to).arrayBuffer())

/** Unpacks `packed`; stops as soon as there is more than the archive said. */
async function inflate(packed: Blob, size: number, name: string): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(size)
  let at = 0
  const reader = packed.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (at + value.length > size) throw broken(`${name} is larger than it says`)
      out.set(value, at)
      at += value.length
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error instanceof TypeError ? broken(`${name} is damaged`) : error
  }
  if (at !== size) throw broken(`${name} is cut off`)
  return out
}

export async function zipFiles(zip: Blob): Promise<ZipFile[]> {
  // The list of files is at the end, before a comment of 64 KB at most.
  const tail = await view(zip, Math.max(0, zip.size - 65_557), zip.size)
  let end = tail.byteLength - 22
  while (end >= 0 && tail.getUint32(end, true) !== END) end--
  if (end < 0) throw broken('it is not a zip file or it is cut off')
  const count = tail.getUint16(end + 10, true), length = tail.getUint32(end + 12, true), start = tail.getUint32(end + 16, true)
  if (count === 0xffff || start === 0xffffffff) throw broken('it is a zip64 file')
  if (start + length > zip.size) throw broken('it is cut off')
  const list = await view(zip, start, start + length)
  const files: ZipFile[] = []
  for (let at = 0, i = 0; i < count; i++) {
    if (at + 46 > length || list.getUint32(at, true) !== ENTRY) throw broken('its list of files is damaged')
    const flags = list.getUint16(at + 8, true), method = list.getUint16(at + 10, true)
    const crc = list.getUint32(at + 16, true), packed = list.getUint32(at + 20, true), size = list.getUint32(at + 24, true)
    const nameLength = list.getUint16(at + 28, true), local = list.getUint32(at + 42, true)
    const next = at + 46 + nameLength + list.getUint16(at + 30, true) + list.getUint16(at + 32, true)
    if (next > length) throw broken('its list of files is damaged')
    const path = new TextDecoder().decode(new Uint8Array(list.buffer, at + 46, nameLength)).replaceAll('\\', '/')
    // The upper half: the mode of a Unix system. A link would lead out of the folder.
    const link = (list.getUint32(at + 38, true) >>> 28) === 0xa
    at = next
    if (path.endsWith('/') || link) continue
    if (flags & 1) throw broken('it has a password')
    if (method !== 0 && method !== 8) throw broken(`${path} is packed in a way browsers do not know`)
    files.push({
      path, size,
      async read() {
        const head = await view(zip, local, local + 30)
        if (head.byteLength < 30 || head.getUint32(0, true) !== LOCAL) throw broken(`${path} is damaged`)
        const from = local + 30 + head.getUint16(26, true) + head.getUint16(28, true)
        const body = zip.slice(from, from + packed)
        const bytes = method === 8 ? await inflate(body, size, path) : new Uint8Array(await body.arrayBuffer())
        if (bytes.length !== size || crc32(bytes) !== crc) throw broken(`${path} is damaged`)
        return bytes
      },
    })
  }
  return files
}
