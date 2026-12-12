import path from 'node:path'
import micromatch from 'micromatch'
import { cwdRel } from './local-search/rg-ignore'
import { parseRgGlobLine, rgGlobMatch } from './local-search/rg-glob'
import { WalkAbort } from './local-search/walk'

/** ripgrep matches a glob without `/` against the file name at any depth. */
export function fastGlobPattern(glob: string): string {
  return glob.includes('/') ? glob.replace(/^\//, '') : `**/${glob}`
}

/** fast-glob separates positives and negatives. An inclusion after an exclusion
 * must instead be decided on each visited directory and file, in rule order. */
export function orderedFilter(globs: string[], root: string) {
  const firstNegative = globs.findIndex((glob) => glob.startsWith('!'))
  if (firstNegative < 0 || !globs.slice(firstNegative + 1).some((glob) => !glob.startsWith('!'))) return null
  // An anchored inclusion with a literal prefix cannot match a sibling
  // subtree. Keep its ancestors visible so their exclusions are still checked.
  const prefixes = globs.filter((glob) => !glob.startsWith('!')).map((glob) => {
    const parts = fastGlobPattern(glob).split('/')
    const firstPattern = parts.findIndex((part) => !/^[\p{L}\p{M}\p{N}_. -]+$/u.test(part))
    return { prefix: parts.slice(0, firstPattern < 0 ? parts.length : firstPattern).join('/'), literal: firstPattern < 0 }
  })
  const narrow = prefixes.every(({ prefix }) => prefix !== '') && path.resolve(root) === process.cwd()
  const rules = globs.map((glob) => {
    const parsed = parseRgGlobLine(glob)
    if (parsed && parsed !== 'skip') {
      const { glob: pattern, bang } = parsed
      let byteRegex: RegExp | undefined
      const matches = (relative: string, directory: boolean): boolean => {
        if (pattern.dirOnly && !directory) return false
        const exact = rgGlobMatch(pattern, relative)
        if (exact !== undefined) return exact
        // Globset's ? and character classes consume UTF-8 bytes. The compiled
        // expression contains only ASCII class ranges and escaped literals.
        byteRegex ??= new RegExp(Buffer.from(pattern.regex.source).toString('latin1'), pattern.regex.flags)
        return byteRegex.test(Buffer.from(relative).toString('latin1'))
      }
      return { include: !bang, matches }
    }
    // Keep fast-glob's matcher for syntax the ripgrep parser cannot represent.
    const include = !glob.startsWith('!')
    const pattern = fastGlobPattern(include ? glob : glob.slice(1))
    const matcher = micromatch.matcher(pattern, { dot: true })
    return { include, matches: (relative: string) => matcher(relative) }
  }).reverse()
  return (file: string, directory: boolean): boolean => {
    let relative: string
    try {
      relative = cwdRel(file)
    } catch (error) {
      if (!(error instanceof WalkAbort)) throw error
      relative = path.relative(root, file).split(path.sep).join('/')
    }
    if (directory && narrow && !prefixes.some(({ prefix, literal }) =>
      prefix.startsWith(relative + '/') || (!literal && (relative === prefix || relative.startsWith(prefix + '/')))
    )) return false
    return rules.find((rule) => rule.matches(relative, directory))?.include ?? directory
  }
}
