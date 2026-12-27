import fs from 'node:fs'
import path from 'node:path'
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
import { hasManifest, manifestLayout } from '../conversation/manifest'
import { warnLog } from '../logging'
import { replaceFile } from '../utils/replace-file'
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
  try {
    const dir = path.join(root, '.bridge-attachment-rows')
    fs.mkdirSync(dir, { recursive: true })
    replaceFile(path.join(dir, name(uuid, send.text)), JSON.stringify(display.kinds))
  } catch {
    warnLog('Could not save the attachment display receipt')
  }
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

// Resolve the possible storage locations at most once per history batch.
// A chat's first native segment can predate its shared directory.
function directories(root: string): string[] {
  const roots = [root]
  if (hasManifest(root)) roots.push(...(manifestLayout(root)?.segments.map((s) => s.settingsDir) ?? []))
  return [...new Set(roots)].map((dir) => path.join(dir, '.bridge-attachment-rows')).filter((dir) => fs.existsSync(dir))
}

export function promptProjection(root?: string) {
  let locations: string[] | undefined
  return (entry: JsonlEntry): JsonlEntry => {
    if (!root) return entry
    const row = restoreHistoryMessage(entry, root)
    if (!row.uuid) return row
    const prompt = mainPromptText(row)
    if (!prompt || !/[\\/]/.test(prompt)) return row
    locations ??= directories(root)
    if (!locations.length) return row
    const file = name(row.uuid, prompt)
    for (const dir of locations) {
      try {
        const receipt = path.join(dir, file)
        const info = fs.statSync(receipt, { throwIfNoEntry: false })
        if (!info?.isFile() || info.size > 1024) continue
        const kinds: unknown = JSON.parse(fs.readFileSync(receipt, 'utf8'))
        if (Array.isArray(kinds) && kinds.length <= 64 && kinds.every((k) => k === 'file' || k === 'folder'))
          return { ...row, attachmentKinds: kinds }
      } catch {
        // An unavailable receipt must never hide the original text.
      }
    }
    return row
  }
}
