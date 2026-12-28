// The namespace is part of the stored journal format. Keep it stable
// so older native copies can still name their source in the shared log.
import { createHash } from 'node:crypto'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The record's uuid: the log entry's own when it is one, else a stable one
 *  derived from it (a projected id such as `call_1:tool_use`). */
export function recordUuid(logUuid: string): string {
  if (UUID_RE.test(logUuid)) return logUuid
  const h = createHash('sha256').update(`bridge-claude-record:${logUuid}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}
