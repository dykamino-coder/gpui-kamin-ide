// Formats of the submission frames and how two peers agree on one.
//
// Each side states the newest format it reads once per connection: the client
// in `session:create`/`session:resume`, the server in `session:created` and
// `session:started` (field `submissionWire`). A peer that states nothing
// (1.0.180 and older) reads format 1. Each side then writes only what the
// other reads: a value the peer's format lacks is replaced by its declared
// fallback (receipt states) or not sent at all (actions: the sender gets a
// refusal it can show). What a reader still receives from outside its format
// is handled by the reading rules in submission-validation.ts.

/** Newest submission format this build reads and writes. */
export const SUBMISSION_WIRE = 1
export type SubmissionWireVersion = 1

/** The values each format defines, frozen once released. A new value goes
 *  into a new format, never into an existing one. */
export const SUBMISSION_WIRE_VALUES = {
  1: {
    state: ['queued', 'sending', 'native', 'read', 'cancelled', 'uncertain', 'fallback'],
    action: ['cancel', 'push', 'interrupt', 'steer', 'close-dialog', 'dismiss'],
    localResponseKind: ['session-help'],
  },
} as const satisfies Record<SubmissionWireVersion, { state: readonly string[]; action: readonly string[]; localResponseKind: readonly string[] }>

type Newest = (typeof SUBMISSION_WIRE_VALUES)[typeof SUBMISSION_WIRE]
/** The unions of the current contract are the newest format's values. */
export type SubmissionState = Newest['state'][number]
export type SubmissionAction = Newest['action'][number]
export type LocalResponseKind = Newest['localResponseKind'][number]
type FormatOneState = (typeof SUBMISSION_WIRE_VALUES)[1]['state'][number]

/** What a peer whose format predates a receipt state is told instead. A state
 *  added in a later format must name its fallback here (checked by the type). */
export const STATE_FALLBACK: { readonly [S in Exclude<SubmissionState, FormatOneState>]: FormatOneState } = {}

/** The format a peer reads, from what it stated (absent or unknown: format 1).
 *  A newer peer is answered in this build's newest format. */
export function peerSubmissionWire(stated: unknown): SubmissionWireVersion {
  return typeof stated === 'number' && Number.isInteger(stated) && stated >= SUBMISSION_WIRE ? SUBMISSION_WIRE : 1
}
