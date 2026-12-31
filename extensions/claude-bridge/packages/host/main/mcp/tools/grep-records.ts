import fsp from 'node:fs/promises'
import { searchPathDisplay } from './search-paths'
import { setImmediate as yieldLoop } from 'node:timers/promises'
import { STAT_CONCURRENCY } from './fs-shared'
import { newestPaths, type DenyPath } from './file-order'
import type { GrepOptions } from './grep-tool'
import { plural } from '@kamin/bridge-contracts/number-format'

// Splitting megabytes of paths creates a second, unbounded array even for a
// one-file page. Decode only complete records and filter before pagination.
function* records(stdout: string, partial: boolean): Generator<string> {
  for (let start = 0; start < stdout.length;) {
    const lf = stdout.indexOf('\n', start)
    if (lf < 0 && partial) return
    const end = lf < 0 ? stdout.length : lf
    const line = stdout.slice(start, stdout.charCodeAt(end - 1) === 13 ? end - 1 : end)
    yield line
    start = end + 1
  }
}

export async function grepPage(
  stdout: string,
  partial: boolean,
  options: Pick<GrepOptions, 'outputMode' | 'offset' | 'headLimit' | 'deniedLine' | 'deniedPath' | 'onProgress'>,
  signal?: AbortSignal,
): Promise<{ page: string[]; available: number }> {
  const { outputMode, offset, headLimit, deniedLine, onProgress } = options
  signal?.throwIfAborted()
  const lines = records(stdout, partial)
  const end = headLimit ? offset + headLimit : Infinity
  if (outputMode === 'files_with_matches') {
    // The newest path may be the last record, including on later pages.
    const paths = await newestPaths(lines, headLimit ? end + 1 : 0, signal, onProgress, options.deniedPath)
    return { page: paths.slice(offset, end), available: paths.length }
  }
  const page: string[] = []
  let available = 0
  let inspected = 0
  const batch: string[] = []
  const flush = async () => {
    const hidden = await Promise.all(batch.map(line => deniedLine!(line)))
    signal?.throwIfAborted()
    for (const [index, line] of batch.entries()) {
      if (!hidden[index] && ++available > offset && available <= end) page.push(line)
    }
    batch.length = 0
  }
  for (const line of lines) {
    if (++inspected % (deniedLine ? 256 : 8192) === 0) {
      await yieldLoop()
      signal?.throwIfAborted()
    }
    if (deniedLine) {
      // Never inspect beyond the requested page and its one visible lookahead.
      batch.push(line)
      if (batch.length >= Math.min(STAT_CONCURRENCY, end + 1 - available)) await flush()
    } else if (++available > offset && available <= end) page.push(line)
    if (available > end) break
  }
  if (batch.length) await flush()
  return { page, available }
}

/**
 * Recognizes output lines of denied files. A line starts with the file's path
 * (ripgrep and both in-process searches print the search path joined with
 * the file's relative path), followed by `:` (or `-` on a context line). The
 * path is the shortest such prefix naming an existing file, so the check stops
 * there; a path that is not under the search path is not a file name.
 */
export function deniedLineFilter(o: GrepOptions, denied: DenyPath): (line: string) => Promise<boolean> {
  const fold = process.platform === 'win32'
  const norm = (p: string) => (fold ? p.replaceAll('\\', '/').toLowerCase() : p)
  const root = `${norm(o.searchPath).replace(/\/+$/, '')}/`
  const context = o.outputMode === 'content' && Boolean(o.contextLines || o.afterContext || o.beforeContext)
  const files = new Map<string, Promise<boolean>>()
  const isFile = (p: string) => {
    let known = files.get(p)
    if (!known) {
      known = fsp.stat(p).then(stat => stat.isFile(), () => false)
      if (files.size >= 4096) files.clear()
      files.set(p, known)
    }
    return known
  }
  // What follows the path: `:N:` on a match line and `-N-` on a context line
  // (with line numbers), `:N` at the end in count mode.
  const followsPath = (rest: string): boolean => {
    if (o.outputMode === 'count') return /^:\d+$/.test(rest)
    if (!o.showLineNumbers) return true
    return context ? /^([:-])\d+\1/.test(rest) : /^:\d+:/.test(rest)
  }
  return async (line) => {
    if (!norm(line).startsWith(root)) return false
    const separator = context ? /[:-]/g : /:/g
    separator.lastIndex = root.length
    let previous: string | undefined
    for (let m = separator.exec(line); m; m = separator.exec(line)) {
      if (!followsPath(line.slice(m.index))) continue
      // Only a second plausible separator makes the first path ambiguous.
      if (previous && await isFile(previous)) return false
      const file = line.slice(0, m.index)
      if (await denied(file)) return true
      previous = file
    }
    return false
  }
}

/**
 * The shown lines in native Grep's form: files_with_matches is headed by
 * "Found N files"; content and count lines of files under the working
 * directory name them relative to it.
 */
export function presentMatches(lines: string[], o: Pick<GrepOptions, 'outputMode' | 'cwd' | 'relativePaths'>): string {
  if (lines.length === 0) return ''
  const files = o.outputMode === 'files_with_matches'
  const header = files ? `Found ${plural(lines.length, 'file')}\n` : ''
  const relative = o.cwd && (!files || o.relativePaths)
  return header + (relative ? lines.map(searchPathDisplay(o.cwd)) : lines).join('\n')
}

export function paginate(lines: string[], offset: number, headLimit: number): string[] {
  return lines.slice(offset, headLimit > 0 ? offset + headLimit : undefined)
}

/** Native Grep's marker for a result cut by head_limit, so a partial list is
 *  never read as the whole one (INC-2026-0121). */
export function paginationNotice(available: number, offset: number, headLimit: number): string {
  if (headLimit <= 0 || available - offset <= headLimit) return ''
  return `\n\n[Showing results with pagination = limit: ${headLimit}${offset > 0 ? `, offset: ${offset}` : ''}]`
}
