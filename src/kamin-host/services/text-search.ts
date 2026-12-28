// Find in Files (Ctrl+Shift+F). `kamin-search` reads every file of the open
// folder, on all cores and in path order. It skips what the file index skips
// and what `.gitignore` names. The index itself is not needed: a folder can be
// searched while it is still being indexed.
import { relative } from "node:path"
import { warmSearch } from "../../../extensions/claude-bridge/packages/host/main/mcp/tools/warm-search"
import { IGNORED_DIRS, IGNORED_FILE_EXT, PROFILE_DIRS, toPosix } from "./index-walk.js"
import { isProfileSizedRoot } from "./profile-root.js"
import { getWorkspaceFolder } from "./workspace.js"

const MAX_HITS = 200
const MAX_BYTES = 4_194_304 // 4 MiB
/** A home folder or a network disk can take minutes. What was found by then is shown. */
const TIME_LIMIT_MS = 15_000
/** Characters shown before and after a match. */
const BEFORE = 40
const AFTER = 80

export interface FindTextHit {
  rel: string
  abs: string
  line: number
  /** UTF-16 offsets of the match within the snippet, for highlighting. */
  matchStart: number
  matchEnd: number
  snippet: string
}

export interface SearchReport {
  hits: FindTextHit[]
  /** Files and folders that could not be read. */
  skipped: number
  limit: "none" | "hits" | "time" | "cancelled"
}

interface Found { path: string, line: number, start: number, end: number, text: string }

let running: AbortController | undefined

function searchArgs(query: string, root: string): string[] {
  const skipped = [...IGNORED_DIRS, ...[...IGNORED_FILE_EXT].map(ext => `*${ext}`), ...(isProfileSizedRoot(root) ? PROFILE_DIRS : [])]
  return ["-n", "-i", "--sort", "path", "--hidden", "--no-config", ...skipped.flatMap(name => ["--glob", `!${name}`]),
    "-e", query.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"), "--", root]
}

/** Every line of the open folder that contains `query`, whatever its case. A new search ends the one before it. */
export async function findInFiles(query: string): Promise<SearchReport> {
  running?.abort()
  running = undefined
  const root = getWorkspaceFolder().path
  if (!root || query.length < 2) return { hits: [], skipped: 0, limit: "none" }
  const { signal } = running = new AbortController()
  const answer = await warmSearch().run(searchArgs(query, root), {
    cwd: root, timeoutMs: TIME_LIMIT_MS, maxBytes: MAX_BYTES, maxRecords: MAX_HITS, snippet: [BEFORE, AFTER], signal,
  })
  if (signal.aborted || root !== getWorkspaceFolder().path) return { hits: [], skipped: 0, limit: "cancelled" }
  if (!answer) throw new Error("The search program is not available")
  const hits = answer.stdout.toString("utf8").split("\n").filter(Boolean).map((row): FindTextHit => {
    const { path, line, start, end, text } = JSON.parse(row) as Found
    return { rel: toPosix(relative(root, path)), abs: path, line, matchStart: start, matchEnd: end, snippet: text }
  })
  return {
    hits,
    skipped: answer.code === 2 ? answer.stderr.split("\n").filter(Boolean).length : 0,
    limit: answer.timedOut ? "time" : answer.truncated ? "hits" : "none",
  }
}