import { expect, it, vi } from 'vitest'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))

const ready = { type: 'session:created', engine: 'claude', sessionId: 'current', model: 'opus' }

it.each(['claude', 'codex', 'antigravity'] as const)('starts an empty chat on the latest offline %s choice twice', async engine => {
  const { m, internal, socket, frames } = manager({ engine: 'claude', model: 'opus', effort: 'high' })
  internal.session.identity.conversationId = null
  m.changeModel('previous')
  m.changeModel('selected', engine)
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  const first = frames.find(f => f.type === 'session:create')
  expect(first).toMatchObject({ model: 'selected', engine })
  expect(first?.effort).toBe(engine === 'claude' ? 'high' : undefined)
  internal.session.dispatchMessage({ ...ready, engine, model: 'selected' })
  await internal.session.start.begin(socket)
  expect(frames.at(-1)).toMatchObject({ type: 'session:create', model: 'selected', engine })
  expect(frames.some(f => f.type === 'session:change-model' || f.type === 'session:switch-engine')).toBe(false)
})

it('keeps the engine and visible turn after a failed switch write without committing the switch', () => {
  const { m, internal, socket, frames } = manager({ engine: 'claude' })
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage(ready)
  internal.session.link.adopt({ ...socket, send() { throw new Error('closed') } })
  m.changeModel('selected', 'codex', 'turn-a')
  expect(internal.session.config.engine).toBe('claude')
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage(ready)
  expect(frames.filter(f => f.type === 'session:switch-engine')).toEqual([
    { type: 'session:switch-engine', engine: 'codex', model: 'selected', requestId: expect.any(String), keepHistory: true, shownTurn: 'turn-a' },
  ])
})

it('does not forward a queued switch and turn to a replacement conversation', () => {
  const { m, internal, socket, frames } = manager({ engine: 'claude' })
  m.changeModel('selected', 'codex', 'turn-a')
  internal.session.core.adopt('00000000-0000-4000-8000-000000000002')
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage(ready)
  expect(frames.some(f => f.type === 'session:switch-engine')).toBe(false)
})

it('releases the effort control on reconnect when the switch reply was lost', () => {
  const { m, internal, socket, frames } = manager({ engine: 'claude' })
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage(ready)
  m.changeModel('selected', 'codex')
  internal.session.dispatchMessage({ ...ready, sessionId: 'back', engine: 'codex', model: 'selected' })
  m.changeEffort('high')
  expect(frames.at(-1)).toMatchObject({ type: 'session:change-effort', effort: 'high' })
})

it('retains an offline pick after both a missing reply and a server substitution', async () => {
  const { m, internal, socket, frames } = manager({ engine: 'claude', effort: 'high' })
  internal.session.identity.conversationId = null
  m.changeModel('selected', 'codex')
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  await internal.session.start.begin(socket)
  expect(frames.at(-1)).toMatchObject({ type: 'session:create', engine: 'codex', model: 'selected' })
  expect(frames.at(-1)).not.toHaveProperty('effort')
  internal.session.dispatchMessage(ready)
  expect(frames.at(-1)).toEqual({ type: 'session:end' })
  expect(m.getState().status).toBe('error')
  expect(m.canSubmit()).toBe(false)
  internal.session.link.adopt(socket)
  await internal.session.start.begin(socket)
  expect(frames.at(-1)).toMatchObject({ type: 'session:create', engine: 'codex', model: 'selected' })
  expect(frames.at(-1)).not.toHaveProperty('effort')
})

it('does not mistake the original CLI finishing startup for a switch rejection', () => {
  const { m, internal, socket, frames } = manager({ engine: 'claude' })
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage({ ...ready, cliPending: true })
  m.changeModel('selected', 'codex')
  expect(m.changeEffort('high')).toBe(false)
  internal.session.dispatchMessage({ ...ready, type: 'session:started' })
  expect(internal.session.config.engine).toBe('codex')
  internal.session.dispatchMessage({ ...ready, type: 'session:engine-switch-failed', error: 'unavailable' })
  expect(internal.session.config.engine).toBe('claude')
  m.changeEffort('high')
  expect(frames.at(-1)).toMatchObject({ type: 'session:change-effort', effort: 'high' })
})

it('returns false when no conversation can own an early message or the socket refuses it', () => {
  const { m, internal, socket } = manager({ engine: 'claude' })
  internal.session.identity.conversationId = null
  expect(m.submitText('early', 'id1')).toBe(false)
  internal.session.link.adopt(socket)
  internal.session.dispatchMessage(ready)
  internal.session.link.adopt({ ...socket, send() { throw new Error('closed') } })
  expect(m.submitText('late', 'id2')).toBe(false)
})

it('does not send a stale pick before the new session is bound', () => {
  const { m, internal, socket, frames } = manager({ engine: 'claude' })
  internal.session.link.adopt(socket)
  internal.session.setState({ status: 'connected' })
  m.changeModel('selected')
  expect(frames).toEqual([])
  internal.session.dispatchMessage(ready)
  expect(frames.filter(f => f.type === 'session:change-model')).toEqual([{ type: 'session:change-model', model: 'selected' }])
})
