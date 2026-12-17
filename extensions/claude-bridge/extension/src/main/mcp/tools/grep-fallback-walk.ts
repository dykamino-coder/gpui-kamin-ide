import { searchDirectories } from '@kamin/bridge-host/main/mcp/tools/search-progress'
import path from 'node:path'
import { Readable } from 'node:stream'
import fg from 'fast-glob'
import { literalSlices, rankSmallTree } from '@kamin/bridge-host/main/mcp/tools/grep-fallback-small'
import { excludedDirectory, requestsDependencies } from '@kamin/bridge-host/main/mcp/tools/grep-globs'
import { fastGlobPattern, orderedFilter } from '@kamin/bridge-host/main/mcp/tools/grep-fallback-globs'
import { VCS_DIRECTORIES } from '@kamin/bridge-host/main/mcp/tools/fs-shared'
import { NewestFiles } from '@kamin/bridge-host/main/mcp/tools/file-order'
import { isLiteral } from '@kamin/bridge-host/main/mcp/tools/local-search/rg-regex'
import { matchFile } from '@kamin/bridge-host/main/mcp/tools/grep-fallback-file'

function fallbackEntries(searchPath: string, globs: string[], singleFile: boolean, ordered: ReturnType<typeof orderedFilter>, signal: AbortSignal, onProgress?: () => void): Readable {
  if (singleFile) return Readable.from([searchPath])
  const patterns = ordered ? [] : globs
  const include = patterns.filter((g) => !g.startsWith('!')).map(fastGlobPattern)
  const exclude = patterns.filter((g) => g.startsWith('!')).map((g) => fastGlobPattern(g.slice(1)))
  // In fast-glob, **/name/** also matches an ordinary file called name.
  // Exclude descendants and skip directory reads separately.
  const skippedDirs = new Set<string>()
  if (!requestsDependencies(globs)) skippedDirs.add('node_modules')
  const ignores = exclude.map((pattern) => {
    const name = excludedDirectory(pattern)
    if (!name) return pattern
    skippedDirs.add(name)
    return pattern + '/*'
  })
  return fg.stream(include.length ? include : ['**/*'], {
    cwd: searchPath,
    absolute: true,
    dot: true,
    onlyFiles: true,
    fs: searchDirectories(signal, onProgress, (dir) => {
      // A positive pattern can start the walk below a skipped directory.
      const relative = path.relative(searchPath, dir)
      return relative.split(path.sep).some((part) => skippedDirs.has(part))
        || (relative !== '' && ordered !== null && !ordered(path.normalize(dir), true))
    }),
    followSymbolicLinks: false,
    suppressErrors: true,
    ignore: [...VCS_DIRECTORIES.map((d) => `**/${d}/**`), ...ignores],
  }) as Readable
}

// Ranking needs the whole tree even for a one-path page. Small files finish
// independently. Only scans that accumulate partial lines need to wait.
const READ_AHEAD = 4

async function rankBatch(files: string[], regex: RegExp, newest: NewestFiles, signal: AbortSignal): Promise<void> {
  const jobs: Promise<unknown>[] = []
  for (const file of files) {
    const rank = { newest, previous: Promise.allSettled(jobs) }
    jobs.push(matchFile(regex, file, 'files_with_matches', false, true, 0, signal, rank))
  }
  // Wait for all handles to close even on cancellation.
  const results = await Promise.allSettled(jobs)
  for (const result of results) if (result.status === 'rejected') throw result.reason
}

/** Directory walk of the fallback, bounded by `timeoutMs` of wall clock and,
 *  for path results, ranked across all eligible files within that budget. */
export async function walkFallback(
  regex: RegExp,
  searchPath: string,
  outputMode: string,
  limit: number,
  timeoutMs: number,
  globs: string[] = [],
  lineNumbers = true,
  signal?: AbortSignal,
  denied?: ((file: string) => boolean) | null,
  singleFile = false,
  onProgress?: () => void,
): Promise<{ results: string[]; timedOut: boolean }> {
  signal?.throwIfAborted()
  const results: string[] = []
  const batch: string[] = []
  const newest = outputMode === 'files_with_matches' ? new NewestFiles(limit) : null
  if (timeoutMs <= 0) return { results, timedOut: true }
  const deadline = AbortSignal.timeout(timeoutMs)
  const search = signal ? AbortSignal.any([signal, deadline]) : deadline
  // A timer cannot fire during a synchronous read.
  const expires = performance.now() + timeoutMs
  const expired = () => search.aborted || performance.now() >= expires
  let slice: ReturnType<typeof literalSlices> = null
  // The first batch includes stream and runtime startup. Time the second one.
  let batchesToProbe = newest && isLiteral(regex) ? 2 : 0
  // One scheduler pause or oversized file should not force a large local
  // tree onto async reads forever. Require another fast asynchronous batch
  // after a cooldown, at most twice. No extra reads just for probing.
  let retries = 2
  function retryLater(): void {
    if (retries > 0) {
      batchesToProbe = retries === 2 ? 8 : 32
      retries--
    }
  }
  if (newest && !singleFile) {
    const paths = rankSmallTree(regex, searchPath, limit, globs, expired, denied)
    signal?.throwIfAborted()
    if (paths) return { results: paths, timedOut: expired() }
  }
  const ordered = singleFile ? null : orderedFilter(globs, searchPath)
  const stream = fallbackEntries(searchPath, globs, singleFile, ordered, search, onProgress)
  const stop = (): void => { stream.destroy() }
  search.addEventListener('abort', stop, { once: true })
  try {
    for await (const entry of stream) {
      search.throwIfAborted()
      if (!newest && limit > 0 && results.length >= limit) break
      const file = singleFile ? searchPath : path.normalize(entry as string)
      if (denied?.(file) || (ordered && !ordered(file, false))) continue
      onProgress?.()
      if (newest) {
        if (slice) {
          const handled = await slice(file)
          if (expired()) break
          if (handled) continue
          slice = null
          retryLater()
        }
        batch.push(file)
        if (batch.length === READ_AHEAD) {
          const start = batchesToProbe === 1 ? performance.now() : 0
          await rankBatch(batch, regex, newest, search)
          if (batchesToProbe && --batchesToProbe === 0) {
            slice = literalSlices(regex, newest, expired, performance.now() - start)
            if (!slice) retryLater()
          }
          batch.length = 0
        }
        continue
      }
      const match = await matchFile(regex, file, outputMode, lineNumbers, !singleFile, limit > 0 ? limit - results.length : 0, search)
      search.throwIfAborted()
      if (match) for (const line of match.lines) results.push(line)
    }
    if (newest && batch.length) await rankBatch(batch, regex, newest, search)
  } catch (err) {
    signal?.throwIfAborted()
    if (!deadline.aborted) throw err
  } finally {
    search.removeEventListener('abort', stop)
    stop()
  }
  signal?.throwIfAborted()
  return { results: newest ? newest.paths() : results, timedOut: expired() }
}
