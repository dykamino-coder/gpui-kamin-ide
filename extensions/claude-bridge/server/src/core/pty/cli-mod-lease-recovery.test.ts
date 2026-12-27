import { expect, it, vi } from 'vitest'
import { fixture } from './cli-mod-module.test-support'

it('registers again after a four-second lease gap and delivers the next message once', async () => {
  const f = await fixture()
  f.expire()
  let waiting = true
  f.transport.onTurn = () => {
    if (waiting) waiting = !f.transport.submit('after gap', vi.fn(), 'next')
  }
  await f.tick()
  expect(f.transport.healthy()).toBe(true)
  await f.tick()
  await f.tick()
  expect(f.requests.filter((route) => route === '/hello')).toHaveLength(2)
  expect(f.submit.mock.calls).toEqual([[{ text: 'after gap', asUser: true }]])
})

it('recovers while a claimed prompt waits for a dialog without replaying it', async () => {
  const f = await fixture()
  f.dialog(true)
  const fallback = vi.fn()
  const accepted = vi.fn()
  const uncertain = vi.fn()
  f.transport.onUncertain = uncertain
  expect(f.transport.submit('held across gap', fallback, 'held', accepted)).toBe(true)
  await f.tick()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.state.inputDelivery.jobs.size).toBe(1)
  f.expire()
  await f.tick()
  expect(f.transport.healthy()).toBe(true)
  f.dialog(false)
  await f.tick()
  await f.tick()
  await f.tick()
  expect(f.submit.mock.calls).toEqual([[{ text: 'held across gap', asUser: true }]])
  expect(fallback).not.toHaveBeenCalled()
  expect(uncertain).not.toHaveBeenCalled()
  expect(accepted).toHaveBeenCalledOnce()
  expect(f.state.inputDelivery.jobs.size).toBe(0)
})

it.each([false, true])('recovers a paused CLI with lost poll response=%s and confirms exactly once', async (lost) => {
  const f = await fixture()
  const accepted = vi.fn()
  const fallback = vi.fn()
  const uncertain = vi.fn()
  f.transport.onUncertain = uncertain
  if (lost) f.loseCommands()
  expect(f.transport.submit('sent during pause', fallback, 'paused', accepted)).toBe(true)
  await f.tick()
  // Either no command reached the CLI, or it submitted but its ACK is still local.
  expect(f.submit).toHaveBeenCalledTimes(lost ? 0 : 1)
  f.expire()
  for (let n = 0; n < 4; n++) await f.tick()
  expect(f.submit.mock.calls).toEqual([[{ text: 'sent during pause', asUser: true }]])
  expect(accepted).toHaveBeenCalledOnce()
  expect(uncertain).not.toHaveBeenCalled()
  expect(fallback).not.toHaveBeenCalled()
})

it.each([false, true])('keeps the client receipt recoverable across a lease gap, lost poll=%s', async (lost) => {
  const f = await fixture(true)
  if (lost) f.loseCommands()
  expect(f.control!.submit('client message during pause', 'client-paused')).toBe(true)
  await new Promise((resolve) => setTimeout(resolve, 100))
  await f.tick()
  f.expire()
  for (let n = 0; n < 4; n++) await f.tick()
  f.control!.transcript([
    {
      uuid: 'native-row',
      timestamp: new Date(Date.now()).toISOString(),
      type: 'user',
      message: { role: 'user', content: 'client message during pause' },
    },
  ])
  expect(f.submit).toHaveBeenCalledOnce()
  const receipts = f.frames.filter((frame) => frame.type === 'session:submission' && frame.id === 'client-paused')
  expect(receipts.some((frame) => frame.state === 'uncertain')).toBe(false)
  expect(receipts.at(-1)).toMatchObject({ state: 'read', uuid: 'native-row' })
})

it('names the text that got no Enter, so that the module does not wait for the CLI to take it', async () => {
  const f = await fixture()
  let entered = false
  f.transport.terminalDelivery = { needs: () => true, send: (_text, done) => done(entered) }
  const armed = vi.spyOn(f.state.inputDelivery.jobs, 'set')
  for (const id of ['first', 'second', 'third']) {
    f.transport.submit(id, vi.fn(), id)
    for (let i = 0; i < 4; i++) await f.tick()
    entered = true
  }
  expect(armed.mock.calls.map(([, { command }]) => [command.submissionId, command.unsent])).toEqual([
    ['first', undefined],
    ['second', 'first'],
    ['third', undefined],
  ])
})
