// Grep uses a bounded local walk, ripgrep, or the in-process fallback when rg is missing.
import { GREP_RANGES, rangeError } from '@kamin/bridge-contracts/file-tool-contract'
import { pathError } from './file-input'
import { brokenSearchLinks } from './grep-links'
import fsp from 'node:fs/promises'
import { runRipgrep } from './grep-ripgrep'
import { deniedLineFilter, grepPage, paginate, paginationNotice, presentMatches } from './grep-records'
import { resolveToolPath, resolveWorkingDirectory } from '../../utils/working-directory'
import type { ToolCallContext } from '../executor'
import { type McpResult, textResult, errorResult, MAX_GREP_BYTES, MAX_GREP_COLUMNS, VCS_DIRECTORIES } from './fs-shared'
import { ripgrepPath } from './ripgrep-path'
import { needsLinearRegex } from './local-search/rg-regex'
import type { DenyPath } from './file-order'
import { localGrep, type LocalGrepOutput } from './local-search/local-grep'
import { checkSearchRoot, SearchFifo } from './local-search/search-fifo'
import { excludedSubtrees, requestsDependencies, splitGlobs } from './grep-globs'
import { userReadDenyFilter } from '../user-deny-rules'
import { errorText } from '@kamin/bridge-contracts/error-text'
import { plural } from '@kamin/bridge-contracts/number-format'

export { deniedLineFilter, paginationNotice, presentMatches } from './grep-records'
export { splitGlobs } from './grep-globs'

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
  deniedLine?: (line: string) => boolean | Promise<boolean>
  deniedPath?: DenyPath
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
  else {
    // Select the same prefix at every offset, even when readers finish out of order.
    args.push('--sort', 'path')
    if (o.outputMode === 'count') args.push('--count')
  }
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

// 9 min for rg — leaves 1-min headroom under the bridge's 10-min MCP cap.
const RIPGREP_TIMEOUT_MS = 540_000

export async function grepSearch(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const signal = context?.signal
  signal?.throwIfAborted()
  const options = grepOptions(input, context?.cwd)
  if (typeof options === 'string') return errorResult(options)
  options.onProgress = context?.onProgress
  const denied = userReadDenyFilter(context?.cwd)
  if (denied) {
    if (options.outputMode === 'files_with_matches') options.deniedPath = denied
    else options.deniedLine = deniedLineFilter(options, denied)
  }
  try {
    const local = await localGrep({
      ...options, vcsDirectories: VCS_DIRECTORIES, maxColumns: MAX_GREP_COLUMNS,
      contentLimit: denied ? undefined : pageWindow(options),
      fileWindow: pageWindow(options),
    }, undefined, options.deniedPath, signal)
    if (local) return ripgrepResult({ ...local, stderr: '', truncated: false, timedOut: false }, options, signal)
    checkSearchRoot(options.searchPath)
  } catch (error) {
    if (error instanceof SearchFifo) return errorResult(error.message)
    throw error
  }
  if (!(await ripgrepPath())) return grepFallback(options, denied, signal)
  const args = ripgrepArgs(options)

  try {
    const window = denied ? 0 : pageWindow(options)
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
    if (links) return textResult(`No matches found in readable files.\n[Skipped ${plural(links, 'broken symbolic link')}.]`)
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

async function grepFallback(o: GrepOptions, denied: DenyPath | null, signal?: AbortSignal): Promise<McpResult> {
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
    return errorResult(`Invalid regex pattern: ${errorText(e)}`)
  }

  let isFile = false
  try {
    isFile = (await fsp.stat(o.searchPath)).isFile()
  } catch {
    return errorResult(`Path does not exist: ${o.searchPath}`)
  }
  const { walkFallback } = await import('./grep-fallback-walk')
  const walk = await walkFallback(regex, o.searchPath, o.outputMode, pageWindow(o), FALLBACK_TIMEOUT_MS, o.globs, o.showLineNumbers, signal, denied, isFile, o.onProgress)
  return fallbackResult(walk.results, o.offset, o.headLimit, walk.timedOut, FALLBACK_TIMEOUT_MS, fallbackNotice(o.globs), o)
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
