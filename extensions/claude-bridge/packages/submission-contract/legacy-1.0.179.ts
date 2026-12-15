/** Frozen wire surface from tag kaminide-v1.0.179. Test oracle only.
 * Sources: server/src/core/types/ws.ts and webview/shared/submission-queue.ts.
 * Do not migrate these declarations when changing the current protocol.
 * The old boundary decoded JSON, checked its type, and ignored extra keys.
 * Its server dropped a malformed submissionContext and kept the send.
 */
export interface LegacyRequest {
  type: 'session:submitText'
  data: string
  submissionId?: string
  submissionContext?: { original?: LegacyDraft }
}
export interface LegacyAction {
  type: 'session:submission-action'
  id: string
  action: 'cancel' | 'push' | 'interrupt' | 'steer' | 'close-dialog' | 'dismiss'
  dialogEpoch?: string
}
interface LegacyDraft {
  text: string
  attachments: { path: string; name: string; ext: string; dataUri?: string }[]
}
export interface LegacyReceipt {
  type: 'session:submission'
  /** Declared required by the 1.0.179 client, but that server's
   *  returnHeldForStart (session-ws.ts) sent refusals without it. */
  sessionId?: string
  id: string
  text?: string
  state?: 'queued' | 'sending' | 'native' | 'read' | 'cancelled' | 'uncertain' | 'fallback'
  uuid?: string
  cancelable?: boolean
  retryable?: boolean
  warning?: string
  notice?: string
  capable?: boolean
  createdAt?: number
  known?: string[]
  navigation?: {
    id?: string
    title: string
    detail: string
    cancel?: string
    choices?: { label: string; command: string }[]
    restore?: { requestId: string; draft: LegacyDraft; acknowledge: string }
    restoreGrant?: { requestId: string; draft: LegacyDraft }
  }
  rejected?: boolean
  restore?: LegacyDraft
  snapshot?: boolean
  committed?: boolean
  actionRejected?: boolean
  receiptMissing?: boolean
  dialogEpoch?: string
  localResponse?: string
  localResponseKind?: 'session-help'
  localResponseEngine?: string
  localResponseTitle?: string
}
