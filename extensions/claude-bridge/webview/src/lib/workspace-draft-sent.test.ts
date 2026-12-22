// The host clears a tab's draft with the message it accepts. That clear is not
// another page's text: what is typed next must still be saved.
import { expect, it } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import type { WorkspaceDraftReply } from '@kamin/bridge-contracts/workspace-draft'

const value = (text: string) => ({ text, attachments: [] })
const state = (revision: number, text: string) => ({ revision, value: value(text) })
const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
function fixture() {
  const calls: { base: number; text: string; resolve: (reply: WorkspaceDraftReply) => void }[] = []
  const rendered: string[] = []
  const client = new WorkspaceDraftClient({ get: async () => state(0, ''),
    update: (_id, base, draft) => new Promise(resolve => calls.push({ base, text: draft.text, resolve })) })
  client.watch('tab', draft => rendered.push(draft.text))
  return { client, calls, rendered }
}

// The clear may pass the reply to the save of the text (the host reads both
// frames at once), or arrive while the page saves what was typed next.
it.each(['', 'next'])('the clear of a sent draft that passes the save reply is no conflict (then typed: "%s")', async (typed) => {
  const f = fixture()
  await tick()
  f.client.save('tab', value('sent text'))
  f.client.save('tab', value(''))
  if (typed) f.client.save('tab', value(typed))
  f.client.observe('tab', state(1, 'sent text'))
  f.client.observe('tab', state(2, ''))
  f.calls[0].resolve({ accepted: true, state: state(1, 'sent text') })
  await tick()
  if (typed) {
    expect(f.calls[1]).toMatchObject({ base: 2, text: 'next' })
    f.calls[1].resolve({ accepted: true, state: state(3, 'next') })
    await tick()
  } else expect(f.calls).toHaveLength(1)
  expect(f.client.status('tab')).toBe('saved')
  f.client.save('tab', value('later'))
  expect(f.calls.at(-1)).toMatchObject({ base: typed ? 3 : 2, text: 'later' })
  expect(f.rendered).toEqual([''])
})
it('text typed right after Send is saved over the draft the host cleared', async () => {
  const f = fixture()
  await tick()
  f.client.save('tab', value('sent text'))
  f.calls[0].resolve({ accepted: true, state: state(1, 'sent text') })
  await tick()
  f.client.save('tab', value('n'))
  f.client.observe('tab', state(2, ''))
  f.calls[1].resolve({ accepted: false, state: state(2, '') })
  await tick()
  expect(f.calls[2]).toMatchObject({ base: 2, text: 'n' })
  f.calls[2].resolve({ accepted: true, state: state(3, 'n') })
  await tick()
  expect(f.client.status('tab')).toBe('saved')
  expect(f.rendered).toEqual([''])
})
it('shows an accepted text that was cleared before its reply as cleared', async () => {
  const f = fixture()
  await tick()
  f.client.save('tab', value('sent elsewhere'))
  f.client.observe('tab', state(1, 'sent elsewhere'))
  f.client.observe('tab', state(2, ''))
  f.calls[0].resolve({ accepted: true, state: state(1, 'sent elsewhere') })
  await tick()
  expect(f.client.status('tab')).toBe('saved')
  expect(f.rendered).toEqual(['', ''])
  expect(f.calls).toHaveLength(1)
})
