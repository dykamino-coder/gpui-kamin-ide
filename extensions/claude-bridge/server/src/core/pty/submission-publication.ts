import type { PtySession } from '../types/pty'
import { publishSubmission } from './submission-receipts'
import { final, type Submission } from './cli-submission-state'
import type { SubmissionAction } from '@kamin/bridge-submissions'

export function publishQueueSubmission(
  session: PtySession,
  item: Submission,
  snapshot: boolean,
  actions: SubmissionAction[],
): void {
  publishSubmission(session, {
    type: 'session:submission',
    sessionId: session.id,
    id: item.id,
    text: item.userText,
    state: item.state,
    uuid: item.uuid,
    cancelable: item.state === 'queued',
    actions,
    warning: item.warning,
    dialogEpoch: !final(item) ? item.dialogEpoch : undefined,
    ...(item.rejected ? { rejected: true } : {}),
    ...(item.takenBack ? { takenBack: true } : {}),
    ...(item.committed ? { committed: true } : {}),
    ...(item.cutIn ? { cutIn: true } : {}),
    createdAt: item.createdAt,
    ...(snapshot ? { snapshot: true } : {}),
  })
}
