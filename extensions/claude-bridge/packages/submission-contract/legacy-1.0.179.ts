/** Frozen wire surface from tag kaminide-v1.0.179. Test oracle only.
 * Sources: server/src/core/types/ws.ts and webview/shared/submission-queue.ts.
 * Tag kaminide-v1.0.180 has the same submission surface (its declarations
 * moved to packages/submission-contract unchanged): this oracle is both.
 * Neither release states a submission format: both read format 1.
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

/** Runtime copies of what those clients read from a receipt, for tests that
 * check what a server sends them. Every key and state must be in the types. */
export const legacyReceiptKeys = [
  'type', 'sessionId', 'id', 'text', 'state', 'uuid', 'cancelable', 'retryable', 'warning', 'notice',
  'capable', 'createdAt', 'known', 'navigation', 'rejected', 'restore', 'snapshot', 'committed',
  'actionRejected', 'receiptMissing', 'dialogEpoch', 'localResponse', 'localResponseKind',
  'localResponseEngine', 'localResponseTitle',
] as const satisfies readonly (keyof LegacyReceipt)[]
export const legacyStates = [
  'queued', 'sending', 'native', 'read', 'cancelled', 'uncertain', 'fallback',
] as const satisfies readonly NonNullable<LegacyReceipt['state']>[]
export const legacyRequestKeys = ['type', 'data', 'submissionId', 'submissionContext'] as const satisfies readonly (keyof LegacyRequest)[]
export const legacyActionKeys = ['type', 'id', 'action', 'dialogEpoch'] as const satisfies readonly (keyof LegacyAction)[]
