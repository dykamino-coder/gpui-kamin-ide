import fs from 'node:fs'
import { createHash } from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import {
  draftAttachmentKinds,
  mainPromptText,
  matchSubmissionQueue,
  withoutBridgeContext,
  withoutPasteWrapper,
  type AttachmentKind,
  type SubmissionDraft,
  type SubmissionReceiptFields,
  type LocalQueueItem,
} from '@kamin/bridge-submissions'
import type { PtySession } from '../types/pty'
import type { Tagged } from './jsonl-replay'
import { receiptReader, saveRowReceipt } from './attachment-storage'
import { maintenanceReceipt } from './maintenance-rows'
import { displayUploads } from '../conversation/upload-manifest'
import { restoreHistoryMessage } from './message-file'

export interface AttachmentSend {
  text: string
  original?: SubmissionDraft
  receipt?: SubmissionReceiptFields
  attachmentDisplay?: { kinds: AttachmentKind[]; start?: { file: string | null; pos: number }; uuid?: string }
}

/** The first prompt in a new journal can arrive in the initial replay.
 * Only bytes written after submission may stand for a terminal send. */
export function attachmentDisplay(
  session: PtySession,
  text: string,
  draft?: SubmissionDraft,
): AttachmentSend['attachmentDisplay'] {
  const kinds = draftAttachmentKinds(text, draft)
  if (!kinds) return
  const file = session.jsonlWatcher?.getFilePath() ?? null
  try {
    const pos = file ? (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) : 0
    return { kinds, start: { file, pos } }
  } catch {
    // Only a direct UUID can confirm this send if the journal was unavailable.
    return { kinds }
  }
}

// CLI journals retain the prompt, but not the draft. Scope the presentation
// receipt to one row in this chat. An identical typed prompt has another UUID.
// No path or prompt bytes are copied into the receipt.
function name(uuid: string, text: string): string {
  const prompt = withoutPasteWrapper(withoutBridgeContext(text)).replaceAll('\r\n', '\n').trim()
  return 'chips-' + createHash('sha256').update(uuid).update('\0').update(prompt).digest('hex')
}

export function recordAttachmentRow(session: PtySession, send: AttachmentSend, uuid: string): void {
  const root = session.conversation?.dir ?? session.settingsDir
  const display = send.attachmentDisplay
  if (!root || !display || display.uuid) return
  display.uuid = uuid
  saveRowReceipt(root, name(uuid, send.text), display.kinds)
}

/** Terminal delivery has no returned UUID. Use the same ordered prompt
 * matcher as read receipts, only for newly written records, once per send. */
export function recordTerminalAttachments(
  session: PtySession,
  sends: ReadonlyMap<string, AttachmentSend> | undefined,
  rows: Tagged[],
): void {
  if (!sends || !rows.some((row) => row.uuid && mainPromptText(row) !== undefined)) return
  const pending: LocalQueueItem[] = []
  for (const [id, send] of sends) {
    const receipt = send.receipt
    const display = send.attachmentDisplay
    if (!display || display.uuid || !receipt || receipt.rejected || receipt.uuid) continue
    if (receipt.state !== 'fallback' && receipt.state !== 'sending') continue
    const start = display.start
    if (!start || (start.file && start.file !== session.jsonlWatcher?.getFilePath())) continue
    pending.push({
      id,
      content: send.text,
      enqueuedAt: 0,
      afterOrd: start.pos - 1,
      requireOrdinal: true,
      requireUuid: true,
    })
  }
  if (!pending.length) return
  const root = session.conversation?.dir ?? session.settingsDir
  const restored = rows
    .filter((row) => row._pos !== undefined && row.uuid && mainPromptText(row) !== undefined)
    .map((row) => ({ ...restoreHistoryMessage(row, root), _ord: row._pos! }))
  for (const { item, entry, ended } of matchSubmissionQueue(pending, restored)) {
    if (!ended && entry.uuid) recordAttachmentRow(session, sends.get(item.id)!, entry.uuid)
  }
}

export function promptProjection(root?: string) {
  let lookup: ReturnType<typeof receiptReader> | undefined
  return (entry: JsonlEntry): JsonlEntry => {
    const row = displayUploads(root ? restoreHistoryMessage(entry, root) : entry)
    if (!root || !row.uuid) return row
    const maintenance = maintenanceReceipt(row)
    if (maintenance) {
      lookup ??= receiptReader(root)
      if (lookup(maintenance) === 'maintenance') return { ...row, bridgeMaintenance: true }
    }
    const prompt = mainPromptText(row)
    if (!prompt || !/[\\/]/.test(prompt)) return row
    lookup ??= receiptReader(root)
    const kinds = lookup(name(row.uuid, prompt))
    return Array.isArray(kinds) ? { ...row, attachmentKinds: kinds } : row
  }
}
