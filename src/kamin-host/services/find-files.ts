// File queries of the extensions, answered beside the list of files. An extension
// that looked for one file used to get the whole list over the process boundary
// and compiled its glob again for every path: seconds in a large project.
import { access } from "node:fs/promises"
import { join } from "node:path"
import { Minimatch } from "minimatch"
import type { FileQuery } from "../../exthost/host-services.js"
import { projectFiles } from "./project-files.js"

/** The host serves the window too: a long query lets the others in between. */
const SLICE_MS = 8
const CHECK_EVERY = 256

/** Visits the files in order until `visit` returns true. */
async function scan(files: readonly string[], visit: (rel: string) => boolean): Promise<void> {
  let until = performance.now() + SLICE_MS
  for (const [i, rel] of files.entries()) {
    if (visit(rel)) return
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

/** The files a query wants, out of `files`. */
export async function matchFiles(
  files: readonly string[],
  { include, exclude, max }: FileQuery,
  nocase = process.platform === "win32",
): Promise<string[]> {
  const wanted = matcher(include, nocase)
  const unwanted = exclude == null ? undefined : matcher(exclude, nocase)
  const found: string[] = []
  await scan(files, (rel) => {
    if (!wanted(rel) || unwanted?.(rel)) return false
    found.push(rel)
    return !!max && found.length >= max
  })
  return found
}

/** `workspace.findFiles`: the absolute paths of the matching files. As in VS Code,
 *  a file that `.gitignore` names is found too. */
export async function findFiles(root: string | null, query: FileQuery): Promise<string[]> {
  if (!root) return []
  return (await matchFiles(await projectFiles(root, true), query)).map(rel => join(root, rel))
}

const GLOB_CHARS = ["*", "?", "[", "]", "{", "}"]

/** `workspaceContains:` takes a glob or a bare relative path. As in VS Code, a
 *  path is looked up on the disk, and only a glob needs the list of files.
 *  Returns the patterns that match. */
export async function containedPatterns(root: string | null, patterns: readonly string[]): Promise<string[]> {
  if (!root) return []
  const globs = patterns.filter(pattern => GLOB_CHARS.some(c => pattern.includes(c)))
  const paths = await Promise.all(patterns.filter(pattern => !globs.includes(pattern))
    .map(path => access(join(root, path)).then(() => [path], () => [])))
  const open = new Map(globs.map(pattern => [pattern, matcher(pattern, false)]))
  const found = paths.flat()
  if (open.size) await scan(await projectFiles(root, true), (rel) => {
    for (const [pattern, matches] of open) {
      if (!matches(rel)) continue
      found.push(pattern)
      open.delete(pattern)
    }
    return open.size === 0
  })
  return found
}