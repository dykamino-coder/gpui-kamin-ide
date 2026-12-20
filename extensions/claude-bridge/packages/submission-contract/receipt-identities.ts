import { mainPromptText } from './prompt-text.js'
import type { QueueEntry } from './submission-match.js'

interface ReceiptIdentity {
  id: string
  uuid?: string
  matchedRow?: string
  committed?: boolean
  engine?: string
}

// Scratch space is bounded by pending receipts, including a full history replay.
export function confirmedReceiptIds(
  entries: readonly QueueEntry[],
  receipts: readonly ReceiptIdentity[],
  consumed?: Pick<ReadonlySet<string>, 'has'>,
): Set<string> {
  const blocked = new Set(
    receipts
      .filter((item) => item.committed)
      .flatMap((item) =>
        [item.uuid, item.matchedRow?.startsWith('uuid:') ? item.matchedRow.slice(5) : undefined].filter(Boolean),
      ),
  )
  const wanted = new Map<string, ReceiptIdentity>()
  for (const item of receipts) {
    if (item.uuid && !item.committed && !blocked.has(item.uuid) && !wanted.has(item.uuid)) wanted.set(item.uuid, item)
  }
  const confirmed = new Set<string>()
  for (let index = entries.length - 1; index >= 0 && wanted.size; index--) {
    const entry = entries[index]!
    const item = entry.uuid && wanted.get(entry.uuid)
    if (!item || consumed?.has(`uuid:${entry.uuid}`) || (entry.submissionId && entry.submissionId !== item.id)) continue
    if (item.engine && entry.engine && item.engine !== entry.engine) continue
    if (mainPromptText(entry) === undefined) continue
    confirmed.add(item.id)
    wanted.delete(entry.uuid!)
  }
  return confirmed
}
