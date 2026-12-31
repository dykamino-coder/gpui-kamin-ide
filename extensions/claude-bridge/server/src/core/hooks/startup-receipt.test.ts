import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import { afterEach, expect, it, vi } from 'vitest'
import { cancelSessionLocalExecs, dispatchHook, handleLocalHookResponse } from './dispatcher'
import { rewriteHooksForCli } from './proxy-rewriter'
import { clearSession, listSession } from './registry'

const id = 'startup-receipt'

afterEach(() => {
  cancelSessionLocalExecs(id)
  clearSession(id)
  vi.useRealTimers()
})

function start(timeoutMs?: number) {
  vi.useFakeTimers()
  const command = { type: 'command' as const, command: 'node start.js', timeout: 5 }
  const settings = rewriteHooksForCli(
    id,
    { SessionStart: [{ hooks: [command] }], Stop: [{ hooks: [{ ...command }] }] },
    { kind: 'plugin', pluginId: 'sample@local', manifestPath: '/plugin.json' },
  )
  const hook = listSession(id).find((item) => item.event === 'SessionStart')!
  const ws = Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn() })
  const pending = dispatchHook(
    id,
    hook.id,
    { hook_event_name: hook.event, session_id: id },
    ws as unknown as WebSocket,
    undefined,
    {},
    { timeoutMs },
  )
  const frame = JSON.parse(ws.send.mock.calls[0]![0])
  return { settings, hook, ws, pending, frame }
}

it('allows for the native relay and the client reply without changing the command timeout', async () => {
  const { settings, hook, ws, pending, frame } = start()
  expect(settings.SessionStart![0]!.hooks[0]!.timeout).toBe(7)
  expect(settings.Stop![0]!.hooks[0]!.timeout).toBe(5)
  expect(hook.handler.timeout).toBe(5)
  expect(frame.timeoutMs).toBe(5000)
  await vi.advanceTimersByTimeAsync(5270)
  handleLocalHookResponse(ws, frame.requestId, {
    outcome: 'success',
    exitCode: 0,
    stdout: 'context',
    stderr: '',
    durationMs: 4608,
  })
  expect(await pending).toMatchObject({ outcome: 'success', stdout: 'context', receipt: 'acknowledged' })
  expect(ws.send).toHaveBeenCalledTimes(1)
  expect(ws.listenerCount('close')).toBe(0)
})

it('preserves a real command timeout instead of mistaking it for loss of the reply', async () => {
  const { pending, ws, frame } = start()
  await vi.advanceTimersByTimeAsync(5030)
  handleLocalHookResponse(ws, frame.requestId, {
    outcome: 'timeout',
    exitCode: 124,
    stdout: '',
    stderr: '[hook killed after 5000ms]',
    durationMs: 5010,
  })
  expect(await pending).toMatchObject({ outcome: 'timeout', receipt: 'acknowledged', durationMs: 5010 })
})

it('keeps the hard deadline of a caller even when delivery is slow', async () => {
  const { pending, frame } = start(200)
  expect(frame.timeoutMs).toBe(200)
  await vi.advanceTimersByTimeAsync(200)
  expect(await pending).toMatchObject({ outcome: 'timeout', durationMs: 200 })
})

it('reports a missing reply without retrying or claiming the command was killed', async () => {
  const { pending, ws } = start()
  await vi.advanceTimersByTimeAsync(6500)
  expect(await pending).toMatchObject({
    outcome: 'timeout',
    receipt: 'unacknowledged',
    stderr: 'No local hook response after 6500ms',
  })
  expect(ws.send).toHaveBeenCalledTimes(1)
  expect(ws.listenerCount('close')).toBe(0)
})

it('releases a closed session even while draining the reply', async () => {
  const { pending, ws } = start()
  await vi.advanceTimersByTimeAsync(5001)
  cancelSessionLocalExecs(id)
  expect(await pending).toMatchObject({ outcome: 'cancelled' })
  expect(ws.listenerCount('close')).toBe(0)
})
