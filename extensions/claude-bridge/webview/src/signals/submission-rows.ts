import { capabilitiesOf } from '../../../server/src/shared/engine-capabilities'
import { promptContent } from '../../../server/src/shared/prompt-text'
import { withoutBridgeContext } from '../../shared/bridge-context'
import type { JsonlEntryData } from '../types/jsonl'
import type { Submission } from './submissions'

// The store may deliver a user's row before the receipt with its UUID.
// Suppress just the extra copy for this render. Never settle delivery by text.
function claimEcho(entries: JsonlEntryData[], item: Submission, claimed: Set<string>): boolean {
  for (const row of entries) {
    if (row.type !== 'user' || row.isMeta || row.isSidechain || row.subagentId || !row.uuid || claimed.has(row.uuid)) continue
    if (row._ord === undefined || row._ord <= (item.afterOrd ?? -1)) continue
    if (row.engine && row.engine !== item.engine) continue
    if (row.submissionId && row.submissionId !== item.id) continue
    const text = promptContent(row.message?.content)
    if (text === undefined || withoutBridgeContext(text) !== item.text) continue
    claimed.add(row.uuid)
    return true
  }
  return false
}

// Keep the lookup proportional to outstanding receipts, even on a large replay.
// Recent rows usually answer every receipt within the last few entries.
export function missingSubmissionUuids(entries: JsonlEntryData[], items: Submission[]) {
  let missing: Set<string> | undefined
  for (const item of items) {
    if (item.uuid && !item.committed) (missing ??= new Set()).add(item.uuid)
  }
  if (!missing) return
  for (let i = entries.length - 1; i >= 0 && missing.size; i--) {
    const uuid = entries[i]!.uuid
    if (uuid) missing.delete(uuid)
  }
  return missing
}

function precedesReply(item: Submission): boolean {
  return !!item.originatedHere && (item.state === 'read' ||
    (!!item.sentWhileReady && item.state === 'queued' && !item.warning))
}

export function pendingSubmissionRows(entries: JsonlEntryData[], items: Submission[]): JsonlEntryData[] {
  let missing: Set<string> | undefined
  let claimed: Set<string> | undefined
  return items
    .filter(item => {
      if (item.localResponse !== undefined) return true
      if (item.committed || item.state === 'cancelled' || item.state === 'fallback') return false
      if (item.uuid) {
        missing ??= missingSubmissionUuids(entries, items)
        return missing?.has(item.uuid)
      }
      if (capabilitiesOf(item.engine)?.reconcileEarlyEcho && precedesReply(item)) {
        claimed ??= new Set(items.flatMap(other => other.uuid ? [other.uuid] : []))
        return !claimEcho(entries, item, claimed)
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
