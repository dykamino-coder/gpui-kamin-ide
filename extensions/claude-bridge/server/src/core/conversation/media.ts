// Provider media is data, never a compaction placeholder. Images use native
// image blocks. Other MIME types use content-addressed files owned by this
// conversation and a Read URI understood by the server's Bridge gateway.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { cachedMedia, mediaPage, saveMedia } from './media-sidecar'
import { fileURLToPath } from 'node:url'
import { READ_MEDIA, READ_MEDIA_BYTES, rangeError } from '@kamin/bridge-contracts/file-tool-contract'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import type { ContinuationContext } from './continuation'
import type { LogItem } from './log-read'
import { remoteMedia } from './remote-media'
import { LEGACY_AGENT_ENGINE } from '../engine/engines'
import { containsMedia, uploadBlocks } from './upload-blocks'
import { uploadFile, attachmentLookup, isPromptImage, type Uploads } from './submission-attachments'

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

/** Validate in bounded chunks. Strict decoding checks trailing bits, byte counts rule out whitespace. */
function canonicalBase64(data: string): boolean {
  if (data.length % 4 || !Uint8Array.prototype.setFromBase64) return false
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  const stride = 65536
  const scratch = new Uint8Array(Math.min(data.length, stride) * 0.75)
  try {
    for (let i = 0; i < data.length; i += stride) {
      const part = data.slice(i, i + stride)
      const { written } = scratch.setFromBase64(part, { lastChunkHandling: 'strict' })
      if (written !== part.length * 0.75 - (i + stride >= data.length ? padding : 0)) return false
    }
    return true
  } catch {
    return false
  }
}

function fromBase64(data: string, declared: string): AttachmentData {
  if (!canonicalBase64(data)) {
    return encodedMedia(Buffer.from(data, 'base64'), declared)
  }
  return { type: 'base64', media_type: imageMime(Buffer.from(data.slice(0, 16), 'base64')) ?? declared, data }
}

/** The bytes a `data:` URL holds, as a native source; undefined for any other URL. */
export function inlineMedia(url: string): AttachmentData | undefined {
  const inline = /^data:([^;,]+)(?:;[^;,]+)*;base64,(.+)$/is.exec(url)
  return inline ? fromBase64(inline[2]!, inline[1]!) : undefined
}

export async function mediaData(
  block: Extract<ContentBlock, { type: 'image' | 'attachment' }>,
  readAttachment?: AttachmentReader,
) {
  const source = block.source
  if (source.type === 'base64') return fromBase64(source.data, source.media_type)
  const inline = inlineMedia(source.url)
  if (inline) return inline
  if (source.url.startsWith('file:') || path.isAbsolute(source.url) || path.win32.isAbsolute(source.url)) {
    const file = source.url.startsWith('file:') ? fileURLToPath(source.url) : source.url
    try {
      return encodedMedia(
        await fs.promises.readFile(file),
        block.type === 'image' ? 'image/png' : 'application/octet-stream',
      )
    } catch (error) {
      if (!readAttachment) throw error
      const data = await readAttachment(file)
      return fromBase64(data.data, data.media_type)
    }
  }
  const { bytes, declared } = await remoteMedia(source.url)
  return encodedMedia(bytes, declared)
}

/** Resolve structural attachments before native delivery. Missing originals
 * remain visible as missing; ordinary path text is never interpreted as media. */
