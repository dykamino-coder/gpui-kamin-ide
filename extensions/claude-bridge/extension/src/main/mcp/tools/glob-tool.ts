// File listing of the Glob tool. ripgrep walks the tree on all cores and
// matches the pattern in Rust, as native Glob does, and the newest paths are
// picked from our own stat pass: native asks ripgrep for `--sort=modified`,
// which makes the walk single-threaded and was 2x (Linux) to 8x (Windows)
// slower on the same trees. Without ripgrep, fast-glob walks in-process with
// the same pattern meaning. The literal import keeps the fallback bundled.
import { GLOB_LIST_LIMIT as MAX_GLOB_LISTED } from '@kamin/bridge-contracts/file-tool-contract'
import { addAbortSignal, type Readable } from 'node:stream'
import { searchDirectories, watchSearch } from '@kamin/bridge-host/main/mcp/tools/search-progress'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { VCS_DIRECTORIES } from '@kamin/bridge-host/main/mcp/tools/fs-shared'
import { ripgrepPath } from '@kamin/bridge-host/main/mcp/tools/ripgrep-path'
import { localGlobFiles } from '@kamin/bridge-host/main/mcp/tools/local-search/local-glob'
import { warmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'
import { GlobOutput, GLOB_BYTES } from '@kamin/bridge-host/main/mcp/tools/glob-output'

const GLOB_TIMEOUT_MS = 540_000

/** Paths listed before the newest are chosen; a broader pattern is reported
 *  as capped instead of being stat'ed without bound. */
export { MAX_GLOB_LISTED }

/** Never listed unless the pattern or path names them: VCS internals and
 *  installed dependencies, which bury a project's own files. */
const SKIPPED_DIRECTORIES = [...VCS_DIRECTORIES, 'node_modules']

export interface GlobQuery {
  /** Directory the pattern is matched under. */
  base: string
  /** Pattern relative to `base`, in ripgrep (gitignore) syntax. */
  pattern: string
  /** Directory names excluded from the walk. */
  skipped: string[]
}

const GLOB_CHARS = /[*?[\]{}!]/

/** Normalises a model pattern. A literal leading part of an absolute or
 *  `../` pattern becomes the base, and the rest is anchored to it, so
 *  `/repo/src/*.ts` means what it says rather than matching nothing. A
 *  pattern without `/` matches at any depth (ripgrep and native Glob meaning). */
export function globQuery(rawPattern: string, base: string, platform: NodeJS.Platform = process.platform): GlobQuery {
  let pattern = platform === 'win32' ? rawPattern.replace(/\\/g, '/') : rawPattern
  while (pattern.startsWith('./')) pattern = pattern.slice(2)
  const absolute = pattern.startsWith('/') || /^[a-zA-Z]:\//.test(pattern)
  if (absolute || pattern.startsWith('../')) {
    const segments = pattern.split('/')
    let i = 0
    while (i < segments.length - 1 && !GLOB_CHARS.test(segments[i]!)) i++
    let prefix = segments.slice(0, i).join('/')
    if (prefix === '') prefix = '/'
    else if (/^[a-zA-Z]:$/.test(prefix)) prefix += '/'
    base = path.resolve(base, prefix)
    pattern = '/' + segments.slice(i).join('/')
  }
  const named = `${base}/${pattern}`.replace(/\\/g, '/')
  const segments = named.split('/')
  const skipped = SKIPPED_DIRECTORIES.filter((d) => !segments.includes(d))
  return { base, pattern, skipped }
}

export interface Listing {
  files: string[]
  capped: boolean
}

/** Arguments of the ripgrep listing (exported for tests). */
export function ripgrepListArgs(q: GlobQuery): string[] {
  const args = ['--files', '--null', '--hidden', '--no-ignore', '--no-config', '--follow', '--glob', q.pattern]
  for (const d of q.skipped) args.push('--glob', `!${d}`)
  args.push('--', q.base)
  return args
}

function listWithRipgrep(rg: string, q: GlobQuery, limit: number, signal?: AbortSignal, onProgress?: () => void): Promise<Listing> {
  return new Promise<Listing>((resolve, reject) => {
    // ripgrep matches a glob with a `/` against the path relative to its
    // working directory, so the walk starts from the base itself.
    const child = spawn(rg, ripgrepListArgs(q), { cwd: q.base, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal })
    watchSearch(child, onProgress)
    const output = new GlobOutput(limit)
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('Glob search timed out'))
    }, GLOB_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      if (output.capped) return
      output.append(chunk)
      if (output.capped) child.kill('SIGKILL')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8', 0, 4096 - stderr.length)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      // 1: nothing matched. 2: some entries were unreadable; the rest is valid.
      if (output.capped || code === 0 || code === 1 || (code === 2 && output.files.length)) resolve(output.result())
      else reject(new Error(stderr.trim() || `rg --files exited with code ${code}`))
    })
  })
}

