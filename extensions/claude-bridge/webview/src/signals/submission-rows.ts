import { confirmedReceiptIds, matchSubmissionQueue } from '../../../server/packages/submission-contract/index'
import type { JsonlEntryData } from '../types/jsonl'
import type { Submission } from './submissions'

// Rendering may hide a copy; it never commits delivery.
export function missingSubmissionUuids(entries: JsonlEntryData[], items: Submission[]) {
  const confirmed = confirmedReceiptIds(entries, items)
  const waiting = items.filter(item => item.uuid && !item.committed)
  return waiting.length ? new Set(waiting.filter(item => !confirmed.has(item.id)).map(item => item.uuid!)) : undefined
}

function precedesReply(item: Submission): boolean {
  return !!item.originatedHere && (item.state === 'read' ||
    (!!item.sentWhileReady && item.state === 'queued' && !item.warning))
}

export function pendingSubmissionRows(entries: JsonlEntryData[], items: Submission[]): JsonlEntryData[] {
  let confirmed: Set<string> | undefined
  let claimed: Set<string> | undefined
  return items
    .filter(item => {
      if (item.localResponse !== undefined) return true
      if (item.committed || item.state === 'cancelled' || item.state === 'fallback') return false
      if (item.uuid) {
        confirmed ??= confirmedReceiptIds(entries, items)
        return !confirmed.has(item.id)
      }
      if (precedesReply(item)) {
        claimed ??= new Set(items.flatMap(other => [
          ...(other.uuid ? [`uuid:${other.uuid}`] : []), ...(other.matchedRow ? [other.matchedRow] : []),
        ]))
        const matches = matchSubmissionQueue([{ id: item.id, content: item.text, engine: item.engine,
          afterOrd: item.afterOrd ?? -1, enqueuedAt: 0, requireOrdinal: true }], entries, claimed)
        const match = matches[0]?.entry
        if (match?.uuid) claimed.add(`uuid:${match.uuid}`)
        else if (match?._ord !== undefined) claimed.add(`ord:${match._ord}`)
        return !match
      }
      return true
    })
    .flatMap<JsonlEntryData>((item) => {
      const user: JsonlEntryData = {
        type: 'user',
        uuid: item.uuid ?? item.id,
        timestamp: item.timestamp,
        message: { role: 'user', content: item.text },
        submissionId: item.id,
        localCommand: item.localResponse !== undefined,
        ...(precedesReply(item) && item.localResponse === undefined
          ? { submissionAfterOrd: item.afterOrd ?? -1 } : {}),
        ...(item.state === 'uncertain' ? { unconfirmedSubmission: true } : {}),
      }
      return item.localResponse === undefined
        ? [user]
        : [
            user,
            {
              type: 'assistant',
              engine: item.engine,
              uuid: `${item.id}:local`,
              timestamp: item.timestamp,
              localCommand: true,
              localResponseKind: item.localResponseKind,
              localResponseTitle: item.localResponseTitle,
              navigation: item.navigation,
              message: { role: 'assistant', content: item.localResponse },
            },
          ]
    })
}

/** Insert local CLI replies and unconfirmed sends in time order without
 *  reordering stored CLI rows. A send queued during an active turn stays
 *  last. The idle send that started the turn precedes its first stream. */
export function mergeSubmissionRows(committed: JsonlEntryData[], pending: JsonlEntryData[]): JsonlEntryData[] {
  if (!pending.length) return committed
  const timed = (row: JsonlEntryData) =>
    row.localCommand || row.unconfirmedSubmission || row.submissionAfterOrd !== undefined
  const before = (local: JsonlEntryData, row: JsonlEntryData) => {
    if (local.submissionAfterOrd !== undefined) {
      if (row.__streaming) return true
      if (row._ord !== undefined) return local.submissionAfterOrd < row._ord
    }
    return (local.timestamp ?? '') <= (row.timestamp ?? '')
  }
  const local = pending
    .filter(timed)
    .sort((a, b) => (a.timestamp ?? '').localeCompare(b.timestamp ?? ''))
  const merged: JsonlEntryData[] = []
  let index = 0
  for (const row of committed) {
    while (index < local.length && before(local[index]!, row))
      merged.push(local[index++]!)
    merged.push(row)
  }
  return [...merged, ...local.slice(index), ...pending.filter((row) => !timed(row))]
}
