// Sends the native transport dispatched but could not confirm (the host hung
// or died holding them). The caller fails visibly instead of waiting forever:
// a prompt becomes an unconfirmed receipt whose Retry resends it under the SAME
// submission id (the server deduplicates by id, so a retry never runs twice);
// any other command is reported so the user checks the state before repeating.
import { receiveSubmission, submissions, type Submission } from '../signals/submissions'
import { showToast } from '../signals/toasts'
import { endSubmission } from '@kamin/bridge-submissions'

// Only the exact live receipt owns the wire text, including hidden context.
// Replacing the receipt or closing the tab releases it without a second queue.
const resend = new WeakMap<Submission, { text: string; original?: unknown }>()
const current = (tabId: string, id: string) => submissions.peek().get(tabId)?.find(row => row.id === id)
const WARNING = 'KaminADE did not confirm delivery. Retry sends this same message again; it will not run twice.'

export function onUndelivered(channel: string, args: unknown[]): void {
  if (channel === 'pty-submit-text') {
    const [tabId, text, id, original] = args
    if (typeof tabId !== 'string' || typeof text !== 'string' || typeof id !== 'string') return
    const before = current(tabId, id)
    if (before?.committed || before?.state === 'read' || before?.uuid || before?.fallbackQueue?.consumed) return
    receiveSubmission(tabId, endSubmission({ id, text }, { end: 'unconfirmed', warning: WARNING, retry: true }))
    const row = current(tabId, id)
    if (row?.state === 'uncertain' && row.retryable && !row.committed) resend.set(row, { text, original })
    return
  }
  const what = channel === 'permission-response' ? 'Your answer to the permission request' : `The command ${channel}`
  showToast({
    type: 'error',
    title: 'Not confirmed',
    message: `${what} was not confirmed by KaminADE. Check the chat before repeating it.`,
  })
}

/** A live Retry can own the only copy of the wire text. */
export function hasLocalRetry(): boolean {
  for (const rows of submissions.peek().values()) if (rows.some(row => resend.has(row))) return true
  return false
}

/** Retry an unconfirmed prompt with its original id. False when it was not ours. */
export function resendUndelivered(
  bridge: { submitText(tabId: string, text: string, id?: string, original?: unknown): void },
  tabId: string,
  id: string,
): boolean {
  const row = current(tabId, id)
  if (!row || row.state !== 'uncertain' || !row.retryable || row.committed) return false
  const item = resend.get(row)
  if (!item) return false
  resend.delete(row)
  receiveSubmission(tabId, {
    id,
    text: item.text,
    state: 'sending',
    retryable: false,
    cancelable: false,
    warning: undefined,
  })
  bridge.submitText(tabId, item.text, id, item.original)
  return true
}