async function listWithFastGlob(q: GlobQuery, limit: number, signal?: AbortSignal, onProgress?: () => void): Promise<Listing> {
  const anchored = q.pattern.startsWith('/')
  const pattern = anchored ? q.pattern.slice(1) : q.pattern.includes('/') ? q.pattern : `**/${q.pattern}`
  const files: string[] = []
  let capped = false
  let bytes = 0
  const { default: fg } = await import('fast-glob')
  signal?.throwIfAborted()
  const stream = fg.stream(pattern, {
    cwd: q.base,
    absolute: true,
    dot: true,
    onlyFiles: true,
    fs: searchDirectories(signal, onProgress),
    followSymbolicLinks: true,
    ignore: q.skipped.map((d) => `**/${d}/**`),
  })
  if (signal) addAbortSignal(signal, stream as Readable)
  for await (const entry of stream) {
    signal?.throwIfAborted()
    onProgress?.()
    const file = entry as string
    bytes += Buffer.byteLength(file) + 1
    if (files.length >= limit || bytes > GLOB_BYTES) {
      capped = true
      break
    }
    files.push(file)
  }
  if (capped) (stream as unknown as { destroy?: () => void }).destroy?.()
  return { files, capped }
}

/** The listing from the host's search process (warm-search.ts), or null. */
async function listWarm(q: GlobQuery, limit: number, signal?: AbortSignal, onProgress?: () => void): Promise<Listing | null> {
  const warm = await warmSearch().run(ripgrepListArgs(q), { cwd: q.base, timeoutMs: GLOB_TIMEOUT_MS, maxBytes: GLOB_BYTES, maxRecords: limit, signal, onProgress })
  signal?.throwIfAborted()
  if (!warm) return null
  if (warm.timedOut) throw new Error('Glob search timed out')
  if (!warm.truncated && warm.code > 1 && !warm.stdout.length) return null
  const output = new GlobOutput(limit)
  output.append(warm.stdout)
  return output.result(warm.truncated)
}

/** Lists the files matching `q`: a small tree in-process with ripgrep's file
 *  set, then the host's search process, otherwise ripgrep when available and
 *  fast-glob without it. */
export async function listGlob(q: GlobQuery, limit = MAX_GLOB_LISTED, signal?: AbortSignal, onProgress?: () => void): Promise<Listing> {
  signal?.throwIfAborted()
  const local = localGlobFiles(q)
  if (local) return local.length > limit ? { files: local.slice(0, limit), capped: true } : { files: local, capped: false }
  const warm = await listWarm(q, limit, signal, onProgress)
  if (warm) return warm
  const rg = await ripgrepPath()
  signal?.throwIfAborted()
  if (rg) return listWithRipgrep(rg, q, limit, signal, onProgress)
  const deadline = AbortSignal.timeout(GLOB_TIMEOUT_MS)
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    const result = await listWithFastGlob(q, limit, active, onProgress)
    active.throwIfAborted()
    return result
  } catch (error) {
    signal?.throwIfAborted()
    if (deadline.aborted) throw new Error('Glob search timed out')
    throw error
  }
}
