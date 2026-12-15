// The launch phase of a session's CLI, for everything that holds a message
// until the CLI can take it. A CLI is `starting` until its driver has seen the
// first prompt that takes a line, and `ready` from then on for the rest of the
// session: a turn, a dialog, a picker or a token refresh after that is the
// running chat's own wait and is never measured against the launch.
//
// Every driver declares the contract (EngineDriver.firstPrompt): how long a
// message may be held for the first prompt and what its sender is told when
// the prompt did not come. Past that limit the message goes back to its sender
// (a refusal, so its draft returns to the composer) and the CLI is left as it
// is: nothing is typed into it, it is not stopped, and its account is not
// judged. A CLI whose setup on the server is unfinished shows no prompt, asks
// nothing Bridge can read, and would otherwise hold the message for good.
import type { PtySession } from '../types/pty'
import { engineDriver } from './engine-drivers'

/** What a driver promises about its CLI's first prompt. */
export interface FirstPromptContract {
  /** How long after the session's start a message is held for the prompt. */
  limitMs: number
  /** What the sender is told when the prompt did not come in that time. */
  unfinished: string
}

export type LaunchPhase = { phase: 'ready' } | { phase: 'starting'; deadline: number; unfinished: string }

const shown = new WeakSet<PtySession>()
let limitForTests: number | undefined

export function setFirstPromptLimitForTests(ms: number | undefined): void {
  limitForTests = ms
}

/** The driver saw its CLI's prompt take a line: the launch is over. */
export function firstPromptShown(session: PtySession): void {
  shown.add(session)
}

export function launchPhaseOf(session: PtySession): LaunchPhase {
  const contract = session.engine ? engineDriver(session.engine).firstPrompt : null
  if (!contract || shown.has(session) || !session.createdAt) return { phase: 'ready' }
  return {
    phase: 'starting',
    deadline: session.createdAt.getTime() + (limitForTests ?? contract.limitMs),
    unfinished: contract.unfinished,
  }
}

/** Why a held message goes back to its sender now instead of waiting on. */
export function launchRefusal(session: PtySession, now = Date.now()): string | undefined {
  const launch = launchPhaseOf(session)
  return launch.phase === 'starting' && now >= launch.deadline ? launch.unfinished : undefined
}
