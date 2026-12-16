import { withoutBridgeContext } from './bridge-context.js'
import { matchSubmissionQueue, type LocalQueueItem, type QueueEntry } from './submission-match.js'
export {
  matchSubmissionQueue,
  queueRowIdentity,
  queueWatermark,
  type LocalQueueItem,
  type QueueEntry,
} from './submission-match.js'

/** Sent with a submission: the composer draft that produced it. */
export interface SubmissionContext {
  original?: import('./wire-types.js').WorkspaceDraft
}
export interface SubmissionUpdate {
  engine?: string
  /** A refusal its chat's input could not take back: the host keeps it whole
   *  (claimed through claimRefusalRestores) and views offer it back. */
  kept?: { bytes: number } | null
  /** Receipts to views carry no text (the sender has it): at most a preview. */
  preview?: string
  /** The preview is the start of a longer text: the host gives the whole by id (submission:draft). */
  truncated?: boolean
  navigation?: import('./wire-types.js').NavigationPanel
  /** Local CLI output, without a model turn or terminal panel. */
  actionRejected?: boolean
  localResponse?: string
  localResponseKind?: 'session-help'
  localResponseEngine?: string
  /** Dismiss acknowledged that a replacement CLI has no such receipt. */
  receiptMissing?: boolean
  localResponseTitle?: string
  /** Explicit close is valid only for this observed dialog epoch. */
  dialogEpoch?: string
  /** Refused before reaching the engine; its draft goes back to a composer
   *  once, whichever view receives the refusal (see refusal restores). */
  rejected?: boolean
  /** The refused draft (text and attachments) when the server knew it. */
  restore?: import('./wire-types.js').WorkspaceDraft
  /** Historical state on reconnect/repeated submit; never restores a draft. */
  snapshot?: boolean
  /** Delivery confirmed: the host observed the stored UUID, or the server saw
   *  the CLI complete a terminal command. Survives eviction from replay windows. */
  committed?: boolean
  /** Browser host СЃРѕС…СЂР°РЅСЏРµС‚ РєСѓСЂСЃРѕСЂ legacy queue РЅРµР·Р°РІРёСЃРёРјРѕ РѕС‚ СЃС‚СЂР°РЅРёС†. */
  fallbackQueue?: {
    afterOrd: number
    enqueuedAt: number
    consumed?: boolean
    dismissed?: boolean
  } | undefined
  id: string
  text?: string
  state?: 'queued' | 'sending' | 'native' | 'read' | 'cancelled' | 'uncertain' | 'fallback'
  uuid?: string
  cancelable?: boolean
  /** The old CLI was ended; an explicit retry may now submit to its replacement. */
  retryable?: boolean
  warning?: string | undefined
  /** How the message was handled, for the view that sent it (a user command
   *  ran without settings this engine does not enforce). Never message text. */
  notice?: string
  capable?: boolean
  /** Server time (ms) the server first accepted this id; same clock as the CLI
   *  transcript timestamps, so a transcript row can be checked against it. */
  createdAt?: number
  /** Reattach snapshot (with `id: ''`): every id the server still tracks. A
   *  pending receipt missing from it was lost by a server or CLI restart. */
  known?: string[]
}

// РџРѕР·РґРЅРёР№ receipt РЅРµ РґРѕР»Р¶РµРЅ РІРѕР·РІСЂР°С‰Р°С‚СЊ РѕС‡РµСЂРµРґСЊ РїРѕСЃР»Рµ Escape РёР»Рё РїСЂРёРЅСЏС‚РѕРіРѕ JSONL.
export function retainDeliveryProgress(previous: SubmissionUpdate | undefined, receipt: SubmissionUpdate): void {
  if (previous?.committed) receipt.committed = true
  receipt.fallbackQueue = mergeFallbackQueue(previous?.fallbackQueue, receipt.fallbackQueue)
}

function mergeFallbackQueue(
  previous: SubmissionUpdate['fallbackQueue'],
  update: SubmissionUpdate['fallbackQueue'],
): SubmissionUpdate['fallbackQueue'] {
  if (!previous) return update
  return {
    ...previous,
    ...update,
    ...(previous.consumed ? { consumed: true } : {}),
    ...(previous.dismissed ? { dismissed: true } : {}),
  }
}

