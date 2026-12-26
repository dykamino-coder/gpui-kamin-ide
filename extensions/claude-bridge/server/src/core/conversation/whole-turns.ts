// Where a copy of the conversation may end (continuation.ts): after whole
// turns, so no native session gets a call whose result is still to come.

import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { isTurnEntry } from './turn-entries'
import type { LogItem } from './log-read'
import { ENGINE_SWITCH_SUBTYPE } from './switch-record'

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
 * Lets rows through in whole turns: up to where no tool call is waiting for
 * its result. A turn still running is held back; a call that was cut stops
 * nothing past the switch or the reply that came after it.
 */
export class WholeTurns {
  private readonly waiting: Waiting = new Map()
  private held: LogItem[] = []

  /** Rows of a turn that is not over. */
  get running(): boolean {
    return this.held.length > 0
  }

  /** The rows `item` completes, in order. */
  push(item: LogItem): LogItem[] {
    closeCut(this.waiting, item.entry)
    const before = this.waiting.size === 0 ? this.held.splice(0) : []
    track(this.waiting, item.entry)
    this.held.push(item)
    return this.waiting.size === 0 ? [...before, ...this.held.splice(0)] : before
  }
}

/** The prefix of `items` made of whole turns. */
export function wholeTurns(items: readonly LogItem[]): LogItem[] {
  const turns = new WholeTurns()
  return items.flatMap((item) => turns.push(item))
}
