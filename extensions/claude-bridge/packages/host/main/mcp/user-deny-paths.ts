// Path patterns of Claude Code `Read(...)`/`Edit(...)` rules (gitignore
// syntax): `//abs`, `~/home`, `/settings-source`, `./cwd` and bare relative
// patterns. Paths are compared in POSIX form (`C:\a` -> `/c/a`).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface PathRuleContext {
  cwd?: string
  homeDir: string
  /** Directory a `/path` pattern anchors at: the settings file's source. */
  anchorDir?: string
  ignoreCase: boolean
  searchRoots?: ReadonlyMap<string, string | null>
}

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/
const GLOB_CHARS = /[*?[]/

/** A drive path (`C:\a`), or a device or UNC path (`\\?\C:\a`, `\\server\share`). */
export function isWindowsPath(p: string | undefined): boolean {
  return p !== undefined && (WINDOWS_DRIVE.test(p) || p.startsWith('\\\\'))
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', os.hostname().toLowerCase()])

/**
 * The drive path a Windows device or UNC spelling of a local file stands for:
 * `\\?\C:\a`, `\\.\C:\a`, `\\?\UNC\localhost\c$\a` and `\\localhost\c$\a`
 * (also `127.0.0.1`, `::1` and this machine's name) all open `C:\a`.
 * Other shares and volume GUID paths are left as written.
 */
export function localWindowsPath(p: string): string {
  let s = p.replaceAll('/', '\\')
  if (/^\\\\[?.]\\/.test(s)) {
    s = s.slice(4)
    if (/^UNC\\/i.test(s)) s = `\\\\${s.slice(4)}`
  }
  const unc = /^\\\\([^\\]+)\\([A-Za-z])\$(?=\\|$)(.*)$/.exec(s)
  if (unc && LOCAL_HOSTS.has(unc[1]!.toLowerCase())) s = `${unc[2]}:${unc[3] || '\\'}`
  return WINDOWS_DRIVE.test(s) || /^[A-Za-z]:$/.test(s) ? s : p
}

/** Normalize slashes and Windows drive letters (`C:\a` -> `/c/a`). */
export function normalizePath(p: string): string {
  const slashed = p.replaceAll('\\', '/')
  return WINDOWS_DRIVE.test(p) ? `/${slashed[0]!.toLowerCase()}${slashed.slice(2)}` : slashed
}

/** The name Windows opens for one path segment: trailing dots and spaces are
 *  dropped and `name:stream:$DATA` is the file `name` itself. */
function windowsSegment(segment: string): string {
  if (segment === '' || segment === '.' || segment === '..') return segment
  const colon = segment.indexOf(':')
  const name = (colon === -1 ? segment : segment.slice(0, colon)).replace(/[. ]+$/, '')
  return name === '' ? '.' : name
}

/** Absolute POSIX-form path of `p` as the file system names it: `~/` against
 *  home, relative paths against `base`, and with Windows file-name rules. */
export function resolveTarget(p: string, base: string | undefined, homeDir: string, windowsNames = false): string {
  const expanded = p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? homeDir + p.slice(1) : p
  const clean = (q: string) => (windowsNames ? q.split('/').map(windowsSegment).join('/') : q)
  const local = (q: string) => (windowsNames ? localWindowsPath(q) : q)
  return path.posix.resolve(base ? clean(normalizePath(local(base))) : '/', clean(normalizePath(local(expanded))))
}

/** Native spelling of a POSIX-form path (`/c/a` -> `c:/a` on Windows). */
function nativePath(posixPath: string): string {
  return process.platform === 'win32' && /^\/[a-z](\/|$)/i.test(posixPath)
    ? `${posixPath[1]}:${posixPath.slice(2) || '/'}`
    : posixPath
}

/** What the OS resolves a path to: symlinks, junctions and 8.3 short names of
 *  its longest existing prefix, followed by the part that does not exist yet. */
function* prefixes(posixPath: string): Generator<string, string | null, string | undefined> {
  const tail: string[] = []
  let current = nativePath(posixPath)
  for (let guard = 0; guard < 256; guard++) {
    const resolved = yield current
    if (resolved) {
      const real = normalizePath(resolved)
      return tail.length > 0 ? path.posix.join(real, ...tail) : real
    }
    const parent = path.dirname(current)
    if (parent === current) break
    tail.unshift(path.basename(current))
    current = parent
  }
  return null
}

export function realTarget(posixPath: string): string | null {
  const lookup = prefixes(posixPath)
  let step = lookup.next()
  while (!step.done) {
    let name: string | undefined
    try { name = fs.realpathSync.native(step.value) } catch { /* try the parent */ }
    step = lookup.next(name)
  }
  return step.value
}

export async function searchTarget(posixPath: string): Promise<string | null> {
  const lookup = prefixes(posixPath)
  let step = lookup.next()
  while (!step.done) step = lookup.next(await fs.promises.realpath(step.value).catch(() => undefined))
  return step.value
}

/** Every spelling a rule must be tested against: the lexical path and the one the OS opens. */
export function targetSpellings(p: string, base: string | undefined, homeDir: string, windowsNames: boolean): string[] {
  const lexical = resolveTarget(p, base, homeDir, windowsNames)
  const real = realTarget(lexical)
  return real && real !== lexical ? [lexical, real] : [lexical]
}

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

/** gitignore-style glob: `*`/`?` stay inside one segment, `**` crosses directories. */
export function pathGlobRegex(pattern: string, ignoreCase: boolean): RegExp {
  let out = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '\\' && i + 1 < pattern.length) {
      out += escapeRegex(pattern[++i]!)
    } else if (pattern.startsWith('**/', i)) {
      out += '(?:.*/)?'
      i += 2
    } else if (pattern.slice(i) === '/**') {
      out += '(?:/.*)?'
      i += 2
    } else if (pattern.startsWith('**', i)) {
      out += '.*'
      i += 1
    } else if (ch === '*') {
      out += '[^/]*'
    } else if (ch === '?') {
      out += '[^/]'
    } else {
      out += escapeRegex(ch)
    }
  }
  return new RegExp(`${out}$`, ignoreCase ? 'i' : '')
}

