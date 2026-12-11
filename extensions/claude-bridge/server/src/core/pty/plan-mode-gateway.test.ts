import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { EngineDriver } from './engine-driver'
import { runPlanModeTool } from './plan-mode-gateway'

vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))

it.each(['accept', 'deny', 'dismiss'] as const)('plan approval %s controls native write permission', async (action) => {
  const session = {
    id: 'session',
    cliConversationId: 'native',
    launchConfig: { permissionMode: 'plan' },
    pendingElicitations: new Map(),
  } as unknown as PtySession
  const change = vi.fn(async () => {})
  const driver = { planModeGateway: change } as unknown as EngineDriver
  const pending = runPlanModeTool(
    session,
    driver,
    'ExitPlanMode',
    { plan: 'Write the agreed file.' },
    new AbortController().signal,
  )
  expect(change).not.toHaveBeenCalled()
  expect(session.pendingElicitations.size).toBe(1)
  const duplicate = await runPlanModeTool(
    session,
    driver,
    'ExitPlanMode',
    { plan: 'Another plan.' },
    new AbortController().signal,
  )
  expect(duplicate.isError).toBe(true)
  session.pendingElicitations.values().next().value!.resolve({ action })
  const result = await pending
  expect(result.isError).toBeUndefined()
  expect(change.mock.calls.length).toBe(action === 'accept' ? 1 : 0)
  expect(session.pendingElicitations.size).toBe(0)
})

it.each(['abort', 'conversation'])('invalidates approval after %s', async (event) => {
  const session = {
    id: 's',
    cliConversationId: 'a',
    launchConfig: { permissionMode: 'plan' },
    pendingElicitations: new Map(),
  } as unknown as PtySession
  const change = vi.fn()
  const abort = new AbortController()
  const pending = runPlanModeTool(
    session,
    { planModeGateway: change } as unknown as EngineDriver,
    'ExitPlanMode',
    { plan: 'Write.' },
    abort.signal,
  )
  if (event === 'abort') abort.abort(new Error('Stopped'))
  else {
    session.cliConversationId = 'b'
    session.pendingElicitations.values().next().value!.resolve({ action: 'accept' })
  }
  expect((await pending).isError).toBe(true)
  expect(change).not.toHaveBeenCalled()
  expect(session.pendingElicitations.size).toBe(0)
})
