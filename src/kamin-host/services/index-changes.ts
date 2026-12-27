// Diff complete workspace snapshots after the native watch reports lost events.
import type { IndexedFile } from "./file-index.js"
import type { FsEvent } from "./watcher.js"

export function changedFiles(
  previous: readonly IndexedFile[], byRel: ReadonlyMap<string, number>, next: readonly IndexedFile[],
): FsEvent[] {
  const changes: FsEvent[] = []
  const seen = new Uint8Array(previous.length)
  for (const file of next) {
    const i = byRel.get(file.rel)
    if (i === undefined) {
      changes.push({ kind: "add", path: file.abs })
      continue
    }
    seen[i] = 1
    const old = previous[i]
    // Inaccessible entries retained by the walk share object identity.
    if (old && (file === old || file.size !== old.size || file.mtimeMs !== old.mtimeMs)) {
      changes.push({ kind: "change", path: file.abs })
    }
  }
  for (const [i, file] of previous.entries()) {
    if (!seen[i]) changes.push({ kind: "unlink", path: file.abs })
  }
  return changes
}
