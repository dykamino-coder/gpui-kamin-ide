// A refused message the host puts back while this page holds newer unsaved
// text (live acceptance 1.0.180, K3) is offered back as what it is: neither
// choice loses the typed text, and nothing calls it another page's draft.
import { expect, it } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import type { WorkspaceDraftReply, WorkspaceDraftState } from '@kamin/bridge-contracts/workspace-draft'

const value = (text: string) => ({ text, attachments: [] })
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

function page() {
  const calls: { base: number; text: string; resolve: (reply: WorkspaceDraftReply) => void }[] = []
  const shown: string[] = []
  const client = new WorkspaceDraftClient({ get: async (): Promise<WorkspaceDraftState> => ({ revision: 1, value: value('') }),
    update: (_id, base, draft) => new Promise(resolve => calls.push({ base, text: draft.text, resolve })) })
  client.watch('tab', draft => shown.push(draft.text))
  return { client, calls, shown }
}

/** The message was sent from an empty draft; the person typed on; the host,
 *  which has not seen that text yet, put the refused message into the draft. */
async function refusedWhileTyping() {
  const f = page()
  await tick()
  f.client.save('tab', value('typed after sending'))
  await tick()
  f.client.observe('tab', { revision: 2, value: value('the refused message'), returned: value('the refused message') })
  // The page's save based on the draft it knew is refused by the store.
  f.calls[0]!.resolve({ accepted: false, state: { revision: 2, value: value('the refused message') } })
  await tick()
  return f
}

it.each([true, false])('offers the returned message back and keeps the typed text (put back: %s)', async (putBack) => {
  const f = await refusedWhileTyping()
  expect(f.client.status('tab')).toBe('returned')
  expect(f.client.returnedMessage('tab')).toEqual(value('the refused message'))
  f.client.settleReturned('tab', putBack)
  const kept = putBack ? 'the refused message\ntyped after sending' : 'typed after sending'
  expect(f.shown.at(-1)).toBe(kept)
  await tick()
  expect(f.calls.at(-1)).toMatchObject({ base: 2, text: kept })
  f.calls.at(-1)!.resolve({ accepted: true, state: { revision: 3, value: value(kept) } })
  await tick()
  expect(f.client.status('tab')).toBe('saved')
  expect(f.client.returnedMessage('tab')).toBeUndefined()
})

it.each([true, false])('a choice made while the earlier save is on its way counts (put back: %s)', async (putBack) => {
  const f = page()
  await tick()
  f.client.save('tab', value('typed after sending'))
  await tick()
  f.client.observe('tab', { revision: 2, value: value('the refused message'), returned: value('the refused message') })
  f.client.settleReturned('tab', putBack)
  const kept = putBack ? 'the refused message\ntyped after sending' : 'typed after sending'
  expect(f.shown.at(-1)).toBe(kept)
  expect(f.calls.map(call => [call.base, call.text])).toEqual([[1, 'typed after sending'], [2, kept]])
  // The answer to the earlier save comes late and changes nothing.
  f.calls[0]!.resolve({ accepted: false, state: { revision: 2, value: value('the refused message') } })
  await tick()
  expect(f.client.status('tab')).toBe('saving')
  f.calls[1]!.resolve({ accepted: true, state: { revision: 3, value: value(kept) } })
  await tick()
  expect(f.client.status('tab')).toBe('saved')
  expect(f.shown.at(-1)).toBe(kept)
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

it('two refusals in a row come back together, in their order', async () => {
  const f = await refusedWhileTyping()
  f.client.observe('tab', { revision: 3, value: value('the refused message\nthe next one'), returned: value('the next one') })
  expect(f.client.returnedMessage('tab')).toEqual(value('the refused message\nthe next one'))
  f.client.settleReturned('tab', true)
  expect(f.shown.at(-1)).toBe('the refused message\nthe next one\ntyped after sending')
})

it('a draft another page wrote is still a conflict', async () => {
  const f = page()
  await tick()
  f.client.save('tab', value('mine'))
  await tick()
  f.client.observe('tab', { revision: 2, value: value('other page') })
  expect(f.client.status('tab')).toBe('conflict')
  expect(f.client.returnedMessage('tab')).toBeUndefined()
})
