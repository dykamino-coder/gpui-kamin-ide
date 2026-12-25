import { expect, it } from 'vitest'
import {
  BASH_RULE_EXAMPLES,
  PATH_RULE_EXAMPLES,
  POWERSHELL_RULE_EXAMPLES,
} from '../../../../packages/contracts/test/permission-rule-examples'
import { pathRuleMatches } from './path-rule'
import { bashRuleMatches } from './bash-rule'
import { powershellRuleMatches } from './powershell-rule'

it.each(BASH_RULE_EXAMPLES)('Bash($rule) and $value', ({ rule, value, matches, hook = matches }) => {
  expect(bashRuleMatches(rule, value, '/home/me')).toBe(hook)
})

it.each(POWERSHELL_RULE_EXAMPLES)('PowerShell($rule) and $value', ({ rule, value, matches, hook = matches }) => {
  expect(powershellRuleMatches(rule, value)).toBe(hook)
})

it.each(PATH_RULE_EXAMPLES)('Read($rule) and $value', ({ rule, value, matches, hook = matches }) => {
  expect(pathRuleMatches(rule, value, { cwd: '/work', home: '/home/me' })).toBe(hook)
})
