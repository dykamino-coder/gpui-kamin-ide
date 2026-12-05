import { expect, it } from 'vitest'
import { chatCommands, skillCommands } from './session-commands'
import { KNOWN_ENGINES } from '../../shared/types'

it('offers the ChatGPT commands executed by the native session', () => {
  const commands = chatCommands(KNOWN_ENGINES.find((info) => info.id === 'codex')!)
  for (const prefix of ['/sta', '/comp']) {
    expect(commands.filter((command) => command.name.startsWith(prefix)).map((command) => command.name)).toEqual([
      prefix === '/sta' ? '/status' : '/compact',
    ])
  }
})

it('uses each engine conversation menu as the help allowlist', () => {
  for (const info of KNOWN_ENGINES) {
    const commands = chatCommands(info, skillCommands([{ name: 'project-task' }, { name: 'logout' }]))
    expect(commands.map((c) => c.name).sort()).toEqual(
      [...info.chatCommands!, ...(info.supportsUserCommands ? ['/project-task'] : [])].sort(),
    )
    expect(commands.some((c) => /login|logout|install|ide/.test(c.name))).toBe(false)
  }
})

it('keeps plugin collisions addressable in both the menu and session help', () => {
  expect(
    skillCommands([
      { name: 'task', source: 'plugin:one', displayName: 'task' },
      { name: 'task', source: 'plugin:two', displayName: 'task' },
    ]).map((c) => c.name),
  ).toEqual(['/one:task', '/two:task'])
})

it('uses executor names for nested commands and keeps labels out of invocation', () => {
  expect(
    skillCommands([
      { name: 'nested/task', source: 'project', displayName: 'Pretty label' },
      { name: 'nested/task', source: 'plugin:package', displayName: 'Different label' },
      { name: 'skill-name', source: 'plugin:package' },
    ]).map((c) => c.name),
  ).toEqual(['/nested/task', '/package:nested/task', '/package:skill-name'])
})
