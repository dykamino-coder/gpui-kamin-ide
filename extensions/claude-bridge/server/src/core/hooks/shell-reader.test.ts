import { expect, it } from 'vitest'
import { simpleShellCommands } from './bash-commands'
import { powershellCommands } from './powershell-commands'

it.each([
  ['a > out; b', ['a', 'b']],
  ['a 2>&1; rm x', ['a', 'rm x']],
  ['a x >&2 | b c', ['a x', 'b c']],
  ['a &> out && b', ['a', 'b']],
])('reads the commands of bash %j without the targets of redirections', (command, expected) => {
  expect(simpleShellCommands(command)).toEqual(expected)
})

it.each([
  ['a > out; b', ['a', 'b']],
  ['a 2> out | b c', ['a', 'b c']],
  ['a "x y" > out', ['a x y']],
])('reads the commands of PowerShell %j without the targets of redirections', (command, expected) => {
  expect(powershellCommands(command)).toEqual(expected)
})
