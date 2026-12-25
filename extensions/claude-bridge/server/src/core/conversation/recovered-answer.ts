// An answer Bridge recovered from the CLI's screen (`bridgeRecovery`) can reach the
// log before or after the engine's own rows of the same message. Its text must be
// shown once: the row that comes second keeps only what the log does not have yet.

import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { Recovered } from './log-lines'
import type { LogItem } from './log-read'

export function textOf(entry: JsonlEntry): string {
  const content = entry.message?.content
  if (typeof content === 'string') return content
  return (content ?? []).flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
}

/** A recovered row without the text that is `stored` for its message already.
 *  No row when all of it is: neither a second visible row nor a native import
 *  is needed then. The engine's row can come first, in the same batch too. */
export function newlyRecovered<T extends JsonlEntry>(
  row: T,
  messageId: string,
  stored: string,
  known: Recovered | undefined,
): { state: Recovered; row?: T } {
  const { shownText: shown, origin } = row.bridgeRecovery!
  const text = textOf(row)
  const covered = stored.startsWith(shown) ? shown.length : shown.startsWith(stored) ? stored.length : 0
  const start = origin?.start ?? shown.length - text.length
  const skip = Math.max(0, covered - start)
  const state = { shown, matched: known?.matched ?? covered }
  const remaining = text.slice(skip)
  if (!remaining) return { state }
  return {
    state,
    row: {
      ...row,
      bridgeRecoveryMatched: state.matched,
      bridgeRecovery: {
        ...row.bridgeRecovery!,
        origin: {
          messageId,
          sourceUuid: origin?.sourceUuid ?? row.uuid ?? messageId,
          start: start + Math.min(skip, text.length),
          end: shown.length,
        },
      },
      message: { ...row.message!, content: [{ type: 'text', text: remaining }] },
    },
  }
}

/** The engine's own row of a message whose answer was recovered, without the
 *  text the recovered row shows. An empty row stays as a durable receipt: a
 *  replay must not subtract the same part from the recovered answer twice. */
export function withoutRecovered<T extends JsonlEntry>(row: T, known: Recovered): { state: Recovered; row: T } {
  const { shown, matched } = known
  const content = row.message!.content
  const text = textOf(row)
  // Only an exact prefix proves identity. A coincidental substring is
  // never grounds for dropping native text.
  const unmatched = shown.slice(matched)
  const overlap = text.startsWith(shown)
    ? shown.length
    : unmatched.startsWith(text)
      ? text.length
      : text.startsWith(unmatched)
        ? unmatched.length
        : 0
  let left = overlap
  const remaining =
    typeof content === 'string'
      ? content.slice(overlap)
      : (content ?? []).flatMap((block): ContentBlock[] => {
          if (block.type !== 'text') return [block]
          const skip = Math.min(left, block.text.length)
          left -= skip
          const rest = block.text.slice(skip)
          return rest ? [{ ...block, text: rest }] : []
        })
  const message = { ...row.message!, content: remaining }
  if (overlap === 0) return { state: known, row: { ...row, message } }
  const now = text.startsWith(shown) ? shown.length : Math.min(shown.length, matched + overlap)
  return { state: { shown, matched: now }, row: { ...row, message, bridgeRecoveryMatched: now } }
}

/** What is left of a recovered row when the engine's rows hold its message up
 *  to character `covered`: the row itself, a shorter one, or none. */
export function uncovered(item: LogItem, covered: number): LogItem[] {
  const { entry } = item
  const recovery = entry.bridgeRecovery!
  const origin = recovery.origin!
  const start = Math.max(origin.start, Math.min(origin.end, covered))
  if (start >= origin.end) return []
  if (start === origin.start) return [item]
  return [
    {
      ...item,
      entry: {
        ...entry,
        uuid: `${entry.uuid}:range:${start}:${origin.end}`,
        bridgeRecovery: { ...recovery, origin: { ...origin, start } },
        message: { ...entry.message!, content: [{ type: 'text', text: textOf(entry).slice(start - origin.start) }] },
      },
    },
  ]
}
