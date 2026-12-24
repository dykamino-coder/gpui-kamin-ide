import { expect, it } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import type { WorkspaceDraftReply, WorkspaceDraftState } from '@kamin/bridge-contracts/workspace-draft'

const value = (text: string) => ({ text, attachments: [] })
const state = (revision: number, text: string) => ({ revision, value: value(text) })
const tick = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fixture() {
  const reads: ReturnType<typeof pending<WorkspaceDraftState>>[] = []
  const writes: ReturnType<typeof pending<WorkspaceDraftReply>>[] = []
  const shown: string[] = []
  const client = new WorkspaceDraftClient({
    get: () => { const next = pending<WorkspaceDraftState>(); reads.push(next); return next.promise },
    update: () => { const next = pending<WorkspaceDraftReply>(); writes.push(next); return next.promise },
  })
  const watch = () => client.watch('a', draft => shown.push(draft.text))
  const stop = watch()
  return { client, reads, writes, shown, watch, stop }
}

it('shares the initial read while the composer is remounted', async () => {
  const { reads, stop, watch, shown } = fixture()
  stop()
  watch()
  expect(reads).toHaveLength(1)
  reads[0].resolve(state(1, 'restored'))
  await tick()
  expect(shown).toEqual(['restored'])
})

it('ignores an old connection error after the new connection loaded the draft', async () => {
  const { client, reads, shown } = fixture()
  client.disconnected()
  client.refresh()
  reads[1].resolve(state(2, 'new'))
  await tick()
  reads[0].reject(new Error('old socket'))
  await tick()
  expect(client.status('a')).toBe('saved')
  expect(shown).toEqual(['new'])
})

it('does not turn a live edit into a conflict when an older read finishes', async () => {
  const { client, reads, writes } = fixture()
  reads[0].resolve(state(0, ''))
  await tick()
  client.refresh()
  client.save('a', value('typing'))
  reads[1].resolve(state(0, ''))
  await tick()
  expect(client.status('a')).toBe('saving')
  writes[0].resolve({ accepted: true, state: state(1, 'typing') })
  await tick()
  expect(client.status('a')).toBe('saved')
})

it('a lost write acknowledgement cannot undo a successful reconnect check', async () => {
  const { client, reads, writes } = fixture()
  reads[0].resolve(state(0, ''))
  await tick()
  client.save('a', value('sent'))
  client.disconnected()
  client.refresh()
  reads[1].resolve(state(1, 'sent'))
  await tick()
  writes[0].reject(new Error('old socket'))
  await tick()
  expect(client.status('a')).toBe('saved')
  expect(writes).toHaveLength(1)
})

it('does not deliver a closed tab’s pending update to its replacement', async () => {
  const { client, reads, writes, stop, watch, shown } = fixture()
  reads[0].resolve(state(0, ''))
  await tick()
  client.save('a', value('old'))
  stop()
  client.retain([])
  watch()
  reads[1].resolve(state(0, 'replacement'))
  await tick()
  writes[0].resolve({ accepted: true, state: state(1, 'old') })
  await tick()
  expect(shown.at(-1)).toBe('replacement')
})

it('drops a late read failure after a newer save succeeded', async () => {
  const { client, reads, writes } = fixture()
  reads[0].resolve(state(0, ''))
  await tick()
  client.refresh()
  client.save('a', value('newer'))
  writes[0].resolve({ accepted: true, state: state(1, 'newer') })
  await tick()
  reads[1].reject(new Error('late read'))
  await tick()
  expect(client.status('a')).toBe('saved')
})

it('does not submit a restore prepared by a disconnected client', async () => {
  const { client, reads, writes } = fixture()
  reads[0].resolve(state(0, ''))
  await tick()
  const restoring = client.restore('a', value('restore'))
  client.disconnected()
  reads[1].resolve(state(0, ''))
  await tick()
  expect(writes).toHaveLength(0)
  expect(await restoring).toBe(false)
})

it('accepts typing after a full host push beats the first read', async () => {
  const { client, reads, writes } = fixture()
  client.observe('a', state(2, 'from host'))
  reads[0].reject(new Error('late read'))
  await tick()
  expect(client.status('a')).toBe('saved')
  client.save('a', value('continued'))
  expect(writes).toHaveLength(1)
})

it('checking one draft does not reload all tabs', async () => {
  const { client, reads } = fixture()
  client.watch('b', () => {})
  reads[0].resolve(state(0, ''))
  reads[1].resolve(state(0, ''))
  await tick()
  client.refresh('a')
  expect(reads).toHaveLength(3)
})

it('saves what was typed while the connection was away when nobody else wrote the draft', async () => {
  const { client, reads, writes } = fixture()
  reads[0].resolve(state(3, 'before'))
  await tick()
  client.disconnected()
  client.save('a', value('before and offline'))
  client.disconnected()
  expect(client.status('a')).toBe('unsaved')
  client.refresh()
  reads[1].resolve(state(3, 'before'))
  await tick()
  expect(client.status('a')).toBe('saving')
  writes.at(-1)!.resolve({ accepted: true, state: state(4, 'before and offline') })
  await tick()
  expect(client.status('a')).toBe('saved')
})

it('keeps an unanswered conflict across a lost connection', async () => {
  const { client, reads, writes } = fixture()
  reads[0].resolve(state(0, ''))
  await tick()
  client.save('a', value('local'))
  writes[0].resolve({ accepted: false, state: state(1, 'other page') })
  await tick()
  expect(client.status('a')).toBe('conflict')
  client.disconnected()
  client.refresh()
  reads[1].resolve(state(1, 'other page'))
  await tick()
  expect(client.status('a')).toBe('conflict')
  expect(writes).toHaveLength(1)
})
