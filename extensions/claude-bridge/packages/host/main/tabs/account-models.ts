//! Один короткий запрос списков аккаунта, когда чату отказано и занять сокет не у кого.
//! Сервер принимает engine:models с токеном до session:create. Чат остаётся на месте.
import WebSocket from 'ws'
import { readFrame, sessionEndpoint, writeFrame } from '@kamin/bridge-client/host'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { AgentEngine, AgentPreferencesPayload, EngineModelsPayload } from '../../shared/types'
import type { OpenTabs } from './open-tabs'
import type { Tab } from './tab'

type Answer = ({ type: 'engine:models' } & EngineModelsPayload) | ({ type: 'agent:preferences' } & AgentPreferencesPayload)
type Ask = (engine: AgentEngine, preferences: boolean) => void
const pending = new WeakMap<Tab, Ask>()

export function requestAccountModels(open: OpenTabs, tab: Tab, engine: AgentEngine, preferences: boolean): void {
  const ask = pending.get(tab) ?? start(open, tab)
  ask(engine, preferences)
}

function start(open: OpenTabs, tab: Tab): Ask {
  const { serverUrl, token } = tab.config
  const current = () => open.byId.get(tab.id) === tab && tab.config.token === token && tab.config.serverUrl === serverUrl
  const target = open.window.webContents
  const fail = (engine: AgentEngine) => {
    if (current()) emitPageEvent(target, 'engine-models', tab.id, {
      engine, models: [], noReply: true, error: 'Could not load models. Reopen the menu to retry.',
    })
  }
  let socket: WebSocket
  try {
    socket = new WebSocket(sessionEndpoint(serverUrl), { handshakeTimeout: 8000 })
  } catch { return fail }
  const waiting = new Map<AgentEngine, boolean>()
  let needsAuth = false
  const timeout = setTimeout(finish, 14000)
  timeout.unref()
  function finish() {
    if (pending.get(tab) !== ask) return
    pending.delete(tab)
    clearTimeout(timeout)
    socket.terminate()
    for (const id of waiting.keys()) fail(id)
  }
  function send(engine: AgentEngine, preferences: boolean) {
    if (!current()) return finish()
    writeFrame(socket, { type: 'engine:models', token, engine, preferences })
  }
  function ask(engine: AgentEngine, preferences: boolean) {
    if (waiting.has(engine) && (!preferences || needsAuth)) return
    preferences &&= !needsAuth
    needsAuth ||= preferences
    waiting.set(engine, preferences)
    if (socket.readyState === WebSocket.OPEN) send(engine, preferences)
  }
  pending.set(tab, ask)
  socket.once('open', () => { for (const [id, auth] of waiting) send(id, auth) })
  socket.once('error', finish)
  socket.once('close', finish)
  socket.on('message', raw => {
    if (!current() || pending.get(tab) !== ask) return finish()
    const result = readFrame<Answer>(raw, frame => {
      if (frame.type === 'engine:models') {
        const { type, engine, models, ...rest } = frame
        if (!engine || !Array.isArray(models)) return finish()
        if (waiting.delete(engine)) emitPageEvent(target, 'engine-models', tab.id, { ...rest, engine, models })
      } else if (frame.type === 'agent:preferences' && needsAuth) {
        const { type, ...data } = frame
        needsAuth = false
        emitPageEvent(target, 'agent-preferences', tab.id, data)
      }
      if (!waiting.size && !needsAuth) finish()
    })
    if (result.kind === 'malformed' || result.kind === 'failed') finish()
  })
  return ask
}
