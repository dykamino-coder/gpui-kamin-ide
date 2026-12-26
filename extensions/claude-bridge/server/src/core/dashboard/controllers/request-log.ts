// The filter for deleting the request history (INC-2026-0016).
//
// Deleting with the filter "user + errors" once removed the WHOLE history and
// all metrics of the user, not what matched. So a filter that cannot be applied
// is refused with a clear reason: one that is silently ignored in a request to
// DELETE loses data.

export type ParsedDeleteFilter = { ok: true; value: { userName: string } } | { ok: false; error: string }

/** Telemetry records have no field for the status or the endpoint, so neither
 *  can narrow what is deleted. */
function rejectUnsupported(q: Record<string, string | undefined>): string | null {
  if (q.status !== undefined && q.status !== '') return 'status filtering is not supported by the request history'
  if (q.endpoint !== undefined && q.endpoint !== '' && q.endpoint !== 'anthropic') {
    return `unknown endpoint "${q.endpoint}"; the request history only records "anthropic"`
  }
  return null
}

/** Without a user name nothing is deleted: a filter that narrows nothing once
 *  removed the whole data set. */
export function parseDeleteFilter(q: Record<string, string | undefined>): ParsedDeleteFilter {
  const unsupported = rejectUnsupported(q)
  if (unsupported) return { ok: false, error: unsupported }
  if (q.userName === undefined || q.userName === '') {
    return { ok: false, error: 'userName is required; use the clear-all endpoint to remove everything' }
  }
  return { ok: true, value: { userName: q.userName } }
}
