/** The end of the text that starts at `at` and holds no syntax (a quoted
 *  string, a comment, an escaped character): the index to go on from. `at`
 *  itself when no such text starts there, null when it is not closed. */
export function powershellTextEnd(command: string, at: number): number | null {
  const ch = command[at]
  if (ch === '`') return at + 2
  if (ch === "'" || ch === '"') {
    for (let i = at + 1; i < command.length; i++) {
      if (command[i] === '`' && ch === '"') i++
      else if (command[i] === ch) {
        if (command[i + 1] !== ch) return i + 1
        i++
      }
    }
    return null
  }
  if (command.startsWith('<#', at)) return powershellCommentEnd(command, at)
  if (ch !== '#') return at
  const newline = command.indexOf('\n', at)
  return newline === -1 ? command.length : newline
}

/** The sampled native matcher ends a block comment at its first terminator. */
export function powershellCommentEnd(command: string, open: number): number | null {
  const close = command.indexOf('#>', open + 2)
  return close === -1 ? null : close + 2
}

/** The index of the bracket that closes the group opened at `open`. */
export function powershellGroupEnd(command: string, open: number): number | null {
  const opening = command[open]!
  const closing = opening === '{' ? '}' : opening === '[' ? ']' : ')'
  let depth = 1
  for (let i = open + 1; i < command.length;) {
    const end = powershellTextEnd(command, i)
    if (end === null) return null
    if (end > i) i = end
    else {
      if (command[i] === opening) depth++
      else if (command[i] === closing && --depth === 0) return i
      i++
    }
  }
  return null
}

// These scalar expressions have no CommandAst children. Other expression
// syntax remains outside this sampled matcher rather than becoming a command.
const SCALAR = String.raw`(?:'(?:[^']|'')*'|"(?:[^"\x60$]|\$(?!\()|\x60[\s\S]|"")*"|\$[\w:]+|[-+]?\d+(?:\.\d+)?)`
const SCALAR_LIST = String.raw`${SCALAR}(?:\s*,\s*${SCALAR})*`
const ARITHMETIC = String.raw`[-+]?\d+(?:\s*[-+*/%]\s*\d+)+`

/** One or several scalars. */
export const POWERSHELL_SCALARS = new RegExp(`^${SCALAR_LIST}$`)
/** Scalars, or arithmetic on numbers: neither contains a CommandAst. */
export const POWERSHELL_VALUE = new RegExp(`^(?:${SCALAR_LIST}|${ARITHMETIC})$`)
/** Such a value on the right of an assignment. */
export const POWERSHELL_ASSIGNED_VALUE = new RegExp(`^\\s*(?:${SCALAR_LIST}|${ARITHMETIC})(?=\\s*(?:[;|\\n]|$))`)
