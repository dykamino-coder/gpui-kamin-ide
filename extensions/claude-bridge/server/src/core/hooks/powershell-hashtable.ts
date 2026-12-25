import { POWERSHELL_SCALARS, POWERSHELL_VALUE, powershellGroupEnd, powershellTextEnd } from './powershell-text'

/** The commands in the values of a hashtable's `body`. Its keys are expressions,
 *  not command names; null for a key that is not a name or a literal.
 *  `commandsOf` reads the commands of one value. */
export function powershellHashtableCommands(
  body: string,
  commandsOf: (value: string) => string[] | null,
): string[] | null {
  const commands: string[] = []
  let entry = 0
  let valueAt: number | null = null
  const endEntry = (end: number): boolean => {
    if (valueAt === null) return !body.slice(entry, end).trim()
    const value = body.slice(valueAt, end).trim()
    if (!value) return false
    if (POWERSHELL_VALUE.test(value)) return true
    const nested = commandsOf(value)
    if (nested) commands.push(...nested)
    return nested !== null
  }
  for (let i = 0; i < body.length;) {
    let end = powershellTextEnd(body, i)
    const ch = body[i]!
    if (end === i && (ch === '(' || ch === '{')) end = powershellGroupEnd(body, i)
    if (end === null) return null
    if (end > i) {
      i = end
      continue
    }
    if (ch === '=' && valueAt === null) {
      const key = body.slice(entry, i).trim()
      if (!/^[A-Za-z_]\w*$/.test(key) && !POWERSHELL_SCALARS.test(key)) return null
      valueAt = i + 1
    } else if (ch === ';' || ch === '\n') {
      if (!endEntry(i)) return null
      entry = i + 1
      valueAt = null
    }
    i++
  }
  return endEntry(body.length) ? commands : null
}
