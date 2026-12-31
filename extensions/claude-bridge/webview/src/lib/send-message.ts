// The ONE path a message takes from any caller to the CLI. It is shared so the composer and the command API (`lib/command-api.ts`) cannot
// drift: a scripted send must exercise exactly what a click does, or testing it
// proves nothing about the button.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { tabPromptReady, lastSendAt } from '../signals/connection'
import { optimisticSubmission, receiveSubmission } from '../signals/submissions'
import { sentAttachment, type WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { sendSizeRefusal } from './send-size'
import { submitFromPage } from './native-send'
import { noteSend } from './unanswered-sends'
import { vscodeApi } from './webview-api'

const originals = new Map<string, { message: string; draft: WorkspaceDraft }>()
/** The draft a message is sent from, complete by the draft contract, so a
 *  refusal returns it whole in every host. */
export function rememberOriginal(tabId: string, message: string, draft: WorkspaceDraft): void {
  originals.set(tabId, { message, draft: { text: draft.text, attachments: draft.attachments.map(sentAttachment) } })
}

/** Ship `message` to `tabId`'s PTY.
 *
 *  The server owns Ctrl+U → paste → submit key as one serialized transaction. The
 *  webview sends one semantic frame so maintenance cannot occupy the prompt
 *  between separate clear and submit frames. `promptReady` still flips
 *  optimistically so Send becomes Stop without waiting for the server. */

export function sendMessageToTab(bridge: KaminBridgeApi, tabId: string, message: string, steer = false): string {
  // Taken first: a refused send must not hold the draft and its attachments.
  const original = originals.get(tabId)
  originals.delete(tabId)
  // Refused before anything is shown or sent: the composer keeps its text.
  const tooLarge = sendSizeRefusal(tabId, message)
  if (tooLarge) throw new Error(tooLarge)
  // Every prompt needs an identity, including before capabilities arrive: a
  // local refusal must remove exactly its optimistic row. Native CLI delivery
  // already reports receipts/fallback with this same ID. The id keeps the
  // composer's draft (its own text and attachments) until the outcome is known.
  const draft = original?.message === message ? original.draft : undefined
  // Only the browser has an outbox before the host receipt. The first
  // receipt replaces these actions with the ones the host actually offers.
  const submissionId = optimisticSubmission(tabId, message, draft, vscodeApi.onHostMessage ? ['cancel'] : [])
  const opening = draft && !vscodeApi.onHostMessage ? noteSend(tabId, submissionId, message, draft) : undefined

  const nextSend = new Map(lastSendAt.value)
  nextSend.set(tabId, Date.now())
  lastSendAt.value = nextSend
  const next = new Map(tabPromptReady.value)
  next.set(tabId, false)
  tabPromptReady.value = next

  try {
    submitFromPage(bridge, opening, tabId, message, submissionId,
      draft && (draft.text !== message || draft.attachments.length) ? draft : undefined)
  } catch (error) {
    // The editor retains this draft. Retire only its optimistic row.
    receiveSubmission(tabId, { id: submissionId, state: 'cancelled', rejected: true, text: message })
    throw error
  }
  if (steer) bridge.submissionAction(tabId, submissionId, 'steer')
  return submissionId
}
