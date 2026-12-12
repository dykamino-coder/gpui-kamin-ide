// Grep MCP tool — wraps ripgrep with the arguments of Claude Code's native Grep
// (hidden files searched, VCS directories excluded, long lines capped), a
// head-limit streaming fast path, an EAGAIN single-thread retry, and an
// in-process fallback when no ripgrep binary exists. The fallback either keeps
// ripgrep's meaning for an argument or refuses it explicitly; it never ignores
// an argument silently.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { ripgrepStream, spawnRipgrep } from './grep-ripgrep'
export { ripgrepStream } from './grep-ripgrep'
import fg from 'fast-glob'
import type { Readable } from 'node:stream'
import { resolveToolPath, resolveWorkingDirectory } from '../../utils/working-directory'
import type { ToolCallContext } from '../executor'
import { type McpResult, textResult, errorResult, MAX_GREP_BYTES, MAX_READ_BYTES, STAT_CONCURRENCY } from './fs-shared'
import { ripgrepPath } from './ripgrep-path'
import { localGrep, type LocalGrepOutput } from './local-search/local-grep'
import { excludedSubtrees } from './local-search/rg-ignore'
import { warmSearch } from './warm-search'
import { userReadDenyFilter } from '../user-deny-rules'

/** Directories of version control systems never searched (native Grep parity). */
const VCS_DIRECTORIES = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']
/** Lines longer than this are replaced by ripgrep's omission notice. */
const MAX_COLUMNS = 500

function isEagainError(stderr: string): boolean {
  return stderr.includes('os error 11') || stderr.includes('Resource temporarily unavailable')
}

/** `glob` may hold several patterns separated by whitespace or commas, except
 *  commas inside a brace alternation (`*.{ts,tsx}`) — native Grep parity. */
export function splitGlobs(glob: string): string[] {
  const out: string[] = []
  for (const part of glob.split(/\s+/).filter(Boolean)) {
    if (part.includes('{') && part.includes('}')) out.push(part)
    else out.push(...part.split(',').filter(Boolean))
  }
  return out
}

export interface GrepOptions {
  pattern: string
  searchPath: string
  /** The session's working directory ('' when none); content and count paths under it are shown relative to it. */
  cwd: string
  outputMode: 'content' | 'files_with_matches' | 'count'
  globs: string[]
  fileType?: string
  caseInsensitive: boolean
  showLineNumbers: boolean
  multiline: boolean
  headLimit: number
  offset: number
  afterContext?: number
  beforeContext?: number
  contextLines?: number
  /** True for an output line of a file the user's Read deny rules cover. */
  deniedLine?: (line: string) => boolean
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : undefined
}

/** Raw Grep tool arguments (not a tool handler itself). */
type GrepInput = Record<string, unknown>

export function grepOptions(input: GrepInput, cwd?: string): GrepOptions | string {
  const pattern = input.pattern
  if (typeof pattern !== 'string' || !pattern) return 'pattern is required'
  const mode = (input.output_mode as string) || 'files_with_matches'
  if (mode !== 'content' && mode !== 'files_with_matches' && mode !== 'count') {
    return `output_mode must be one of content, files_with_matches, count (got "${mode}")`
  }
  return {
    pattern,
    searchPath: input.path ? resolveToolPath(input.path as string, cwd) : resolveWorkingDirectory(cwd),
    cwd: cwd ? resolveWorkingDirectory(cwd) : '',
    outputMode: mode,
    globs: typeof input.glob === 'string' ? splitGlobs(input.glob) : [],
    fileType: typeof input.type === 'string' && input.type ? input.type : undefined,
    caseInsensitive: input['-i'] === true,
    showLineNumbers: input['-n'] !== false,
    multiline: input.multiline === true,
    headLimit: num(input.head_limit) ?? 0,
    offset: num(input.offset) ?? 0,
    afterContext: num(input['-A']),
    beforeContext: num(input['-B']),
    contextLines: num(input['-C']) ?? num(input.context),
  }
}

