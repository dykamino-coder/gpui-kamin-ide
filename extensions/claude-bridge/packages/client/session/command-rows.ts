// A slash command the engine ran by itself. Some leave a row in the transcript
// (a skill, `/model`), and some leave none (`/cost` opens a panel), and nobody
// says which. The row the person sent therefore stays where it is until the
// stored one takes its place: gone with the delivery, it pulled the chat down.
import { matchSubmissionQueue, queueRowIdentity, typedCommand, type LocalQueueItem, type QueueEntry } from '@kamin/bridge-submissions'
import type { PendingSubmission } from './submission-rows.js'

/** Whether the row of this send stays, now that `item` follows `previous`. A command
 *  with an outcome of its own (`/clear`, `/compact`) is first taken, then done. */
export function commandStays(previous: PendingSubmission | undefined, item: PendingSubmission): boolean {
  if (previous?.stays) return true
  return !!previous && !!item.originatedHere && !!item.committed && item.state === 'fallback' && item.localResponse === undefined &&
    !previous.committed && previous.state !== 'fallback' && typedCommand(item.text) !== undefined
}

/** How the transcript is asked for the row of such a command. */
function commandQueueItem(item: PendingSubmission): LocalQueueItem {
  return { id: item.id, engine: item.engine, content: item.text, afterOrd: item.afterOrd ?? -1, enqueuedAt: 0,
    ...(item.createdAt !== undefined ? { notBefore: item.createdAt } : { requireOrdinal: true }) }
}

/** The commands whose row is among `rows` let go of their own. The claim is kept:
 *  the stored row can leave the loaded window, and the sent one must not come back. */
export function claimCommandRows<T extends PendingSubmission>(items: readonly T[], rows: readonly QueueEntry[]): readonly T[] {
  const open = items.filter((item) => item.stays && !item.matchedRow)
  if (!open.length || !rows.length) return items
  const claimed = new Set(items.flatMap((item) => (item.matchedRow ? [item.matchedRow] : [])))
  const found = new Map(matchSubmissionQueue(open.map(commandQueueItem), rows, claimed)
    .map(({ item, entry }) => [item.id, queueRowIdentity(entry)]))
  return found.size ? items.map((item) => (found.has(item.id) ? { ...item, matchedRow: found.get(item.id) } : item)) : items
}