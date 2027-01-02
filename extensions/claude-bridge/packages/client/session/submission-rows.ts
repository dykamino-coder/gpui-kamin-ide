import {
  confirmedReceiptIds,
  matchSubmissionQueue,
  type AttachmentKind,
  type LocalQueueItem,
  type QueueEntry,
  type SubmissionUpdate,
} from '@kamin/bridge-submissions'
import { commandStays } from './command-rows.js'

/** A receipt with the sending view's text and its place in the transcript. */
export interface PendingSubmission extends SubmissionUpdate {
  /** Keep the presentation after the returnable draft is released. */
  attachmentKinds?: AttachmentKind[]
  text: string
  timestamp: string
  /** Only rows after this position can confirm a send by text. */
  afterOrd?: number
  /** A transcript identity reserved by this receipt. */
  matchedRow?: string
  /** Only the originating view inserts the optimistic prompt before a reply. */
  originatedHere?: boolean
  /** The first send from an idle composer can race its first reply. */
  sentWhileReady?: boolean
  /** Its engine can store the row before it says that it took the message. */
  rowMayLead?: boolean
}

interface OrderedRow {
  timestamp?: string | undefined
  _ord?: number
  __streaming?: boolean
  localCommand?: boolean
  unconfirmedSubmission?: boolean
  submissionAfterOrd?: number
  /** The answer this row stands below. */
  afterMessage?: string | undefined
}

/** A display-only row. It is never written to the journal. */
export interface PendingSubmissionRow extends OrderedRow {
  type: 'user' | 'assistant'
  uuid: string
  timestamp: string
  message: { role: 'user' | 'assistant'; content: string }
  submissionId?: string
  sentAsFile?: boolean
  attachmentKinds?: AttachmentKind[]
  engine?: PendingSubmission['engine']
  localResponseKind?: PendingSubmission['localResponseKind']
  localResponseTitle?: PendingSubmission['localResponseTitle']
  navigation?: PendingSubmission['navigation']
}

function precedesReply(item: PendingSubmission): boolean {
  return !!item.originatedHere && (item.state === 'read' ||
    (!!item.sentWhileReady && item.state === 'queued' && !item.warning))
}

/** The row that came may be this message, though nobody has said so yet. */
const rowCame = (item: PendingSubmission): boolean => precedesReply(item) ||
  (!!item.rowMayLead && ['queued', 'sending', 'native'].includes(item.state ?? '') && !item.warning)

/** One part of a chat that compactions have cut, by their times; the last part has no end. */
export interface ChatPart {
  after?: string | undefined
  before?: string | undefined
}

/** A row no transcript has stays in the part it was asked in. The rest is on its way to the last one. */
function inPart(item: PendingSubmission, { after, before }: ChatPart, local: boolean): boolean {
  if (!local || item.createdAt === undefined) return before === undefined
  return !(after && item.createdAt <= Date.parse(after)) && !(before && item.createdAt > Date.parse(before))
}

/** A preview never commits delivery. Reserve confirmed identities first, then
 *  reconcile the entire local queue once with the same ordering as the host. */
