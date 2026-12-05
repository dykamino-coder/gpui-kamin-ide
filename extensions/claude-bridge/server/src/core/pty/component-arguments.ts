// Argument substitution of a user command or skill, as Claude Code does it.
//
// Claude Code is the yardstick: an engine without native user commands gets
// the same expanded text Claude's CLI would give its model. Observed in the
// Claude Code CLI 2.1.336 shipped in the Bridge image:
// - arguments are split like a shell line: whitespace separates them, single
//   or double quotes group words and are dropped, a backslash before a
//   non-word character escapes it; a token that already holds `{` or `[`
//   keeps its quotes (JSON-like text stays as written);
// - `$ARGUMENTS[N]` and `$N` are the N-th argument counting from ZERO, so in
//   `/cmd "two words" tail` `$0` is `two words` and `$1` is `tail`; an index
//   with no argument stays literal;
// - the names listed in the header's `arguments` field are the same arguments
//   by position (`$name`); `argument-hint` is menu text only;
// - `$ARGUMENTS` is the whole argument text as typed;
// - `\$` before a placeholder is a literal `$`;
// - a body with no placeholder gets `ARGUMENTS: <text>` appended when the
//   user typed arguments.
// Substituted values are never substituted again.

/** Positional argument names from the header's `arguments` field. */
export function argumentNames(value: unknown): string[] {
  const usable = (name: unknown): name is string =>
    typeof name === 'string' && name.trim() !== '' && !/^\d+$/.test(name)
  if (Array.isArray(value)) return value.filter(usable)
  if (typeof value === 'string') return value.split(/\s+/).filter(usable)
  return []
}

/** The arguments of a command line, split as Claude Code splits them. */
export function splitArguments(text: string): string[] {
  const out: string[] = []
  const line = text.trim()
  let token: string | undefined
  let structured = false
  let at = 0
  while (at < line.length) {
    const ch = line.charAt(at)
    let next = at + 1
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      if (token !== undefined) out.push(token)
      token = undefined
      structured = false
    } else if (ch === "'" || ch === '"') {
      while (next < line.length && line[next] !== ch) next += ch === '"' && line[next] === '\\' ? 2 : 1
      const closed = next < line.length
      token = (token ?? '') + (closed && !structured ? line.slice(at + 1, next) : line.slice(at, next + 1))
      next++
    } else if (ch === '\\' && /\W/.test(line.charAt(next))) {
      if (line[next] !== '\n') token = (token ?? '') + line.charAt(next)
      next++
    } else {
      token = (token ?? '') + ch
      structured ||= ch === '{' || ch === '['
    }
    at = next
  }
  return token === undefined ? out : [...out, token]
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The body with the invocation's arguments filled in. */
export function substituteArguments(body: string, args: string, names: readonly string[] = []): string {
  let parts: string[] | undefined
  const at = (index: number) => (parts ??= splitArguments(args))[index]
  const named = names
    .map((name, index) => ({ name, index }))
    .filter(({ name }) => name.length <= 64)
    .slice(0, 64)
    .sort((a, b) => b.name.length - a.name.length)
  const byName = new Map(named.map(({ name, index }) => [name, index]))
  const alternatives = [
    ...named.map(({ name }) => `${escapeRegExp(name)}(?![\\[\\w])`),
    'ARGUMENTS\\[(\\d+)\\]',
    '(\\d+)(?!\\w)',
    'ARGUMENTS',
  ]
  // One pass: a value put in place is never read as a placeholder.
  const placeholder = new RegExp(`(?:(?<!\\\\)(\\\\))?\\$(?:${alternatives.join('|')})`, 'g')
  let used = false
  const filled = body.replace(placeholder, (match: string, escape?: string, listed?: string, numbered?: string) => {
    if (escape) return match.slice(1)
    const name = match.slice(1)
    if (byName.has(name)) {
      used = true
      return at(byName.get(name)!) ?? ''
    }
    const index = listed ?? numbered
    if (index !== undefined) {
      const value = at(parseInt(index, 10))
      if (value === undefined) return match
      used = true
      return value
    }
    used = true
    return args
  })
  return !used && args ? `${filled}\n\nARGUMENTS: ${args}` : filled
}
