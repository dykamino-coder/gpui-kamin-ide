import { powershellGroupEnd } from './powershell-text'

export interface PowershellTarget {
  end: number
  /** The text inside its brackets, which can run commands. */
  expressions: string[]
}

/** A variable with its members and indices. */
export function powershellVariableTarget(command: string, start: number): PowershellTarget | null {
  const variable = /^\$(?:[A-Za-z_]\w*(?::[A-Za-z_]\w*)?|\{[A-Za-z_]\w*(?::[A-Za-z_]\w*)?\})/.exec(command.slice(start))
  if (!variable) return null
  let end = start + variable[0].length
  const expressions: string[] = []
  for (;;) {
    const member = /^\.[A-Za-z_]\w*/.exec(command.slice(end))
    if (member) end += member[0].length
    else if (command[end] === '[') {
      const close = powershellGroupEnd(command, end)
      if (close === null) return null
      expressions.push(command.slice(end + 1, close))
      end = close + 1
    } else break
  }
  return { end, expressions }
}

/** Separate assignment targets from the RHS, retaining expressions inside
 *  attributes and indices so their CommandAst children can still be visited. */
export function powershellAssignment(command: string, start: number): PowershellTarget | null {
  let end = start
  const expressions: string[] = []
  const skipSpace = () => {
    while (/[ \t]/.test(command[end] ?? '')) end++
  }
  do {
    skipSpace()
    while (command[end] === '[') {
      const close = powershellGroupEnd(command, end)
      if (close === null) return null
      const type = command.slice(end + 1, close)
      const parameters = type.indexOf('(')
      if (parameters !== -1) expressions.push(type.slice(parameters))
      end = close + 1
      skipSpace()
    }
    const variable = powershellVariableTarget(command, end)
    if (!variable) return null
    end = variable.end
    expressions.push(...variable.expressions)
    skipSpace()
    if (command[end] !== ',') break
    end++
  } while (end < command.length)
  const operator = /^(?:\?\?|[+*/%\-])?=(?!=)/.exec(command.slice(end))
  return operator ? { end: end + operator[0].length, expressions } : null
}
