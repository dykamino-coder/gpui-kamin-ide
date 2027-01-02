// The files of the open folder. `kamin-search` lists them when somebody asks:
// 40 000 files take 0.15 s on all cores and none of this thread, so no list is
// kept up to date here and none can be out of date.
import { sep } from "node:path"
import { warmSearch } from "../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search"
import { isProfileSizedRoot } from "./profile-root.js"

export const IGNORED_DIRS = [
  ".git", ".svn", ".hg", "node_modules", "dist", "out", "build",
  ".next", ".turbo", ".cache", "coverage", ".kaminide-index",
]
const IGNORED_FILES = ["*.lock", "*.log"]
/** Folders of a home folder that hold caches and system data. */
const PROFILE_DIRS = [
  "appdata", "application data", "start menu", "recent", "ntuser.dat",
  "$recycle.bin", "windows", "programdata", "onedrive", "dropbox",
  "google drive", "yandexdisk", "searches", "contacts", "links",
  "saved games", "3d objects", "favorites", "cookies", "printhood",
  "nethood", "sendto", "templates", "local settings",
]
/** A home folder is listed this deep: below live caches. */
const PROFILE_DEPTH = 5
/** A home folder or a network disk can take minutes. */
const TIME_LIMIT_MS = 15_000
const MAX_BYTES = 33_554_432 // 32 MiB

/** The flags that keep `kamin-search` out of what nobody looks for. */
export function scopeArgs(root: string): string[] {
  return [
    ...[...IGNORED_DIRS, ...IGNORED_FILES].flatMap(name => ["--glob", `!${name}`]),
    ...isProfileSizedRoot(root) ? PROFILE_DIRS.flatMap(name => ["--iglob", `!${name}`]) : [],
  ]
}

export interface ProjectListing {
  /** Paths relative to the root with `/`, in path order. */
  files: string[]
  /** False when the time or the size ran out: a file may be there and not be named. */
  complete: boolean
}

/** `ignored`: also what `.gitignore` names. Nothing found in time is a failure, not an empty project. */
export async function projectListing(root: string, ignored: boolean): Promise<ProjectListing> {
  const depth = isProfileSizedRoot(root) ? ["--max-depth", String(PROFILE_DEPTH)] : []
  const args = ["--files", "--null", "--hidden", "--no-config", ...ignored ? ["--no-ignore"] : [], ...depth, ...scopeArgs(root), "--", root]
  const answer = await warmSearch().run(args, { cwd: root, timeoutMs: TIME_LIMIT_MS, maxBytes: MAX_BYTES })
  if (!answer) throw new Error("The search program is not available")
  const from = root.endsWith(sep) || root.endsWith("/") ? root.length : root.length + 1
  const paths = answer.stdout.toString("utf8").split("\0")
  paths.pop()
  const complete = !answer.timedOut && !answer.truncated
  if (!complete && !paths.length) throw new Error("The project could not be listed in time")
  return { files: paths.map(path => toPosix(path.slice(from))), complete }
}

export async function projectFiles(root: string, ignored: boolean): Promise<string[]> {
  return (await projectListing(root, ignored)).files
}

export function toPosix(p: string): string {
  return p.split(sep).join("/")
}