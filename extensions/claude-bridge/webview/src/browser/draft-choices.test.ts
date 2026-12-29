// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import { choiceWarning, draftChoices, retainChoices } from './draft-choices'

const local = { text: 'page', attachments: [{ path: '/project/a', name: 'a', ext: 'txt' }] }
const other = { text: 'other page', attachments: [] }
const choice = { revision: 2, local }
const tick = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}
afterEach(() => {
  vi.restoreAllMocks()
  retainChoices(new Set())
  sessionStorage.clear()
})

it('protects a newer workspace revision from the text kept over a reload', async () => {
  draftChoices.write('chat', choice)
  const update = vi.fn()
  const current = { text: 'changed in another page', attachments: [] }
  const client = new WorkspaceDraftClient(
    { get: async () => ({ revision: 3, value: current }), update },
    undefined,
    draftChoices,
  )
  const apply = vi.fn()
  client.watch('chat', apply)
  await tick()
  expect(apply).toHaveBeenCalledWith(local)
  expect(client.status('chat')).toBe('conflict')
  expect(update).not.toHaveBeenCalled()
  client.resolve('chat', false)
  expect(apply).toHaveBeenLastCalledWith(current)
  expect(draftChoices.read('chat')).toBeUndefined()
})

it('shows failed local persistence without disabling Send and clears the warning on the next edit', async () => {
  const client = new WorkspaceDraftClient(
    {
      get: async () => ({ revision: 1, value: { text: '', attachments: [] } }),
      update: async () => {
        throw new Error('late rejection')
      },
    },
    undefined,
    draftChoices,
  )
  client.watch('chat', vi.fn())
  await tick()
  client.save('chat', local)
  const fail = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota')
  })
  client.observe('chat', { revision: 2, value: other })
  await tick()
  expect(client.ready('chat')).toBe(true)
  expect(client.status('chat')).toBe('conflict')
  expect(choiceWarning('chat')).toContain('Keep it open')
  fail.mockRestore()
  client.save('chat', { ...local, text: 'edited' })
  expect(choiceWarning('chat')).toBe('')
  expect(draftChoices.read('chat')?.local).toEqual({ ...local, text: 'edited' })
  retainChoices(new Set())
  expect(draftChoices.read('chat')).toBeUndefined()
})

it.each([
  [{ revision: 2, over: 1 }, 'taken back\npage'],
  [{ revision: 1 }, 'page'],
])('text not saved before a reload goes on beside what came back into the draft: %j', async (kept, text) => {
  draftChoices.write('chat', { ...kept, local: { ...local, text }, unsaved: true })
  const back = { text: 'taken back', attachments: [] }
  const update = vi.fn(async (_id: string, revision: number, value: { text: string }) => ({
    accepted: true,
    state: { revision: revision + 1, value: { text: value.text, attachments: local.attachments } },
  }))
  const client = new WorkspaceDraftClient(
    { get: async () => ({ revision: 2, value: back, over: 1, returned: [{ revision: 2, value: back, asked: true }] }), update },
    undefined,
    draftChoices,
  )
  client.watch('chat', vi.fn())
  await tick()
  expect(update).toHaveBeenCalledExactlyOnceWith('chat', 2, { ...local, text: 'taken back\npage' }, 1)
  expect(client.status('chat')).toBe('saved')
})
