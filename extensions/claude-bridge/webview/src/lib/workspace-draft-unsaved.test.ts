// @vitest-environment jsdom
// A save that failed says nothing about the text: it is tried again until the
// host has it. Only another page's edit waits for the person.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import { draftChoices, retainChoices } from '../browser/draft-choices'
import type { WorkspaceDraftState } from '@kamin/bridge-contracts/workspace-draft'

const value = (text: string) => ({ text, attachments: [] })
const second = 1000
const minute = 60 * second

/** The host's compare-and-set store; `down` refuses, `lose` commits and loses the
 *  answer, `late` is an earlier write that commits only before the next one. */
function host(text = '', revision = 0) {
  const store = {
    state: { revision, value: value(text) } as WorkspaceDraftState,
    down: undefined as 'all' | 'writes' | undefined,
    lose: false,
    late: undefined as string | undefined,
    reads: 0,
    writes: [] as string[],
    commit(next: string) {
      store.state = { revision: store.state.revision + 1, value: value(next) }
    },
  }
  const page = (choices?: typeof draftChoices) => {
    const shown: string[] = []
    const client = new WorkspaceDraftClient(
      {
        async get() {
          store.reads++
          if (store.down === 'all') throw new Error('not now')
          return store.state
        },
        async update(_id, base, next) {
          store.writes.push(next.text)
          if (store.down) throw new Error('no space left')
          if (store.late !== undefined) store.commit(store.late)
          store.late = undefined
          if (base !== store.state.revision) return { accepted: false, state: store.state }
          store.commit(next.text)
          if (store.lose) throw new Error('no answer')
          return { accepted: true, state: store.state }
        },
      },
      undefined,
      choices,
    )
    client.watch('tab', (draft) => shown.push(draft.text))
    return { client, shown }
  }
  return { store, page }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  retainChoices(new Set())
  sessionStorage.clear()
  vi.useRealTimers()
})

it('saves what is typed after a failed save, without a button', async () => {
  const { store, page } = host()
  const { client } = page()
  await settle()
  store.down = 'writes'
  client.save('tab', value('before'))
  await settle()
  expect(client.status('tab')).toBe('unsaved')
  store.down = undefined
  client.save('tab', value('before and after'))
  await vi.advanceTimersByTimeAsync(second)
  expect(store.state.value.text).toBe('before and after')
  expect(client.status('tab')).toBe('saved')
})

it('saves by itself when nothing more is typed, and keeps saying so until then', async () => {
  const { store, page } = host()
  const { client } = page()
  await settle()
  store.down = 'writes'
  client.save('tab', value('typed'))
  await vi.advanceTimersByTimeAsync(5 * minute)
  expect(client.status('tab')).toBe('unsaved')
  store.down = undefined
  await vi.advanceTimersByTimeAsync(30 * second)
  expect(store.state.value.text).toBe('typed')
  expect(client.status('tab')).toBe('saved')
  const { reads } = store
  await vi.advanceTimersByTimeAsync(5 * minute)
  expect(store.reads).toBe(reads)
})

it('asks at most once a second while typing goes on, and twice a minute in a long pause', async () => {
  const { store, page } = host()
  const { client } = page()
  await settle()
  store.down = 'writes'
  for (let i = 0; i < 600; i++) {
    client.save('tab', value('typed ' + i))
    await vi.advanceTimersByTimeAsync(50)
  }
  const typing = store.writes.length
  expect(typing).toBeGreaterThan(20)
  expect(typing).toBeLessThanOrEqual(34)
  await vi.advanceTimersByTimeAsync(10 * minute)
  expect(store.writes.length - typing).toBeLessThanOrEqual(45)
  // A long pause does not hold up the text that ends it.
  store.down = undefined
  client.save('tab', value('the end'))
  await vi.advanceTimersByTimeAsync(second)
  expect(client.status('tab')).toBe('saved')
})

it('leaves the choice to the person when another page wrote meanwhile', async () => {
  const { store, page } = host()
  const { client, shown } = page()
  await settle()
  store.down = 'writes'
  client.save('tab', value('mine'))
  await settle()
  store.down = undefined
  store.commit('theirs')
  await vi.advanceTimersByTimeAsync(second)
  expect(client.status('tab')).toBe('conflict')
  client.save('tab', value('mine, longer'))
  const exchanges = store.reads + store.writes.length
  await vi.advanceTimersByTimeAsync(10 * minute)
  expect(store.reads + store.writes.length).toBe(exchanges)
  expect(store.state.value.text).toBe('theirs')
  expect(shown).toEqual([''])
  client.resolve('tab', true)
  await settle()
  expect(store.state.value.text).toBe('mine, longer')
  expect(client.status('tab')).toBe('saved')
})

