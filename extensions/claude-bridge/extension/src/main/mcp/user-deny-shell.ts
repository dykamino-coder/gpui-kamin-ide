// Splits Bash and PowerShell compound commands into individual executable
// subcommands (respecting quotes, operators `&&`, `||`, `;`, `|`, `&`,
// newlines, subshells, and `$(...)` / backtick command substitutions) so
// `permissions.deny` rules cannot be bypassed via command chaining.

function findBalancedParen(text: string, openIndex: number): number {
  let depth = 0
  let inSingle = false
  let inDouble = false
  for (let i = openIndex; i < text.length; i++) {
    const ch = text[i]!
    if (!inSingle && ch === '\\' && i + 1 < text.length) {
      i++
      continue
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle
      continue
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble
      continue
    }
    if (inSingle || inDouble) continue
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function findClosingBacktick(text: string, openIndex: number): number {
  for (let i = openIndex + 1; i < text.length; i++) {
    if (text[i] === '\\' && i + 1 < text.length) {
      i++
      continue
    }
    if (text[i] === '`') return i
  }
  return -1
}

function stripLeadingWrappers(segment: string): string {
  let cur = segment.trim()
  while (cur.startsWith('(') || cur.startsWith('{') || cur.startsWith('!')) {
    cur = cur.slice(1).trimStart()
  }
  while (cur.endsWith(')') || cur.endsWith('}')) {
    cur = cur.slice(0, -1).trimEnd()
  }
  // Strip leading POSIX env assignments like `FOO=1 BAR="x" cmd ...`.
  const envPrefix = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S+)\s+)+/
  return cur.replace(envPrefix, '').trim()
}

/** Extract every simple command from a compound Bash/PowerShell command string. */
export function extractShellSubcommands(command: string, depth = 0): string[] {
  if (depth > 8) return [command.trim()].filter(Boolean)
  const out: string[] = []
  let current = ''
  let inSingle = false
  let inDouble = false

  const flush = () => {
    const trimmed = current.trim()
    current = ''
    if (!trimmed) return
    out.push(trimmed)
    const stripped = stripLeadingWrappers(trimmed)
    if (stripped && stripped !== trimmed) out.push(stripped)
  }

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (!inSingle && ch === '\\' && i + 1 < command.length) {
      current += ch + command[i + 1]!
      i++
      continue
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle
      current += ch
      continue
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble
      current += ch
      continue
    }
    if (!inSingle && ch === '$' && command[i + 1] === '(') {
      const close = findBalancedParen(command, i + 1)
      if (close !== -1) {
        const inner = command.slice(i + 2, close)
        out.push(...extractShellSubcommands(inner, depth + 1))
        current += command.slice(i, close + 1)
        i = close
        continue
      }
    }
    if (!inSingle && ch === '`') {
      const close = findClosingBacktick(command, i)
      if (close !== -1) {
        const inner = command.slice(i + 1, close)
        out.push(...extractShellSubcommands(inner, depth + 1))
        current += command.slice(i, close + 1)
        i = close
        continue
      }
    }
    if (inSingle || inDouble) {
      current += ch
      continue
    }
    if (
      (ch === '&' && command[i + 1] === '&') ||
      (ch === '|' && (command[i + 1] === '|' || command[i + 1] === '&'))
    ) {
      flush()
      i++
      continue
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '\n' || ch === '\r') {
      flush()
      continue
    }
    current += ch
  }
  flush()
  return out
}

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

function shellGlobToRegex(pattern: string, ignoreCase: boolean): RegExp {
  let out = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!
    if (ch === '\\' && i + 1 < pattern.length) out += escapeRegex(pattern[++i]!)
    else if (ch === '*') out += '.*'
    else if (ch === '?') out += '.'
    else out += escapeRegex(ch)
  }
  // Match Claude Code's wildcard rule: a single trailing ` *` also matches the bare command.
  const stars = (pattern.match(/(?<!\\)\*/g) ?? []).length
  if (out.endsWith(' .*') && stars === 1) out = out.slice(0, -3) + '(?:\\s.*)?'
  return new RegExp(out + '$', ignoreCase ? 'i' : '')
}

function singleShellMatches(specifier: string, candidate: string, ignoreCase: boolean): boolean {
  const cmd = candidate.trim()
  const rule = specifier.trim()
  if (!rule || !cmd) return false
  if (rule.endsWith(':*')) {
    const prefix = rule.slice(0, -2)
    const cmpCmd = ignoreCase ? cmd.toLowerCase() : cmd
    const cmpPrefix = ignoreCase ? prefix.toLowerCase() : prefix
    return (
      cmpCmd === cmpPrefix ||
      cmpCmd.startsWith(cmpPrefix + ' ') ||
      cmpCmd.startsWith(cmpPrefix + '\t') ||
      cmpCmd.startsWith(cmpPrefix + '\n')
    )
  }
  return shellGlobToRegex(rule, ignoreCase).test(cmd)
}

/** Match a Bash/PowerShell deny specifier against a full or compound command. */
export function shellCommandMatchesRule(specifier: string, command: string, ignoreCase = false): boolean {
  if (singleShellMatches(specifier, command, ignoreCase)) return true
  for (const sub of extractShellSubcommands(command)) {
    if (singleShellMatches(specifier, sub, ignoreCase)) return true
  }
  return false
}
