//! Проверяем путь через TabActs без запуска сессии или подключения к серверу.
import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { TabActs } from './tab-acts'
import type { OpenTabs } from './open-tabs'

const sockets = vi.hoisted(() => [] as TestSocket[])
class TestSocket extends EventEmitter {
  readyState = 0
  send = vi.fn()
  terminate = vi.fn()
  constructor() { super(); sockets.push(this) }
  reply(data: object) { this.emit('message', JSON.stringify(data)) }
}
vi.mock('ws', () => ({ default: class {
  static OPEN = 1
  constructor() { return new TestSocket() }
} }))
vi.mock('./attach', () => ({ wakeTab: vi.fn() }))

function fixture() {
  const config = { serverUrl: 'https://example.invalid', token: 'fixture' }
  const connection = { getState: () => ({ status: 'error' }), requestEngineModels: vi.fn() }
  const tab = { id: 'a', connection, config }
  const byId = new Map([[tab.id, tab]])
  const send = vi.fn()
  const acts = new TabActs({ byId, window: { webContents: { send } } } as unknown as OpenTabs)
  return { acts, byId, send, connection }
}

it('lists models and sign-in state with no live chat or engine start', () => {
  const { acts, send, connection } = fixture()
  acts.requestEngineModels('a', 'claude', true)
  acts.requestEngineModels('a', 'codex', false)
  const socket = sockets.at(-1)!
  socket.emit('open')
  expect(connection.requestEngineModels).not.toHaveBeenCalled()
  expect(socket.send.mock.calls.map(([raw]) => JSON.parse(raw))).toEqual([
    { type: 'engine:models', engine: 'claude', token: 'fixture', preferences: true },
    { type: 'engine:models', engine: 'codex', token: 'fixture', preferences: false },
  ])
  socket.reply({ type: 'session:created', sessionId: 'other' })
  socket.reply({ type: 'engine:models', engine: 'codex', models: [{ id: 'available' }] })
  socket.reply({ type: 'engine:models', engine: 'claude', models: [] })
  expect(socket.terminate).not.toHaveBeenCalled()
  socket.reply({ type: 'agent:preferences', defaultEngine: 'codex' })
  expect(send.mock.calls).toEqual([
    ['engine-models', 'a', { engine: 'codex', models: [{ id: 'available' }] }],
    ['engine-models', 'a', { engine: 'claude', models: [] }],
    ['agent-preferences', 'a', { defaultEngine: 'codex' }],
  ])
  expect(socket.terminate).toHaveBeenCalledOnce()
})

it('discards a late reply after the tab is closed', () => {
  const { acts, byId, send } = fixture()
  acts.requestEngineModels('a', 'claude', false)
  byId.clear()
  sockets.at(-1)!.reply({ type: 'engine:models', engine: 'claude', models: [] })
  expect(send).not.toHaveBeenCalled()
})
