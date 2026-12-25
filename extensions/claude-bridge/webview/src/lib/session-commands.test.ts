import { expect, it } from 'vitest'
import { chatCommands, skillCommands } from './session-commands'
import { sessionHelp } from '@kamin/bridge-contracts/session-commands'
import { chatMenuCommand } from '@kamin/bridge-contracts/chat-menu'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/types'

it('offers the ChatGPT commands executed by the native session', () => {
  const commands = chatCommands(KNOWN_ENGINES.find((info) => info.id === 'codex')!)
  for (const prefix of ['/sta', '/comp']) {
    expect(commands.filter((command) => command.name.startsWith(prefix)).map((command) => command.name)).toEqual([
      prefix === '/sta' ? '/status' : '/compact',
    ])
  }
})

it("builds every engine's menu from what the engine runs, less the CLI's administration", () => {
  for (const info of KNOWN_ENGINES) {
    const commands = chatCommands(info, skillCommands([{ name: 'project-task' }]))
    const table = info.slashCommands.filter((command) => chatMenuCommand(command.name))
    expect(commands.map((c) => c.name)).toEqual([
      ...table.map((command) => command.name),
      ...(info.supportsUserCommands ? ['/project-task'] : []),
    ])
    // The engine's own descriptions, not another engine's.
    for (const { name, description } of table)
      expect(commands.find((c) => c.name === name)).toEqual({ name, description })
    expect(commands.map((c) => c.name), info.id).toContain('/help')
    for (const admin of ['/login', '/logout', '/config', '/exit', '/quit', '/keybindings', '/statusline'])
      expect(commands.map((c) => c.name), info.id).not.toContain(admin)
  }
  const names = (id: string) => chatCommands(KNOWN_ENGINES.find((info) => info.id === id)!).map((c) => c.name)
  expect(names('codex')).toEqual(expect.arrayContaining(['/model', '/status', '/branch', '/review', '/init']))
  expect(names('antigravity')).toEqual(expect.arrayContaining(['/model', '/mcp', '/fork', '/security-review']))
  expect(names('claude')).toEqual(expect.arrayContaining(['/model', '/mcp', '/context', '/security-review']))
})

it("marks a user command the engine's own command hides, on every engine, and offers the rest", () => {
  for (const info of KNOWN_ENGINES.filter((engine) => engine.supportsUserCommands)) {
    const own = info.slashCommands[0]!.name
    const commands = chatCommands(info, skillCommands([{ name: own.slice(1) }, { name: 'project-task' }]))
    const hidden = commands.filter((command) => command.shadowed)
    expect(hidden.map((command) => command.name), info.id).toEqual([own])
    expect(hidden[0]!.shadowed).toBe(`Your command is not run: ${info.name} runs its own ${own}`)
    expect(commands.at(-1)).toBe(hidden[0])
    expect(commands.find((command) => command.name === '/project-task')?.shadowed).toBeUndefined()
    expect(sessionHelp(commands)).toContain(`(${hidden[0]!.shadowed})`)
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
