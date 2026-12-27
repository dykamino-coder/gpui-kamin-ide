// Publication, restoration and deletion of a generation share its directory lock.
import path from 'node:path'
import { projectsDir, slugDirOf } from '../conversation/native-paths'
import { projectOwner } from '../conversation/project-owner'
import { withArchiveLock } from '../sync/lock'
import { SESSIONS_BASE } from './session-paths'
import { archiveIdentity, archiveRoot, dropArchivedTranscript } from './transcript-archive'

type Location = { id: string; dir: string }
type Orphan = { id: string; tokenId: string; file?: string }
type LockedArchives = {
  conflicts(id: string): boolean
  drop(id: string): boolean
  locations(id: string): ReadonlySet<string>
}

/** Callers supply only live locations or a dashboard path. No archive ownership
 *  decision made during discovery may outlive a queued publication. */
export function lockDeletion<T>(
  source: Iterable<Location> | Orphan,
  remove: (archives: LockedArchives) => Promise<T>,
): Promise<T> {
  const candidates = new Map<string, Set<string>>()
  const add = (id: string, slug?: string) => {
    const locations = candidates.get(id) ?? new Set<string>()
    if (slug) locations.add(slug)
    candidates.set(id, locations)
  }
  if ('tokenId' in source) add(source.id)
  else for (const { dir, id } of source) add(id, path.basename(slugDirOf(dir)))

  async function locked() {
    if ('tokenId' in source) {
      const { id, file, tokenId } = source
      if (file && path.basename(file) === id + '.jsonl') {
        const folder = path.resolve(path.dirname(file))
        if (path.dirname(folder) === path.resolve(projectsDir())) add(id, path.basename(folder))
      }
      const slug = archiveIdentity(id)?.meta?.slug
      if (slug && !candidates.get(id)!.has(slug) && (await projectOwner(SESSIONS_BASE, tokenId)).owns(slug))
        add(id, slug)
    }
    return remove({
      locations: (id) => candidates.get(id) ?? new Set<string>(),
      conflicts(id) {
        const identity = archiveIdentity(id)
        return !candidates.has(id) || (!!identity && !candidates.get(id)!.has(identity.slug))
      },
      // Never reuse a decision across awaited cleanup. The drop checks the
      // current identity again synchronously just before removing the directory.
      drop(id) {
        const allowed = candidates.get(id)
        return !!allowed?.size && dropArchivedTranscript(id, allowed)
      },
    })
  }

  const keys = [...candidates.keys()].map((id) => path.join(archiveRoot(), id))
  const ordered = [...new Set(keys.map((key) => (process.platform === 'win32' ? key.toLowerCase() : key)))].sort()
  const enter = (i: number): Promise<T> =>
    i === ordered.length ? locked() : withArchiveLock(ordered[i]!, () => enter(i + 1))
  return enter(0)
}
