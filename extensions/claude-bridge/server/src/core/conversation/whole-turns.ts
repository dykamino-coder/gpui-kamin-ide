// Where a copy of the conversation may end (continuation.ts): after whole
// turns, so no native session gets a call whose result is still to come.

import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { isTurnEntry } from './continuation'
import { ENGINE_SWITCH_SUBTYPE, type LogItem } from './unified-log'

/** Tool calls waiting for their result, each with the reply that made it. */
type Waiting = Map<string, string | undefined>

/** The model reply `e` is a row of. A row of pictures alone is what a finished
 *  call made (Antigravity writes it beside calls still running), not a reply. */
function replyOf(e: JsonlEntry): string | undefined {
  const content = e.message?.content
  if (e.type !== 'assistant' || !isTurnEntry(e)) return undefined
  if (Array.isArray(content) && content.every((b) => b.type === 'image')) return undefined
  return e.message?.id
}

/** Forget the calls that can get no result any more when `e` arrives. An
 *  engine switch closes them all: the engine that made them has left. An
 *  in-engine model switch closes none. The next reply closes those of the
 *  replies before it: a model is asked again only once every call has its
 *  result, so a call still open was cut (its CLI was killed mid-call). */
function closeCut(waiting: Waiting, e: JsonlEntry): void {
  const marker = e as JsonlEntry & { subtype?: unknown; engine?: unknown; fromEngine?: unknown }
  if (marker.type === 'system' && marker.subtype === ENGINE_SWITCH_SUBTYPE) {
    if (!marker.fromEngine || marker.fromEngine !== marker.engine) waiting.clear()
    return
  }
  const reply = replyOf(e)
  if (reply === undefined) return
  for (const [call, madeBy] of waiting) if (madeBy !== reply) waiting.delete(call)
}

function track(waiting: Waiting, e: JsonlEntry): void {
  if (!isTurnEntry(e) || !Array.isArray(e.message?.content)) return
  for (const block of e.message.content) {
    if (block.type === 'tool_use' && block.id) waiting.set(block.id, e.message.id)
    else if (block.type === 'tool_result') waiting.delete(block.tool_use_id)
  }
}

/**
 * The prefix of `items` made of whole turns: it ends where no tool call is
 * waiting for its result. A turn still running is left for later; a call that
 * was cut stops nothing past the switch or the reply that came after it.
 */
export function wholeTurns(items: readonly LogItem[]): LogItem[] {
  const waiting: Waiting = new Map()
  let end = 0
  items.forEach((item, i) => {
    closeCut(waiting, item.entry)
    if (waiting.size === 0) end = i
    track(waiting, item.entry)
    if (waiting.size === 0) end = i + 1
  })
  return items.slice(0, end)
}
