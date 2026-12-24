import { expect, it } from 'vitest'
import {
  BASH_RULE_EXAMPLES,
  PATH_RULE_EXAMPLES,
  POWERSHELL_RULE_EXAMPLES,
} from '../../../contracts/test/permission-rule-examples'
import { pathSpecifierCovers, resolveTarget } from './user-deny-paths'
import { shellCommandMatchesRule } from './user-deny-shell-commands'
import { shellFileUse } from './user-deny-shell-files'

it.each(BASH_RULE_EXAMPLES)('Bash($rule) and $value: $matches', ({ rule, value, matches }) => {
  expect(shellCommandMatchesRule(rule, value, 'bash')).toBe(matches)
})

it.each(POWERSHELL_RULE_EXAMPLES)('PowerShell($rule) and $value: $matches', ({ rule, value, matches }) => {
  expect(shellCommandMatchesRule(rule, value, 'powershell')).toBe(matches)
})

it.each(PATH_RULE_EXAMPLES)('Read($rule) and $value: $matches', ({ rule, value, matches }) => {
  const target = resolveTarget(value, '/work', '/home/me')
  const context = { cwd: '/work', homeDir: '/home/me', ignoreCase: false }
  expect(pathSpecifierCovers(rule, target, context) !== null).toBe(matches)
})

it('covers a file read into a PowerShell variable', () => {
  expect(shellFileUse('$x = Get-Content .env', 'powershell').accesses).toContainEqual({ path: '.env', kind: 'read' })
})
