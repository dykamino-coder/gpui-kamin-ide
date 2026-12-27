// `/rewind` on Claude reaches the journal at once (INC-2026-0347): the module has the CLI
// store a notice, and every reader of the journal takes it as the rewind.
import { expect, it, vi } from 'vitest'
import { createState } from '../../cli-mod/hooks/exchange.js'
import { registerTransport } from '../../cli-mod/hooks/transport.js'

const CHAT = ['one', 'a1', 'two', 'a2']
type Load = { id?: string; messages?: object[] }

async function swap(load: Load, answer: object = { id: 'chat' }, active = true) {
  const hooks = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  const state = Object.assign(createState(), { active })
  registerTransport((name: string, hook: never) => hooks.set(name, hook), state)
  const append = vi.fn<(row: object) => Promise<object>>(async () => ({}))
  const order: string[] = []
  const messages = vi.fn(async () => {
    order.push('read')
    return CHAT.map((handle) => ({ handle }))
  })
  const next = vi.fn(async () => {
    order.push('swapped')
    return answer
  })
  const engine = { session: { append, messages } }
  expect(await hooks.get('session.load')!(engine, load, next)).toBe(answer)
  expect(next).toHaveBeenCalledExactlyOnceWith(load)
  return { append, order }
}
const rows = (...handles: string[]) => handles.map((handle) => ({ handle }))
const kept = (count: number) => rows(...CHAT.slice(0, count))

it.each([
  [2, 'two'],
  [0, 'one'],
])('stores which message a rewind to %i kept rows drops first', async (count, from) => {
  const { append, order } = await swap({ id: 'chat', messages: kept(count) })
  expect(order).toEqual(['read', 'swapped']) // afterwards the dropped rows are gone
  expect(append.mock.calls).toEqual([
    [{ message: { type: 'system', name: 'kamin-bridge.rewind', content: [], data: { from } } }],
  ])
})

it.each<[string, Load, object?, boolean?]>([
  ['a resume', { id: 'chat' }],
  ['/clear', { messages: [] }, { id: 'new' }],
  ['/branch', { messages: kept(4) }, { id: 'new' }],
  ['a rewind that drops nothing', { id: 'chat', messages: kept(4) }],
  ['a summary in place of the first messages', { id: 'chat', messages: rows('summary', 'two', 'a2') }],
  ['a summary in place of the last messages', { id: 'chat', messages: rows('one', 'a1', 'summary') }],
  ['a list with a gap', { id: 'chat', messages: rows('one', 'two') }],
  ['a row the chat did not have', { id: 'chat', messages: [...kept(2), {}] }],
  ['a refused rewind', { id: 'chat', messages: kept(2) }, { skip: 'on hold' }],
  ['a CLI without Bridge', { id: 'chat', messages: kept(2) }, { id: 'chat' }, false],
])('stores nothing for %s', async (_name, load, answer, active) => {
  expect((await swap(load, answer, active)).append).not.toHaveBeenCalled()
})
