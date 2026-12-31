//! Запрос к локальному двойнику сервера через TabActs без запуска чата.
import { once } from 'node:events'
import { WebSocketServer, type WebSocket } from 'ws'
import { expect, it, vi, onTestFinished } from 'vitest'
import { TabActs } from './tab-acts'
import type { OpenTabs } from './open-tabs'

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

async function peer() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/ws/session' })
  onTestFinished(() => {
    for (const client of server.clients) client.terminate()
    server.close()
  })
  await once(server, 'listening')
  const address = server.address()
  if (typeof address !== 'object' || !address) throw new Error('No test port')
  const state = fixture()
  state.byId.get('a')!.config.serverUrl = `http://127.0.0.1:${address.port}`
  const frames: unknown[] = []
  const connected = new Promise<WebSocket>(resolve => server.once('connection', socket => {
    socket.on('message', raw => frames.push(JSON.parse(raw.toString())))
    resolve(socket)
  }))
  return { ...state, frames, connected }
}

it('lists models and sign-in state with no live chat or engine start', async () => {
  const { acts, send, connection, connected, frames } = await peer()
  acts.requestEngineModels('a', 'claude', true)
  acts.requestEngineModels('a', 'codex', false)
  const socket = await connected
  await vi.waitFor(() => expect(frames).toHaveLength(2))
  expect(connection.requestEngineModels).not.toHaveBeenCalled()
  expect(frames).toEqual([
    { type: 'engine:models', engine: 'claude', token: 'fixture', preferences: true },
    { type: 'engine:models', engine: 'codex', token: 'fixture', preferences: false },
  ])
  const closed = once(socket, 'close')
  const reply = (data: object) => socket.send(JSON.stringify(data))
  reply({ type: 'session:created', sessionId: 'other' })
  reply({ type: 'engine:models', engine: 'codex', models: [{ id: 'available' }] })
  reply({ type: 'engine:models', engine: 'claude', models: [] })
  reply({ type: 'agent:preferences', defaultEngine: 'codex' })
  await closed
  expect(send.mock.calls).toEqual([
    ['engine-models', 'a', { engine: 'codex', models: [{ id: 'available' }] }],
    ['engine-models', 'a', { engine: 'claude', models: [] }],
    ['agent-preferences', 'a', { defaultEngine: 'codex' }],
  ])
})

it('borrows only a connected chat on this account', () => {
  const { acts, byId } = fixture()
  const tab = byId.get('a')!
  const add = (id: string, token: string) => {
    const requestEngineModels = vi.fn(() => true)
    byId.set(id, { ...tab, id, config: { ...tab.config, token }, connection: {
      getState: () => ({ status: 'connected' }), requestEngineModels,
    } })
    return requestEngineModels
  }
  const other = add('b', 'other')
  const own = add('c', tab.config.token)
  acts.requestEngineModels('a', 'codex', true)
  expect(other).not.toHaveBeenCalled()
  expect(own).toHaveBeenCalledWith('codex', true)
})

it('discards a late reply after the tab is closed', async () => {
  const { acts, byId, send, connected, frames } = await peer()
  acts.requestEngineModels('a', 'claude', false)
  const socket = await connected
  await vi.waitFor(() => expect(frames).toHaveLength(1))
  byId.clear()
  const closed = once(socket, 'close')
  socket.send(JSON.stringify({ type: 'engine:models', engine: 'claude', models: [] }))
  await closed
  expect(send).not.toHaveBeenCalled()
})
