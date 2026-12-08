// Path patterns of Claude Code `Read(...)`/`Edit(...)` rules (gitignore
// syntax): `//abs`, `~/home`, `/settings-source`, `./cwd` and bare relative
// patterns. Paths are compared in POSIX form (`C:\a` -> `/c/a`).

import fs from 'node:fs'
import path from 'node:path'

export interface PathRuleContext {
  cwd?: string
  homeDir: string
  /** Directory a `/path` pattern anchors at: the settings file's source. */
  anchorDir?: string
  ignoreCase: boolean
}

const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/
const GLOB_CHARS = /[*?[]/

export function isWindowsPath(p: string | undefined): boolean {
  return p !== undefined && WINDOWS_DRIVE.test(p)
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
  return path.posix.resolve(base ? clean(normalizePath(base)) : '/', clean(normalizePath(expanded)))
}

/** Native spelling of a POSIX-form path (`/c/a` -> `c:/a` on Windows). */
function nativePath(posixPath: string): string {
  return process.platform === 'win32' && /^\/[a-z](\/|$)/i.test(posixPath)
    ? `${posixPath[1]}:${posixPath.slice(2) || '/'}`
    : posixPath
}

/** What the OS resolves a path to: symlinks, junctions and 8.3 short names of
 *  its longest existing prefix, followed by the part that does not exist yet. */
export function realTarget(posixPath: string): string | null {
  const tail: string[] = []
  let current = nativePath(posixPath)
  for (let guard = 0; guard < 256; guard++) {
    try {
      const real = normalizePath(fs.realpathSync.native(current))
      return tail.length > 0 ? path.posix.join(real, ...tail) : real
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return null
      tail.unshift(path.basename(current))
      current = parent
    }
  }
  return null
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

/** gitignore: a matching directory covers everything below it, so test every ancestor too. */
function matchesPathOrAncestor(re: RegExp, rel: string): boolean {
  const segments = rel === '' ? [''] : rel.split('/')
  for (let k = 1; k <= segments.length; k++) {
    if (re.test(segments.slice(0, k).join('/'))) return true
  }
  return false
}

/** Does a Read/Edit path specifier cover `target` (absolute, POSIX form)? */
export function pathSpecifierMatches(specifier: string, target: string, ctx: PathRuleContext): boolean {
  const rule = specifier.trim().replaceAll('\\', '/')
  if (!rule || rule.startsWith('!')) return false
  if (isWindowsPath(specifier.trim())) {
    return matchesPathOrAncestor(
      pathGlobRegex(normalizePath(specifier.trim()).slice(1), ctx.ignoreCase),
      target.slice(1),
    )
  }
  let root: string | undefined = ctx.cwd ? normalizePath(ctx.cwd) : undefined
  let pattern = rule
  let anchored = false
  if (rule.startsWith('//')) {
    root = '/'
    pattern = rule.slice(2)
    anchored = true
  } else if (rule === '~' || rule.startsWith('~/')) {
    root = normalizePath(ctx.homeDir)
    pattern = rule.slice(2)
    anchored = true
  } else if (rule.startsWith('/')) {
    const anchor = ctx.anchorDir ?? ctx.cwd
    root = anchor ? normalizePath(anchor) : undefined
    pattern = rule.slice(1)
    anchored = true
  } else if (rule.startsWith('./')) {
    // Same row as a bare pattern in Claude Code's table; read as the stricter bare form.
    pattern = rule.slice(2)
  }
  if (root === undefined) return false
  pattern = pattern.replace(/\/+$/, '')
  // Bare names match at any depth; deny rules also read `dir/**` at any depth.
  const anyDepth = !anchored && (!pattern.includes('/') || /^[^/]+\/\*\*$/.test(pattern))
  const re = pattern === '' ? null : pathGlobRegex(anyDepth ? `**/${pattern}` : pattern, ctx.ignoreCase)
  // The root may itself be reached through a link or a short name.
  const rootReal = realRoot(root)
  for (const base of rootReal && rootReal !== root ? [root, rootReal] : [root]) {
    const rel = relativeTo(base, target, ctx.ignoreCase)
    if (rel !== null && (re === null || matchesPathOrAncestor(re, rel))) return true
  }
  return false
}

const realRoots = new Map<string, string | null>()

function realRoot(root: string): string | null {
  if (!realRoots.has(root)) {
    if (realRoots.size > 256) realRoots.clear()
    realRoots.set(root, realTarget(root))
  }
  return realRoots.get(root) ?? null
}

/** A shell argument with a glob in its last segment names the files it expands to. */
export function expandShellGlob(target: string, ignoreCase: boolean): string[] {
  const dir = path.posix.dirname(target)
  const base = path.posix.basename(target)
  if (!GLOB_CHARS.test(base) || GLOB_CHARS.test(dir)) return [target]
  const nativeDir =
    /^\/[a-z](\/|$)/i.test(dir) && process.platform === 'win32' ? `${dir[1]}:${dir.slice(2) || '/'}` : dir
  try {
    const re = pathGlobRegex(base, ignoreCase)
    const names = fs.readdirSync(nativeDir).filter((name) => re.test(name))
    return [target, ...names.map((name) => path.posix.join(dir, name))]
  } catch {
    return [target]
  }
}