it('keeps the text over a reload and saves it there', async () => {
  const { store, page } = host('old', 4)
  const first = page(draftChoices)
  await settle()
  store.down = 'writes'
  first.client.save('tab', value('typed'))
  await settle()
  first.client.save('tab', value('typed and more'))
  await vi.advanceTimersByTimeAsync(3 * second)
  first.client.dispose()

  const next = page(draftChoices)
  await settle()
  expect(next.shown).toEqual(['typed and more'])
  expect(next.client.status('tab')).toBe('unsaved')
  store.down = undefined
  await vi.advanceTimersByTimeAsync(second)
  expect(store.state).toEqual({ revision: 5, value: value('typed and more') })
  expect(next.client.status('tab')).toBe('saved')
  expect(draftChoices.read('tab')).toBeUndefined()
})

it('asks after a reload when another page wrote before it', async () => {
  const { store, page } = host()
  const first = page(draftChoices)
  await settle()
  store.down = 'writes'
  first.client.save('tab', value('mine'))
  await settle()
  first.client.dispose()
  store.down = undefined
  store.commit('theirs')
  const { client, shown } = page(draftChoices)
  await vi.advanceTimersByTimeAsync(minute)
  expect(shown).toEqual(['mine'])
  expect(client.status('tab')).toBe('conflict')
  expect(store.state.value.text).toBe('theirs')
})

it('shows the text as saved after a reload when the lost answer was a yes', async () => {
  const { store, page } = host()
  const first = page(draftChoices)
  await settle()
  store.lose = true
  first.client.save('tab', value('typed'))
  await settle()
  first.client.dispose()
  const { client, shown } = page(draftChoices)
  await settle()
  expect(shown).toEqual(['typed'])
  expect(client.status('tab')).toBe('saved')
  expect(draftChoices.read('tab')).toBeUndefined()
})

it('goes on from its own write when only the answer was lost', async () => {
  const { store, page } = host()
  const { client } = page()
  await settle()
  store.lose = true
  client.save('tab', value('first'))
  client.save('tab', value('first and second'))
  await settle()
  store.lose = false
  await vi.advanceTimersByTimeAsync(second)
  expect(store.state).toEqual({ revision: 2, value: value('first and second') })
  expect(client.status('tab')).toBe('saved')
})

it('goes on from its own write that the host finished after the next one was sent', async () => {
  const { store, page } = host()
  const { client } = page()
  await settle()
  store.down = 'writes'
  client.save('tab', value('first'))
  await settle()
  store.down = undefined
  client.save('tab', value('second'))
  // The read still finds the old draft; the slow disk commits the first write before the second.
  store.late = 'first'
  await vi.advanceTimersByTimeAsync(2 * second)
  expect(store.state).toEqual({ revision: 2, value: value('second') })
  expect(client.status('tab')).toBe('saved')
})

it('opens the input when the first read of the draft failed', async () => {
  const { store, page } = host('kept', 3)
  store.down = 'all'
  const { client, shown } = page()
  await settle()
  expect(shown).toEqual([])
  store.down = undefined
  await vi.advanceTimersByTimeAsync(second)
  expect(shown).toEqual(['kept'])
  expect(client.status('tab')).toBe('saved')
})

it('waits for the connection, and keeps what was typed without it over a reload', async () => {
  const { store, page } = host()
  const { client } = page(draftChoices)
  await settle()
  store.down = 'all'
  client.disconnected()
  client.save('tab', value('typed offline'))
  await settle()
  const exchanges = store.reads + store.writes.length
  await vi.advanceTimersByTimeAsync(10 * minute)
  expect(store.reads + store.writes.length).toBe(exchanges)
  expect(draftChoices.read('tab')?.local.text).toBe('typed offline')
  store.down = undefined
  client.refresh()
  await settle()
  expect(store.state.value.text).toBe('typed offline')
  expect(client.status('tab')).toBe('saved')
})

it('stops with the chat', async () => {
  const { store, page } = host()
  const { client } = page()
  await settle()
  store.down = 'writes'
  client.save('tab', value('typed'))
  await settle()
  client.dispose()
  const exchanges = store.reads + store.writes.length
  await vi.advanceTimersByTimeAsync(minute)
  expect(store.reads + store.writes.length).toBe(exchanges)
})
