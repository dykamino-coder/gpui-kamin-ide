// All publishers in this server use the same per-directory lock. Acquire a
// conversation's locks in a stable order, including on case-insensitive paths.
import path from 'node:path'
import { withArchiveLock } from '../sync/lock'
import { archiveIdentity, archiveRoot } from './transcript-archive'

export function lockDeletion<T>(ids: Set<string>, remove: () => Promise<T>): Promise<T> {
  const keys = [...ids].map((id) => path.join(archiveRoot(), id))
  const ordered = [...new Set(keys.map((key) => (process.platform === 'win32' ? key.toLowerCase() : key)))].sort()
  const enter = (i: number): Promise<T> =>
    i === ordered.length ? remove() : withArchiveLock(ordered[i]!, () => enter(i + 1))
  return enter(0)
}

// A snapshot from discovery is no proof of ownership at the deletion boundary.
export function verifyArchives(ids: Set<string>, slugs: Map<string, Set<string>>, refuse: () => never) {
  for (const id of ids) {
    const identity = archiveIdentity(id)
    if (identity && !slugs.get(id)?.has(identity.slug)) refuse()
  }
}
