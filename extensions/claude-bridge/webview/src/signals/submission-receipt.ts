// A host receipt can settle delivery and report the fate of the draft together.
import type { SubmissionUpdate } from '@kamin/bridge-contracts/types'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { isFinal, obsoleteSubmission } from '@kamin/bridge-submissions'
import { returnToDraft } from '../lib/draft-owner'
import { sendAnswered } from '../lib/unanswered-sends'
import { withoutBridgeContext } from '../utils/bridge-context'
import { dropKept, noteKept } from './kept-refusals'
import { settledIds } from './submission-memory'
import { isLiveDeliveryOutcome } from './submission-notices'
import type { Submission } from './submissions'

/** Puts a live refusal's draft back; `own` is the draft when this view sent it. */
export type RefusalRestorer = (tabId: string, id: string, own: WorkspaceDraft | undefined) => void
let restorer: RefusalRestorer | undefined
export function setRefusalRestorer(next: RefusalRestorer | undefined): void {
  restorer = next
}

function restoreRefusal(tabId: string, data: SubmissionUpdate, existing?: Submission): void {
  // Duplicate IPC must neither duplicate the draft nor revive a cancelled send.
  // The draft the composer sent comes back, not the wire text (which carries
  // editor context and attachment paths).
  const own = existing?.originatedHere
    ? (existing.draft ?? {
        text: data.text ?? existing.text ?? '',
        attachments: [],
      })
    : undefined
  if (restorer) {
    if (!data.snapshot) restorer(tabId, data.id, own)
  } else if (isLiveDeliveryOutcome(data, existing) && (existing?.draft || !existing?.truncated))
    // A truncated preview is never put back in place of the whole.
    returnToDraft(
      tabId,
      `submission:${data.id}:restore`,
      existing?.draft ?? {
        text: data.text ?? existing?.text ?? '',
        attachments: [],
      },
    )
}

export function receiptForQueue(tabId: string, data: SubmissionUpdate, existing?: Submission): SubmissionUpdate | undefined {
  sendAnswered(data.id)
  // A kept-draft decision can outlive the receipt's display window. The host
  // owns this draft, so only the notice changes when the person settles it later.
  const hostHandled = data.kept !== undefined
  if (hostHandled) {
    if (data.kept) noteKept(tabId, { id: data.id, ...data.kept, warning: data.warning ?? '' })
    else dropKept(tabId, data.id)
    if (data.state !== 'cancelled' || (existing && isFinal(existing))) return
    // This may be the only cancellation the page receives. Apply the usual
    // delivery ordering independently of the notice.
    const { kept: _kept, ...delivery } = data
    data = delivery
  }
  if (!existing && settledIds.get(tabId)?.has(data.id)) return
  if (obsoleteSubmission(existing, data)) return
  if (typeof data.text === 'string') data = { ...data, text: withoutBridgeContext(data.text) }
  // A host sends a view no text (receiptForView): the sender keeps its own; a
  // view that never had the message shows the preview.
  if (typeof data.preview === 'string') {
    // A truncated preview marks the row: its edit asks the host for the whole.
    const { preview, truncated, ...rest } = data
    data =
      existing?.text || typeof rest.text === 'string'
        ? rest
        : { ...rest, text: preview, ...(truncated ? { truncated } : {}) }
  }
  if (data.rejected && !data.actionRejected && !hostHandled) restoreRefusal(tabId, data, existing)
  return data
}
