// Grep uses a bounded local walk, ripgrep, or the in-process fallback when rg is missing.
import { GREP_RANGES, rangeError } from '@kamin/bridge-contracts/file-tool-contract'
import fs from 'node:fs'
import { pathError } from '@kamin/bridge-host/main/mcp/tools/file-input'
import { brokenSearchLinks } from '@kamin/bridge-host/main/mcp/tools/grep-links'
import fsp from 'node:fs/promises'
import { searchPathDisplay } from '@kamin/bridge-host/main/mcp/tools/search-paths'
import { runRipgrep } from './grep-ripgrep'
import { grepPage } from './grep-records'
import { resolveToolPath, resolveWorkingDirectory } from '@kamin/bridge-host/main/utils/working-directory'
import type { ToolCallContext } from '../executor'
import { type McpResult, textResult, errorResult, MAX_GREP_BYTES, MAX_GREP_COLUMNS, VCS_DIRECTORIES } from '@kamin/bridge-host/main/mcp/tools/fs-shared'
import { ripgrepPath } from '@kamin/bridge-host/main/mcp/tools/ripgrep-path'
import { needsLinearRegex } from '@kamin/bridge-host/main/mcp/tools/local-search/rg-regex'
import { localGrep, type LocalGrepOutput } from '@kamin/bridge-host/main/mcp/tools/local-search/local-grep'
import { checkSearchRoot, SearchFifo } from '@kamin/bridge-host/main/mcp/tools/local-search/search-fifo'
import { excludedSubtrees, requestsDependencies, splitGlobs } from '@kamin/bridge-host/main/mcp/tools/grep-globs'
import { userReadDenyFilter } from '@kamin/bridge-host/main/mcp/user-deny-rules'

export { splitGlobs } from '@kamin/bridge-host/main/mcp/tools/grep-globs'

export interface GrepOptions {
  pattern: string
  searchPath: string
  /** The session's working directory ('' when none); content and count paths under it are shown relative to it. */
  cwd: string
  outputMode: 'content' | 'files_with_matches' | 'count'
  relativePaths?: boolean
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
  onProgress?: () => void
  /** True for an output line of a file the user's Read deny rules cover. */
  deniedLine?: (line: string) => boolean
}


type GrepInput = Record<string, unknown>

export function grepOptions(input: GrepInput, cwd?: string): GrepOptions | string {
  const problem = pathError(input.path, 'path') ?? rangeError(input, GREP_RANGES)
  if (problem) return problem
  const pattern = input.pattern
  if (typeof pattern !== 'string' || !pattern) return 'pattern is required'
  const mode = input.output_mode === undefined ? 'files_with_matches' : input.output_mode
  if (mode !== 'content' && mode !== 'files_with_matches' && mode !== 'count') {
    return `output_mode must be one of content, files_with_matches, count (got "${mode}")`
  }
  const ranges = input as Partial<Record<keyof typeof GREP_RANGES, number>>
  return {
    pattern,
    searchPath: input.path ? resolveToolPath(input.path as string, cwd) : resolveWorkingDirectory(cwd),
    cwd: cwd ? resolveWorkingDirectory(cwd) : '',
    outputMode: mode,
    relativePaths: input.relative_paths === true,
    globs: typeof input.glob === 'string' ? splitGlobs(input.glob) : [],
    fileType: typeof input.type === 'string' && input.type ? input.type : undefined,
    caseInsensitive: input['-i'] === true,
    showLineNumbers: input['-n'] !== false,
    multiline: input.multiline === true,
    headLimit: ranges.head_limit ?? 0,
    offset: ranges.offset ?? 0,
    afterContext: ranges['-A'],
    beforeContext: ranges['-B'],
    contextLines: ranges['-C'] ?? ranges.context,
  }
}

