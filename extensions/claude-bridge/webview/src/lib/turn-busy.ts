// One answer to "is a turn running in this tab" for every control that shows or
// stops it: the Stop button, the prompt's placeholder and the Escape key. After
// a page reload mid-turn no readiness is reported yet, and controls with
// defaults of their own would disagree.
import { tabPromptReady } from '../signals/connection'
import { tabWorking, unconfirmedWork } from '../signals/ui'
import { linkLost } from '../signals/lost-link'
import { tabs } from '../signals/tabs'
import { submissions, type Submission } from '../signals/submissions'

// States of a message still on its way to the engine (see signals/submissions).
const IN_FLIGHT = new Set(['queued', 'sending', 'native'])

/** A sent message the engine has not read yet. Until it does, the engine's own
 *  activity still describes the moment before the send: the host relays an idle
 *  "prompt ready" snapshot right after the submission is queued, and the CLI
 *  reports work only once it has read the prompt. Counting the message keeps the
 *  turn busy across that gap instead of flipping Stop to Send and back. */
export function submissionInFlight(items: readonly Submission[] | undefined): boolean {
  return !!items?.some(
    (item) => !item.committed && !item.rejected && item.localResponse === undefined && IN_FLIGHT.has(item.state ?? ''),
  )
}

/** The CLI answers a side question: no turn of the chat, yet work that Stop ends. */
export function sideAnswerComing(items: readonly Submission[] | undefined): boolean {
  return !!items?.some((item) => item.localResponse !== undefined && item.state === 'sending')
}

/** A tab without a live connection has no turn to stop; otherwise a prompt not
 *  known to be ready, an engine reporting work, or a message still on its way
 *  is a running turn. */
export function turnBusyFrom(
  status: string | undefined,
  promptReady: boolean | undefined,
  working: boolean | undefined,
  inFlight = false,
): boolean {
  const connection = status ?? 'disconnected'
  if (connection === 'disconnected' || connection === 'error' || connection === 'connecting') return false
  return !(promptReady ?? false) || !!working || inFlight
}

export function turnBusy(tabId: string | null | undefined): boolean {
  // No Stop that cannot get through, and none for a turn that may have ended.
  if (!tabId || linkLost(tabId) || unconfirmedWork.value.has(tabId)) return false
  const sent = submissions.value.get(tabId)
  return turnBusyFrom(
    tabs.value.find((tab) => tab.id === tabId)?.status,
    tabPromptReady.value.get(tabId),
    tabWorking.value.get(tabId),
    submissionInFlight(sent) || sideAnswerComing(sent),
  )
}
