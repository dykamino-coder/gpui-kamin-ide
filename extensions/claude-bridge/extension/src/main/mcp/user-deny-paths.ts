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

/** Absolute POSIX-form path of `p`, resolving `~/` against home and relative paths against `base`. */
export function resolveTarget(p: string, base: string | undefined, homeDir: string): string {
  const expanded = p === '~' || p.startsWith('~/') || p.startsWith('~\\') ? homeDir + p.slice(1) : p
  return path.posix.resolve(base ? normalizePath(base) : '/', normalizePath(expanded))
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
  const rel = relativeTo(root, target, ctx.ignoreCase)
  if (rel === null) return false
  pattern = pattern.replace(/\/+$/, '')
  if (pattern === '') return true
  // Bare names match at any depth; deny rules also read `dir/**` at any depth.
  const anyDepth = !anchored && (!pattern.includes('/') || /^[^/]+\/\*\*$/.test(pattern))
  return matchesPathOrAncestor(pathGlobRegex(anyDepth ? `**/${pattern}` : pattern, ctx.ignoreCase), rel)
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
