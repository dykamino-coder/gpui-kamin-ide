// The watch and the file index follow the open folder.
import * as fileIndex from "./file-index.js"
import * as watcher from "./watcher.js"

// Node plants a watch on every folder in Linux before the call returns: 250 ms
// of this thread for 3 000 folders. There the opening of a project comes first,
// and the project is compared once when the watch has begun.
const LINUX_WATCH_DELAY_MS = 4000

export async function onWorkspaceChanged(path: string | null): Promise<void> {
  if (path) {
    await fileIndex.ensureIndex(path, watcher.watchWorkspace(path, process.platform === "linux" ? LINUX_WATCH_DELAY_MS : 0))
  } else {
    watcher.stopWorkspaceWatch()
    fileIndex.clearIndex()
  }
}