// Reconcile lost receipts after a CLI restart or a dropped connection.

const SERVER_OWNED = new Set<SubmissionUpdate['state']>(['queued', 'sending', 'native'])

/** Characters of a message a status frame to a view carries at most. */
export const RECEIPT_PREVIEW_CHARS = 4096

/** A receipt as a view gets it: the message id and states, never the text the
 *  sender already holds (a hosted view takes at most 1 MiB in one post, and a
 *  status change must not cost the size of the message), only a preview for a
 *  view that never had it. Hosts keep the full receipt for themselves. */
export function receiptForView(update: SubmissionUpdate & { restore?: unknown }): SubmissionUpdate {
  if (typeof update.text !== 'string' && update.restore === undefined) return update
  const { text, restore: _restore, ...rest } = update
  if (typeof text !== 'string') return rest
  const shown = withoutBridgeContext(text)
  return shown.length > RECEIPT_PREVIEW_CHARS
    ? { ...rest, preview: shown.slice(0, RECEIPT_PREVIEW_CHARS), truncated: true }
    : { ...rest, preview: shown }
}

/** The frame a view gets for a host event: receipts lose their text. */
export function eventForView(channel: string, args: readonly unknown[]): unknown[] {
  if (channel !== 'session:submission' || !args[1] || typeof args[1] !== 'object') return args as unknown[]
  return [args[0], receiptForView(args[1] as SubmissionUpdate), ...args.slice(2)]
}

export const LOST_RECEIPT_WARNING =
  'Bridge server no longer tracks this message after a restart. Check the transcript before resending.'

/** Unconfirmed without a stored UUID: only the transcript can still settle it.
 *  Receipts the server still tracks wait for their read UUID instead. */
export function unresolvedReceipt(receipt: SubmissionUpdate): boolean {
  return !receipt.committed && !receipt.uuid && receipt.state === 'uncertain' && !!receipt.text
}

/** After a reattach snapshot: the server forgot this pending receipt. */
export function lostAfterSnapshot(receipt: SubmissionUpdate, known: ReadonlySet<string>): boolean {
  return !receipt.committed && !receipt.uuid && SERVER_OWNED.has(receipt.state) && !known.has(receipt.id)
}

export function needsTextMatch(receipt: SubmissionUpdate, owner: 'host' | 'view'): boolean {
  if (receipt.committed || receipt.uuid || receipt.fallbackQueue?.consumed) return false
  if (owner === 'view' && (receipt.fallbackQueue || receipt.truncated)) return false
  return (receipt.state === 'fallback' && !!receipt.fallbackQueue) || unresolvedReceipt(receipt)
}

/** A single row can acknowledge only one send, including after a reconnect.
 * A view can settle legacy receipts locally. Only the host knows which rows
 * were already claimed before a page opened and has the full prompt text. */
export function matchReceiptsToTranscript(
  receipts: ReadonlyArray<SubmissionUpdate & { afterOrd?: number }>,
  entries: readonly QueueEntry[],
  consumed: ReadonlySet<string>,
  owner: 'host' | 'view',
): Array<{ id: string; entry: QueueEntry }> {
  const items: LocalQueueItem[] = []
  for (const receipt of receipts) {
    const queue = receipt.fallbackQueue
    if (!needsTextMatch(receipt, owner)) continue
    if (queue && receipt.state === 'fallback') {
      items.push({
        id: receipt.id,
        engine: receipt.engine,
        content: receipt.text ?? '',
        afterOrd: queue.afterOrd,
        enqueuedAt: queue.enqueuedAt,
      })
    } else {
      items.push({
        id: receipt.id,
        engine: receipt.engine,
        content: receipt.text!,
        enqueuedAt: 0,
        afterOrd: queue?.afterOrd ?? receipt.afterOrd ?? -1,
        ...(receipt.createdAt !== undefined ? { notBefore: receipt.createdAt } : { requireOrdinal: true }),
      })
    }
  }
  return matchSubmissionQueue(items, entries, consumed).map(({ item, entry }) => ({ id: item.id, entry }))
}
