import type { NavigationPanel, SubmissionDraft } from './wire-types.js'
import type { LocalResponseKind, SubmissionAction, SubmissionState, SubmissionWireVersion } from './wire-version.js'

export type { SubmissionAction, SubmissionState }

export interface SubmissionContext {
  original?: SubmissionDraft
}

// No version means format 1 (release 1.0.179 included).
interface SubmissionVersion {
  wireVersion?: SubmissionWireVersion
}

export interface SubmissionRequest extends SubmissionVersion {
  type: 'session:submitText'
  data: string
  submissionId?: string
  submissionContext?: SubmissionContext
}

export interface SubmissionActionRequest extends SubmissionVersion {
  type: 'session:submission-action'
  id: string
  action: SubmissionAction
  dialogEpoch?: string
}

// The receipt's fields on the wire; the local queue and what is shown are described apart.
export interface SubmissionReceiptFields {
  id: string
  text?: string
  state?: SubmissionState
  uuid?: string
  cancelable?: boolean
  /** Server-authoritative actions for this message; absent means none. */
  actions?: SubmissionAction[]
  retryable?: boolean
  warning?: string | undefined
  notice?: string
  /** The complete original is stored as a session text attachment. */
  sentAsFile?: boolean
  capable?: boolean
  createdAt?: number
  known?: string[]
  /** Changes whenever the server loses any id from this session's inventory. */
  receiptWindow?: string
  /** With `known`: the chat's last turn was cut while its client was away. What waits there must not start by itself. */
  turnInterrupted?: boolean
  navigation?: NavigationPanel
  actionRejected?: boolean
  localResponse?: string
  localResponseKind?: LocalResponseKind
  localResponseEngine?: string
  localResponseTitle?: string
  /** The answer (its message id) the engine was writing when it took this command: what only
   *  this receipt keeps stands right below that answer, in every view and after a restart. */
  afterMessage?: string
  receiptMissing?: boolean
  /** The chat went on to another conversation: what only this receipt keeps goes with the old one. */
  left?: boolean
  dialogEpoch?: string
  rejected?: boolean
  /** Rejected because the person took it back (Escape, Cancel): it joins what they typed since. */
  takenBack?: boolean
  restore?: SubmissionDraft
  snapshot?: boolean
  committed?: boolean
  /** The server delivered it into the running turn without a click (Send now by default). */
  cutIn?: boolean
}

export type PublishedSubmissionReceipt = SubmissionReceiptFields &
  Partial<Pick<SubmissionReceipt, 'type' | 'sessionId' | 'wireVersion'>>

export interface SubmissionReceipt extends SubmissionReceiptFields, SubmissionVersion {
  type: 'session:submission'
  /** Absent before a session exists (a send refused because its start failed):
   *  the receipt belongs to the chat of the socket that carries it. */
  sessionId?: string
}

export interface SubmissionClientState {
  /** A different sender can write an identical prompt to this transcript. */
  requireSubmissionId?: boolean
  engine?: string
  kept?: KeptMessage | null
  fallbackQueue?:
    | {
        afterOrd: number
        enqueuedAt: number
        consumed?: boolean
        dismissed?: boolean
      }
    | undefined
}

/** What a card says of a message the host keeps: its size, how it begins and
 *  how many files it has. */
export interface KeptMessage {
  bytes: number
  preview?: string | undefined
  files?: number | undefined
}
export const KEPT_PREVIEW_CHARS = 200

export interface SubmissionPresentation {
  preview?: string
  truncated?: boolean
}

export interface SubmissionUpdate extends SubmissionReceiptFields, SubmissionClientState, SubmissionPresentation {}
