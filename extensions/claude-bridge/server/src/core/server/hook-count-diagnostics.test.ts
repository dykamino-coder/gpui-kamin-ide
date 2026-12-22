import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { clearSession, registerSessionHooks, removeSessionHooks } from '../hooks/registry'
import { logRuntimeResources, runtimeDiagnostics } from './runtime-diagnostics'

const ids = ['hooks-a', 'hooks-b']
afterEach(() => {
  ids.forEach(clearSession)
  vi.restoreAllMocks()
})

const command = (name: string) => ({ type: 'command' as const, command: name })
const read = () => {
  const health = runtimeDiagnostics(
    ids.map((id) => ({ id, state: 'running', ws: null }) as unknown as PtySession),
    [],
  )
  return { health, perSession: health.sessions.map((s) => s.hookHandlers), total: health.structures.hookHandlers }
}

it('reports the hook handlers of each session and their total, back to zero when the sessions end', () => {
  const base = read().total!
  registerSessionHooks('hooks-a', { PreToolUse: [{ hooks: [command('one'), command('two')] }] }, { kind: 'user' })
  registerSessionHooks('hooks-b', { Stop: [{ hooks: [command('three')] }] }, { kind: 'user' })
  expect(read()).toMatchObject({ perSession: [2, 1], total: base + 3 })
  // A registration that is not cleaned up shows as a number that keeps growing.
  registerSessionHooks('hooks-a', { PreToolUse: [{ hooks: [command('one'), command('two')] }] }, { kind: 'user' })
  expect(read().perSession).toEqual([4, 1])
  removeSessionHooks('hooks-a', () => true)
  clearSession('hooks-b')
  expect(read()).toMatchObject({ perSession: [0, 0], total: base })
})

it('writes the count to the journal without the command or the session id', () => {
  registerSessionHooks('hooks-a', { Stop: [{ hooks: [command('private-command')] }] }, { kind: 'user' })
  const write = vi.spyOn(console, 'log').mockImplementation(() => {})
  logRuntimeResources(read().health)
  const line = String(write.mock.calls[0]?.[1])
  expect(JSON.parse(line).sessions[0]).toMatchObject({ index: 0, hookHandlers: 1 })
  expect(line).not.toMatch(/private-command|hooks-a/)
})
