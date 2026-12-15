import type { SubmissionUpdate } from '../../server/packages/submission-contract/index.js'

/** Apply the same ordering before returning a draft on the host and before
 * updating a page. A kept-draft notice resolves a separate user action. */
export function obsoleteSubmission(previous: SubmissionUpdate | undefined, next: SubmissionUpdate): boolean {
  if (!previous || next.kept !== undefined || next.actionRejected) return false
  if (previous.committed || previous.fallbackQueue?.consumed) {
    if (next.rejected || next.state === 'cancelled') return true
    if (next.state === 'uncertain' || next.state === 'queued' || next.state === 'sending' || next.state === 'native') return true
  }
  if (previous.rejected || previous.state === 'cancelled') return true
  return previous.state === 'read' && !!next.snapshot &&
    (next.state === 'queued' || next.state === 'sending' || next.state === 'native')
}
