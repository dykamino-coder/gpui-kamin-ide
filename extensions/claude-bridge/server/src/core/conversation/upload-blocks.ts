import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import { isPromptImage, type Uploads } from './submission-attachments'

export function uploadBlocks(
  content: string | ContentBlock[],
  uploads: Uploads,
  slots = new Map<ContentBlock, Uploads[number]>(),
): ContentBlock[] {
  const expanded: ContentBlock[] = typeof content === 'string' ? [{ type: 'text', text: content }] : [...content]
  // Only older receipts rely on inline originals. New uploads have their own
  // identity. The driver removes matched echoes before writing the row, so
  // any other inline images must survive alongside the composer attachments.
  // Two distinct uploads can have identical bytes or even the same filename.
  const inline: ContentBlock[] = []
  const explicit = new Map<string, ContentBlock[]>()
  for (const block of expanded) {
    if (block.type !== 'image' && block.type !== 'attachment') continue
    const source = block.source
    if (source.type === 'url' && !source.url.startsWith('data:')) {
      const matches = explicit.get(source.url) ?? []
      matches.push(block)
      explicit.set(source.url, matches)
    } else if (
      block.type === 'image' ||
      (source.type === 'base64' ? source.media_type.startsWith('image/') : source.url.startsWith('data:image/'))
    )
      inline.push(block)
  }
  for (const upload of uploads) {
    const file = upload.path
    const existing = explicit.get(file)?.shift()
    if (isPromptImage(upload)) {
      if (existing) slots.set(existing, upload)
      else if (upload.uploadId || upload.snapshotOnly || !inline.shift()) {
        const block: ContentBlock = { type: 'attachment', source: { type: 'url', url: file } }
        expanded.push(block)
        slots.set(block, upload)
      }
    } else if (!existing) {
      const kind = upload.ext === '/' ? 'folder' : 'file'
      expanded.push({ type: 'text', text: '\nWorkspace ' + kind + ': ' + JSON.stringify(file) })
    }
  }
  return expanded
}

/** An early native echo could not be removed by the driver until the
 * submission acquired its row. Pair only within that proven row, in order.
 * Each slot consumes one inline occurrence, including equal originals. */
export function reconcileEchoes(
  expanded: ContentBlock[],
  resolved: ContentBlock[],
  slots: ReadonlyMap<ContentBlock, Uploads[number]>,
) {
  const echoes: number[] = []
  const omitted = new Set<number>()
  for (const [index, block] of expanded.entries()) {
    if (block.type !== 'image' && block.type !== 'attachment') continue
    if (!slots.has(block)) {
      if (block.source.type === 'base64' || block.source.url.startsWith('data:')) echoes.push(index)
      continue
    }
    const original = resolved[index]
    const echo = resolved[echoes.shift() ?? -1]
    if (
      original?.type === 'image' &&
      original.source.type === 'base64' &&
      echo?.type === 'image' &&
      echo.source.type === 'base64' &&
      echo.source.data === original.source.data
    )
      omitted.add(index)
  }
  return omitted.size ? resolved.filter((_, i) => !omitted.has(i)) : resolved
}

export function containsMedia(content: string | ContentBlock[]): boolean {
  return (
    Array.isArray(content) &&
    content.some(
      (block) =>
        block.type === 'image' ||
        block.type === 'attachment' ||
        (block.type === 'tool_result' && containsMedia(block.content)),
    )
  )
}
