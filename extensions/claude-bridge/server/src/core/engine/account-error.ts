/** CLI stderr may include credentials; publish a bounded diagnostic category. */
export function accountRequestError(error: unknown, operation: string): string {
  const message = error instanceof Error ? error.message : ''
  const code = (error as { code?: string } | null)?.code
  if (/timed?\s*out|timeout/i.test(message) || (error as { killed?: boolean } | null)?.killed)
    return `${operation} timed out; try refreshing`
  if (code === 'ENOENT') return `${operation} failed: CLI executable was not found`
  if (/non-JSON|JSON|Unexpected token/i.test(message)) return `${operation} failed: CLI returned an invalid response`
  if (/certificate|TLS/i.test(message)) return `${operation} failed: TLS certificate verification failed`
  if (/ECONNREFUSED|ENOTFOUND|network|fetch failed/i.test(message))
    return `${operation} failed: network connection unavailable`
  return `${operation} failed; try refreshing`
}
