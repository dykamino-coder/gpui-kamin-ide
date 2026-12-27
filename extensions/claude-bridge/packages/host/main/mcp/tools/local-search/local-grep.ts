// In-process Grep for small trees: produces the stdout and exit code that the
// Grep tool's ripgrep command (`ripgrepArgs`) would, so the rest of the tool
// treats both the same. Exactness rules:
// - only arguments with a replicated meaning (no type, multiline or context,
//   no ripgrep config file); the regex inside the subset of rg-regex.ts;
//   ignore files through rg-ignore.ts; `--glob` overrides rooted, as in
//   ripgrep, at the working directory of this process, which ripgrep inherits;
// - transcode BOM-marked UTF-16 as ripgrep does. Other BOM, NUL or invalid UTF-8 files
//   are delegated on a potential match to preserve ripgrep's output;
// - each file's block of output is ripgrep's byte for byte; the order of
//   content and counts follow the sorted directory walk used by --sort path.
// Returns null whenever ripgrep must run.
import fs from 'node:fs'
import path from 'node:path'
import { isUtf8 } from 'node:buffer'
import { checkFiles } from './checked-files'
import { NewestFiles, type DenyPath } from '../file-order'
import { excludedSubtrees } from '../grep-globs'
import { cwdRel, ignoreContext, ignoreVerdict, Overrides, dirRules, type DirRules } from './rg-ignore'
import { readWithinBudget } from './bounded-read'
import { MAX_GREP_BYTES } from '../fs-shared'
import { isLiteral, lineMatcher, longestTestedLine, needsLinearRegex } from './rg-regex'
import { defaultBudget, walk, WalkAbort, WalkBudgetExceeded, type WalkBudget } from './walk'

export interface LocalGrepOptions {
  pattern: string
  searchPath: string
  outputMode: 'content' | 'files_with_matches' | 'count'
  /** The `--glob` values after the VCS exclusions, in argument order. */
  globs: string[]
  vcsDirectories: string[]
  fileType?: string
  caseInsensitive: boolean
  showLineNumbers: boolean
  multiline: boolean
  afterContext?: number
  beforeContext?: number
  contextLines?: number
  maxColumns: number
  /** Content lines or per-file counts including the pagination lookahead, only without a deny filter. */
  contentLimit?: number
  /** Rank during the walk. Undefined keeps raw ripgrep output for differential checks. */
  fileWindow?: number
}

export interface LocalGrepOutput {
  stdout: string
  code: 0 | 1
  ranked?: string[]
}

function supported(o: LocalGrepOptions): boolean {
  if (o.fileType || o.multiline) return false
  if (o.contextLines !== undefined || o.afterContext !== undefined || o.beforeContext !== undefined) return false
  return !process.env.RIPGREP_CONFIG_PATH
}