export function pendingSubmissionRows(
  entries: readonly QueueEntry[],
  items: readonly PendingSubmission[],
  part: ChatPart = {},
): PendingSubmissionRow[] {
  const visible: PendingSubmission[] = []
  const queue: LocalQueueItem[] = []
  let confirmed: Set<string> | undefined
  for (const item of items) {
    if (item.state === 'cancelled') continue
    if (item.localResponse === undefined) {
      const stays = commandStays(item)
      if (stays ? item.matchedRow : item.committed || item.state === 'fallback') continue
      if (stays) {
        visible.push(item)
        continue
      }
      if (item.uuid) {
        confirmed ??= confirmedReceiptIds(entries, items)
        if (confirmed.has(item.id)) continue
      } else if (rowCame(item)) {
        queue.push({ id: item.id, engine: item.engine, content: item.text,
          afterOrd: item.afterOrd ?? -1, enqueuedAt: 0, requireOrdinal: true })
      }
    }
    visible.push(item)
  }

  const hidden = new Set<string>()
  if (queue.length) {
    const claimed = new Set<string>()
    for (const item of items) {
      if (item.uuid) claimed.add('uuid:' + item.uuid)
      if (item.matchedRow) claimed.add(item.matchedRow)
    }
    for (const { item } of matchSubmissionQueue(queue, entries, claimed)) hidden.add(item.id)
  }

  const result: PendingSubmissionRow[] = []
  for (const item of visible) {
    if (hidden.has(item.id)) continue
    const { attachmentKinds } = item
    const local = item.localResponse !== undefined || commandStays(item)
    if (!inPart(item, part, local)) continue
    // The view that sent it and one that opens later must agree on its place: both go by the server's word.
    const place = local ? { afterMessage: item.afterMessage } : {}
    const timestamp = local && item.createdAt !== undefined ? new Date(item.createdAt).toISOString() : item.timestamp
    result.push({
      type: 'user',
      uuid: item.uuid ?? item.id,
      timestamp,
      ...place,
      message: { role: 'user', content: item.text },
      submissionId: item.id,
      ...(attachmentKinds ? { attachmentKinds } : {}),
      ...(item.sentAsFile ? { sentAsFile: true } : {}),
      localCommand: local,
      ...(precedesReply(item) && !local
        ? { submissionAfterOrd: item.afterOrd ?? -1 } : {}),
      ...(item.state === 'uncertain' ? { unconfirmedSubmission: true } : {}),
    })
    // Nothing of an answer that is still to come: an empty row reads as a notice.
    if (item.localResponse || (item.localResponse !== undefined && item.state !== 'sending')) {
      result.push({
        type: 'assistant',
        engine: item.engine,
        uuid: item.id + ':local',
        timestamp,
        ...place,
        localCommand: true,
        localResponseKind: item.localResponseKind,
        localResponseTitle: item.localResponseTitle,
        navigation: item.navigation,
        message: { role: 'assistant', content: item.localResponse },
      })
    }
  }
  return result
}

/** Keep journal order. A queued send waits at the end, while an idle send
 *  that started a turn precedes its first streamed reply. What was asked beside
 *  an answer stays below it, also once the answer is stored with a later time. */
export function mergeSubmissionRows<T extends OrderedRow, U extends OrderedRow>(
  committed: T[],
  pending: readonly U[],
): (T | U)[] {
  if (!pending.length) return committed
  const answers = new Map<string, number>()
  for (const { afterMessage } of pending) if (afterMessage) answers.set(afterMessage, -1)
  if (answers.size) for (const [at, row] of committed.entries()) {
    const id = (row as { message?: { id?: string } }).message?.id
    if (id && answers.has(id)) answers.set(id, at)
  }
  const before = (local: U, row: T, at: number) => {
    const answer = local.afterMessage ? answers.get(local.afterMessage)! : -1
    if (answer >= 0) return at > answer
    if (local.submissionAfterOrd !== undefined) {
      if (row.__streaming) return true
      if (row._ord !== undefined) return local.submissionAfterOrd < row._ord
    }
    return (local.timestamp ?? '') <= (row.timestamp ?? '')
  }
  const local: U[] = []
  const queued: U[] = []
  for (const row of pending) {
    if (row.localCommand || row.unconfirmedSubmission || row.submissionAfterOrd !== undefined) local.push(row)
    else queued.push(row)
  }
  local.sort((a, b) => (a.timestamp ?? '').localeCompare(b.timestamp ?? ''))
  const merged: (T | U)[] = []
  let index = 0
  for (const [at, row] of committed.entries()) {
    while (index < local.length && before(local[index]!, row, at)) merged.push(local[index++]!)
    merged.push(row)
  }
  while (index < local.length) merged.push(local[index++]!)
  for (const row of queued) merged.push(row)
  return merged
}
