// Provider media is data, never a compaction placeholder. Images use native
// image blocks. Other MIME types use content-addressed files owned by this
// conversation and a Read URI understood by the server's Bridge gateway.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { ContentBlock } from '../../shared/jsonl-types'
import type { LogItem } from './unified-log'

export const MEDIA_URI = 'bridge-media://'

/** A text fallback cannot acknowledge pixels that have never been read. */
export class MediaUnavailable extends Error {
  constructor(cause: unknown) {
    super(`Attachment delivery is pending: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = 'MediaUnavailable'
  }
}

export async function mediaData(block: Extract<ContentBlock, { type: 'image' | 'attachment' }>) {
  const source = block.source
  if (source.type === 'base64') return source
  const inline = /^data:([^;,]+);base64,(.*)$/s.exec(source.url)
  if (inline) return { type: 'base64' as const, media_type: inline[1]!, data: inline[2]! }
  if (source.url.startsWith('file:') || path.isAbsolute(source.url)) {
    const file = source.url.startsWith('file:') ? fileURLToPath(source.url) : source.url
    return {
      type: 'base64' as const,
      media_type: block.type === 'image' ? 'image/png' : 'application/octet-stream',
      data: fs.readFileSync(file).toString('base64'),
    }
  }
  const response = await fetch(source.url, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`Media read failed: HTTP ${response.status}`)
  return {
    type: 'base64' as const,
    media_type: response.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream',
    data: Buffer.from(await response.arrayBuffer()).toString('base64'),
  }
}

/** Resolve URL sources before writing a native delivery. A failure leaves the
 * delivery unacknowledged; silently replacing unavailable media loses data. */
export async function nativeMedia(
  items: readonly LogItem[],
  log: string,
  conversationDir?: string,
): Promise<LogItem[]> {
  type Allowance = { cost?: number; costs?: number[]; tokens: number }
  const allowanceOf = (item: LogItem) => (item.entry as typeof item.entry & { bridgeMedia?: Allowance }).bridgeMedia
  const allowances = items.flatMap((item) => (allowanceOf(item) ? [allowanceOf(item)!] : []))
  let remaining = allowances.length ? Math.min(...allowances.map((a) => a.tokens)) : Infinity
  const blocks = async (content: string | ContentBlock[], costs: number[]): Promise<string | ContentBlock[]> => {
    if (typeof content === 'string') return content
    const resolved: ContentBlock[] = []
    for (const block of content) {
      const resolve = async (): Promise<ContentBlock> => {
        if (block.type === 'tool_result') return { ...block, content: await blocks(block.content, costs) }
        if (block.type !== 'image' && block.type !== 'attachment') return block
        const cost = costs.shift() ?? 0
        try {
          const source = await mediaData(block)
          // Claude's native image limit is 5 MiB. Use the same carrier for every
          // driver when bytes exceed it, so the shared Read path stays available.
          if (
            block.type === 'image' &&
            source.media_type.startsWith('image/') &&
            Buffer.byteLength(source.data, 'base64') <= 5 * 1024 * 1024 &&
            cost <= remaining
          ) {
            remaining -= cost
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
          throw new MediaUnavailable(error)
        }
      }
      // A single deterministic traversal owns the shared allowance. Parallel
      // resolutions would overspend it and make retries choose different pixels.
      resolved.push(await resolve())
    }
    return resolved
  }
  const result: LogItem[] = []
  for (const item of items) {
    const allowance = allowanceOf(item)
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
                      content: await blocks(item.entry.message.content, [
                        ...(allowance?.costs ?? (allowance?.cost !== undefined ? [allowance.cost] : [])),
                      ]),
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
