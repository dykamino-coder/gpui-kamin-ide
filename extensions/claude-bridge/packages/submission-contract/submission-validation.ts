import type { NavigationPanel, SubmissionDraft } from './wire-types.js'
import type {
  SubmissionActionRequest,
  SubmissionContext,
  SubmissionReceipt,
  SubmissionRequest,
} from './submission-wire.js'
import { parseNavigationDraft } from './navigation.js'
import {
  boolean,
  droppable,
  invalid,
  object,
  oneOf,
  optional,
  required,
  shape,
  string,
  strings,
  timestamp,
  SubmissionContractError,
  type Schema,
} from './wire-validation.js'
import { STATE_FALLBACK, SUBMISSION_WIRE, SUBMISSION_WIRE_VALUES, type SubmissionWireVersion } from './wire-version.js'
export { SubmissionContractError } from './wire-validation.js'

function draft(value: unknown): SubmissionDraft {
  return parseNavigationDraft(value) ?? invalid()
}

function context(value: unknown): SubmissionContext {
  return shape<SubmissionContext>(value, { original: optional(draft) })
}

function navigation(value: unknown): NavigationPanel {
  return shape<NavigationPanel>(value, {
    id: optional(string),
    title: required(string),
    detail: required(string),
    cancel: optional(string),
    choices: optional((v) => {
      if (!Array.isArray(v)) return invalid()
      return v.map((choice) =>
        shape<{ label: string; command: string }>(choice, {
          label: required(string),
          command: required(string),
        }),
      )
    }),
    restore: optional((v) =>
      shape<NonNullable<NavigationPanel['restore']>>(v, {
        requestId: required(string),
        draft: required(draft),
        acknowledge: required(string),
      }),
    ),
    restoreGrant: optional((v) =>
      shape<NonNullable<NavigationPanel['restoreGrant']>>(v, {
        requestId: required(string),
        draft: required(draft),
      }),
    ),
  })
}

const values = SUBMISSION_WIRE_VALUES[SUBMISSION_WIRE]
const version = optional(oneOf(SUBMISSION_WIRE))

const requestSchema = {
  type: required(oneOf('session:submitText')),
  wireVersion: version,
  data: required(string),
  submissionId: optional(string),
  submissionContext: droppable(context),
} satisfies Schema<SubmissionRequest>

const actionSchema = {
  type: required(oneOf('session:submission-action')),
  wireVersion: version,
  id: required(string),
  action: required(oneOf(...values.action)),
  dialogEpoch: optional(string),
} satisfies Schema<SubmissionActionRequest>