function relativeTo(root: string, target: string, ignoreCase: boolean): string | null {
  const base = root.replace(/\/+$/, '')
  const fold = (s: string) => (ignoreCase ? s.toLowerCase() : s)
  if (base === '') return target.replace(/^\/+/, '')
  if (fold(target) === fold(base)) return ''
  return fold(target).startsWith(`${fold(base)}/`) ? target.slice(base.length + 1) : null
}

/** How a rule covers a path: the path itself, or a directory above it (or `dir/**`). */
export type PathCover = 'file' | 'directory'

/** gitignore: a matching directory covers everything below it, so test every ancestor too. */
function matchesPathOrAncestor(re: RegExp, rel: string, wholeDirectory: boolean): PathCover | null {
  const segments = rel === '' ? [''] : rel.split('/')
  for (let k = 1; k <= segments.length; k++) {
    if (re.test(segments.slice(0, k).join('/'))) return k === segments.length && !wholeDirectory ? 'file' : 'directory'
  }
  return null
}

export function ruleParts(specifier: string, ctx: Pick<PathRuleContext, 'cwd' | 'anchorDir' | 'homeDir'>) {
  const rule = specifier.trim().replaceAll('\\', '/')
  const parts = (base: string | undefined, start: number) => ({
    root: base ? normalizePath(base) : undefined,
    pattern: rule.slice(start).replace(/\/+$/, ''),
    anchored: start > 0,
  })
  if (rule.startsWith('//')) return parts('/', 2)
  if (rule === '~' || rule.startsWith('~/')) return parts(ctx.homeDir, 2)
  if (rule.startsWith('/')) return parts(ctx.anchorDir ?? ctx.cwd, 1)
  return parts(ctx.cwd, rule.startsWith('./') ? 2 : 0)
}

/** How a Read/Edit path specifier covers `target`, or null. */
export function pathSpecifierCovers(specifier: string, target: string, ctx: PathRuleContext): PathCover | null {
  const rule = specifier.trim().replaceAll('\\', '/')
  if (!rule || rule.startsWith('!')) return null
  if (isWindowsPath(specifier.trim())) {
    const native = normalizePath(localWindowsPath(specifier.trim())).slice(1)
    return matchesPathOrAncestor(pathGlobRegex(native, ctx.ignoreCase), target.slice(1), native.endsWith('/**'))
  }
  const { root, pattern, anchored } = ruleParts(rule, ctx)
  if (root === undefined) return null
  // Bare names match at any depth (gitignore); deny rules also read a bare `dir/**` at any depth.
  const anyDepth = !anchored && (!pattern.includes('/') || /^[^/]+\/\*\*$/.test(pattern))
  const re = pattern === '' ? null : pathGlobRegex(anyDepth ? `**/${pattern}` : pattern, ctx.ignoreCase)
  // The root may itself be reached through a link or a short name.
  const rootReal = ctx.searchRoots ? ctx.searchRoots.get(root) : realRoot(root)
  for (const base of rootReal && rootReal !== root ? [root, rootReal] : [root]) {
    const rel = relativeTo(base, target, ctx.ignoreCase)
    if (rel === null) continue
    if (re === null) return 'directory'
    const cover = matchesPathOrAncestor(re, rel, pattern.endsWith('/**'))
    if (cover) return cover
  }
  return null
}

const realRoots = new Map<string, string | null>()

function realRoot(root: string): string | null {
  if (!realRoots.has(root)) {
    if (realRoots.size > 256) realRoots.clear()
    realRoots.set(root, realTarget(root))
  }
  return realRoots.get(root) ?? null
}

/** A shell argument with a glob in its last segment names the files it expands to.
 *  Without `dotNames`, a leading wildcard skips dot files, as bash does. */
export function expandShellGlob(target: string, ignoreCase: boolean, dotNames = true): string[] {
  const dir = path.posix.dirname(target)
  const base = path.posix.basename(target)
  if (!GLOB_CHARS.test(base) || GLOB_CHARS.test(dir)) return [target]
  const nativeDir =
    /^\/[a-z](\/|$)/i.test(dir) && process.platform === 'win32' ? `${dir[1]}:${dir.slice(2) || '/'}` : dir
  try {
    const re = pathGlobRegex(base, ignoreCase)
    const names = fs
      .readdirSync(nativeDir)
      .filter((name) => re.test(name) && (dotNames || !name.startsWith('.') || base.startsWith('.')))
    return [target, ...names.map((name) => path.posix.join(dir, name))]
  } catch {
    return [target]
  }
}
