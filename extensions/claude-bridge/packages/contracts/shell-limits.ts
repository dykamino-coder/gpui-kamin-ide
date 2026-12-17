/** The server can retain a task longer than the client may run a single command. */
export const SHELL_DEFAULT_MS = 25 * 60_000
export const SHELL_MAX_MS = 30 * 60_000

/** Zero means the command must not start. Only the transport supplies the deadline. */
export function shellTimeoutMs(timeout: unknown, deadline?: number, now = Date.now()): number {
  const requested =
    typeof timeout === 'number' && Number.isFinite(timeout)
      ? Math.max(1, Math.min(timeout, SHELL_MAX_MS))
      : SHELL_DEFAULT_MS
  if (deadline === undefined) return requested
  if (!Number.isFinite(deadline) || deadline <= now) return 0
  return Math.min(requested, deadline - now)
}
