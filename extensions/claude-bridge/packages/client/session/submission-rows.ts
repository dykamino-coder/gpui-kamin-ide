import {
  confirmedReceiptIds,
  matchSubmissionQueue,
  type AttachmentKind,
  type LocalQueueItem,
  type QueueEntry,
  type SubmissionUpdate,
} from '@kamin/bridge-submissions'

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

/** A preview never commits delivery. Reserve confirmed identities first, then
 *  reconcile the entire local queue once with the same ordering as the host. */
export function pendingSubmissionRows(
  entries: readonly QueueEntry[],
  items: readonly PendingSubmission[],
): PendingSubmissionRow[] {
  const visible: PendingSubmission[] = []
  const queue: LocalQueueItem[] = []
  let confirmed: Set<string> | undefined
  for (const item of items) {
    if (item.localResponse === undefined) {
      if (item.committed || item.state === 'cancelled' || item.state === 'fallback') continue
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
    result.push({
      type: 'user',
      uuid: item.uuid ?? item.id,
      timestamp: item.timestamp,
      message: { role: 'user', content: item.text },
      submissionId: item.id,
      ...(attachmentKinds ? { attachmentKinds } : {}),
      ...(item.sentAsFile ? { sentAsFile: true } : {}),
      localCommand: item.localResponse !== undefined,
      ...(precedesReply(item) && item.localResponse === undefined
        ? { submissionAfterOrd: item.afterOrd ?? -1 } : {}),
      ...(item.state === 'uncertain' ? { unconfirmedSubmission: true } : {}),
    })
    // Nothing of an answer that is still to come: an empty row reads as a notice.
    if (item.localResponse || (item.localResponse !== undefined && item.state !== 'sending')) {
      result.push({
        type: 'assistant',
        engine: item.engine,
        uuid: item.id + ':local',
        timestamp: item.timestamp,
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
 *  that started a turn precedes its first streamed reply. */
export function mergeSubmissionRows<T extends OrderedRow, U extends OrderedRow>(
  committed: T[],
  pending: readonly U[],
): (T | U)[] {
  if (!pending.length) return committed
  const before = (local: U, row: T) => {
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
  for (const row of committed) {
    while (index < local.length && before(local[index]!, row)) merged.push(local[index++]!)
    merged.push(row)
  }
  while (index < local.length) merged.push(local[index++]!)
  for (const row of queued) merged.push(row)
  return merged
}