/** ripgrep arguments of one Grep call; the search path is the last one. */
export function ripgrepArgs(o: GrepOptions): string[] {
  const args = ['--hidden', '--max-columns', String(MAX_COLUMNS)]
  for (const dir of VCS_DIRECTORIES) args.push('--glob', `!${dir}`)
  if (o.outputMode === 'files_with_matches') args.push('--files-with-matches')
  else if (o.outputMode === 'count') args.push('--count')
  if (o.caseInsensitive) args.push('-i')
  if (o.outputMode === 'content' && o.showLineNumbers) args.push('-n')
  if (o.multiline) args.push('-U', '--multiline-dotall')
  if (o.outputMode === 'content') {
    if (o.contextLines !== undefined) args.push('-C', String(o.contextLines))
    else {
      if (o.afterContext !== undefined) args.push('-A', String(o.afterContext))
      if (o.beforeContext !== undefined) args.push('-B', String(o.beforeContext))
    }
  }
  for (const glob of o.globs) args.push('--glob', glob)
  for (const name of excludedSubtrees(o.globs)) args.push('--glob', `!**/${name}/`)
  if (o.fileType) args.push('--type', o.fileType)
  // `-e` keeps a pattern that starts with `-` a pattern.
  args.push('-e', o.pattern, '--', o.searchPath)
  return args
}

/** Newest first, like native Grep's files_with_matches. Unstattable paths last. */
async function sortByMtime(files: string[], signal?: AbortSignal): Promise<string[]> {
  const times = new Map<string, number>()
  for (let i = 0; i < files.length; i += STAT_CONCURRENCY) {
    signal?.throwIfAborted()
    await Promise.all(
      files.slice(i, i + STAT_CONCURRENCY).map(async (f) => {
        try {
          times.set(f, (await fsp.stat(f)).mtimeMs)
        } catch {
          times.set(f, 0)
        }
      }),
    )
  }
  signal?.throwIfAborted()
  return [...files].sort((a, b) => times.get(b)! - times.get(a)! || a.localeCompare(b))
}

function paginate(lines: string[], offset: number, headLimit: number): string[] {
  const from = lines.slice(offset)
  return headLimit > 0 ? from.slice(0, headLimit) : from
}

/** Native Grep's marker for a result cut by head_limit, so a partial list is
 *  never read as the whole one (INC-2026-0121). */
export function paginationNotice(available: number, offset: number, headLimit: number): string {
  if (headLimit <= 0 || available - offset <= headLimit) return ''
  return `\n\n[Showing results with pagination = limit: ${headLimit}${offset > 0 ? `, offset: ${offset}` : ''}]`
}

// 9 min for rg — leaves 1-min headroom under the bridge's 10-min MCP cap.
const RIPGREP_TIMEOUT_MS = 540_000

export async function grepSearch(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const signal = context?.signal
  signal?.throwIfAborted()
  const options = grepOptions(input, context?.cwd)
  if (typeof options === 'string') return errorResult(options)
  const denied = userReadDenyFilter(context?.cwd)
  if (denied) options.deniedLine = deniedLineFilter(options, denied)
  // A small tree is searched in-process with ripgrep's exact output: no
  // process start, which costs more than the whole search there.
  const local = localGrep({ ...options, vcsDirectories: VCS_DIRECTORIES, maxColumns: MAX_COLUMNS })
  if (local) return ripgrepResult({ ...local, stderr: '', truncated: false, timedOut: false }, options, signal)
  if (!(await ripgrepPath())) return grepFallback(options, signal)
  const args = ripgrepArgs(options)

  try {
    // Fast path: content + head_limit without offset → stream and stop after N
    // lines instead of walking the rest of a big repo. files_with_matches keeps
    // the full list because its order (newest first) needs every match.
    // (Not with deny rules: dropped lines would make the record cap cut the result short.)
    if (options.outputMode === 'content' && options.headLimit > 0 && options.offset === 0 && !options.deniedLine) {
      const collected: string[] = []
      const controller = new AbortController()
      let timedOut = false
      const timeoutId = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, RIPGREP_TIMEOUT_MS)
      let streamErr: unknown
      // One record past the limit tells a cut result from an exact fit.
      const streamSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
      try {
        const warm = await warmSearch().run(args, { cwd: process.cwd(), timeoutMs: RIPGREP_TIMEOUT_MS, maxBytes: MAX_GREP_BYTES, maxRecords: options.headLimit + 1, signal: streamSignal })
        if (warm) {
          signal?.throwIfAborted()
          return ripgrepResult({
            ...warm,
            stdout: warm.stdout.toString('utf8'),
            // The worker also marks a record-limit stop as truncated; those
            // complete records carry the ordinary pagination notice.
            truncated: warm.truncated && warm.stdout.length >= MAX_GREP_BYTES,
            timedOut: warm.timedOut || timedOut,
          }, options, signal)
        }
        await ripgrepStream(args.slice(0, -1), args[args.length - 1]!, streamSignal, (lines) => {
          for (const line of lines) {
            collected.push(line)
            // One line past the limit tells a cut result from an exact fit.
            if (collected.length > options.headLimit) {
              controller.abort()
              return
            }
          }
        })
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') streamErr = err
      } finally {
        clearTimeout(timeoutId)
      }
      signal?.throwIfAborted()
      if (!streamErr) {
        const result = presentMatches(collected.slice(0, options.headLimit), options)
        if (timedOut && !result.trim()) return timeoutError()
        const suffix =
          paginationNotice(collected.length, 0, options.headLimit) +
          (timedOut ? `\n[Search timed out after ${RIPGREP_TIMEOUT_MS / 1000}s — partial results above]` : '')
        return textResult((result || 'No matches found.') + suffix)
      }
    }

    let res = await spawnRipgrep(args, RIPGREP_TIMEOUT_MS, signal)
    if (res.code !== null && res.code > 1 && isEagainError(res.stderr)) {
      res = await spawnRipgrep(args, RIPGREP_TIMEOUT_MS, signal, true)
    }
    return await ripgrepResult(res, options, signal)
  } catch {
    signal?.throwIfAborted()
    return grepFallback(options, signal)
  }
}

