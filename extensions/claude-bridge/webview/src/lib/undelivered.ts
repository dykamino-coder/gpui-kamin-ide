// Sends the native transport dispatched but could not confirm (the host hung
// or died holding them). The caller fails visibly instead of waiting forever:
// a prompt becomes an unconfirmed receipt whose Retry resends it under the SAME
// submission id (the server deduplicates by id, so a retry never runs twice);
// any other command is reported so the user checks the state before repeating.
import { receiveSubmission } from '../signals/submissions'
import { showToast } from '../signals/toasts'

const resend = new Map<string, { tabId: string; text: string; original?: unknown }>()
const WARNING = 'KaminIDE did not confirm delivery. Retry sends this same message again; it will not run twice.'

export function onUndelivered(channel: string, args: unknown[]): void {
  if (channel === 'pty-submit-text') {
    const [tabId, text, id, original] = args
    if (typeof tabId !== 'string' || typeof text !== 'string' || typeof id !== 'string') return
    resend.set(id, { tabId, text, original })
    if (resend.size > 64) resend.delete(resend.keys().next().value!)
    receiveSubmission(tabId, { id, text, state: 'uncertain', retryable: true, cancelable: false, warning: WARNING })
    return
  }
  const what = channel === 'permission-response' ? 'Your answer to the permission request' : `The command ${channel}`
  showToast({
    type: 'error',
    title: 'Not confirmed',
    message: `${what} was not confirmed by KaminIDE. Check the chat before repeating it.`,
  })
}

/** Retry an unconfirmed prompt with its original id. False when it was not ours. */
export function resendUndelivered(
  bridge: { submitText(tabId: string, text: string, id?: string, original?: unknown): void },
  id: string,
): boolean {
  const item = resend.get(id)
  if (!item) return false
  resend.delete(id)
  receiveSubmission(item.tabId, {
    id,
    text: item.text,
    state: 'sending',
    retryable: false,
    cancelable: false,
    warning: undefined,
  })
  bridge.submitText(item.tabId, item.text, id, item.original)
  return true
}