/** ripgrep arguments of one Grep call; the search path is the last one. */
export function ripgrepArgs(o: GrepOptions): string[] {
  const args = ['--hidden', '--max-columns', String(MAX_GREP_COLUMNS)]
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

function pageWindow(o: GrepOptions): number {
  return o.headLimit > 0 ? o.offset + o.headLimit + 1 : 0
}

function paginate(lines: string[], offset: number, headLimit: number): string[] {
  return lines.slice(offset, headLimit > 0 ? offset + headLimit : undefined)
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
  options.onProgress = context?.onProgress
  const denied = userReadDenyFilter(context?.cwd)
  if (denied) options.deniedLine = deniedLineFilter(options, denied)
  try {
    const local = localGrep({
      ...options, vcsDirectories: VCS_DIRECTORIES, maxColumns: MAX_GREP_COLUMNS,
      contentLimit: denied ? undefined : pageWindow(options),
      fileWindow: pageWindow(options),
      denied: options.outputMode === 'files_with_matches' ? denied ?? undefined : undefined,
    })
    if (local) return ripgrepResult({ ...local, stderr: '', truncated: false, timedOut: false }, options, signal)
    checkSearchRoot(options.searchPath)
  } catch (error) {
    if (error instanceof SearchFifo) return errorResult(error.message)
    throw error
  }
  if (!(await ripgrepPath())) return grepFallback(options, denied, signal)
  const args = ripgrepArgs(options)

  try {
    const window = options.deniedLine ? 0 : pageWindow(options)
    const res = await runRipgrep(args, RIPGREP_TIMEOUT_MS, context, options.outputMode, window)
    return await ripgrepResult(res, options, signal)
  } catch {
    signal?.throwIfAborted()
    return grepFallback(options, denied, signal)
  }
}

type RipgrepRun = Pick<LocalGrepOutput, 'stdout' | 'ranked'> & { stderr: string; truncated: boolean; timedOut: boolean; code: number | null }

/** The tool result of one ripgrep run (or its in-process equivalent). */
async function ripgrepResult(res: RipgrepRun, options: GrepOptions, signal?: AbortSignal): Promise<McpResult> {
  if (res.code !== null && res.code > 1 && !res.truncated && !res.timedOut && !res.stdout.trim()) {
    const links = res.code === 2 && await brokenSearchLinks(options.searchPath, res.stderr, signal)
    if (links) return textResult(`No matches found in readable files.\n[Skipped ${links} broken symbolic link${links === 1 ? '' : 's'}.]`)
    return errorResult(`ripgrep failed (exit ${res.code}): ${res.stderr.trim().slice(0, 2000) || 'no error text'}`)
  }

  signal?.throwIfAborted()
  const { page, available } = res.ranked
    ? { page: paginate(res.ranked, options.offset, options.headLimit), available: res.ranked.length }
    : await grepPage(res.stdout, res.truncated || res.timedOut, options, signal)
  const result = presentMatches(page, options)

  if (res.timedOut && !result.trim()) return timeoutError()
  const suffix = [
    paginationNotice(available, options.offset, options.headLimit),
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

/** Wall-clock budget of the in-process fallback, matching ripgrep's 9 min. */
const FALLBACK_TIMEOUT_MS = 540_000
const fallbackNotice = (globs: string[]) =>
  `\n[ripgrep is not installed: searched with the built-in fallback. .gitignore rules are not applied; ${requestsDependencies(globs) ? '' : 'node_modules and '}VCS directories are skipped.]`

function unsupportedByFallback(o: GrepOptions): string[] {
  const out: string[] = []
  if (o.fileType) out.push('type')
  if (o.multiline) out.push('multiline')
  if (o.outputMode === 'content' && (o.contextLines || o.afterContext || o.beforeContext)) out.push('-A/-B/-C')
  return out
}

async function grepFallback(o: GrepOptions, denied: ((file: string) => boolean) | null, signal?: AbortSignal): Promise<McpResult> {
  signal?.throwIfAborted()
  const unsupported = unsupportedByFallback(o)
  if (unsupported.length) {
    return errorResult(
      `ripgrep is not installed on this machine, and the built-in fallback search does not support ${unsupported.join(', ')}. ` +
        `Retry without ${unsupported.length > 1 ? 'these arguments' : 'this argument'} (use glob instead of type), or install ripgrep on PATH.`,
    )
  }
  if (needsLinearRegex(o.pattern)) {
    return errorResult(
      `Pattern "${o.pattern}" contains a nested quantifier or repeated choice that can hang the JS search engine, ` +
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
  const { walkFallback } = await import('@kamin/bridge-host/main/mcp/tools/grep-fallback-walk')
  const walk = await walkFallback(regex, o.searchPath, o.outputMode, pageWindow(o), FALLBACK_TIMEOUT_MS, o.globs, o.showLineNumbers, signal, denied, isFile, o.onProgress)
  return fallbackResult(walk.results, o.offset, o.headLimit, walk.timedOut, FALLBACK_TIMEOUT_MS, fallbackNotice(o.globs), o)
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

/**
 * The shown lines in native Grep's form: files_with_matches is headed by
 * "Found N files"; content and count lines of files under the working
 * directory name them relative to it.
 */
export function presentMatches(lines: string[], o: Pick<GrepOptions, 'outputMode' | 'cwd' | 'relativePaths'>): string {
  if (lines.length === 0) return ''
  const files = o.outputMode === 'files_with_matches'
  const header = files ? `Found ${lines.length} file${lines.length === 1 ? '' : 's'}\n` : ''
  const relative = o.cwd && (!files || o.relativePaths)
  return header + (relative ? lines.map(searchPathDisplay(o.cwd)) : lines).join('\n')
}

export function fallbackResult(
  results: string[],
  offset: number,
  headLimit: number,
  timedOut: boolean,
  timeoutMs: number,
  notice = '',
  present?: Pick<GrepOptions, 'outputMode' | 'cwd' | 'relativePaths'>,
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
