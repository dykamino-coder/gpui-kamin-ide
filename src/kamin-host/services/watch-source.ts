// Where the names of changed files come from. A watch handle per file and
// directory is what a walking watcher plants, so the system watches the tree.
//
// Windows: `kamin-search --watch`, a process of its own. Node's recursive watch
// spends the main thread on every event before anybody can drop it: 13 s of
// processor time and lost events while a build wrote 30 000 files, none of
// which this process wants.
import * as nodeFs from "node:fs"
import { treeWatcher, type TreeSaid, type TreeWatcher } from "../../../extensions/claude-bridge/packages/host/tree-watcher.js"
import { IGNORED_DIRS } from "./index-walk.js"

export interface Source {
  close(): void
  /** Settles when every later change is reported, or when nobody will report any. */
  ready: Promise<void>
}
/** A name in the root, or null when events were lost. */
type Report = (kind: "rename" | "change", name: string | null) => void
type Failed = (err: unknown) => void

// Matched from the chosen project down. An ancestor such as .codex or
// OneDrive must not disable every notification for an explicitly opened repo.
const SKIP = [...new Set([...IGNORED_DIRS, "target", "__pycache__"])]
const SKIP_ANY_CASE = [
  "AppData", "Application Data", "Local Settings", "OneDrive", "Dropbox", "Google Drive",
  "Start Menu", "Recent", "SendTo", "Templates", "NetHood", "PrintHood", "Cookies", "$Recycle.Bin",
  "Windows", "Program Files", "Program Files (x86)", "ProgramData",
].map(name => name.toLowerCase())
const SKIP_START = [".", "ntuser.dat"]

const skipped = new Set(SKIP)
const skippedAnyCase = new Set(SKIP_ANY_CASE)
function ignored(name: string): boolean {
  return name.split(/[\\/]/).some(part => {
    const lower = part.toLowerCase()
    return skipped.has(part) || skippedAnyCase.has(lower) || SKIP_START.some(start => lower.startsWith(start))
  })
}

export function openSource(root: string, report: Report, failed: Failed): Source {
  const trees = treeWatcher()
  return trees ? fromProcess(trees, root, report, failed) : fromNode(root, report, failed)
}

function fromNode(root: string, report: Report, failed: Failed): Source {
  const watcher = nodeFs.watch(root, { recursive: true }, (kind, name) => {
    if (!name || !ignored(name)) report(kind, name)
  })
  watcher.on("error", failed)
  return { close: () => { watcher.close() }, ready: Promise.resolve() }
}

function fromProcess(trees: TreeWatcher, root: string, report: Report, failed: Failed): Source {
  let ready = false
  let settle: () => void = () => undefined
  const settled = new Promise<void>(resolve => { settle = resolve })
  const heard = (said: TreeSaid): void => {
    if (said.event === "changed") {
      said.paths?.forEach((path, i) => { report(said.kinds?.[i] === "r" ? "rename" : "change", path) })
    } else if (said.event === "failed") {
      console.warn("fs/watcher process gave up, watching in this one:", said.why)
      try { source = fromNode(root, report, failed) } catch (err) { failed(err) }
      settle()
    } else {
      // A second "ready" is a new process: what happened meanwhile was not heard.
      if (ready || said.event === "lost") report("change", null)
      ready = true
      settle()
    }
  }
  let source: Pick<Source, "close"> = trees.watch(root, {
    names: [""], list: true, skip: SKIP, skipAnyCase: SKIP_ANY_CASE, skipStart: SKIP_START,
  }, heard)
  return { close: () => { source.close() }, ready: settled }
}
