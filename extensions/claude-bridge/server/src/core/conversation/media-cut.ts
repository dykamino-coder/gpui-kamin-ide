// Deliveries stored by older Bridge versions cut the media of a conversation apart
// from its text. Such a delivery is repeated with the same cut.

import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { DeliveryBudget } from './continuation'
import type { LogItem } from './log-read'
import { isTurnEntry } from './turn-entries'

/** The rows with their media as rows of their own, addressed by media ids. */
export function addressMedia(
  items: readonly LogItem[],
  budget: DeliveryBudget,
  tokens: number,
): { text: LogItem[]; media: LogItem[] } {
  const text: LogItem[] = []
  const media: LogItem[] = []
  // A result's pixels belong to its call. Keep the entire connected exchange
  // outside the text cut, including other calls sharing one native record.
  const calls = new Set<string>()
  const hasMedia = (content: string | readonly ContentBlock[]): boolean =>
    Array.isArray(content) &&
    content.some(
      (b) => b.type === 'image' || b.type === 'attachment' || (b.type === 'tool_result' && hasMedia(b.content)),
    )
  for (const { entry } of items)
    if (Array.isArray(entry.message?.content))
      for (const b of entry.message.content)
        if (b.type === 'tool_result' && b.tool_use_id && hasMedia(b.content)) calls.add(b.tool_use_id)
  const connected = (blocks: readonly ContentBlock[]) =>
    blocks.some(
      (b) =>
        (b.type === 'tool_use' && !!b.id && calls.has(b.id)) ||
        (b.type === 'tool_result' && !!b.tool_use_id && calls.has(b.tool_use_id)),
    )
  let previous = -1
  while (previous !== calls.size) {
    previous = calls.size
    for (const { entry } of items) {
      const blocks = entry.message?.content
      if (!Array.isArray(blocks) || !connected(blocks)) continue
      for (const b of blocks) {
        if (b.type === 'tool_use' && b.id) calls.add(b.id)
        else if (b.type === 'tool_result' && b.tool_use_id) calls.add(b.tool_use_id)
      }
    }
  }
  const costs = (blocks: readonly ContentBlock[]): number[] =>
    blocks.flatMap((b) =>
      b.type === 'tool_result' && Array.isArray(b.content)
        ? costs(b.content)
        : b.type === 'image' || b.type === 'attachment'
          ? [budget.estimate([b])]
          : [],
    )
  const addressed = (item: LogItem, content: ContentBlock[], uuid = item.entry.uuid): LogItem => ({
    ...item,
    entry: {
      ...item.entry,
      uuid,
      bridgeMedia: { costs: costs(content), tokens },
      message: { ...item.entry.message!, content },
    } as JsonlEntry,
  })
  for (const item of items) {
    const content = item.entry.message?.content
    if (!Array.isArray(content) || !isTurnEntry(item.entry)) {
      text.push(item)
      continue
    }
    if (connected(content)) {
      media.push(addressed(item, content))
      continue
    }
    const extract = (blocks: ContentBlock[], prefix = ''): ContentBlock[] =>
      blocks.flatMap((block, i) => {
        const key = `${prefix}${i}`
        if (block.type === 'tool_result' && Array.isArray(block.content))
          return [{ ...block, content: extract(block.content, `${key}.`) }]
        if (block.type !== 'image' && block.type !== 'attachment') return [block]
        media.push(addressed(item, [block], `${item.entry.uuid}:media:${key}`))
        return []
      })
    const ordinary = extract(content)
    if (ordinary.length)
      text.push({ ...item, entry: { ...item.entry, message: { ...item.entry.message!, content: ordinary } } })
  }
  return { text, media }
}

/** Both parts in the order of the log. */
export function mergeMedia(text: readonly LogItem[], media: readonly LogItem[]): LogItem[] {
  return [...text, ...media].sort((a, b) => a.offset - b.offset)
}
