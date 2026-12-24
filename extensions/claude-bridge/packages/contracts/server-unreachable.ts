/** Node-level failures surface as undici's bare "fetch failed" / "ECONNREFUSED",
 *  which panels then print verbatim: it reads like a bug in the panel rather
 *  than "the Bridge server isn't running". Rewrite transport errors (status 0)
 *  into a sentence that names the address and the likely cause. */
export function explainServerError(httpBase: string, error?: string): string {
  const raw = (error ?? '').trim()
  const transport = !raw
    || /fetch failed|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|network|aborted|timeout/i.test(raw)
  if (!transport) return raw
  return `Can't reach the Bridge server at ${httpBase} — check that it is running.`
}