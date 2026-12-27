import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AttachmentData } from './media'

export async function cachedMedia(file: string): Promise<AttachmentData | undefined> {
  try {
    return JSON.parse(await fs.promises.readFile(file, 'utf8')) as AttachmentData
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

/** Both the URL cache and Read URIs must expose only complete snapshots. */
export async function saveMedia(file: string, source: AttachmentData) {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    await fs.promises.writeFile(temporary, JSON.stringify(source), { mode: 0o600, flag: 'wx' })
    await fs.promises.rename(temporary, file)
  } finally {
    await fs.promises.rm(temporary, { force: true })
  }
}

function readAt(fd: number, position: number, size: number) {
  const buffer = Buffer.allocUnsafe(size)
  let done = 0
  while (done < size) {
    const count = fs.readSync(fd, buffer, done, size - done, position + done)
    if (!count) throw new Error('Incomplete Bridge media file')
    done += count
  }
  return buffer.toString('latin1')
}

// encodedMedia emits compact JSON with canonical base64 as its final field.
// Only seek inside this exact layout. Other serializations use the JSON reader.
const header = /^\{"type":"base64","media_type":"([\x20-\x21\x23-\x5b\x5d-\x7e]+?)","data":"/
function readCanonical(fd: number, offset: number, limit: number) {
  const size = fs.fstatSync(fd).size
  const prefix = header.exec(readAt(fd, 0, Math.min(256, size)))
  if (!prefix) return
  const base = prefix[0].length
  const length = size - base - 2
  if (length < 4 || length % 4) return
  const tail = readAt(fd, size - 6, 6)
  if (!tail.endsWith('"}')) return
  const total = (length / 4) * 3 - (tail[2] === '=' ? 2 : tail[3] === '=' ? 1 : 0)
  const metadata = { mime_type: prefix[1], total_bytes: total }
  if (offset >= total) return { ...metadata, data: '' }

  // Expand the byte window to complete base64 quartets, then trim the decoded edges.
  const start = Math.floor(offset / 3) * 4
  const end = Math.ceil(Math.min(total, offset + limit) / 3) * 4
  const encoded = readAt(fd, base + start, end - start)
  if (/[^A-Za-z0-9+/=]/.test(encoded)) return
  if (offset % 3 === 0 && (limit % 3 === 0 || offset + limit >= total)) return { ...metadata, data: encoded }
  const chunk = Buffer.from(encoded, 'base64')
  return { ...metadata, data: chunk.subarray(offset % 3, (offset % 3) + limit).toString('base64') }
}

export function mediaPage(file: string, offset: number, limit: number) {
  const fd = fs.openSync(file, 'r')
  try {
    const page = readCanonical(fd, offset, limit)
    if (page) return page
    // All reads above were positional and left the descriptor at byte zero.
    const source = JSON.parse(fs.readFileSync(fd, 'utf8')) as AttachmentData
    const bytes = Buffer.from(source.data, 'base64')
    return {
      mime_type: source.media_type,
      total_bytes: bytes.length,
      data: bytes.subarray(offset, offset + limit).toString('base64'),
    }
  } finally {
    fs.closeSync(fd)
  }
}
