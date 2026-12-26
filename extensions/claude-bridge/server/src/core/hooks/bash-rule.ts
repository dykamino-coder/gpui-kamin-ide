// A hook's `if: Bash(...)`, as Claude Code reads it (code.claude.com/docs/en/hooks,
// "if"; the same answers came from CLI 2.1.177). The rule holds for a call when it
// accepts any of its commands. A command it cannot take apart runs the hook.
// `$(...)`, backticks and variables are such a command for a rule that says more
// than a command's name (`git push *`). A rule that is only a name (`rm *`) looks
// inside them instead: `echo $(rm a)` runs, `echo $(date)` does not.
import { simpleShellCommands } from './bash-commands'
import { legacyPrefix, wildcardMatches } from './wildcard-rule'

/** Stands in a command for text that is known only when the shell runs it. */
const UNKNOWN = '\u0001'

const namesOnlyACommand = (rule: string): boolean => /^[^\s*?\\:]+(?: \*|:\*)$/.test(rule)

/** The end of `$(` whose text starts at `from`: the index of its `)`, or -1. */
function substitutionEnd(command: string, from: number): number {
  let depth = 1
  let quote = ''
  for (let i = from; i < command.length; i++) {
    const ch = command[i]!
    if (ch === '\\' && quote !== "'") i++
    else if (quote) quote = ch === quote ? '' : quote
    else if (ch === "'" || ch === '"') quote = ch
    else if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return i
  }
  return -1
}

/** `command` with each substitution and variable replaced by UNKNOWN, and the
 *  commands the substitutions run. Null: not taken apart here. */
function openSubstitutions(command: string): { outer: string; inner: string[] } | null {
  const inner: string[] = []
  let outer = ''
  let double = false
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (ch === '\\') {
      outer += command.slice(i, ++i + 1)
    } else if (ch === "'" && !double) {
      const end = command.indexOf("'", i + 1)
      if (end === -1) return null
      outer += command.slice(i, end + 1)
      i = end
    } else if (ch === '`') {
      let end = i + 1
      while (end < command.length && command[end] !== '`') end += command[end] === '\\' ? 2 : 1
      if (end >= command.length) return null
      inner.push(command.slice(i + 1, end).replace(/\\([`$\\])/g, '$1'))
      outer += UNKNOWN
      i = end
    } else if (command.startsWith('$(', i)) {
      const end = command[i + 2] === '(' ? -1 : substitutionEnd(command, i + 2)
      if (end === -1) return null
      inner.push(command.slice(i + 2, end))
      outer += UNKNOWN
      i = end
    } else {
      const variable = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})/.exec(command.slice(i))
      if (ch === '"') double = !double
      outer += variable ? UNKNOWN : ch
      if (variable) i += variable[0].length - 1
    }
  }
  return { outer, inner }
}

function accepts(rule: string, commands: string[]): boolean {
  const prefix = legacyPrefix(rule)
  return commands.some((candidate) => {
    if (prefix !== null) {
      return (
        candidate === prefix ||
        candidate.startsWith(`${prefix} `) ||
        candidate === `xargs ${prefix}` ||
        candidate.startsWith(`xargs ${prefix} `)
      )
    }
    return wildcardMatches(rule, candidate, false, true) || wildcardMatches(`xargs ${rule}`, candidate, false, true)
  })
}

export function bashRuleMatches(rule: string, command: string, home?: string): boolean {
  const commands = simpleShellCommands(command, home)
  if (commands?.length) return accepts(rule, commands)
  if (commands || !namesOnlyACommand(rule)) return true
  const opened = openSubstitutions(command)
  const outer = opened && simpleShellCommands(opened.outer, home)
  // Which program runs is not known, or the rest is not a list of commands.
  if (!opened || !outer || outer.some((candidate) => candidate.startsWith(UNKNOWN))) return true
  return accepts(rule, outer) || opened.inner.some((text) => text.trim() !== '' && bashRuleMatches(rule, text, home))
}
