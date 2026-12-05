// Provider media is data, never a compaction placeholder. Images use native
// image blocks. Other MIME types use content-addressed files owned by this
// conversation and a Read URI understood by the server's Bridge gateway.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { ContentBlock } from '../../shared/jsonl-types'
import type { LogItem } from './unified-log'
import { submittedAttachments } from './submission-attachments'

export const MEDIA_URI = 'bridge-media://'

export type AttachmentData = { type: 'base64'; media_type: string; data: string }
/** Workspace files need the workspace's reader, not the journal host's fs. */
export type AttachmentReader = (file: string) => Promise<AttachmentData>

/** A text fallback cannot acknowledge pixels that have never been read. */
export class MediaUnavailable extends Error {
  constructor(cause: unknown) {
    super(`Attachment delivery is pending: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = 'MediaUnavailable'
  }
}

export function imageMime(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg'
  if (/^GIF8[79]a/.test(data.subarray(0, 6).toString('ascii'))) return 'image/gif'
  if (data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP')
    return 'image/webp'
  return undefined
}

function encodedMedia(data: Buffer, declared: string) {
  return { type: 'base64' as const, media_type: imageMime(data) ?? declared, data: data.toString('base64') }
}

export async function mediaData(
  block: Extract<ContentBlock, { type: 'image' | 'attachment' }>,
  readAttachment?: AttachmentReader,
) {
  const source = block.source
  if (source.type === 'base64') return encodedMedia(Buffer.from(source.data, 'base64'), source.media_type)
  const inline = /^data:([^;,]+);base64,(.*)$/s.exec(source.url)
  if (inline) return encodedMedia(Buffer.from(inline[2]!, 'base64'), inline[1]!)
  if (source.url.startsWith('file:') || path.isAbsolute(source.url) || path.win32.isAbsolute(source.url)) {
    const file = source.url.startsWith('file:') ? fileURLToPath(source.url) : source.url
    try {
      return encodedMedia(fs.readFileSync(file), block.type === 'image' ? 'image/png' : 'application/octet-stream')
    } catch (error) {
      if (!readAttachment) throw error
      const data = await readAttachment(file)
      return encodedMedia(Buffer.from(data.data, 'base64'), data.media_type)
    }
  }
  const response = await fetch(source.url, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`Media read failed: HTTP ${response.status}`)
  return encodedMedia(
    Buffer.from(await response.arrayBuffer()),
    response.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream',
  )
}

/** Resolve structural attachments before native delivery. Missing originals
 * remain visible as missing; ordinary path text is never interpreted as media. */
export async function nativeMedia(
  items: readonly LogItem[],
  log: string,
  conversationDir?: string,
  readAttachment?: AttachmentReader,
): Promise<LogItem[]> {
  const dir = conversationDir ?? (log ? path.dirname(log) : undefined)
  const data = async (block: Extract<ContentBlock, { type: 'image' | 'attachment' }>) => {
    const url = block.source.type === 'url' ? block.source.url : undefined
    const cache =
      url && dir ? path.join(dir, 'media', `path-${createHash('sha256').update(url).digest('hex')}.json`) : undefined
    if (cache && fs.existsSync(cache)) return JSON.parse(fs.readFileSync(cache, 'utf8')) as AttachmentData
    const source = await mediaData(block, readAttachment)
    if (cache) {
      fs.mkdirSync(path.dirname(cache), { recursive: true })
      const temporary = `${cache}.${randomUUID()}.tmp`
      try {
        fs.writeFileSync(temporary, JSON.stringify(source), { mode: 0o600 })
        fs.renameSync(temporary, cache)
      } finally {
        fs.rmSync(temporary, { force: true })
      }
    }
    return source
  }
  const blocks = async (
    content: string | ContentBlock[],
    uploads: readonly string[],
  ): Promise<string | ContentBlock[]> => {
    const explicit = new Set<string>()
    if (Array.isArray(content))
      for (const block of content) {
        if ((block.type === 'image' || block.type === 'attachment') && block.source.type === 'url')
          explicit.add(block.source.url)
      }
    const uploaded = (text: string): ContentBlock[] => {
      const result: ContentBlock[] = []
      for (const file of uploads)
        if (text.includes(file) && !explicit.has(file)) {
          explicit.add(file)
          result.push({ type: 'attachment', source: { type: 'url', url: file } })
        }
      return result
    }
    const input = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content
    const expanded = input.flatMap((block) => (block.type === 'text' ? [block, ...uploaded(block.text)] : [block]))
    if (typeof content === 'string' && expanded.length === 1) return content
    const resolved: ContentBlock[] = []
    for (const block of expanded) {
      const resolve = async (): Promise<ContentBlock> => {
        if (block.type === 'tool_result') return { ...block, content: await blocks(block.content, []) }
        if (block.type !== 'image' && block.type !== 'attachment') return block
        try {
          const source = await data(block)
          // Available pixels belong in the target's native history. Its own
          // context management decides how to fit them alongside earlier text.
          if (source.media_type.startsWith('image/')) {
            return { type: 'image', source }
          }
          if (!conversationDir && !log) throw new Error('Media sidecar needs a conversation journal')
          const key = createHash('sha256').update(source.media_type).update('\0').update(source.data).digest('hex')
          const dir = path.join(conversationDir ?? path.dirname(log), 'media')
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(source), { mode: 0o600 })
          return {
            type: 'text',
            text: `Attachment (${source.media_type}, ${Buffer.byteLength(source.data, 'base64')} bytes). Read the complete original data with Bridge Read: {"file_path":"${MEDIA_URI}${key}"}. For large data use byte_offset and byte_limit to read successive chunks.`,
          }
        } catch (error) {
          return {
            type: 'text',
            text: `Attachment unavailable: ${error instanceof Error ? error.message : String(error)}`,
          }
        }
      }
      resolved.push(await resolve())
    }
    return resolved
  }
  const result: LogItem[] = []
  for (const item of items) {
    const content = item.entry.message?.content
    const text =
      typeof content === 'string'
        ? content
        : content
            ?.filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('')
    const uploads =
      item.entry.type === 'user' && text !== undefined
        ? submittedAttachments(item.entry.engine ?? 'claude', item.entry.sessionId ?? '', text)
        : []
    result.push({
      ...item,
      entry: {
        ...item.entry,
        ...(item.entry.message
          ? {
              message: {
                ...item.entry.message,
                ...(item.entry.message.content !== undefined
                  ? {
                      content: await blocks(item.entry.message.content, uploads),
                    }
                  : {}),
              },
            }
          : {}),
      },
    })
  }
  return result
}

/** Only opaque hashes in the active conversation are addressable. Raw bytes
 * are returned as base64 chunks, retaining arbitrary MIME types losslessly. */
export function readMedia(dir: string, uri: string, input: Record<string, unknown>) {
  const key = uri.slice(MEDIA_URI.length)
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid Bridge media URI')
  const source = JSON.parse(fs.readFileSync(path.join(dir, 'media', `${key}.json`), 'utf8')) as {
    media_type: string
    data: string
  }
  const data = Buffer.from(source.data, 'base64')
  const offset = typeof input.byte_offset === 'number' ? input.byte_offset : 0
  const limit = typeof input.byte_limit === 'number' ? input.byte_limit : 256 * 1024
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 256 * 1024)
    throw new Error('Invalid media byte range')
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          mime_type: source.media_type,
          encoding: 'base64',
          byte_offset: offset,
          total_bytes: data.length,
          data: data.subarray(offset, offset + limit).toString('base64'),
        }),
      },
    ],
  }
}
