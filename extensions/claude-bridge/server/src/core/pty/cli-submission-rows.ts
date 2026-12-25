// The CLI's stored prompt row is the read receipt of a message handed to it.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { matchSubmissionQueue } from '@kamin/bridge-submissions'
import type { SubmissionQueue } from './cli-submission-queue'
import { consumeAccepted, final, type Awaiting, type Submission } from './cli-submission-state'
import { UNSETTLED } from './submission-overdue'

/** The text is now the CLI's: its next stored prompt row with that text is its receipt. */
export function handedOff(queue: SubmissionQueue, item: Submission): void {
  queue.awaiting.push({ item, since: Date.now() })
}

/** Newly appended transcript records. Each prompt row is the receipt of the earliest handed-off text
 * it stores; console-typed rows store none. Console edits of the native queue disable receipts first. */
export function matchStoredRows(queue: SubmissionQueue, entries: readonly JsonlEntry[]): void {
  if (!queue.awaiting.length) return
  const pending = queue.awaiting.map(({ item, since }) => ({
    id: item.id,
    content: item.text,
    afterOrd: -1,
    enqueuedAt: 0,
    notBefore: since,
    engine: queue.session.engine,
    requireUuid: true,
  }))
  for (const { item: matched, entry } of matchSubmissionQueue(pending, entries, queue.matchedRows)) {
    const index = queue.awaiting.findIndex((wait) => wait.item.id === matched.id)
    if (index < 0 || !entry.uuid) continue
    const [{ item }] = queue.awaiting.splice(index, 1) as [Awaiting]
    queue.matchedRows.add(`uuid:${entry.uuid}`)
    read(queue, item, entry.uuid)
  }
}

function read(queue: SubmissionQueue, item: Submission, uuid: string): void {
  const late = item.state === 'uncertain' // its row is the answer its sender was told to look for
  if (!queue.capable || (final(item) && !late) || queue.items.get(item.id) !== item) return
  consumeAccepted(item)
  if (late || item.warning === UNSETTLED) item.warning = undefined
  item.state = 'read'
  item.uuid = uuid
  queue.landed(item)
  queue.emit(item)
  queue.changed()
}
