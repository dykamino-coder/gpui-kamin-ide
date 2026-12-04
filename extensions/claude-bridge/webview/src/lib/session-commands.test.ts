import { expect, it } from 'vitest'
import { chatCommands, skillCommands } from './session-commands'
import { KNOWN_ENGINES } from '../../shared/types'

it('uses each engine conversation menu as the help allowlist', () => {
  for (const info of KNOWN_ENGINES) {
    const commands = chatCommands(info, skillCommands([{ name: 'project-task' }, { name: 'logout' }]))
    expect(commands.map(c => c.name).sort()).toEqual([
      ...info.chatCommands!, ...(info.supportsUserCommands ? ['/project-task'] : []),
    ].sort())
    expect(commands.some(c => /login|logout|install|ide/.test(c.name))).toBe(false)
  }
})

it('keeps plugin collisions addressable in both the menu and session help', () => {
  expect(skillCommands([
    { name: 'task', source: 'plugin:one', displayName: 'task' },
    { name: 'task', source: 'plugin:two', displayName: 'task' },
  ]).map(c => c.name)).toEqual(['/one:task', '/two:task'])
})
