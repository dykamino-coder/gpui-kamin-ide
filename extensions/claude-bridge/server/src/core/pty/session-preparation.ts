/** What a preparation is given while it runs (prepareAtFirstPrompt). */
export interface PreparationControl {
  /** Teardown: the session is over, nothing more is written to the PTY. */
  ended: AbortSignal
  /** Ctrl+C: stop waiting and put the CLI's screen back at its prompt; the
   *  input stays held until the preparation settles. */
  cancelled: AbortSignal
  /** Texts of the messages held now, oldest first. */
  held(): string[]
}

/** How a preparation settled. `done`: the held messages and keys follow.
 *  `again`: the work did not finish (Ctrl+C); the held messages follow only
 *  after it runs once more, and it waits for the next message if none is held.
 *  `drop`: the CLI is not back at a prompt that takes a message; what it held
 *  is dropped, never typed into an unknown screen. */
export type PreparationOutcome = 'done' | 'again' | 'drop'

/** A driver's work at the CLI's first prompt (prepareAtFirstPrompt). */
export type Preparation = (control: PreparationControl) => Promise<PreparationOutcome>