const receiptSchema = {
  type: required(oneOf('session:submission')),
  sessionId: optional(string),
  wireVersion: version,
  id: required(string),
  text: optional(string),
  state: optional(oneOf(...values.state)),
  uuid: optional(string),
  cancelable: optional(boolean),
  retryable: optional(boolean),
  actions: optional((v) => {
    if (!Array.isArray(v)) return invalid()
    return v.map(oneOf(...values.action))
  }),
  warning: optional(string),
  notice: optional(string),
  sentAsFile: optional(boolean),
  capable: optional(boolean),
  createdAt: optional(timestamp),
  known: optional(strings),
  receiptWindow: optional(string),
  turnInterrupted: optional(boolean),
  navigation: optional(navigation),
  actionRejected: optional(boolean),
  localResponse: optional(string),
  localResponseKind: optional(oneOf(...values.localResponseKind)),
  localResponseEngine: optional(string),
  localResponseTitle: optional(string),
  afterMessage: optional(string),
  receiptMissing: optional(boolean),
  left: optional(boolean),
  dialogEpoch: optional(string),
  rejected: optional(boolean),
  restore: optional(draft),
  snapshot: optional(boolean),
  committed: optional(boolean),
  cutIn: optional(boolean),
  takenBack: optional(boolean),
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

/** Strict conformance: the frame as the current contract defines it, or a
 *  SubmissionContractError. Frames of other families pass through. */
export function normalizeSubmissionFrame(value: unknown): unknown {
  const frame = object(value)
  if (frame.type === 'session:submitText') return parseSubmissionRequest(frame)
  if (frame.type === 'session:submission-action') return parseSubmissionAction(frame)
  if (frame.type === 'session:submission') return parseSubmissionReceipt(frame)
  return value
}

/** A submission frame the reader will not act on. The sender can act on it:
 *  `id` names its message, `text` gives a send back, nothing carries values. */
export interface SubmissionRefusal {
  type: 'session:submitText' | 'session:submission-action' | 'session:submission'
  id?: string
  text?: string
  /** Dotted path of the field that failed. */
  field: string
  /** `version`: a newer format than this reader's; `value`: a value outside
   *  the field's known set; `shape`: a missing field or a wrong type. */
  reason: 'version' | 'value' | 'shape'
}

export type SubmissionFrameRead =
  { ok: true; frame: unknown; dropped: string[] } | { ok: false; refusal: SubmissionRefusal }

/** Reading one frame from a peer. Never closes anything: a frame that is not
 *  an object throws (the caller treats it as unparseable).
 *  - Unknown keys are left out (an older reader ignores a newer optional field).
 *  - A request or action outside this contract (a newer format or value, a
 *    wrong type) is refused for that message only.
 *  - A receipt is read tolerantly: an optional field that fails (a newer
 *    state or kind, a newer format) is left out and named in `dropped`, so the
 *    row keeps its previous state; only a receipt without its id is refused. */
export function readSubmissionFrame(value: unknown): SubmissionFrameRead {
  const frame = object(value)
  try {
    if (frame.type === 'session:submitText') return { ok: true, frame: parseSubmissionRequest(frame), dropped: [] }
    if (frame.type === 'session:submission-action')
      return { ok: true, frame: parseSubmissionAction(frame), dropped: [] }
    if (frame.type === 'session:submission') {
      const dropped: string[] = []
      return {
        ok: true,
        frame: shape<SubmissionReceipt>(frame, receiptSchema, dropped),
        dropped,
      }
    }
  } catch (error) {
    if (!(error instanceof SubmissionContractError)) throw error
    return { ok: false, refusal: refusalOf(frame, error) }
  }
  return { ok: true, frame: value, dropped: [] }
}

function refusalOf(frame: Record<string, unknown>, error: SubmissionContractError): SubmissionRefusal {
  const type = frame.type as SubmissionRefusal['type']
  const id = type === 'session:submitText' ? frame.submissionId : frame.id
  return {
    type,
    ...(typeof id === 'string' ? { id } : {}),
    ...(type === 'session:submitText' && typeof frame.data === 'string' ? { text: frame.data } : {}),
    field: error.field,
    reason: error.field === 'wireVersion' ? 'version' : error.kind,
  }
}

/** Writing one frame for a peer that reads format `peer`. Client-only fields
 *  are left out. A request or action must conform (throws otherwise; an action
 *  the peer's format lacks is refused as `action`). A receipt is written
 *  tolerantly like it is read: a field that fails is left out and named in
 *  `dropped` so the row still settles; a state the peer's format lacks is
 *  replaced by its fallback. Only a receipt without an id throws. */
export function encodeSubmissionFrame(
  value: unknown,
  peer: SubmissionWireVersion = 1,
): { json: string; dropped: string[] } {
  const frame = object(value)
  const known = SUBMISSION_WIRE_VALUES[peer]
  const dropped: string[] = []
  let out: unknown = value
  if (frame.type === 'session:submitText') out = parseSubmissionRequest(frame)
  else if (frame.type === 'session:submission-action') {
    const action = parseSubmissionAction(frame)
    if (!(known.action as readonly string[]).includes(action.action))
      throw new SubmissionContractError('action', 'value')
    out = action
  } else if (frame.type === 'session:submission') {
    const receipt: SubmissionReceipt = shape<SubmissionReceipt>(frame, receiptSchema, dropped)
    // 'uncertain' only for a state released without a fallback: the row stays open to the user.
    if (receipt.state && !(known.state as readonly string[]).includes(receipt.state))
      receipt.state =
        (STATE_FALLBACK as Partial<Record<string, SubmissionReceipt['state']>>)[receipt.state] ?? 'uncertain'
    if (
      receipt.localResponseKind &&
      !(known.localResponseKind as readonly string[]).includes(receipt.localResponseKind)
    ) {
      delete receipt.localResponseKind
      dropped.push('localResponseKind')
    }
    out = receipt
  }
  return { json: JSON.stringify(out), dropped }
}

export function serializeSubmissionFrame(value: unknown, peer: SubmissionWireVersion = 1): string {
  return encodeSubmissionFrame(value, peer).json
}
