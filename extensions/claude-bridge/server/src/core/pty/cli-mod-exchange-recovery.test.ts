import { expect, it, vi } from 'vitest'
import { createState, exchange } from '../../cli-mod/hooks/transport.js'

function fixture(statuses: number[]) {
  const bodies: Array<{ route: string; acks: unknown[]; turns: unknown[] }> = []
  const state = createState()
  const fetch = vi.fn(async (url: string, options: { body: string }) => {
    const status = statuses.shift() ?? 500
    bodies.push({ route: new URL(url).pathname, ...JSON.parse(options.body) })
    return { status, ok: status === 200, text: '{"commands":[]}' }
  })
  const engine = { http: { fetch } } as unknown as Parameters<typeof exchange>[0]
  return { state, engine, fetch, bodies }
}

it('bounds registration recovery when the next poll still conflicts', async () => {
  const f = fixture([409, 200, 409])
  await expect(exchange(f.engine, f.state, '/poll')).rejects.toThrow('Bridge transport unavailable')
  expect(f.bodies.map((body) => body.route)).toEqual(['/poll', '/hello', '/poll'])
})

it('retains reports when registration fails', async () => {
  const f = fixture([409, 503])
  f.state.acks.push({ id: 1 })
  f.state.turns.push({ turnId: null })
  await expect(exchange(f.engine, f.state, '/poll')).rejects.toThrow('registration unavailable')
  expect(f.state.acks).toEqual([{ id: 1 }])
  expect(f.state.turns).toEqual([{ turnId: null }])
})

it('does not replay reports accepted by hello after the next poll fails', async () => {
  const f = fixture([409, 200, 503])
  f.state.acks.push({ id: 1 })
  f.state.inputEvents.push({ id: 1, state: 'claimed' })
  await expect(exchange(f.engine, f.state, '/poll')).rejects.toThrow('Bridge transport unavailable')
  expect(f.bodies[1]!.acks).toEqual([{ id: 1 }])
  expect(f.bodies[2]!.acks).toEqual([])
  expect(f.state.acks).toEqual([])
  expect(f.state.inputEvents).toEqual([])
})

it('sends reports raised during re-registration on the next poll', async () => {
  const f = fixture([409, 200, 200])
  const original = f.fetch.getMockImplementation()!
  f.fetch.mockImplementation(async (url, options) => {
    const response = await original(url, options)
    if (url.endsWith('/hello')) f.state.turns.push({ turnId: 'new-turn' })
    return response
  })
  await exchange(f.engine, f.state, '/poll')
  expect(f.bodies[2]!.turns).toEqual([{ turnId: 'new-turn' }])
  expect(f.state.turns).toEqual([])
})
