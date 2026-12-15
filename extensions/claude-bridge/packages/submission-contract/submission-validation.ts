import type { NavigationPanel, SubmissionDraft } from './wire-types.js'
import type { SubmissionActionRequest, SubmissionContext, SubmissionReceipt, SubmissionRequest } from './submission-wire.js'
import { parseNavigationDraft } from './navigation.js'
import { boolean, droppable, invalid, object, oneOf, optional, required, shape, string, strings, timestamp, type Schema } from './wire-validation.js'
export { SubmissionContractError } from './wire-validation.js'

function draft(value: unknown): SubmissionDraft {
  return parseNavigationDraft(value) ?? invalid()
}

function context(value: unknown): SubmissionContext {
  return shape<SubmissionContext>(value, { original: optional(draft) })
}

function navigation(value: unknown): NavigationPanel {
  return shape<NavigationPanel>(value, {
    id: optional(string), title: required(string), detail: required(string), cancel: optional(string),
    choices: optional((v) => {
      if (!Array.isArray(v)) return invalid()
      return v.map((choice) => shape<{ label: string; command: string }>(choice, {
        label: required(string), command: required(string),
      }))
    }),
    restore: optional((v) => shape<NonNullable<NavigationPanel['restore']>>(v, {
      requestId: required(string), draft: required(draft), acknowledge: required(string),
    })),
    restoreGrant: optional((v) => shape<NonNullable<NavigationPanel['restoreGrant']>>(v, {
      requestId: required(string), draft: required(draft),
    })),
  })
}

const requestSchema = {
  type: required(oneOf('session:submitText')), wireVersion: optional(oneOf(1)),
  data: required(string), submissionId: optional(string), submissionContext: droppable(context),
} satisfies Schema<SubmissionRequest>

const actionSchema = {
  type: required(oneOf('session:submission-action')), wireVersion: optional(oneOf(1)),
  id: required(string), action: required(oneOf('cancel', 'push', 'interrupt', 'steer', 'close-dialog', 'dismiss')),
  dialogEpoch: optional(string),
} satisfies Schema<SubmissionActionRequest>

const receiptSchema = {
  type: required(oneOf('session:submission')), sessionId: optional(string), wireVersion: optional(oneOf(1)),
  id: required(string), text: optional(string),
  state: optional(oneOf('queued', 'sending', 'native', 'read', 'cancelled', 'uncertain', 'fallback')),
  uuid: optional(string), cancelable: optional(boolean), retryable: optional(boolean),
  warning: optional(string), notice: optional(string), capable: optional(boolean), createdAt: optional(timestamp),
  known: optional(strings), navigation: optional(navigation), actionRejected: optional(boolean),
  localResponse: optional(string), localResponseKind: optional(oneOf('session-help')),
  localResponseEngine: optional(string), localResponseTitle: optional(string), receiptMissing: optional(boolean),
  dialogEpoch: optional(string), rejected: optional(boolean), restore: optional(draft),
  snapshot: optional(boolean), committed: optional(boolean),
} satisfies Schema<SubmissionReceipt>

export function parseSubmissionRequest(value: unknown): SubmissionRequest {
  return shape<SubmissionRequest>(value, requestSchema)
}

export function parseSubmissionAction(value: unknown): SubmissionActionRequest {
  return shape<SubmissionActionRequest>(value, actionSchema)
}

export function parseSubmissionReceipt(value: unknown): SubmissionReceipt {
  return shape<SubmissionReceipt>(value, receiptSchema)
}

// Остальные семейства сообщений сохраняют собственную проверку на границе.
export function normalizeSubmissionFrame(value: unknown): unknown {
  const frame = object(value)
  if (frame.type === 'session:submitText') return parseSubmissionRequest(frame)
  if (frame.type === 'session:submission-action') return parseSubmissionAction(frame)
  if (frame.type === 'session:submission') return parseSubmissionReceipt(frame)
  return value
}

export function serializeSubmissionFrame(value: unknown): string {
  return JSON.stringify(normalizeSubmissionFrame(value))
}
