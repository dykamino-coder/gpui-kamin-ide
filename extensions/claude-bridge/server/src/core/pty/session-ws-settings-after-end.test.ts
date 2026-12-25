// A chat can end while its engine still decides how a model or effort change
// takes effect. A restart then would start an engine for a chat nobody has.
import { WebSocket } from 'ws'
import { expect, it, vi } from 'vitest'
import type { SettingsOutcome } from './engine-driver'
import type { SocketContext } from './session-ws-context'

const h = vi.hoisted(() => ({
  restart: vi.fn(),
  decide: vi.fn(),
  session: { id: 'chat', model: 'one', effort: 'high' },
}))
vi.mock('./session-manager', () => ({
  getSession: () => h.session,
  restartWithSettings: h.restart,
  writeInput: vi.fn(),
}))
vi.mock('./engine-drivers', () => ({ engineDriver: () => ({ changeSettings: h.decide }) }))
vi.mock('./deferred-settings', () => ({ deferSettings: () => false }))
vi.mock('./session-work', () => ({ sessionWork: () => null }))
import { handleSessionChangeEffort } from './session-ws-settings-handlers'

it.each([
  { type: 'session:change-model', model: 'two' },
  { type: 'session:change-effort', effort: 'low' },
] as const)('$type does not restart a chat that ended while the engine decided', async (msg) => {
  let decided!: (outcome: SettingsOutcome) => void
  h.decide.mockReturnValue(new Promise<SettingsOutcome>((resolve) => (decided = resolve)))
  const beginStartup = vi.fn()
  const ctx = {
    ws: { readyState: WebSocket.OPEN, send: vi.fn() },
    socketGone: false,
    authenticatedSessionId: 'chat' as string | null,
    beginStartup,
  }
  const change = handleSessionChangeEffort(ctx as unknown as SocketContext, msg)
  ctx.authenticatedSessionId = null // session:end retired the chat's binding
  decided({ kind: 'restart', model: 'two', effort: 'low' } as SettingsOutcome)
  await change
  expect(beginStartup).not.toHaveBeenCalled()
  expect(h.restart).not.toHaveBeenCalled()
})
