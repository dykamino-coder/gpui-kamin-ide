import type { PtySession } from '../types/pty'

/** A model/effort restart whose new start failed. The old CLI had to end
 *  first (one writer per transcript), so the chat was started again with its
 *  previous settings: `restored` is that session, or null when it could not
 *  start either. */
export class RestartFailedError extends Error {
  constructor(
    message: string,
    readonly restored: PtySession | null,
  ) {
    super(message)
  }
}
