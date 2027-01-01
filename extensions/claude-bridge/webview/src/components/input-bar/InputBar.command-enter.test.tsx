// @vitest-environment jsdom
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'

import { bridge, f, field, mount, openTab, pressNow, root, tick, type as typeNow } from './input-bar.test-support'

const SKILLS = [
  { name: 'plan-day', description: 'Plan', argumentHint: '<date>' },
  { name: 'plan-day-long', description: 'Plan more' },
]
const rows = () => [...root.querySelectorAll('.slash-autocomplete.visible .slash-item')]
async function type(value: string) {
  await typeNow(value)
  await tick()
}
async function press(key: string) {
  await act(() => pressNow(key))
  await tick()
}
const sent = () => f.sent.mock.calls.map((call) => call[2])

it.each(['claude', 'codex', 'antigravity'] as const)('%s: one Enter sends a command typed in full, a part of it is completed first', async (engine) => {
  bridge.listSkills = async () => SKILLS
  openTab('command', { engine })
  await mount()

  // It takes arguments, and Claude's console runs it without them as well.
  await type('/plan-day')
  expect(rows()).toHaveLength(2)
  await press('Enter')
  expect(sent()).toEqual(['/plan-day'])
  expect(field().value).toBe('')
  expect(rows()).toHaveLength(0)

  await type('/plan-da')
  await press('Enter')
  expect(sent()).toHaveLength(1)
  expect(field().value).toBe('/plan-day')
  await press('Enter')
  expect(sent()).toEqual(['/plan-day', '/plan-day'])

  await type('/plan-day')
  await press('ArrowDown')
  await press('Enter')
  expect(sent()).toHaveLength(2)
  expect(field().value).toBe('/plan-day-long')

  // The list opens under a resting pointer: that is not a choice.
  await type('/plan-day')
  await act(() => { rows()[1].dispatchEvent(new MouseEvent('mouseenter')) })
  await press('Enter')
  expect(sent()).toEqual(['/plan-day', '/plan-day', '/plan-day'])
})

it('the list stays closed after an Enter that comes right behind the reply with the commands', async () => {
  bridge.listSkills = async () => SKILLS
  openTab('command')
  await mount()
  await type('/plan-day')
  await press('Escape')
  let reply!: (skills: typeof SKILLS) => void
  bridge.listSkills = () => new Promise((resolve) => { reply = resolve })
  await type('/plan-day')
  // No frame is drawn between the reply and the key.
  reply([...SKILLS])
  for (let i = 0; i < 12; i++) await Promise.resolve()
  await press('Enter')
  expect(sent()).toEqual(['/plan-day'])
  expect(field().value).toBe('')
  expect(rows()).toHaveLength(0)
})
