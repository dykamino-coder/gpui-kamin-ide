import { describe, expect, it } from 'vitest'
import { commandList, enterInCommands, moveInCommands } from '../composer.js'

const commands = ['/extra-usage', '/context', '/usage', '/plan', '/plan-more', '/plugin:tools:env-setup'].map((name) => ({ name }))
const open = (typed: string) => commandList(typed, commands)!

describe('Enter in the list of commands', () => {
  it('sends a name typed in full, also when a longer name stands before it', () => {
    expect(enterInCommands(open('/context'))).toEqual({ act: 'send' })
    expect(open('/usage').matches.map((command) => command.name)).toEqual(['/extra-usage', '/usage'])
    expect(enterInCommands(open('/usage'))).toEqual({ act: 'send' })
    expect(enterInCommands(open('/plan'))).toEqual({ act: 'send' })
  })

  it('completes a part of a name, another case and the short name of a plugin command', () => {
    expect(enterInCommands(open('/cont'))).toEqual({ act: 'complete', name: '/context' })
    expect(enterInCommands(open('/Context'))).toEqual({ act: 'complete', name: '/context' })
    expect(enterInCommands(open('/env-setup'))).toEqual({ act: 'complete', name: '/plugin:tools:env-setup' })
    expect(enterInCommands(open('/'))).toEqual({ act: 'complete', name: '/extra-usage' })
  })

  it('obeys a row chosen with the arrows, and sends again when they return to the typed name', () => {
    const down = moveInCommands(open('/plan'), 1)
    expect(enterInCommands(down)).toEqual({ act: 'complete', name: '/plan-more' })
    expect(enterInCommands(moveInCommands(down, 1))).toEqual({ act: 'send' })
    expect(enterInCommands(moveInCommands(open('/plan'), -1))).toEqual({ act: 'complete', name: '/plan-more' })
  })

  it('is not changed by the pointer resting on another row', () => {
    expect(enterInCommands({ ...open('/plan'), selected: 1 })).toEqual({ act: 'send' })
    expect(enterInCommands({ ...open('/pla'), selected: 1 })).toEqual({ act: 'complete', name: '/plan-more' })
  })

  it('keeps the chosen row when the commands of the chat arrive after it', () => {
    const chosen = moveInCommands(open('/plan'), 1)
    const later = commandList('/plan', [{ name: '/my-plan' }, ...commands], chosen)!
    expect(enterInCommands(later)).toEqual({ act: 'complete', name: '/plan-more' })
    expect(enterInCommands(commandList('/plan', [{ name: '/plan' }], chosen)!)).toEqual({ act: 'send' })
    expect(enterInCommands(commandList('/pla', commands, chosen)!)).toEqual({ act: 'complete', name: '/plan' })
  })

  it('leaves Enter alone when nothing fits, for text after the name and for ordinary text', () => {
    expect(enterInCommands(open('/nothing'))).toBeNull()
    expect(open('/context ').matches).toEqual([])
    expect(commandList('context', commands)).toBeNull()
    expect(commandList('/context\nmore', commands)).toBeNull()
  })
})
