type State = 'queued' | 'sending' | 'native' | 'read' | 'cancelled' | 'uncertain' | 'fallback'
export type PrepareSubmission = () => { text: string; accepted: () => void; released?: () => void }
export interface Submission {
  id: string
  /** What the CLI gets and stores in its prompt row (may carry a context block). */
  text: string
  /** What the user wrote: the receipt text, the client's submission identity. */
  userText: string
  state: State
  uuid?: string
  warning?: string
  dialogEpoch?: string
  interrupt?: boolean
  steer?: boolean
  /** Delivered into the running turn (Send now, by default or on request). */
  cutIn?: boolean
  /** Refused because the person took it back. */
  takenBack?: boolean
  /** The engine turned its steer away: it goes as the next turn. */
  steerRefused?: string
  /** Promoted by explicit Send now / Interrupt and send action. */
  prioritized?: boolean
  /** Not sent: the client puts the text back into its input. */
  rejected?: boolean
  /** Server time of acceptance: lets a client settle a lost receipt from the transcript. */
  createdAt: number
  /** Server time the mod reported the CLI accepted an idle submit. */
  acceptedAt?: number
  /** Server time the mod reported that it starts no turn: the CLI's record of it says why. */
  turnedAwayAt?: number
  /** Since when the CLI has been idle again after accepting it. */
  idleSince?: number
  prepare?: PrepareSubmission
  accepted?: () => void
  released?: () => void
  committed?: boolean
  terminalStarted?: boolean
  transportWaitSince?: number
}

/** The one text for a message the session's end returns. */
export const SESSION_ENDED = 'Not sent: the session ended before this message was taken.'

export function final(item: Submission): boolean {
  return !!(item.committed || item.rejected || ['read', 'cancelled', 'uncertain'].includes(item.state))
}

/** A submission an engine switch takes from the leaving CLI. */
export interface CarriedSubmission {
  id: string
  /** What the user wrote (the joining engine adds its own context). */
  text: string
  createdAt: number
}

/** A text handed to the CLI whose stored prompt row is not seen yet. */
export interface Awaiting {
  item: Submission
  /** Server time the text went to the CLI; an older row cannot store it. */
  since: number
}

/** The CLI has the text: what was prepared for it (its history block) is spent, once. */
export function consumeAccepted(item: Submission): void {
  const accepted = item.accepted
  item.accepted = undefined
  accepted?.()
}

/** Consume a prepared prompt resource exactly once on any terminal outcome. */
export function releasePrepared(item: Submission): void {
  const released = item.released
  item.released = undefined
  released?.()
}
