// One assistant message from its transcript records. An engine writes one
// message as several records: one per content block, each with its own uuid
// and the same `message.id` (Claude's JSONL). A reader must join them; a
// repeat of a record (a replay, a reconnect) is the same uuid, not a new block.
// Every reader uses this one assembler: the public session's replies and the
// chat view's store. The source records are kept with the joined message, so
// a later or earlier part (a reverse page) is put in order again by
// `orderEntries`, never appended in arrival order.
import type { ContentBlock } from './transcript-model.js'
import { orderEntries, uuidsOf } from './order-entries.js'

/** A transcript record as the assembler reads it. */
export interface AssistantPart<T> {
  type?: string | undefined
  uuid?: string | undefined
  parentUuid?: string | null | undefined
  timestamp?: string | undefined
  _pos?: number | undefined
  _ord?: number | undefined
  __streaming?: boolean | undefined
  /** The uuids of every record joined into this one. */
  __uuids?: string[] | undefined
  /** The source records of a joined message, in order. */
  __assistantParts?: T[] | undefined
  message?: { id?: string | undefined; content?: unknown } | undefined
}

/** The blocks a part contributes to the joined message (a view may annotate them). */
export type PartBlocks<T> = (part: T) => unknown[]

/** Both wire forms contribute to a joined answer. Arrays retain their identity
 * and optional renderer annotations; string content becomes one text block. */
export function assistantBlocks(part: Pick<AssistantPart<unknown>, 'message'>): ContentBlock[] {
  const content = part.message?.content
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return Array.isArray(content) ? content : []
}

/** The record `incoming` joined into `target` (both of one message): the
 *  source records in order, the first one's place and parent, the last one's
 *  fields, every block once per record. */
export function mergeAssistantEntry<T extends AssistantPart<T>>(target: T, incoming: T, blocks: PartBlocks<T> = assistantBlocks): T {
  const parts = orderEntries([
    ...(target.__assistantParts ?? (target.__streaming === undefined ? [target] : [])),
    ...(incoming.__assistantParts ?? [incoming]),
  ])
  return assemble(parts, uuidsOf(target), blocks)
}

function assemble<T extends AssistantPart<T>>(parts: T[], prior: string[], blocks: PartBlocks<T>): T {
  const first = parts[0]!
  const last = parts[parts.length - 1]!
  return {
    ...last,
    // The message starts at the FIRST block and ends at the LAST uuid. Keeping
    // the last block's internal parent would sever the conversation chain.
    parentUuid: first.parentUuid,
    _pos: first._pos,
    _ord: first._ord,
    timestamp: first.timestamp,
    message: { ...last.message!, content: parts.flatMap(blocks) },
    __streaming: undefined,
    __assistantParts: parts,
    __uuids: [...new Set([...prior, ...parts.flatMap(uuidsOf)])],
  }
}

/** Every message of `entries` joined from its records, at its first record's
 *  place; other records stay as they are. */
export function foldAssistantEntries<T extends AssistantPart<T>>(entries: T[], blocks: PartBlocks<T> = assistantBlocks): T[] {
  const out: T[] = []
  const indices = new Map<string, number>()
  const groups = new Map<number, T[]>()
  for (const entry of entries) {
    const id = entry.type === 'assistant' ? entry.message?.id : undefined
    const index = id ? indices.get(id) : undefined
    if (index !== undefined) {
      const prior = groups.get(index)
      if (prior) prior.push(entry)
      else groups.set(index, [out[index]!, entry])
    } else {
      if (id) indices.set(id, out.length)
      out.push(entry)
    }
  }
  for (const [index, parts] of groups) out[index] = foldAssistantParts(parts, blocks)
  return out
}

/** The records of one message joined once. Records that are already joined
 *  messages or streaming stubs are merged one by one to keep their sources. */
export function foldAssistantParts<T extends AssistantPart<T>>(parts: T[], blocks: PartBlocks<T> = assistantBlocks): T {
  if (parts.length <= 2 || parts.some((part) => part.__assistantParts || part.__streaming !== undefined || part.__uuids)) {
    return parts.reduce((target, incoming) => mergeAssistantEntry(target, incoming, blocks))
  }
  return assemble(orderEntries(parts), parts.flatMap((part) => (part.uuid ? [part.uuid] : [])), blocks)
}
