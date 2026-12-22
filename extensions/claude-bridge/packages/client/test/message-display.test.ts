import { expect, it } from 'vitest'
import { MessageDisplay, mergeAssistantEntry } from '../transcript.js'

const row = (uuid: string, text: string) => ({
  uuid, type: 'assistant', message: { id: 'm', content: [{ type: 'text', text }, { type: 'image' }] },
})

it('projects a joined part without changing another part, its image or the original', () => {
  const view = new MessageDisplay()
  const first = row('a', 'first')
  const joined = mergeAssistantEntry(first, row('b', 'second'))
  view.set('tab', 'a', 'replacement')
  expect(view.project('tab', joined).message.content).toEqual([
    { type: 'text', text: 'replacement' }, { type: 'image' },
    { type: 'text', text: 'second' }, { type: 'image' },
  ])
  expect(view.project('other', joined)).toBe(joined)
  expect(joined.message.content[0]?.text).toBe('first')
  view.set('tab', 'a', '')
  expect(view.project('tab', joined).message.content[0]?.text).toBe('')
  view.clear('tab')
  expect(view.project('tab', joined)).toBe(joined)
})

it('retains a bounded set of overrides without touching live streams or user messages', () => {
  const view = new MessageDisplay()
  const original = row('0', 'original')
  expect(view.set('tab', '0', 'x'.repeat(256 * 1024 + 1))).toBe(false)
  for (let i = 0; i < 513; i++) view.set('tab', String(i), 'text')
  expect(view.project('tab', original)).toBe(original)
  const user = { ...row('512', 'mine'), type: 'user' }
  expect(view.project('tab', user)).toBe(user)
  const live = { ...original, uuid: '512', __streaming: true }
  expect(view.project('tab', live)).toBe(live)
  for (let i = 0; i < 5; i++) view.set('tab', String(i), 'x'.repeat(256 * 1024))
  expect(view.project('tab', original)).toBe(original)
})
