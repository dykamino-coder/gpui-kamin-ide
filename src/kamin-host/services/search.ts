// Quick Open (Ctrl+P): a fuzzy match of the name with simple position-aware
// scoring over the files that `.gitignore` leaves.
import { join } from "node:path"
import { projectListing, type ProjectListing } from "./project-files.js"
import { getWorkspaceFolder } from "./workspace.js"

const FIND_FILE_MAX = 50
const SCORE_WHOLE_PATH = 2000
const SCORE_BASENAME_PREFIX = 1000
const SCORE_BASENAME_CONTAINS = 500
const SCORE_PATH_CONTAINS = 100
/** The list serves the texts typed into one window, and is dropped after it. */
const KEEP_MS = 60_000

export interface FindFileHit {
  rel: string
  abs: string
  /** Score; UI sorts descending. */
  score: number
}

let listed: { root: string; files: Promise<ProjectListing>; until: NodeJS.Timeout } | undefined

function forget(): void {
  clearTimeout(listed?.until)
  listed = undefined
}

function filesOf(root: string, opened: boolean): Promise<ProjectListing> {
  if (listed && !opened && listed.root === root) {
    listed.until.refresh()
    return listed.files
  }
  forget()
  const files = projectListing(root, false)
  const now = listed = { root, files, until: setTimeout(forget, KEEP_MS).unref() }
  files.catch(() => { if (listed === now) forget() })
  return files
}

/** The best files for `query`. The window asks without a text when it opens. */
export async function findFile(query: string): Promise<FindFileHit[]> {
  const root = getWorkspaceFolder().path
  if (!root) {
    forget()
    return []
  }
  const q = query.toLowerCase().trim().replaceAll("\\", "/")
  const { files, complete } = await filesOf(root, !q)
  const found = best(files, q)
  // "No matches" would be a claim about files that nobody has looked at.
  if (!complete && !found.length) throw new Error("The list of files is not complete")
  return found.map(({ rel, score }) => ({ rel, abs: join(root, rel), score }))
}

function best(files: readonly string[], q: string): { rel: string; score: number }[] {
  if (!q) return files.slice(0, FIND_FILE_MAX).map(rel => ({ rel, score: 0 }))
  const hits: { rel: string; score: number }[] = []
  for (const rel of files) {
    const score = scoreFile(rel.toLowerCase(), q)
    if (score <= 0) continue
    // Upper bound keeps earlier files first on exact ties. Avoid allocating
    // and sorting hundreds of thousands of discarded results per keypress.
    const ahead = (hit: { rel: string; score: number } | undefined): boolean => !hit ||
      score > hit.score || (score === hit.score && rel.length < hit.rel.length)
    if (hits.length === FIND_FILE_MAX && !ahead(hits[FIND_FILE_MAX - 1])) continue
    let lo = 0
    let hi = hits.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ahead(hits[mid])) hi = mid
      else lo = mid + 1
    }
    if (hits.length === FIND_FILE_MAX) hits.pop()
    hits.splice(lo, 0, { rel, score })
  }
  return hits
}

function scoreFile(rel: string, q: string): number {
  const base = rel.slice(rel.lastIndexOf("/") + 1)
  if (rel === q) return SCORE_WHOLE_PATH
  if (base.startsWith(q)) return SCORE_BASENAME_PREFIX - base.length
  if (base.includes(q)) return SCORE_BASENAME_CONTAINS - base.length
  // The shorter the better, but never nothing: a deep folder is a match as well.
  if (rel.includes(q)) return SCORE_PATH_CONTAINS / rel.length
  return 0
}