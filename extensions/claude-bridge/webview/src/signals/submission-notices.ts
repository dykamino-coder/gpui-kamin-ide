import type { SubmissionUpdate } from '@kamin/bridge-contracts/types'
import type { Submission } from './submissions'
import { draftNotices } from './draft-notices'
import { keptRefusals } from './kept-refusals'
import { activeTabId } from './tabs'

/** The open chat already says this beside its input (DraftNotice, KeptRefusalNotice):
 *  a toast is for what the person would not see there, first of all another chat. */
export function isSaidInOpenChat(tabId: string, warning: string): boolean {
  if (activeTabId.peek() !== tabId) return false
  const said = [draftNotices.peek().get(tabId), ...(keptRefusals.peek().get(tabId) ?? []).map((kept) => kept.warning)]
  return said.some((text) => text?.includes(warning))
}

/** A delivery toast is for the view that sent the message, once per warning:
 *  a refusal, a terminal fallback, an engine declining the message, or a
 *  session that cannot confirm. A receipt this view never held (replayed after
 *  a reload, or sent from another view) or one repeating the warning already
 *  shown stays on its badge. */
export function shouldToastDelivery(data: SubmissionUpdate, shown: Submission | undefined): boolean {
  return !!data.warning && isLiveDeliveryOutcome(data, shown)
}

/** A handling notice is shown once, in the view that sent the message; a
 *  replayed receipt or another view keeps it silent. */
export function shouldToastNotice(data: SubmissionUpdate, shown: Submission | undefined): boolean {
  return !!data.notice && !data.snapshot && !!shown?.originatedHere && shown.notice !== data.notice
}

export function isLiveDeliveryOutcome(data: SubmissionUpdate, shown: Submission | undefined): boolean {
  if (data.snapshot) return false
  // Action refusals are unicast to the view that performed the action, which
  // may differ from the view that originally submitted this receipt.
  if (data.actionRejected) return shown?.warning !== data.warning
  if (!(
    data.actionRejected ||
    data.rejected ||
    data.state === 'fallback' ||
    data.state === 'cancelled' ||
    data.capable === false
  ))
    return false

  if (!data.id) return true
  if (!shown?.originatedHere) return false
  if (data.rejected || data.state === 'cancelled')
    return !shown.committed && !shown.rejected && shown.state !== 'cancelled'
  return shown.warning !== data.warning
}
