// Escape between Enter and the turn, over the real module and the server's side of it
// (INC-2026-0287). The CLI's answers are those of Claude Code 2.1.354.
import { expect, it, vi } from 'vitest'
import { fixture } from './cli-mod-module.test-support'
import { STOPPED_BEFORE_RUN } from '../../cli-mod/hooks/protocol.js'
import { STOPPED_BEFORE_RUN as SHOWN } from '@kamin/bridge-submissions'

const CHECKED = 'the turn was interrupted while the prompt was checked'
const REMOVED = 'the prompt was removed from the queue before it ran'
const NO_INPUT = 'the session was stopped and nobody has sent input since'

type Fixture = Awaited<ReturnType<typeof fixture>>
const states = (f: Fixture, id: string) =>
  f.frames.filter((frame) => frame.type === 'session:submission' && frame.id === id) as unknown as Array<{
    state: string
    rejected?: boolean
  }>
const settle = async (f: Fixture, polls = 4) => {
  for (let i = 0; i < polls; i++) await f.tick()
}
const queued = () => new Promise((resolve) => setTimeout(resolve, 60))

/** A message typed into the terminal, as one with a file is, up to its Enter. */
async function typed(id = 'one') {
  const f = await fixture(true)
  f.transport.terminalDelivery = { needs: () => true, send: (_text, done) => done(true) }
  f.control!.submit('look at\n/work/a.txt', id)
  await queued()
  await settle(f)
  return f
}
const enter = (f: Fixture, next: () => unknown = () => ({})) =>
  f.run('prompt.submit', { text: 'look at\n/work/a.txt', origin: { kind: 'composer' } }, next)

it.each([CHECKED, REMOVED])('returns a prompt the CLI says it did not take: %s', async (drop) => {
  const f = await fixture(true)
  let answer!: (result: object) => void
  f.submit.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  f.control!.submit('hello', 'one')
  await queued()
  await settle(f)
  expect(f.submit).toHaveBeenCalledOnce()
  // Its place is the terminal's key: the CLI answers for the prompt itself.
  expect(f.control!.interrupt()).toBe(false)
  answer({ drop })
  await settle(f)
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
})

it('does not type a stopped prompt that the CLI then refuses, and types one nobody stopped', async () => {
  for (const stop of [true, false]) {
    const f = await fixture(true)
    const send = vi.fn((_text: string, done: (sent: boolean) => void) => done(true))
    f.transport.terminalDelivery = { needs: () => false, send }
    let answer!: (result: object) => void
    f.submit.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    f.control!.submit('hello', 'one')
    await queued()
    await settle(f)
    if (stop) f.control!.interrupt()
    answer({ drop: NO_INPUT })
    await settle(f, 6)
    expect(send).toHaveBeenCalledTimes(stop ? 0 : 1)
    expect(states(f, 'one').at(-1)?.state).toBe(stop ? 'cancelled' : 'sending')
  }
})

it('drops a typed message that still stands in the composer, once the CLI takes it', async () => {
  const f = await typed()
  expect(f.control!.delivering()).toBe(true)
  expect(f.control!.interrupt()).toBe(true)
  // A second press asks again: both get the one answer.
  expect(f.control!.interrupt()).toBe(true)
  await settle(f)
  expect(states(f, 'one').at(-1)?.state).toBe('sending')
  const next = vi.fn()
  expect(await enter(f, next)).toEqual({ drop: STOPPED_BEFORE_RUN })
  expect(next).not.toHaveBeenCalled()
  await settle(f)
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
  expect((f.transport as unknown as { pending: Map<number, unknown> }).pending.size).toBe(0)
})

it('drops a typed message while its hooks run', async () => {
  const f = await typed()
  const answer = enter(f, () => new Promise(() => {}))
  await settle(f)
  expect(f.control!.interrupt()).toBe(true)
  await settle(f)
  expect(await answer).toEqual({ drop: STOPPED_BEFORE_RUN })
  expect(states(f, 'one').at(-1)).toMatchObject({ state: 'cancelled', rejected: true })
})

it('ends the turn of a message that was past its hooks, and only that turn', async () => {
  const f = await typed()
  await enter(f)
  const abort = vi.spyOn(f.transport, 'abort').mockReturnValue(true)
  expect(f.control!.interrupt()).toBe(true)
  await settle(f)
  expect(abort).not.toHaveBeenCalled()
  await f.turn('turn-one')
  await settle(f)
  expect(abort.mock.calls.map(([turn]) => turn)).toEqual(['turn-one'])
  await f.run('turn.complete', { turnId: 'turn-one', isAborted: true })
  await settle(f)
  await f.turn('turn-two')
  await settle(f)
  expect(abort).toHaveBeenCalledOnce()
  expect(states(f, 'one').some(({ rejected }) => rejected)).toBe(false)
})

it("gives the CLI the reason by which the chat knows the person's own stop", () => {
  expect(SHOWN).toBe(STOPPED_BEFORE_RUN)
})
