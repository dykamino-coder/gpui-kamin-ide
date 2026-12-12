import fs from 'node:fs'
import fsp, { type FileHandle } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import path from 'node:path'
import { Readable } from 'node:stream'
import fg from 'fast-glob'
import { fastGlobPattern, orderedFilter } from './grep-fallback-globs'
import { MAX_GREP_COLUMNS, MAX_READ_BYTES, VCS_DIRECTORIES } from './fs-shared'
import { NewestFiles } from './grep-file-order'

// Only LF ends a ripgrep line. Decode across reads so a UTF-8 sequence or CRLF
// can straddle a block; retain just the unfinished line between blocks.
async function* lineBatches(file: FileHandle, size: number, signal?: AbortSignal): AsyncGenerator<string[]> {
  const sniff = 8192
  let buffer = Buffer.allocUnsafe(Math.min(64 * 1024, size + 1))
  const decoder = new StringDecoder('utf8')
  let pending = ''
  let total = 0
  let eof = false
  while (!eof) {
    let length = 0
    // Inspect the entire binary prefix before returning any result, even
    // when the first system read is short.
    do {
      signal?.throwIfAborted()
      // A small file can grow after stat. Expand before filling the binary prefix.
      if (length === buffer.length) {
        const grown = Buffer.allocUnsafe(64 * 1024)
        buffer.copy(grown)
        buffer = grown
      }
      const { bytesRead } = await file.read(buffer, length, buffer.length - length, null)
      length += bytesRead
      eof = bytesRead === 0
    } while (!eof && total === 0 && length < sniff)
    signal?.throwIfAborted()
    if (total === 0 && buffer.subarray(0, Math.min(sniff, length)).includes(0)) return
    total += length
    if (total > MAX_READ_BYTES) throw new Error('File grew past the fallback read limit')
    const text = decoder.write(buffer.subarray(0, length)) + (eof ? decoder.end() : '')
    const lines = text.split('\n')
    lines[0] = pending + lines[0]!
    pending = lines.pop()!
    if (eof && pending) lines.push(pending)
    if (lines.length) yield lines
  }
}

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
  let handle: FileHandle | undefined
  try {
    signal?.throwIfAborted()
    handle = await fsp.open(file, 'r')
    const stat = await handle.stat()
    if (stat.size > MAX_READ_BYTES) return null
    const lines: string[] = []
    let count = 0
    let number = 0
    for await (const batch of lineBatches(handle, stat.size, signal)) {
      for (const raw of batch) {
        number++
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
        regex.lastIndex = 0
        if (!regex.test(line)) continue
        count++
        if (outputMode === 'files_with_matches') return { lines: [file], mtime: stat.mtimeMs }
        if (outputMode === 'content') {
          const text = line.length > MAX_GREP_COLUMNS ? '[Omitted long matching line]' : line
          lines.push(`${withPath ? `${file}:` : ''}${lineNumbers ? `${number}:` : ''}${text}`)
          if (limit > 0 && lines.length === limit) return { lines, mtime: stat.mtimeMs }
        }
      }
    }
    if (!count) return null
    if (outputMode === 'count') lines.push(withPath ? `${file}:${count}` : String(count))
    return { lines, mtime: stat.mtimeMs }
  } catch {
    signal?.throwIfAborted()
    return null
  } finally {
    await handle?.close()
  }
}

function fallbackEntries(searchPath: string, globs: string[], singleFile: boolean, ordered: ReturnType<typeof orderedFilter>): Readable {
  if (singleFile) return Readable.from([searchPath])
  const patterns = ordered ? [] : globs
  const include = patterns.filter((g) => !g.startsWith('!')).map(fastGlobPattern)
  const exclude = patterns.filter((g) => g.startsWith('!')).map((g) => fastGlobPattern(g.slice(1)))
  // In fast-glob, **/name/** also matches an ordinary file called name.
  // Exclude descendants and skip directory reads separately.
  const skippedDirs = new Set(['node_modules'])
  const ignores = exclude.map((pattern) => {
    const name = /^\*\*\/([\p{L}\p{M}\p{N}_.-]+)\/\*\*$/u.exec(pattern)?.[1]
    if (!name) return pattern
    skippedDirs.add(name)
    return pattern + '/*'
  })
  return fg.stream(include.length ? include : ['**/*'], {
    cwd: searchPath,
    absolute: true,
    dot: true,
    onlyFiles: true,
    fs: {
      readdir(dir, options, callback?: (error: NodeJS.ErrnoException | null, files: fs.Dirent[]) => void) {
        // A positive pattern can start the walk below a skipped directory.
        const relative = path.relative(searchPath, dir)
        const skip = relative.split(path.sep).some((part) => skippedDirs.has(part))
          || (relative !== '' && ordered !== null && !ordered(path.normalize(dir), true))
        if (typeof options === 'function') {
          if (skip) queueMicrotask(() => options(null, []))
          else fs.readdir(dir, options)
        } else if (callback) {
          if (skip) queueMicrotask(() => callback(null, []))
          else fs.readdir(dir, options, callback)
        }
      },
    },
    followSymbolicLinks: false,
    suppressErrors: true,
    ignore: [...VCS_DIRECTORIES.map((d) => `**/${d}/**`), '**/node_modules/**/*', ...ignores],
  }) as Readable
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
): Promise<{ results: string[]; timedOut: boolean }> {
  signal?.throwIfAborted()
  const results: string[] = []
  const newest = outputMode === 'files_with_matches' ? new NewestFiles(limit) : null
  if (timeoutMs <= 0) return { results, timedOut: true }
  const deadline = AbortSignal.timeout(timeoutMs)
  const search = signal ? AbortSignal.any([signal, deadline]) : deadline
  const ordered = singleFile ? null : orderedFilter(globs, searchPath)
  const stream = fallbackEntries(searchPath, globs, singleFile, ordered)
  const stop = (): void => { stream.destroy() }
  search.addEventListener('abort', stop, { once: true })
  try {
    for await (const entry of stream) {
      search.throwIfAborted()
      if (!newest && limit > 0 && results.length >= limit) break
      const file = singleFile ? searchPath : path.normalize(entry as string)
      if (denied?.(file) || (ordered && !ordered(file, false))) continue
      const match = await matchFile(regex, file, outputMode, lineNumbers, !singleFile, limit > 0 ? limit - results.length : 0, search)
      search.throwIfAborted()
      if (!match) continue
      if (newest) {
        newest.add(file, match.mtime)
      } else {
        for (const line of match.lines) results.push(line)
      }
    }
  } catch (err) {
    signal?.throwIfAborted()
    if (!deadline.aborted) throw err
  } finally {
    search.removeEventListener('abort', stop)
    stop()
  }
  signal?.throwIfAborted()
  return { results: newest ? newest.paths() : results, timedOut: deadline.aborted }
}
