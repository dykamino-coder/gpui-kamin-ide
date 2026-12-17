import type { PtySession } from '../types/pty'
import { publishSubmission } from './submission-receipts'
import { final, type Submission } from './cli-submission-state'

export function publishQueueSubmission(session: PtySession, item: Submission, snapshot: boolean): void {
  publishSubmission(session, {
    type: 'session:submission',
    sessionId: session.id,
    id: item.id,
    text: item.userText,
    state: item.state,
    uuid: item.uuid,
    cancelable: item.state === 'queued',
    warning: item.warning,
    dialogEpoch: !final(item) ? item.dialogEpoch : undefined,
    ...(item.rejected ? { rejected: true } : {}),
    ...(item.committed ? { committed: true } : {}),
    createdAt: item.createdAt,
    ...(snapshot ? { snapshot: true } : {}),
  })
}
