/** undici throws a bare `TypeError: fetch failed` and hides the REAL reason —
 *  ECONNRESET, a corp TLS-interception cert error, ETIMEDOUT, ENOTFOUND, "socket
 *  hang up" — in `err.cause` (sometimes nested). Unwrap the whole chain so the
 *  502 body and the log name the actual failure instead of the opaque wrapper.
 *  This is what separates "Anthropic is overloaded" (an HTTP 5xx we forward with
 *  a status) from "this machine can't reach api.anthropic.com" (a connection
 *  failure that surfaces here). */
export function describeFetchError(err: unknown): string {
  const parts: string[] = []
  let cur: unknown = err
  const seen = new Set<unknown>()
  while (cur && !seen.has(cur) && parts.length < 6) {
    seen.add(cur)
    if (cur instanceof Error) {
      const code = (cur as { code?: string }).code
      parts.push(code ? `${cur.message} (${code})` : cur.message)
      cur = (cur as { cause?: unknown }).cause
    } else {
      parts.push(String(cur))
      break
    }
  }
  return parts.join(' ← ')
}
