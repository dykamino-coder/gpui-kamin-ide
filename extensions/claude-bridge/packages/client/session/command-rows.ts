// A slash command the CLI has and runs by itself. Some leave a row in the
// transcript, at once or when they are done (a skill, `/model`, `/compact`), and
// some leave none (`/cost` opens a panel); nobody says which. The row the person
// sent therefore stays where it is until the stored one takes its place: gone
// with the delivery, or moved to the queue beside the input, it pulled the chat down.
import { matchSubmissionQueue, queueRowIdentity, typedCommand, type LocalQueueItem, type QueueEntry } from '@kamin/bridge-submissions'
import type { PendingSubmission } from './submission-rows.js'

/** Whether this view keeps the sent row of a command its CLI has. */
export function commandStays(item: PendingSubmission): boolean {
  return item.state === 'fallback' && !!item.originatedHere && item.localResponse === undefined && typedCommand(item.text) !== undefined
}

/** By the server's time where it is known: `/clear` goes on in a transcript whose positions start anew. */
function asked(item: PendingSubmission): LocalQueueItem {
  return { id: item.id, engine: item.engine, content: item.text, enqueuedAt: 0,
    ...(item.createdAt !== undefined ? { afterOrd: -1, notBefore: item.createdAt } : { afterOrd: item.afterOrd ?? -1, requireOrdinal: true }) }
}

/** The commands whose row is among `rows` let go of their own. The claim is kept:
 *  the stored row can leave the loaded window, and the sent one must not come back. */
export function claimCommandRows<T extends PendingSubmission>(items: readonly T[], rows: readonly QueueEntry[]): readonly T[] {
  const open = items.filter((item) => !item.matchedRow && commandStays(item))
  if (!open.length || !rows.length) return items
  const claimed = new Set(items.flatMap((item) => (item.matchedRow ? [item.matchedRow] : [])))
  const found = new Map(matchSubmissionQueue(open.map(asked), rows, claimed)
    .map(({ item, entry }) => [item.id, queueRowIdentity(entry)]))
  return found.size ? items.map((item) => (found.has(item.id) ? { ...item, matchedRow: found.get(item.id) } : item)) : items
}