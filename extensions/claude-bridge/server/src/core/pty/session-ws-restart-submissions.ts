import { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import { sessionCliControl } from './session-cli-control'
import { sendToClient } from './session-io'
import { submitText, takeRetiredSubmissions } from './session-manager'
import { publishSubmission, registerSubmission, submissionContext, submissionOriginal } from './submission-receipts'

export function restartSubmissionCarry(session: PtySession, ws: WS, oldSessionId: string) {
  const settleCarried = (target: PtySession) => {
    const carried = takeRetiredSubmissions(session)
    for (const item of [...carried.returned, ...carried.moved])
      registerSubmission(target, item.id, item.text, submissionContext(session, item.id))
    for (const item of carried.returned)
      publishSubmission(target, {
        type: 'session:submission',
        sessionId: target.id,
        id: item.id,
        text: item.text,
        state: 'uncertain',
        cancelable: false,
        warning:
          'The CLI restarted for the new settings before delivery was confirmed. Check the transcript before resending.',
        createdAt: item.createdAt,
      })
    for (const item of carried.moved) submitText(target.id, item.text, item.id)
    sessionCliControl(target)?.replay()
  }
  const failCarried = (warning: string) => {
    const carried = takeRetiredSubmissions(session)
    for (const item of carried.moved)
      sendToClient(ws, {
        type: 'session:submission',
        sessionId: oldSessionId,
        id: item.id,
        text: item.text,
        state: 'cancelled',
        rejected: true,
        restore: submissionOriginal(session, item.id),
        cancelable: false,
        warning,
        createdAt: item.createdAt,
      })
    for (const item of carried.returned)
      sendToClient(ws, {
        type: 'session:submission',
        sessionId: oldSessionId,
        id: item.id,
        text: item.text,
        state: 'uncertain',
        cancelable: false,
        warning:
          'The CLI restarted for the new settings before delivery was confirmed. Check the transcript before resending.',
        createdAt: item.createdAt,
      })
  }

  return { settleCarried, failCarried }
}