type RipgrepRun = Pick<LocalGrepOutput, 'stdout'> & { stderr: string; truncated: boolean; timedOut: boolean; code: number | null }

/** The tool result of one ripgrep run (or its in-process equivalent). */
async function ripgrepResult(res: RipgrepRun, options: GrepOptions, signal?: AbortSignal): Promise<McpResult> {
  // rg exits 0 = matches, 1 = no matches; 2 = an error such as a bad regex or
  // a missing path. Report it instead of re-running the search another way.
  if (res.code !== null && res.code > 1 && !res.truncated && !res.timedOut && !res.stdout.trim()) {
    return errorResult(`ripgrep failed (exit ${res.code}): ${res.stderr.trim().slice(0, 2000) || 'no error text'}`)
  }

  let lines = res.stdout.replace(/\r$/gm, '').split('\n')
  // A final newline leaves an empty split element. Otherwise a byte limit or
  // timeout may have cut the last record in the middle.
  if (lines.at(-1) === '' || res.truncated || res.timedOut) lines.pop()
  if (options.deniedLine) lines = lines.filter((line) => !options.deniedLine!(line))
  if (options.outputMode === 'files_with_matches') lines = await sortByMtime(lines, signal)
  const result = presentMatches(paginate(lines, options.offset, options.headLimit), options)

  if (res.timedOut && !result.trim()) return timeoutError()
  const suffix = [
    paginationNotice(lines.length, options.offset, options.headLimit),
    res.truncated ? `\n[Output truncated at ${MAX_GREP_BYTES / 1024 / 1024} MB — narrow the path/pattern for full results]` : '',
    res.timedOut ? `\n[Search timed out after ${RIPGREP_TIMEOUT_MS / 1000}s — partial results above; try a narrower path or pattern]` : '',
    res.code !== null && res.code > 1 ? `\n[ripgrep reported errors: ${res.stderr.trim().split('\n')[0]?.slice(0, 300)}]` : '',
  ].join('')
  return textResult((result || 'No matches found.') + suffix)
}

function timeoutError(): McpResult {
  return errorResult(
    `Ripgrep search timed out after ${RIPGREP_TIMEOUT_MS / 1000}s with no matches captured. ` +
      `Try narrowing the path or pattern, or pass type/glob to scope the file set.`,
  )
}

/** Reject patterns prone to catastrophic backtracking BEFORE compiling. The JS
 *  regex engine has no timeout, and this fallback runs on the shared exthost
 *  event loop, so a pattern like `(a+)+$` or `(.*a){20}` on one long line would
 *  spin the loop synchronously — a whole-app freeze no timer can break. ripgrep
 *  (the primary path) uses a linear engine and is immune; this guard only bites
 *  the rare no-ripgrep fallback. Heuristic: an unbounded-quantifier group that
 *  is itself quantified (nested quantifier) — the classic ReDoS shape. */
