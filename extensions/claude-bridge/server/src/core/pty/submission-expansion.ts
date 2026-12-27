import type { PtySession } from '../types/pty'
import { deliveredInvocation, type ComponentInvocation } from './user-components'
import { workspaceAttachments } from './conversation-media'
import { submissionUploads, publishSubmission, replaySubmissionReceipt } from './submission-receipts'

/** A pending hook and the first prompt share the same ordered submission queue. */
export const deliveryGates = new WeakMap<PtySession, Promise<void>>()

export function expandForDelivery(
  session: PtySession,
  text: string,
  submissionId: string | undefined,
  deliver: (invocation: ComponentInvocation | undefined) => void,
): void {
  const reject = (error: unknown) => {
    if (submissionId)
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        createdAt: Date.now(),
        warning: error instanceof Error ? error.message : String(error),
      })
  }
  let invocation: ComponentInvocation | Promise<ComponentInvocation | undefined> | undefined
  try {
    const images = submissionId && submissionUploads(session, submissionId)?.prepare(workspaceAttachments(session))
    invocation = images ? images.then(() => deliveredInvocation(session, text)) : deliveredInvocation(session, text)
  } catch (error) {
    return reject(error)
  }
  if (invocation instanceof Promise) {
    const engine = session.engine
    const pending = invocation
      .then((value) => {
        deliveryGates.delete(session)
        if (submissionId && replaySubmissionReceipt(session, submissionId)) return
        if (session.engine !== engine) return reject('Engine changed while checking the command. Please retry.')
        deliver(value)
      })
      .catch((error) => {
        if (deliveryGates.get(session) === pending) deliveryGates.delete(session)
        reject(error)
      })
    deliveryGates.set(session, pending)
    return
  }
  try {
    deliver(invocation)
  } catch (error) {
    reject(error)
  }
}
