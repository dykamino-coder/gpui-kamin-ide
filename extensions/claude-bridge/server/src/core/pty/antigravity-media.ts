//! Чтение вложений из проверенной папки шага и ожидание вложений живого журнала.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mediaData } from '../conversation/media'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'

export const unavailableText = 'Native tool media unavailable in the conversation journal.'
const missingImages = new WeakSet<ContentBlock>()
export function unavailableMedia(image: boolean): ContentBlock {
  const block: ContentBlock = { type: 'text', text: unavailableText }
  if (image) missingImages.add(block)
  return block
}
export function generatedMedia(block: ContentBlock) {
  return block.type === 'image' || missingImages.has(block)
}

/** Native media are offloaded beneath this conversation, never arbitrary file URIs. */
export function antigravityMedia(
  input: string | undefined,
  row: Record<string, unknown>,
  diagnostic: (reason: string) => void,
  history?: { missing(): void; readFile(file: string, mime: string, index: number): void },
): ContentBlock[] {
  if (!Array.isArray(row.media)) return []
  const blocks: ContentBlock[] = []
  for (const item of row.media) {
    try {
      if (!item || typeof item !== 'object' || typeof item.uri !== 'string') continue
      const uri: string = item.uri
      if (!uri.startsWith('file:') && !path.isAbsolute(uri) && !path.win32.isAbsolute(uri)) {
        const inline = /^data:([^;,]+);base64,(.*)$/s.exec(uri)
        const mime = inline?.[1] ?? (typeof item.mime_type === 'string' ? item.mime_type : 'application/octet-stream')
        const type = mime.startsWith('image/') ? 'image' : 'attachment'
        const source = inline
          ? { type: 'base64' as const, media_type: mime, data: inline[2]! }
          : { type: 'url' as const, url: uri }
        blocks.push({ type, source })
        continue
      }
      if (!input || typeof item.mime_type !== 'string') throw new Error()
      if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(item.mime_type)) throw new Error()
      if (!Number.isSafeInteger(row.step_index) || Number(row.step_index) < 0) throw new Error()
      const expected = path.resolve(fs.realpathSync(path.dirname(input)), '..', 'steps', String(row.step_index))
      const requested = uri.startsWith('file:') ? fileURLToPath(uri) : uri
      if (!path.isAbsolute(requested)) throw new Error()
      const requestedRelative = path.relative(expected, requested)
      if (!requestedRelative || requestedRelative.startsWith('..') || path.isAbsolute(requestedRelative))
        throw new Error()
      const root = fs.realpathSync(expected)
      if (root !== expected) throw new Error()
      const file = fs.realpathSync(requested)
      const relative = path.relative(root, file)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error()
      const stat = fs.statSync(file)
      if (!stat.isFile()) throw new Error()
      if (history) {
        history.readFile(file, item.mime_type, blocks.length)
        blocks.push(unavailableMedia(true))
        continue
      }
      const data = fs.readFileSync(file)
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: item.mime_type, data: data.toString('base64') },
      })
    } catch (error) {
      // The native step can precede its offloaded file. Journal import must
      // retry that row, rather than persist an irreversible text replacement.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !history) throw error
      history?.missing()
      diagnostic('native tool media unavailable or outside the conversation step')
      blocks.push(unavailableMedia(!!history && item?.mime_type?.startsWith?.('image/')))
    }
  }
  return blocks
}

type Pending = { key: string; retryAt: number; blocks?: ContentBlock[] }

/** The journal pauses at the first missing attachment. A rewind may replace
 * that row while a URL is still loading. Never retain its bytes after that. */
export class StepMediaReader {
  private pending?: Pending

  reset(): void {
    this.pending = undefined
  }

  read(input: string, row: Record<string, unknown>, key: string, diagnostic: (why: string) => void) {
    const cached = this.pending
    if (cached?.key === key && !cached.blocks && Date.now() < cached.retryAt) return
    this.reset()
    if (cached?.key === key && cached.blocks) return cached.blocks
    const unavailable = () => diagnostic('media data unavailable; native row not acknowledged')
    try {
      const media = antigravityMedia(input, row, diagnostic)
      if (!media.some((b) => (b.type === 'image' || b.type === 'attachment') && b.source.type === 'url')) return media
      const pending: Pending = { key, retryAt: Infinity }
      this.pending = pending
      void Promise.all(
        media.map(async (b) =>
          (b.type === 'image' || b.type === 'attachment') && b.source.type === 'url'
            ? { ...b, source: await mediaData(b) }
            : b,
        ),
      ).then(
        (blocks) => {
          if (this.pending === pending) pending.blocks = blocks
        },
        () => {
          if (this.pending !== pending) return
          pending.retryAt = Date.now() + 5000
          unavailable()
        },
      )
    } catch {
      unavailable()
    }
    return undefined
  }
}
