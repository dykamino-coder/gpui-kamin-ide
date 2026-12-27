import { setImmediate as yieldLoop } from 'node:timers/promises'
import path from 'node:path'
import { VCS_DIRECTORIES } from './fs-shared'
import { excludedDirectory } from './grep-globs'
import { checkFiles } from './local-search/checked-files'
import { NewestFiles, type DenyPath } from './file-order'
import { isLiteral } from './local-search/rg-regex'
import { readWithinBudget } from './local-search/bounded-read'
import { defaultBudget, walk, WalkAbort, WalkBudgetExceeded } from './local-search/walk'

const SLICE_BYTES = 256 * 1024

function rankLiteral(regex: RegExp, newest: NewestFiles, expired: () => boolean) {
  const needle = regex.ignoreCase ? undefined : Buffer.from(regex.source)
  let scratch: Buffer | undefined
  return (file: string, remaining: number): number => {
    scratch ??= Buffer.allocUnsafe(SLICE_BYTES + 1)
    const { bytes, mtime } = readWithinBudget(file, remaining, scratch)
    if (!bytes.subarray(0, 8192).includes(0)) {
      // isLiteral excludes escapes and U+FFFD. Decode just the matched span
      // for an exact literal, and leave Unicode folding to the regex engine.
      const at = needle ? bytes.indexOf(needle) : 0
      if (at >= 0) {
        regex.lastIndex = 0
        const text = needle ? bytes.toString('utf8', at, at + needle.length) : bytes.toString('utf8')
        if (regex.test(text) && !expired()) newest.add(file, mtime)
      }
    }
    return bytes.length
  }
}

/** Reuse the small-tree I/O budget, but keep the no-rg rules (no ignore files,
 * skip node_modules). A literal without line breaks matches the whole buffer
 * exactly when it matches a line. Discard tentative results on a retry. */
export function rankSmallTree(
  regex: RegExp,
  root: string,
  limit: number,
  globs: string[],
  expired: () => boolean,
  denied?: DenyPath | null,
  signal?: AbortSignal,
): string[] | null | Promise<string[] | null> {
  if (!isLiteral(regex)) return null
  const skip = new Set([...VCS_DIRECTORIES, 'node_modules'])
  for (const glob of globs) {
    const name = glob.startsWith('!') && excludedDirectory(glob.slice(1))
    if (!name) return null
    skip.add(name)
  }

  const newest = new NewestFiles(limit)
  const budget = defaultBudget()
  const rank = rankLiteral(regex, newest, expired)
  const check = () => {
    if (expired()) throw new WalkAbort()
    if (performance.now() > budget.deadline) throw new WalkBudgetExceeded('time')
  }
  const pending: string[] = []
  const read = (file: string) => {
    check()
    budget.bytes -= rank(file, budget.bytes)
  }
  const done = walk(root, budget, {
    route: JSON.stringify(globs),
    dir: (file) => {
      check()
      return !skip.has(path.basename(file))
    },
    file: (file) => {
      check()
      if (VCS_DIRECTORIES.includes(path.basename(file))) return
      if (denied) pending.push(file)
      else read(file)
    },
  })
  if (!denied) return done || expired() ? newest.paths() : null
  if (!done) return null
  return checkFiles(pending, denied, signal, budget.deadline, read, () => newest.paths())
}

// Probe storage asynchronously. On fast storage, group small literal
// reads into short slices instead of dispatching every syscall to libuv.
// A slow read, large file or I/O error switches the rest back to streaming.
export function literalSlices(regex: RegExp, newest: NewestFiles, expired: () => boolean, probeMs: number) {
  if (!isLiteral(regex) || probeMs > 4) return null
  const rank = rankLiteral(regex, newest, expired)
  const limit = regex.ignoreCase ? 64 * 1024 : SLICE_BYTES
  let nextYield = performance.now() + 1
  let slow = false
  return async (file: string): Promise<boolean> => {
    if (slow) return false
    let start = performance.now()
    if (start >= nextYield) {
      await yieldLoop()
      start = performance.now()
      nextYield = start + 1
    }
    if (expired()) return false
    try {
      rank(file, limit)
      slow = performance.now() - start > 2
      return true
    } catch (error) {
      if (error instanceof WalkAbort) return false
      throw error
    }
  }
}
