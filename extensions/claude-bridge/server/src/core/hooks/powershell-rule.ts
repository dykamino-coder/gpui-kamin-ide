import { powershellCommands } from './powershell-commands'
import { legacyPrefix, wildcardMatches } from './wildcard-rule'

/** Models sampled PowerShell command ASTs case-insensitively. Unsupported
 *  nested syntax still has parity gaps recorded in INC-0107. */
export function powershellRuleMatches(rule: string, command: string): boolean {
  // The native universal rule bypasses command extraction, including empty ASTs.
  if (rule.trim() === '*') return true
  const statements = powershellCommands(command)
  if (statements === null) return true
  const prefix = legacyPrefix(rule)
  return statements.some((candidate) => {
    const [name, ...args] = candidate.split(' ')
    // A module qualifier is omitted by the native matcher, while an absolute
    // or relative executable path remains part of the command's name.
    const base = /^[A-Za-z]:|^\\\\|^\.\.?\\/.test(name!) ? name! : name!.split('\\').at(-1)!
    const normalized = [base, ...args].join(' ')
    if (prefix !== null)
      return (
        normalized.toLowerCase() === prefix.toLowerCase() ||
        normalized.toLowerCase().startsWith(prefix.toLowerCase() + ' ')
      )
    return wildcardMatches(rule, normalized, true, true)
  })
}
