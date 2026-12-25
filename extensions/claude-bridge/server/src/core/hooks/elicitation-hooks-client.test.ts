// A question the Bridge client relays reaches no engine's CLI, so Bridge runs
// the declarations the CLI would have run natively (command and http). A
// question of the engine's own MCP client runs only Bridge's declarations, so
// an engine with the native callback never runs one twice.
import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { RegisteredHook } from './types'

const hooks: RegisteredHook[] = []
vi.mock('./registry', () => ({ listSession: () => hooks, registeredBy: () => true }))
vi.mock('./bridge-hook-run', async (load) => {
  const actual = await load<typeof import('./bridge-hook-run')>()
  return {
    ...actual,
    bridgeHooks: (_session: PtySession, event: string) => hooks.filter((h) => h.bridgeHook && h.event === event),
    runBridgeHook: vi.fn(async (_session: PtySession, hook: RegisteredHook) => ({
      stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: hook.event, action: 'decline' } }),
      stderr: '',
      exitCode: 0,
      outcome: 'success',
      durationMs: 0,
    })),
    noticeHookFailure: vi.fn(),
  }
})

import { elicitationHook } from './elicitation-hooks'
import { runBridgeHook } from './bridge-hook-run'

const session = { id: 'session', cwd: '/w' } as unknown as PtySession
const request = { serverName: 'weather', mode: 'form' as const, message: 'Which city?' }

function declare(id: string, type: string, bridgeHook?: true): RegisteredHook {
  return {
    id,
    event: 'Elicitation',
    handler: { type, command: 'x' },
    effectiveHost: 'local',
    ...(bridgeHook ? { bridgeHook } : {}),
  } as unknown as RegisteredHook
}

afterEach(() => {
  hooks.length = 0
  vi.clearAllMocks()
})

it("runs a native command declaration for the client's question, and not for the engine's own", async () => {
  hooks.push(declare('native', 'command'))
  const signal = new AbortController().signal
  expect(await elicitationHook(session, request, signal, 'engine')).toBeUndefined()
  expect(runBridgeHook).not.toHaveBeenCalled()
  expect(await elicitationHook(session, request, signal, 'client')).toEqual({ action: 'decline' })
  expect(vi.mocked(runBridgeHook).mock.calls.map(([, hook]) => hook.id)).toEqual(['native'])
})

it('a prompt or agent declaration, which only the CLI can run, is not run for the client', async () => {
  hooks.push(declare('prompt', 'prompt'), declare('agent', 'agent'))
  expect(await elicitationHook(session, request, new AbortController().signal, 'client')).toBeUndefined()
  expect(runBridgeHook).not.toHaveBeenCalled()
})

it('a Bridge-run declaration answers both sources', async () => {
  hooks.push(declare('bridge', 'command', true))
  const signal = new AbortController().signal
  expect(await elicitationHook(session, request, signal, 'engine')).toEqual({ action: 'decline' })
  expect(await elicitationHook(session, request, signal, 'client')).toEqual({ action: 'decline' })
})
