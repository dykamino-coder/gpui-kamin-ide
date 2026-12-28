// File queries of the extensions, answered where the index is. An extension that
// looked for one file used to get the whole index over the process boundary and
// compiled its glob again for every path: seconds in a large project.
import { Minimatch } from "minimatch"
import type { FileQuery, IndexedFileRef } from "../../exthost/host-services.js"

/** The host serves the window too: a long query lets the others in between. */
const SLICE_MS = 8
const CHECK_EVERY = 256

/** Visits the files in the order of the index until `visit` returns true. */
async function scan(files: readonly IndexedFileRef[], visit: (file: IndexedFileRef) => boolean): Promise<void> {
  const total = files.length
  let until = performance.now() + SLICE_MS
  for (let i = 0; i < total; i += 1) {
    const file = files[i]
    if (file && visit(file)) return
    if (i % CHECK_EVERY === 0 && performance.now() > until) {
      await new Promise((resume) => { setImmediate(resume) })
      until = performance.now() + SLICE_MS
    }
  }
}

const matcher = (pattern: string, nocase: boolean) => {
  const glob = new Minimatch(pattern, { dot: true, nocase })
  return (rel: string) => glob.match(rel)
}

/** `workspace.findFiles`: the absolute paths of the matching files. */
export async function findFiles(
  files: readonly IndexedFileRef[],
  { include, exclude, max }: FileQuery,
  nocase = process.platform === "win32",
): Promise<string[]> {
  const wanted = matcher(include, nocase)
  const unwanted = exclude == null ? undefined : matcher(exclude, nocase)
  const found: string[] = []
  await scan(files, ({ rel, abs }) => {
    if (!wanted(rel) || unwanted?.(rel)) return false
    found.push(abs)
    return !!max && found.length >= max
  })
  return found
}

const GLOB_CHARS = ["*", "?", "[", "]", "{", "}"]

/** `workspaceContains:` takes a glob OR a bare relative path. VS Code globs
 *  patterns with metacharacters and otherwise checks for plain path existence;
 *  we mirror that against the index (a bare dir matches anything under it).
 *  Paths the index excludes (e.g. `.git`) can't match: a known approximation of
 *  VS Code's direct filesystem probe. Returns the patterns that match. */
export async function containedPatterns(files: readonly IndexedFileRef[], patterns: readonly string[]): Promise<string[]> {
  const open = new Map(patterns.map((pattern) => [pattern, GLOB_CHARS.some((c) => pattern.includes(c))
    ? matcher(pattern, false)
    : (rel: string) => rel === pattern || rel.startsWith(`${pattern}/`)]))
  const found: string[] = []
  if (open.size) await scan(files, ({ rel }) => {
    for (const [pattern, matches] of open) {
      if (!matches(rel)) continue
      found.push(pattern)
      open.delete(pattern)
    }
    return open.size === 0
  })
  return found
}
