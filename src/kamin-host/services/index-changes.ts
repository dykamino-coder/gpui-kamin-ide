// Diff complete workspace snapshots after the native watch reports lost events.
import type { IndexedFile } from "./file-index.js"
import type { FsEvent } from "./watcher.js"

export function changedFiles(
  previous: ReadonlyMap<string, IndexedFile>, next: readonly IndexedFile[],
): FsEvent[] {
  const changes: FsEvent[] = []
  const gone = new Set(previous.values())
  for (const file of next) {
    const old = previous.get(file.rel)
    if (!old) {
      changes.push({ kind: "add", path: file.abs })
      continue
    }
    gone.delete(old)
    // Inaccessible entries retained by the walk share object identity.
    if (file === old || file.size !== old.size || file.mtimeMs !== old.mtimeMs) {
      changes.push({ kind: "change", path: file.abs })
    }
  }
  for (const file of gone) changes.push({ kind: "unlink", path: file.abs })
  return changes
}
