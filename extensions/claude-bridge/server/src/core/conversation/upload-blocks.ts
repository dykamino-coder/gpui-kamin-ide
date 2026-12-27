import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import { isPromptImage, type Uploads } from './submission-attachments'

export function uploadBlocks(
  content: string | ContentBlock[],
  uploads: Uploads,
  slots = new Map<ContentBlock, Uploads[number]>(),
): ContentBlock[] {
  const expanded: ContentBlock[] = typeof content === 'string' ? [{ type: 'text', text: content }] : [...content]
  // Only older receipts rely on inline originals. New uploads have their own
  // identity. Keep the slots in submission order even if the native journal
  // only contains a subset of the images or puts them in a different order.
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

/** The composer sent an ordered prefix of images. Rebuild it from the
 * proven slots before any extra media. Within this row alone, each original
 * accounts for at most one inline copy unless the driver already removed it. */
export function reconcileEchoes(
  expanded: ContentBlock[],
  resolved: ContentBlock[],
  slots: ReadonlyMap<ContentBlock, Uploads[number]>,
  echoRemoved: boolean,
) {
  const blocks = new Map(expanded.map((block, i) => [block, resolved[i]!]))
  const originals: ContentBlock[] = []
  const copies = new Map<string, number>()
  for (const [slot, upload] of slots) {
    // Older path receipts already paired their images during expansion.
    if (!upload.uploadId && !upload.snapshotOnly) continue
    const original = blocks.get(slot)!
    originals.push(original)
    if (!echoRemoved && original.type === 'image' && original.source.type === 'base64') {
      const { data } = original.source
      copies.set(data, (copies.get(data) ?? 0) + 1)
    }
  }
  if (!originals.length) return resolved
  const result: ContentBlock[] = []
  let inserted = false
  for (const [index, block] of expanded.entries()) {
    const value = resolved[index]!
    const upload = slots.get(block)
    const slot = upload?.uploadId || upload?.snapshotOnly
    if (!inserted && (slot || value.type === 'image')) {
      result.push(...originals)
      inserted = true
    }
    if (slot) continue
    if (
      (block.type === 'image' || block.type === 'attachment') &&
      (block.source.type === 'base64' || block.source.url.startsWith('data:')) &&
      value.type === 'image' &&
      value.source.type === 'base64'
    ) {
      const { data } = value.source
      const remaining = copies.get(data) ?? 0
      if (remaining) {
        copies.set(data, remaining - 1)
        continue
      }
    }
    result.push(value)
  }
  return result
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