export async function nativeMedia(
  items: readonly LogItem[],
  { log, conversationDir, readAttachment, conversationId }: ContinuationContext,
): Promise<LogItem[]> {
  const dir = conversationDir ?? (log ? path.dirname(log) : undefined)
  const saved = new Set<string>()
  const data = async (
    block: Extract<ContentBlock, { type: 'image' | 'attachment' }>,
    workspace: boolean,
    cacheFor?: (path: string) => string,
  ) => {
    const url = block.source.type === 'url' && !/^data:/i.test(block.source.url) ? block.source.url : undefined
    const cache =
      workspace && url && cacheFor
        ? cacheFor(url)
        : url && dir
          ? path.join(dir, 'media', `path-${createHash('sha256').update(url).digest('hex')}.json`)
          : undefined
    const stored = cache && (await cachedMedia(cache))
    if (stored) return stored
    const source =
      workspace && url && readAttachment
        ? await readAttachment(url).then((value) => fromBase64(value.data, value.media_type))
        : await mediaData(block, readAttachment)
    if (cache) await saveMedia(cache, source)
    return source
  }
  const blocks = async (
    content: string | ContentBlock[],
    uploads: Uploads,
    cacheFor?: (path: string) => string,
  ): Promise<string | ContentBlock[]> => {
    const originals = new Set<string>()
    if (uploads.length && Array.isArray(content))
      for (const block of content) {
        if (block.type !== 'image' && block.type !== 'attachment') continue
        const bytes = block.source.type === 'base64' ? block.source.data : inlineMedia(block.source.url)?.data
        if (bytes) originals.add(bytes)
      }
    const expanded = uploadBlocks(content, uploads)
    if (typeof content === 'string' && expanded.length === 1) return content
    const resolved: ContentBlock[] = []
    for (const block of expanded) {
      const resolve = async (): Promise<ContentBlock> => {
        if (block.type === 'tool_result') return { ...block, content: await blocks(block.content, []) }
        if (block.type !== 'image' && block.type !== 'attachment') return block
        try {
          const url = block.source.type === 'url' ? block.source.url : undefined
          const source = await data(
            block,
            uploads.some((a) => a.path === url && isPromptImage(a)),
            cacheFor,
          )
          // Available pixels belong in the target's native history. Its own
          // context management decides how to fit them alongside earlier text.
          if (source.media_type.startsWith('image/')) {
            return { type: 'image', source }
          }
          if (!dir) throw new Error('Media sidecar needs a conversation journal')
          const key = createHash('sha256').update(source.media_type).update('\0').update(source.data).digest('hex')
          if (!saved.has(key)) {
            await saveMedia(path.join(dir, 'media', key + '.json'), source)
            saved.add(key)
          }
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
      const value = await resolve()
      if (
        value.type === 'image' &&
        value.source.type === 'base64' &&
        originals.has(value.source.data) &&
        Array.isArray(content) &&
        !content.includes(block)
      )
        continue
      resolved.push(value)
    }
    return resolved
  }
  const submittedAttachments = attachmentLookup(log)
  const result: LogItem[] = []
  for (const item of items) {
    const { entry } = item
    const content = entry.message?.content
    if (content === undefined) {
      result.push(item)
      continue
    }
    const engine = entry.engine ?? LEGACY_AGENT_ENGINE
    const manifest =
      item.uploads && [entry.sessionId, conversationId].includes(item.uploads.owner)
        ? item.uploads
        : entry.type === 'user' && entry.uuid
          ? submittedAttachments(engine, entry.sessionId ?? '', entry.uuid, conversationId, entry)
          : undefined
    const uploads = manifest?.attachments ?? []
    // The journal is immutable. Only rebuild messages whose media needs conversion.
    if (!uploads.length && !containsMedia(content)) {
      result.push(item)
      continue
    }
    const id = manifest?.id
    const resolved = await blocks(
      content,
      uploads,
      manifest && id ? (file) => uploadFile(engine, manifest.cacheOwner ?? manifest.owner, id, file) : undefined,
    )
    result.push({ ...item, entry: { ...entry, message: { ...entry.message!, content: resolved } } })
  }
  return result
}

/** Only opaque hashes in the active conversation are addressable. Raw bytes
 * are returned as base64 chunks, retaining arbitrary MIME types losslessly. */
export function readMedia(dir: string, uri: string, input: Record<string, unknown>) {
  const key = uri.slice(MEDIA_URI.length)
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid Bridge media URI')
  const invalid = rangeError(input, READ_MEDIA)
  if (invalid) throw new Error('Invalid media byte range: ' + invalid)
  if (input.offset !== undefined || input.limit !== undefined)
    throw new Error('Use byte_offset and byte_limit for bridge-media:// attachments')
  const offset = (input.byte_offset as number | undefined) ?? 0
  const limit = (input.byte_limit as number | undefined) ?? READ_MEDIA_BYTES
  const page = mediaPage(path.join(dir, 'media', key + '.json'), offset, limit)
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          ...page,
          encoding: 'base64',
          byte_offset: offset,
        }),
      },
    ],
  }
}
