// Argument patterns of Claude Code permission rules (`Bash(git *)`,
// `Edit(src/**)`), evaluated against a tool input. The CLI evaluates a hook's
// `if` with the matcher of the native tool; for the Bridge tool that replaces
// it (`mcp__user-tools__Bash`) the CLI has no matcher and the condition never
// holds (INC-2026-0107). The matchers model CLI 2.1.322 as sampled; remaining
// parity gaps are recorded in the incident card. This is the wildcard rule;
// bash-rule.ts, powershell-rule.ts and path-rule.ts are built on it.

const ESCAPED_STAR = '\x00ESCAPED_STAR\x00'
const ESCAPED_BACKSLASH = '\x00ESCAPED_BACKSLASH\x00'
const GLOBSTAR = '\x00GLOBSTAR\x00'

/** The CLI's wildcard rule: `*` matches any text, `\*` a literal star, and a
 *  single trailing ` *` also accepts the bare command (`ls *` matches `ls`). */
export function wildcardMatches(rule: string, value: string, ignoreCase = false, collapseSpaces = false): boolean {
  if (rule.includes('\x00')) return false
  const trimmed = rule.trim()
  const pattern = collapseSpaces ? trimmed.replace(/[ \t]+/g, ' ') : trimmed
  const subject = collapseSpaces ? value.replace(/[ \t]+/g, ' ') : value
  let marked = ''
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '\\' && i + 1 < pattern.length) {
      const next = pattern[i + 1]
      if (next === '*') {
        marked += ESCAPED_STAR
        i++
        continue
      }
      if (next === '\\') {
        marked += ESCAPED_BACKSLASH
        i++
        continue
      }
    }
    marked += ch
  }
  let source = marked
    .replace(/[.+?^${}()|[\]\\'"]/g, '\\$&')
    .replace(/\/(?:\*\*\/)+/g, GLOBSTAR)
    .replaceAll('*', '.*')
    .replaceAll(GLOBSTAR, '/(?:.*/)?')
    .replaceAll(ESCAPED_STAR, '\\*')
    .replaceAll(ESCAPED_BACKSLASH, '\\\\')
  const stars = (marked.match(/\*/g) ?? []).length
  if (source.endsWith(' .*') && stars === 1) source = source.slice(0, -3) + '( .*)?'
  return new RegExp(`^${source}$`, 's' + (ignoreCase ? 'i' : '')).test(subject)
}

/** `npm run:*` — the legacy prefix form of a shell rule. */
export function legacyPrefix(rule: string): string | null {
  return rule.match(/^(.+):\*$/)?.[1] ?? null
}
