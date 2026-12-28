// Quick Open (Ctrl+P) over the file index: a fuzzy match of the name with
// simple position-aware scoring.
import { getIndex, type IndexedFile } from "./file-index.js"

const FIND_FILE_MAX = 50
const SCORE_BASENAME_PREFIX = 1000
const SCORE_BASENAME_CONTAINS = 500
const SCORE_PATH_CONTAINS = 100

export interface FindFileHit {
  rel: string
  abs: string
  /** Score; UI sorts descending. */
  score: number
}

export function findFile(query: string): FindFileHit[] {
  const q = query.toLowerCase().trim()
  if (q.length === 0) {
    return getIndex().slice(0, FIND_FILE_MAX).map((f) => ({ rel: f.rel, abs: f.abs, score: 0 }))
  }
  const hits: FindFileHit[] = []
  for (const f of getIndex()) {
    const score = scoreFile(f, q)
    if (score <= 0) continue
    // Upper bound keeps earlier files first on exact ties. Avoid allocating
    // and sorting hundreds of thousands of discarded results per keypress.
    const ahead = (hit: FindFileHit | undefined): boolean => !hit ||
      score > hit.score || (score === hit.score && f.rel.length < hit.rel.length)
    if (hits.length === FIND_FILE_MAX && !ahead(hits[FIND_FILE_MAX - 1])) continue
    let lo = 0
    let hi = hits.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (ahead(hits[mid])) hi = mid
      else lo = mid + 1
    }
    if (hits.length === FIND_FILE_MAX) hits.pop()
    hits.splice(lo, 0, { rel: f.rel, abs: f.abs, score })
  }
  return hits
}

function scoreFile(f: IndexedFile, q: string): number {
  const rel = f.rel.toLowerCase()
  const base = baseOf(rel)
  if (base.startsWith(q)) return SCORE_BASENAME_PREFIX - base.length
  if (base.includes(q)) return SCORE_BASENAME_CONTAINS - base.length
  if (rel.includes(q)) return SCORE_PATH_CONTAINS - rel.length
  return 0
}

function baseOf(rel: string): string {
  const i = rel.lastIndexOf("/")
  return i >= 0 ? rel.slice(i + 1) : rel
}
