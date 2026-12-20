import { DIGEST_STRIDE, type Digest } from '../engine/transcript-digest'

const MAP_FIRST_REQUESTS = 20
const MAP_LAST_REQUESTS = 40
const MAP_LAST_HOURS = 48

/** Where things are in the log, from its digest: every pointer is a line
 *  number for from_index, its byte offset and the entry uuid. */
export function logMap(d: Digest | null): Record<string, unknown> | null {
  if (!d) return null
  const r = d.requests
  const shown =
    r.length <= MAP_FIRST_REQUESTS + MAP_LAST_REQUESTS
      ? r
      : [...r.slice(0, MAP_FIRST_REQUESTS), ...r.slice(-MAP_LAST_REQUESTS)]
  return {
    how_to_use: 'Each line is a from_index for project_session_read; read from it to see that part in full.',
    lines: d.lines,
    line_index_stride: DIGEST_STRIDE,
    segments: d.segments,
    compactions: d.compactions,
    hours_total: d.periods.length + (d.period ? 1 : 0),
    hours: (d.period ? [...d.periods, d.period] : d.periods).slice(-MAP_LAST_HOURS),
    requests_total: r.length,
    requests_omitted: r.length - shown.length,
    requests: shown,
  }
}
