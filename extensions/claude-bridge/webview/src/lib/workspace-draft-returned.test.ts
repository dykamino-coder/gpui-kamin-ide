// A message comes back while this page holds newer unsaved text (INC-2026-0383). The person is asked
// nothing: the text is saved over it at once, and only the page's memory never holds it alone.
import { expect, it } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import type { WorkspaceDraftReply, WorkspaceDraftState } from '@kamin/bridge-contracts/workspace-draft'

const value = (text: string, ...paths: string[]) => ({ text, attachments: paths.map(path => ({ path, name: path, ext: 'txt' })) })
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

function page() {
  const calls: { base: number; value: unknown; over: number | undefined; resolve: (reply: WorkspaceDraftReply) => void }[] = []
  const shown: string[] = []
  const client = new WorkspaceDraftClient({ get: async (): Promise<WorkspaceDraftState> => ({ revision: 1, value: value('') }),
    update: (_id, base, draft, over) => new Promise(resolve => calls.push({ base, value: draft, over, resolve })) })
  client.watch('tab', draft => shown.push(draft.text))
  return { client, calls, shown }
}
const message = { revision: 2, value: value('the message', 'a') }
const refused = { ...message, over: 1, returned: [message] }
const takenBack = { ...message, over: 1, returned: [{ ...message, asked: true }] }

/** The person typed on after sending; the host, which has not seen that text, put the message into the draft. */
async function typedOn() {
  const f = page()
  await tick()
  f.client.save('tab', value('typed after', 'b'))
  await tick()
  return f
}

it.each(['told first', 'answered first'])('a refused message leaves the input to the typed text: %s', async (order) => {
  const f = await typedOn()
  if (order === 'told first') f.client.observe('tab', refused)
  f.calls[0]!.resolve({ accepted: false, state: refused })
  await tick()
  f.client.observe('tab', refused)
  expect(f.calls.slice(1)).toMatchObject([{ base: 2, over: 1, value: value('typed after', 'b') }])
  f.calls[1]!.resolve({ accepted: true, state: { revision: 3, value: value('typed after', 'b') } })
  await tick()
  expect(f.client.status('tab')).toBe('saved')
  f.client.save('tab', value('and more'))
  expect(f.calls[2]).toMatchObject({ base: 3, over: undefined })
})

it('a message the person took back stands in front of the typed text, with the files of both', async () => {
  const f = await typedOn()
  f.client.observe('tab', takenBack)
  const both = value('the message\ntyped after', 'a', 'b')
  expect(f.shown.at(-1)).toBe(both.text)
  await tick()
  expect(f.calls.at(-1)).toMatchObject({ base: 2, over: 1, value: both })
  // The answer to the earlier save comes late and changes nothing.
  f.calls[0]!.resolve({ accepted: false, state: takenBack })
  await tick()
  expect(f.client.status('tab')).toBe('saving')
  f.calls[1]!.resolve({ accepted: true, state: { revision: 3, value: both } })
  await tick()
  expect(f.client.status('tab')).toBe('saved')
})

it('two messages taken back in a row stand in their order, each once', async () => {
  const f = await typedOn()
  f.client.observe('tab', takenBack)
  f.client.save('tab', value('the message\ntyped after, and on', 'a', 'b'))
  f.client.observe('tab', { revision: 3, value: value('the message\nthe next', 'a', 'c'), over: 1,
    returned: [...takenBack.returned, { revision: 3, value: value('the next', 'c'), asked: true }] })
  expect(f.shown.at(-1)).toBe('the message\nthe next\ntyped after, and on')
  expect(f.calls.at(-1)).toMatchObject({ base: 3, over: 1, value: value('the message\nthe next\ntyped after, and on', 'a', 'c', 'b') })
})
it.each([true, false])('a conflict is settled while the earlier save is on its way (keep: %s)', async (keep) => {
  const f = page()
  await tick()
  f.client.save('tab', value('mine'))
  await tick()
  f.client.observe('tab', { revision: 2, value: value('other page') })
  f.client.resolve('tab', keep)
  expect(f.shown.at(-1)).toBe(keep ? 'mine' : 'other page')
  expect(f.client.status('tab')).toBe(keep ? 'saving' : 'saved')
  f.calls[0]!.resolve({ accepted: false, state: { revision: 2, value: value('other page') } })
  await tick()
  expect(f.calls.map(call => call.base)).toEqual(keep ? [1, 2] : [1])
  if (keep) f.calls[1]!.resolve({ accepted: true, state: { revision: 3, value: value('mine') } })
  await tick()
  expect(f.client.status('tab')).toBe('saved')
})

it.each([{}, { over: 2, returned: [{ revision: 3, value: value('m') }] }])('a draft another page wrote is still a conflict', async (told) => {
  const f = page()
  await tick()
  f.client.save('tab', value('mine'))
  await tick()
  f.client.observe('tab', { revision: 2, value: value('other page'), ...told })
  expect(f.client.status('tab')).toBe('conflict')
  // What comes back then is no reason to stop asking.
  f.client.observe('tab', { revision: 3, value: value('m\nother page'), over: 2, returned: [{ revision: 3, value: value('m') }] })
  expect(f.client.status('tab')).toBe('conflict')
})