// The CLI's stored prompt row is the read receipt of a message handed to it, and
// its record of a prompt that ended before the model was called is the refusal.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { matchSubmissionQueue, promptEnding, promptRefusal, type PromptEnding } from '@kamin/bridge-submissions'
import type { SubmissionQueue } from './cli-submission-queue'
import { consumeAccepted, final, releasePrepared, type Awaiting, type Submission } from './cli-submission-state'
import { UNSETTLED } from './submission-overdue'
import { STOPPED_BEFORE_RUN } from '../../cli-mod/hooks/protocol.js'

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
  for (const { item: matched, entry, ended } of matchSubmissionQueue(pending, entries, queue.matchedRows)) {
    const index = queue.awaiting.findIndex((wait) => wait.item.id === matched.id)
    if (index < 0 || !entry.uuid) continue
    const [{ item }] = queue.awaiting.splice(index, 1) as [Awaiting]
    queue.matchedRows.add(`uuid:${entry.uuid}`)
    if (ended) refused(queue, item, ended)
    else read(queue, item, entry.uuid)
  }
  for (const entry of entries) noteUnquoted(queue, entry)
  settleTurnedAway(queue)
}

/** A record that does not quote its prompt (a plugin ended it) belongs to the
 *  message the CLI turned away then; its answer to the mod can come after it. */
function noteUnquoted(queue: SubmissionQueue, entry: JsonlEntry): void {
  const ended = promptEnding(entry)
  if (!ended || ended.kept || ended.prompt !== undefined || !entry.uuid) return
  // Stopped by the person: the module answers for that message itself.
  if (ended.reason === STOPPED_BEFORE_RUN) return
  const row = `uuid:${entry.uuid}`
  if (queue.matchedRows.has(row)) return
  queue.matchedRows.add(row)
  queue.unquoted.push({ ended, at: Date.parse(entry.timestamp ?? '') || 0 })
}

/** The CLI answered that this message starts no turn. Its record says why, and
 *  whether the message stayed; the row of one that did confirms it as usual. */
export function turnedAway(queue: SubmissionQueue, id: string): void {
  const item = queue.items.get(id)
  if (!item || final(item)) return
  item.turnedAwayAt = Date.now()
  // An interrupted turn hands back what was steered into it: the CLI still holds that text and runs it next.
  if (item.cutIn && queue.mod.steersQueue) item.acceptedAt ??= item.turnedAwayAt
  settleTurnedAway(queue)
}

function settleTurnedAway(queue: SubmissionQueue): void {
  if (!queue.unquoted.length) return
  for (const { item, since } of [...queue.awaiting]) {
    if (item.turnedAwayAt === undefined) continue
    const index = queue.unquoted.findIndex(({ at }) => at >= since - CLOCK_MS)
    if (index < 0) continue
    for (const { ended } of queue.unquoted.splice(index, 1)) refused(queue, item, ended)
  }
  // Nobody the queue still waits for can own the rest (a prompt typed in the console).
  const oldest = queue.awaiting[0]?.since ?? Infinity
  queue.unquoted = queue.unquoted.filter(({ at }) => at >= oldest - CLOCK_MS)
}

/** The server and the CLI round the same instant differently. */
const CLOCK_MS = 2000

/** Its row, or its record, is the answer the sender of an unconfirmed message was told to look for. */
const settles = (queue: SubmissionQueue, item: Submission) =>
  queue.capable && (!final(item) || item.state === 'uncertain') && queue.items.get(item.id) === item

/** The message did not stay in the conversation: it goes back to its sender, with what was prepared for it. */
function refused(queue: SubmissionQueue, item: Submission, ended: PromptEnding): void {
  if (!settles(queue, item)) return
  queue.takenBack(item)
  releasePrepared(item)
  queue.refuse(item, promptRefusal(ended))
  queue.changed()
}

function read(queue: SubmissionQueue, item: Submission, uuid: string): void {
  if (!settles(queue, item)) return
  const late = item.state === 'uncertain'
  consumeAccepted(item)
  if (late || item.warning === UNSETTLED) item.warning = undefined
  item.state = 'read'
  item.uuid = uuid
  queue.letGo(item)
  queue.emit(item)
  queue.changed()
}