function searchableBytes(buf: Buffer): Buffer {
  const le = buf[0] === 0xff && buf[1] === 0xfe
  if (!le && !(buf[0] === 0xfe && buf[1] === 0xff)) return buf
  try {
    return Buffer.from(new TextDecoder(le ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(buf))
  } catch {
    throw new WalkAbort()
  }
}

interface Search {
  bytes: number
  deadline: number
  scratch?: Buffer
  needle?: Buffer
  wholeText: boolean
  longestLine: number
  recordsLeft: number
  emitFile(file: string, mtime: number): void
  emit(record: string): void
}

/** Scan one line at a time. Splitting a 4 MiB file of short lines up front
 * can allocate millions of array entries before testing the first line. */
function searchFile(o: LocalGrepOptions, re: RegExp, file: string, withName: boolean, search: Search): void {
  if (performance.now() > search.deadline) throw new WalkBudgetExceeded('time')
  const { bytes, mtime } = readWithinBudget(file, search.bytes, search.scratch)
  search.bytes -= bytes.length
  const buf = searchableBytes(bytes)
  if (search.needle && !buf.includes(search.needle)) return
  const bom = buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  const exact = !bom && !buf.includes(0) && isUtf8(buf)
  if (search.wholeText) {
    if (!search.needle && !re.test(buf.toString('utf8'))) return
    if (!exact) throw new WalkAbort()
    return search.emitFile(file, mtime)
  }
  const text = buf.toString('utf8')
  let count = 0
  let number = 0
  const prefix = withName ? file + ':' : ''
  for (let start = 0; start < text.length;) {
    const end = text.indexOf('\n', start)
    const line = text.slice(start, end < 0 ? text.length : end)
    start = end < 0 ? text.length : end + 1
    if ((number++ & 1023) === 0 && performance.now() > search.deadline) throw new WalkBudgetExceeded('time')
    if (line.length > search.longestLine) throw new WalkAbort()
    if (!re.test(line)) continue
    if (!exact) throw new WalkAbort()
    count++
    if (o.outputMode === 'files_with_matches') return search.emitFile(file, mtime)
    if (o.outputMode === 'content') {
      // The column limit counts the line's bytes with its terminator.
      const shown = Buffer.byteLength(line) + (end < 0 ? 0 : 1) > o.maxColumns ? '[Omitted long matching line]' : line
      search.emit(prefix + (o.showLineNumbers ? number + ':' : '') + shown + '\n')
      if (--search.recordsLeft === 0) return
    }
  }
  if (count && o.outputMode === 'count') {
    search.emit(prefix + count + '\n')
    search.recordsLeft--
  }
}

/** What `rg <ripgrepArgs(o)>` prints, or null when ripgrep must run. */
export function localGrep(o: LocalGrepOptions, budget?: WalkBudget): LocalGrepOutput | null
export function localGrep(
  o: LocalGrepOptions, budget: WalkBudget | undefined, denied: DenyPath | undefined, signal?: AbortSignal,
): LocalGrepOutput | null | Promise<LocalGrepOutput | null>
export function localGrep(o: LocalGrepOptions, budget = defaultBudget(), denied?: DenyPath, signal?: AbortSignal) {
  if (!supported(o) || !path.isAbsolute(o.searchPath)) return null
  if (needsLinearRegex(o.pattern)) return null
  const re = lineMatcher(o.pattern, o.caseInsensitive)
  if (!re) return null
  const overrides = Overrides.compile([...o.vcsDirectories.map((d) => `!${d}`), ...o.globs])
  if (!overrides) return null
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(o.searchPath)
  } catch {
    return null
  }
  let stdout = ''
  const filesOnly = o.outputMode === 'files_with_matches'
  const newest = filesOnly && o.fileWindow !== undefined
    ? new NewestFiles(o.fileWindow) : undefined
  function result(): LocalGrepOutput {
    if (!newest) return { stdout, code: stdout ? 0 : 1 }
    const ranked = newest.paths()
    return { stdout, ranked, code: ranked.length ? 0 : 1 }
  }
  let remaining = MAX_GREP_BYTES
  const literal = isLiteral(re)
  const search: Search = {
    deadline: budget.deadline,
    needle: literal && !re.ignoreCase ? Buffer.from(re.source) : undefined,
    scratch: stat.isDirectory() ? Buffer.allocUnsafe(Math.min(65536, budget.bytes) + 1) : undefined,
    bytes: budget.bytes,
    recordsLeft: o.contentLimit || Infinity,
    wholeText: filesOnly && literal,
    longestLine: longestTestedLine(o.pattern),
    emitFile(file, mtime) {
      if (!newest) return search.emit(file + '\n')
      remaining -= Buffer.byteLength(file) + 1
      if (remaining < 0) throw new WalkAbort()
      newest.add(file, mtime)
    },
    emit(record) {
      remaining -= Buffer.byteLength(record)
      if (remaining < 0) throw new WalkAbort()
      stdout += record
    },
  }
  const pending: string[] = []
  const read = (file: string) => searchFile(o, re, file, !stat.isFile(), search)
  const visit = (file: string) => denied ? pending.push(file) : read(file)
  const finish = () => denied ? checkFiles(pending, denied, signal, budget.deadline, read, result) : result()
  try {
    if (stat.isFile()) {
      // An explicit file is searched whatever the ignore files say; globs and
      // a VCS path segment are left to ripgrep.
      const segs = o.searchPath.split(/[\\/]/)
      if (o.globs.length || segs.some((s) => o.vcsDirectories.includes(s))) return null
      visit(o.searchPath)
      return finish()
    }
    if (!stat.isDirectory()) return null
    const ctx = ignoreContext(o.searchPath)
    if (!ctx) return null
    const chain: DirRules[] = [...ctx.parents]
    const skipDirs = excludedSubtrees(o.globs)
    const done = walk(o.searchPath, budget, {
      route: JSON.stringify(o.globs),
      sortByPath: !filesOnly,
      retryBeforeSpawn: true,
      enter: (abs, rel, names) => {
        if (rel && names.includes('.git')) throw new WalkAbort()
        const r = dirRules(abs, ctx.useGit, names)
        if (!r) throw new WalkAbort()
        chain.push(r)
      },
      leave: () => void chain.pop(),
      dir: (abs) => {
        if (skipDirs.length && skipDirs.includes(path.basename(abs))) return false
        const ov = overrides.verdict(cwdRel(abs), true)
        if (ov) return ov === 'whitelist'
        return ignoreVerdict(chain, ctx, abs, true) !== 'ignore'
      },
      file: (abs) => {
        const ov = overrides.verdict(cwdRel(abs), false)
        if (ov === 'ignore' || (ov === null && ignoreVerdict(chain, ctx, abs, false) === 'ignore')) return
        visit(abs)
        if (search.recordsLeft === 0) return 'stop'
        if (performance.now() > budget.deadline) throw new WalkBudgetExceeded('time')
      },
    })
    return done ? finish() : null
  } catch (err) {
    if (err instanceof WalkAbort) return null
    throw err
  }
}
