import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { asTurnEntry } from './turn-entries'
import { LEGACY_AGENT_ENGINE } from '../engine/engines'
import { visitLinesBackwards, type LogItem } from './log-read'
import { promptManifest, type UploadManifest } from './upload-manifest'
import { attachmentLookup, claimSubmission } from './submission-attachments'

const key = (engine: string, manifest: UploadManifest) =>
  JSON.stringify([engine, manifest.cacheOwner ?? manifest.owner, manifest.id])

// Native delivery can start in a later range. A pasted signed block is
// authentic too, so inspect the whole journal before using an unreceipted
// submission. Walking backwards leaves the earliest UUID for each send.
function firstRows(log: string) {
  const rows = new Map<string, string | undefined>()
  try {
    visitLinesBackwards(
      log,
      (line) => {
        if (!line.includes('Bridge uploads v1')) return false
        const row = asTurnEntry(JSON.parse(line) as JsonlEntry)
        if (row.type !== 'user') return false
        const manifest = promptManifest(row)
        if (manifest) rows.set(key(row.engine ?? LEGACY_AGENT_ENGINE, manifest), row.uuid)
        return false
      },
      true,
    )
    return rows
  } catch {
    // An incomplete scan cannot establish who sent the attachment.
    return new Map<string, string>()
  }
}

export function historyUploads(log: string, conversationId?: string) {
  const lookup = attachmentLookup()
  let rows: ReturnType<typeof firstRows> | undefined
  return (engine: string, { entry, offset, uploads: signed }: LogItem) => {
    const uuid = entry.uuid
    if (!uuid || entry.type !== 'user') return
    const confirmed = lookup(engine, entry.sessionId ?? '', uuid, conversationId)
    if (confirmed) return confirmed
    if (!signed || ![entry.sessionId, conversationId].includes(signed.owner)) return
    if (!log && offset !== 0) return
    if (log && (rows ??= firstRows(log)).get(key(engine, signed)) !== uuid) return
    if (!claimSubmission(engine, signed.cacheOwner ?? signed.owner, uuid, signed.id)) return
    // Signed pre-upgrade prompts have a submission ID but no per-file ID.
    // Only the original snapshot is eligible, never a fresh workspace read.
    return { ...signed, attachments: signed.attachments.map((file) => ({ ...file, snapshotOnly: true })) }
  }
}
