import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { cancelSessionLocalExecs, dispatchHook } from './dispatcher'
import { clearSession, listSession, registerSessionHooks } from './registry'
import { registeredTimerCounts } from '../utils/registered-timers'
import { runtimeCounterValues } from '../utils/runtime-counters'

vi.mock('./audit-log', () => ({ appendExecution: vi.fn() }))
afterEach(() => vi.useRealTimers())

it('ignores send errors delivered after session teardown without retaining closed session ids', async () => {
  vi.useFakeTimers()
  for (let round = 0; round < 6; round++) {
    const pending = []
    for (let index = 0; index < 50; index++) {
      const id = `late-send-${round}-${index}`
      registerSessionHooks(
        id,
        { PreToolUse: [{ hooks: [{ type: 'command', command: 'true', host: 'local' }] }] },
        { kind: 'user' },
      )
      let sent: ((error: Error) => void) | undefined
      const ws = Object.assign(new EventEmitter(), {
        readyState: 1,
        send: (_data: string, callback: (error: Error) => void) => {
          sent = callback
        },
      })
      pending.push(dispatchHook(id, listSession(id)[0]!.id, { hook_event_name: 'PreToolUse' } as never, ws as never))
      expect(sent).toBeDefined()
      cancelSessionLocalExecs(id)
      clearSession(id)
      sent!(new Error('late socket write failure'))
      expect(ws.listenerCount('close') + ws.listenerCount('error')).toBe(0)
    }
    expect((await Promise.all(pending)).every((result) => result.outcome === 'cancelled')).toBe(true)
    expect(registeredTimerCounts().total).toBe(0)
    expect(runtimeCounterValues()).toMatchObject({
      hookReattachWaits: 0,
      hookAbsentClients: 0,
      hookReattachGivenUp: 0,
      hookPendingLocalExecs: 0,
    })
  }
})

it('cancels disconnected hook waits without resurrecting closed session bookkeeping', async () => {
  vi.useFakeTimers()
  for (let round = 0; round < 6; round++) {
    const pending = []
    for (let index = 0; index < 50; index++) {
      const id = `closed-${round}-${index}`
      registerSessionHooks(
        id,
        {
          PreToolUse: [{ hooks: [{ type: 'command', command: 'true', host: 'local' }] }],
        },
        { kind: 'user' },
      )
      pending.push(
        dispatchHook(
          id,
          listSession(id)[0]!.id,
          { hook_event_name: 'PreToolUse', cwd: '/synthetic' } as never,
          () => null,
        ),
      )
      cancelSessionLocalExecs(id)
      clearSession(id)
    }
    const timersAtClose = registeredTimerCounts().total
    await vi.advanceTimersByTimeAsync(6000)
    const results = await Promise.all(pending)
    expect(timersAtClose).toBe(0)
    expect(results.every((result) => result.outcome === 'cancelled')).toBe(true)
    expect(runtimeCounterValues()).toMatchObject({
      hookReattachWaits: 0,
      hookAbsentClients: 0,
      hookReattachGivenUp: 0,
      hookPendingLocalExecs: 0,
    })
  }
})

it('does not send a reattached hook when teardown wins before the continuation', async () => {
  vi.useFakeTimers()
  const id = 'reattach-teardown-race'
  registerSessionHooks(
    id,
    {
      PreToolUse: [{ hooks: [{ type: 'command', command: 'true', host: 'local' }] }],
    },
    { kind: 'user' },
  )
  const ws = { readyState: 1, send: vi.fn() }
  let connected = false
  const pending = dispatchHook(id, listSession(id)[0]!.id, { hook_event_name: 'PreToolUse' } as never, () =>
    connected ? (ws as never) : null,
  )
  connected = true
  vi.advanceTimersByTime(100)
  cancelSessionLocalExecs(id)
  clearSession(id)
  expect((await pending).outcome).toBe('cancelled')
  expect(ws.send).not.toHaveBeenCalled()
  expect(runtimeCounterValues().hookReattachWaits).toBe(0)
})

it.each([50, 250])('charges reattachment to the local hook budget of %i ms', async (timeoutMs) => {
  vi.useFakeTimers()
  const id = 'reattach-budget'
  registerSessionHooks(
    id,
    { PreToolUse: [{ hooks: [{ type: 'command', command: 'true', host: 'local' }] }] },
    { kind: 'user' },
  )
  const sent: number[] = []
  const ws = Object.assign(new EventEmitter(), {
    readyState: 1,
    send: (data: string) => sent.push(JSON.parse(data).timeoutMs),
  })
  let connected = false
  const result = dispatchHook(
    id,
    listSession(id)[0]!.id,
    { hook_event_name: 'PreToolUse' } as never,
    () => (connected ? (ws as never) : null),
    undefined,
    {},
    { timeoutMs },
  )
  try {
    await vi.advanceTimersByTimeAsync(75)
    connected = true
    await vi.advanceTimersByTimeAsync(175)
    expect(sent).toEqual(timeoutMs === 50 ? [] : [150])
    expect(runtimeCounterValues().hookPendingLocalExecs).toBe(0)
    expect(await result).toMatchObject({
      outcome: 'timeout',
      stderr: `Hook timeout after ${timeoutMs}ms`,
    })
  } finally {
    cancelSessionLocalExecs(id)
    clearSession(id)
  }
})
