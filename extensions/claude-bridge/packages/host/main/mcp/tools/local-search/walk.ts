// Bounded in-process directory walk: depth first, pre-order, entries in the
// path order for paginated text, native order for other scans. For small trees only:
// it gives up (returns null) past an entry, byte or time budget, or on an
// entry whose handling it does not replicate (a symbolic link, an unreadable
// directory), and the caller then runs ripgrep. Synchronous I/O: within the
// budget it costs less than one ripgrep process start blocks the loop.
import fs from 'node:fs'
import path from 'node:path'

/** Limits of one in-process search. */
export interface WalkBudget {
  entries: number
  bytes: number
  /** performance.now() deadline. */
  deadline: number
}

/** The walk competes with one ripgrep run: ~6–8 ms in a Linux container and
 *  ~45–50 ms on Windows for a small tree, where the in-process search of
 *  25 files takes ~1.3 ms and ~5 ms. It gets about half of that before it
 *  gives up, so a tree too large for it costs at most that much extra. */
export function defaultBudget(now = performance.now()): WalkBudget {
  return { entries: 4000, bytes: 4 * 1024 * 1024, deadline: now + (process.platform === 'win32' ? 25 : 6) }
}

export class WalkAbort extends Error {}

export class WalkBudgetExceeded extends WalkAbort {
  constructor(readonly reason: 'entries' | 'bytes' | 'time') {
    super(reason)
  }
}

// A size limit is evidence about the tree. A missed deadline can instead be
// a momentary disk or scheduler stall: retry soon, backing off only if repeated.
const SIZE_TTL_MS = 5 * 60_000
const NORMAL_RETRY_MS = 250
const MAX_RETRY_MS = 30_000
const HINT_LIMIT = 64
interface Hint {
  until: number
  retryMs: number
}
const hints = new Map<string, Hint>()

function skipWalk(key: string, now: number): boolean {
  const prefix = key.endsWith(path.sep) ? key : key + path.sep
  for (const [known, hint] of hints) {
    if (hint.until <= now) {
      if (!hint.retryMs || now - hint.until >= MAX_RETRY_MS) hints.delete(known)
    } else if (known === key || (!hint.retryMs && known.startsWith(prefix))) return true
  }
  return false
}

// A cold Linux walk can exhaust its 6 ms slice before JIT and disk caches
// warm up. Allow two earlier probes on subsequent requests, then back off
// as usual. Never retry inside a walk or shorten a size-based exclusion.
function nextDelay(previous: number, quick: boolean): number {
  if (quick && process.platform === 'linux') {
    if (!previous) return 12
    if (previous === 12) return 24
  }
  return Math.min(MAX_RETRY_MS, Math.max(NORMAL_RETRY_MS, previous * 2))
}

function rememberLimit(key: string, now: number, error: WalkBudgetExceeded, quick: boolean): void {
  // Do not retain arbitrarily large user-supplied glob lists.
  if (key.length > 4096) return
  const previous = hints.get(key)?.retryMs ?? 0
  const retryMs = error.reason === 'time' ? nextDelay(previous, quick) : 0
  hints.delete(key)
  hints.set(key, { until: now + (retryMs || SIZE_TTL_MS), retryMs })
  if (hints.size > HINT_LIMIT) hints.delete(hints.keys().next().value!)
}

export function resetWalkRoutingForTests(): void {
  hints.clear()
}

export interface WalkVisitor {
  /** Searches with different exclusions or file I/O costs need independent hints. */
  route?: string
  sortByPath?: boolean
  /** Allow early probes when the alternative is launching ripgrep. */
  retryBeforeSpawn?: boolean
  /** Whether to descend into `abs` (rel: `/`-separated, relative to the root). */
  dir(abs: string, rel: string): boolean
  /** Entering a directory (the root too) with its entry names; may throw WalkAbort. */
  enter?(abs: string, rel: string, names: string[]): void
  /** Leaving a directory entered before. */
  leave?(abs: string): void
  /** Stop successfully when the caller has a complete page. */
  file(abs: string, rel: string): void | 'stop'
}

/** Joins as ripgrep prints a walked path: no separator doubled after a root. */
export function joinShown(base: string, name: string, sep = path.sep): string {
  return base.endsWith(sep) || base.endsWith('/') ? base + name : base + sep + name
}

const DIRECTORY_BATCH = 128

function checkTime(deadline: number): void {
  if (performance.now() > deadline) throw new WalkBudgetExceeded('time')
}

// POSIX scandir sorted names by UTF-8 bytes. UTF-16 compares in the same
// order except for supplementary characters. Keep content pages stable.
const supplementary = /[\uD800-\uDBFF]/
function sortNames(list: fs.Dirent[]): void {
  if (list.some(entry => supplementary.test(entry.name))) {
    const bytes = new Map(list.map(entry => [entry, Buffer.from(entry.name)]))
    list.sort((a, b) => Buffer.compare(bytes.get(a)!, bytes.get(b)!))
  } else {
    list.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  }
}

// readdirSync materializes an unbounded list even when only one entry
// remains in the budget. Close the handle before descending into children.
function boundedDirectory(dir: string, remaining: number, deadline: number, sortByPath?: boolean): fs.Dirent[] {
  checkTime(deadline)
  const list: fs.Dirent[] = []
  const bufferSize = Math.min(DIRECTORY_BATCH, remaining + 1)
  try {
    const handle = fs.opendirSync(dir, { bufferSize })
    try {
      for (let entry = handle.readSync(); entry; entry = handle.readSync()) {
        if (list.length >= remaining) throw new WalkBudgetExceeded('entries')
        list.push(entry)
        if (list.length % DIRECTORY_BATCH === 0) checkTime(deadline)
      }
    } finally {
      handle.closeSync()
    }
  } catch (error) {
    if (error instanceof WalkAbort) throw error
    throw new WalkAbort()
  }
  checkTime(deadline)
  if (sortByPath || process.platform !== 'win32') sortNames(list)
  return list
}

/** Walks `root`; false when the budget or an unreplicated entry stopped it,
 *  or when a walk of it or of a directory under it ran out of budget lately. */
export function walk(root: string, budget: WalkBudget, visitor: WalkVisitor): boolean {
  let entries = 0
  let stopped = false
  const visit = (dir: string, relDir: string): void => {
    const list = boundedDirectory(dir, budget.entries - entries, budget.deadline, visitor.sortByPath)
    entries += list.length
    visitor.enter?.(dir, relDir, list.map((d) => d.name))
    for (let i = 0; i < list.length; i++) {
      if (i % DIRECTORY_BATCH === 0) checkTime(budget.deadline)
      const d = list[i]!
      const abs = joinShown(dir, d.name)
      const rel = relDir ? `${relDir}/${d.name}` : d.name
      if (d.isSymbolicLink()) throw new WalkAbort()
      if (d.isDirectory()) {
        if (visitor.dir(abs, rel)) visit(abs, rel)
      } else if (d.isFile()) stopped = visitor.file(abs, rel) === 'stop'
      if (stopped) break
    }
    visitor.leave?.(dir)
  }
  const key = (visitor.route ?? '') + '\0' + root
  if (skipWalk(key, performance.now())) return false
  try {
    visit(root, '')
    hints.delete(key)
    return true
  } catch (err) {
    if (err instanceof WalkBudgetExceeded) rememberLimit(key, performance.now(), err, !!visitor.retryBeforeSpawn)
    if (err instanceof WalkAbort) return false
    throw err
  }
}
