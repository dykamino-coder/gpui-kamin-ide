import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Readable } from 'node:stream'
import fg from 'fast-glob'
import { MAX_GREP_COLUMNS, MAX_READ_BYTES, VCS_DIRECTORIES } from './fs-shared'
import { NewestFiles } from './grep-file-order'

/** Read eligible files and stop formatting content once the page is full. */
export async function matchFile(
  regex: RegExp,
  file: string,
  outputMode: string,
  lineNumbers: boolean,
  withPath: boolean,
  limit: number,
  signal?: AbortSignal,
): Promise<{ lines: string[]; mtime: number } | null> {
  try {
    const stat = await fsp.stat(file)
    if (stat.size > MAX_READ_BYTES) return null
    const buffer = await fsp.readFile(file, { signal })
    if (buffer.subarray(0, 8192).includes(0)) return null
    const lines: string[] = []
    let count = 0
    let number = 0
    for (let start = 0; start < buffer.length;) {
      const lf = buffer.indexOf(10, start)
      const end = lf < 0 ? buffer.length : lf
      const line = buffer.toString('utf8', start, buffer[end - 1] === 13 ? end - 1 : end)
      start = end + 1
      number++
      regex.lastIndex = 0
      if (!regex.test(line)) continue
      count++
      if (outputMode === 'files_with_matches') return { lines: [file], mtime: stat.mtimeMs }
      if (outputMode === 'content') {
        const text = line.length > MAX_GREP_COLUMNS ? '[Omitted long matching line]' : line
        lines.push(`${withPath ? `${file}:` : ''}${lineNumbers ? `${number}:` : ''}${text}`)
        if (limit > 0 && lines.length === limit) break
      }
    }
    if (!count) return null
    if (outputMode === 'count') lines.push(withPath ? `${file}:${count}` : String(count))
    return { lines, mtime: stat.mtimeMs }
  } catch {
    signal?.throwIfAborted()
    return null
  }
}

/** ripgrep matches a glob without `/` against the file name at any depth. */
function fastGlobPattern(glob: string): string {
  return glob.includes('/') ? glob.replace(/^\//, '') : `**/${glob}`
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
): Promise<{ results: string[]; timedOut: boolean }> {
  signal?.throwIfAborted()
  const results: string[] = []
  const newest = outputMode === 'files_with_matches' ? new NewestFiles(limit) : null
  const deadline = Date.now() + timeoutMs
  let timedOut = false
  const include = globs.filter((g) => !g.startsWith('!')).map(fastGlobPattern)
  const exclude = globs.filter((g) => g.startsWith('!')).map((g) => fastGlobPattern(g.slice(1)))
  const stream = fg.stream(include.length ? include : ['**/*'], {
    cwd: searchPath,
    absolute: true,
    dot: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    suppressErrors: true,
    ignore: [...VCS_DIRECTORIES.map((d) => `**/${d}/**`), '**/node_modules/**', ...exclude],
  })
  const stop = (): void => { (stream as Readable).destroy() }
  signal?.addEventListener('abort', stop, { once: true })
  try {
    for await (const entry of stream) {
      signal?.throwIfAborted()
      if (!newest && limit > 0 && results.length >= limit) break
      if (Date.now() > deadline) {
        timedOut = true
        break
      }
      const file = path.normalize(entry as string)
      if (denied?.(file)) continue
      const match = await matchFile(regex, file, outputMode, lineNumbers, true, limit > 0 ? limit - results.length : 0, signal)
      if (!match) continue
      if (newest) {
        newest.add(file, match.mtime)
      } else {
        for (const line of match.lines) results.push(line)
      }
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    stop()
  }
  signal?.throwIfAborted()
  return { results: newest ? newest.paths() : results, timedOut }
}