function hasNestedQuantifier(p: string): boolean {
  return /\([^()]*[+*][^()]*\)\s*[+*{]/.test(p)
}

/** Wall-clock budget of the in-process fallback, matching ripgrep's 9 min. */
const FALLBACK_TIMEOUT_MS = 540_000
const FALLBACK_NOTICE =
  '\n[ripgrep is not installed: searched with the built-in fallback. .gitignore rules are not applied; node_modules and VCS directories are skipped.]'

/** Arguments the fallback cannot honour with ripgrep's meaning. */
function unsupportedByFallback(o: GrepOptions): string[] {
  const out: string[] = []
  if (o.fileType) out.push('type')
  if (o.multiline) out.push('multiline')
  if (o.outputMode === 'content' && (o.contextLines || o.afterContext || o.beforeContext)) out.push('-A/-B/-C')
  return out
}

async function grepFallback(o: GrepOptions, signal?: AbortSignal): Promise<McpResult> {
  signal?.throwIfAborted()
  const unsupported = unsupportedByFallback(o)
  if (unsupported.length) {
    return errorResult(
      `ripgrep is not installed on this machine, and the built-in fallback search does not support ${unsupported.join(', ')}. ` +
        `Retry without ${unsupported.length > 1 ? 'these arguments' : 'this argument'} (use glob instead of type), or install ripgrep on PATH.`,
    )
  }
  if (hasNestedQuantifier(o.pattern)) {
    return errorResult(
      `Pattern "${o.pattern}" has a nested quantifier that can hang the JS search engine, ` +
        `and ripgrep isn't available on this machine to run it safely. Simplify the pattern ` +
        `(avoid nested quantifiers like (a+)+ / (.*x){n}) or install ripgrep on PATH.`,
    )
  }
  let regex: RegExp
  try {
    regex = new RegExp(o.pattern, o.caseInsensitive ? 'gi' : 'g')
  } catch (e) {
    return errorResult(`Invalid regex pattern: ${e instanceof Error ? e.message : String(e)}`)
  }

  let isFile = false
  try {
    isFile = (await fsp.stat(o.searchPath)).isFile()
  } catch {
    return errorResult(`Path does not exist: ${o.searchPath}`)
  }
  if (isFile) {
    const matches = await matchFile(regex, o.searchPath, o.outputMode, o.showLineNumbers, false, signal)
    const results = matches === null ? [] : o.outputMode === 'content' ? matches : [matches[0]!]
    return fallbackResult(results, o.offset, o.headLimit, false, FALLBACK_TIMEOUT_MS, FALLBACK_NOTICE, o)
  }
  const walked = await walkFallback(regex, o.searchPath, o.outputMode, o.headLimit > 0 ? o.headLimit + o.offset + 1 : 0, FALLBACK_TIMEOUT_MS, o.globs, o.showLineNumbers, signal)
  const walk = o.deniedLine ? { ...walked, results: walked.results.filter((l) => !o.deniedLine!(l)) } : walked
  const results = o.outputMode === 'files_with_matches' ? await sortByMtime(walk.results, signal) : walk.results
  return fallbackResult(results, o.offset, o.headLimit, walk.timedOut, FALLBACK_TIMEOUT_MS, FALLBACK_NOTICE, o)
}

/** Matches of one file in ripgrep's non-tty format; null when none or unreadable. */
async function matchFile(
  regex: RegExp,
  file: string,
  outputMode: string,
  lineNumbers: boolean,
  withPath: boolean,
  signal?: AbortSignal,
): Promise<string[] | null> {
  try {
    const stat = await fsp.stat(file)
    if (stat.size > MAX_READ_BYTES) return null
    const buffer = await fsp.readFile(file, { signal })
    // ripgrep skips binary files (NUL byte in the first block).
    if (buffer.subarray(0, 8192).includes(0)) return null
    const lines = buffer.toString('utf8').split('\n')
    const out: string[] = []
    let count = 0
    for (let i = 0; i < lines.length; i++) {
      const line = (lines[i] ?? '').replace(/\r$/, '')
      regex.lastIndex = 0
      if (!regex.test(line)) continue
      count++
      if (outputMode === 'content') {
        const text = line.length > MAX_COLUMNS ? '[Omitted long matching line]' : line
        out.push(`${withPath ? `${file}:` : ''}${lineNumbers ? `${i + 1}:` : ''}${text}`)
      }
    }
    if (count === 0) return null
    if (outputMode === 'files_with_matches') return [file]
    if (outputMode === 'count') return [withPath ? `${file}:${count}` : String(count)]
    return out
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
 *  when `limit` > 0, by the number of result entries. */
export async function walkFallback(
  regex: RegExp,
  searchPath: string,
  outputMode: string,
  limit: number,
  timeoutMs: number,
  globs: string[] = [],
  lineNumbers = true,
  signal?: AbortSignal,
): Promise<{ results: string[]; timedOut: boolean }> {
  signal?.throwIfAborted()
  const results: string[] = []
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
      if (limit > 0 && results.length >= limit) break
      if (Date.now() > deadline) {
        timedOut = true
        break
      }
      const file = path.normalize(entry as string)
      const matches = await matchFile(regex, file, outputMode, lineNumbers, true, signal)
      if (matches) results.push(...matches)
    }
  } finally {
    signal?.removeEventListener('abort', stop)
    stop()
  }
  signal?.throwIfAborted()
  return { results, timedOut }
}

/**
 * Recognizes output lines of denied files. A line starts with the file's path
 * (ripgrep and both in-process searches print the search path joined with
 * the file's relative path), followed by `:` (or `-` on a context line). The
 * path is the shortest such prefix naming an existing file, so the check stops
 * there; a path that is not under the search path is not a file name.
 */
export function deniedLineFilter(o: GrepOptions, denied: (file: string) => boolean): (line: string) => boolean {
  if (o.outputMode === 'files_with_matches') return denied
  const fold = process.platform === 'win32'
  const norm = (p: string) => (fold ? p.replaceAll('\\', '/').toLowerCase() : p)
  const root = `${norm(o.searchPath).replace(/\/+$/, '')}/`
  const context = o.outputMode === 'content' && Boolean(o.contextLines || o.afterContext || o.beforeContext)
  const separator = context ? /[:-]/g : /:/g
  const files = new Map<string, boolean>()
  const isFile = (p: string): boolean => {
    let known = files.get(p)
    if (known === undefined) {
      try {
        known = fs.statSync(p).isFile()
      } catch {
        known = false
      }
      if (files.size > 4096) files.clear()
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
  return (line) => {
    if (!norm(line).startsWith(root)) return false
    separator.lastIndex = root.length
    for (let m = separator.exec(line); m; m = separator.exec(line)) {
      if (!followsPath(line.slice(m.index))) continue
      const file = line.slice(0, m.index)
      if (denied(file)) return true
      if (isFile(file)) return false
    }
    return false
  }
}

/** Final fallback text; a deadline-cut walk is reported, never passed off as complete. */
/**
 * The shown lines in native Grep's form: files_with_matches is headed by
 * "Found N files"; content and count lines of files under the working
 * directory name them relative to it.
 */
export function presentMatches(lines: string[], o: Pick<GrepOptions, 'outputMode' | 'cwd'>): string {
  if (lines.length === 0) return ''
  if (o.outputMode === 'files_with_matches') {
    return `Found ${lines.length} file${lines.length === 1 ? '' : 's'}\n${lines.join('\n')}`
  }
  if (!o.cwd) return lines.join('\n')
  const prefix = o.cwd.endsWith(path.sep) ? o.cwd : o.cwd + path.sep
  const fold = process.platform === 'win32'
  const head = fold ? prefix.toLowerCase() : prefix
  const under = (line: string): boolean => (fold ? line.slice(0, head.length).toLowerCase() : line.slice(0, head.length)) === head
  return lines.map((line) => (under(line) ? line.slice(head.length) : line)).join('\n')
}

export function fallbackResult(
  results: string[],
  offset: number,
  headLimit: number,
  timedOut: boolean,
  timeoutMs: number,
  notice = '',
  present?: Pick<GrepOptions, 'outputMode' | 'cwd'>,
): McpResult {
  const page = paginate(results, offset, headLimit)
  const output = present ? presentMatches(page, present) : page.join('\n')
  const seconds = Math.round(timeoutMs / 1000)
  if (timedOut && !output.trim()) {
    return errorResult(
      `Search timed out after ${seconds}s with no matches captured; not every file was searched. ` +
        `Try narrowing the path or pattern, or pass glob to scope the file set.`,
    )
  }
  const suffix =
    paginationNotice(results.length, offset, headLimit) +
    (timedOut ? `\n[Search timed out after ${seconds}s — partial results above; try a narrower path or pattern]` : '')
  return textResult((output || 'No matches found.') + suffix + notice)
}
