// A chat that could not wake is still a chat its user has to end: its
// SessionEnd hooks, put off when it fell asleep, are neither lost nor doubled.
import { afterEach, expect, it, vi } from 'vitest'
import { h, makeSession, socket, asleepChat } from './session-ws-hibernation.test-support'
import { clearSession, registerSessionHooks } from '../hooks/registry'
import * as dispatcher from '../hooks/dispatcher'
import { detachGraceMs } from './session-manager'
import { sendToClient } from './session-io'

const dispatch = vi.spyOn(dispatcher, 'dispatchHook')
afterEach(() => {
  dispatch.mockReset()
  clearSession('s-old')
})

const failToWake = async (wake: () => Promise<unknown>) => {
  dispatch.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 1 })
  const hooks = {
    SessionEnd: [{ hooks: [{ type: 'command' as const, command: 'echo done', host: 'local' as const }] }],
  }
  registerSessionHooks('s-old', hooks, { kind: 'user', client: true })
  await asleepChat()
  h.create.mockImplementationOnce(wake)
  await socket.message({ type: 'session:submitText', data: 'x', submissionId: 'x' })
  expect(sendToClient).toHaveBeenCalledWith(socket, { type: 'session:exit', code: -1, sessionId: 's-old' })
}
const passGrace = () => vi.advanceTimersByTimeAsync(detachGraceMs() + 1000)

it('runs them once when nobody opened the chat again within the grace', async () => {
  await failToWake(() => Promise.reject(new Error('spawn failed')))
  expect(dispatch).not.toHaveBeenCalled()
  socket.close()
  await passGrace()
  expect(dispatch).toHaveBeenCalledOnce()
  expect(dispatch.mock.calls[0]![2]).toMatchObject({ hook_event_name: 'SessionEnd', session_id: 'conv-1' })
})

it('does not run them when the client resumed the chat', async () => {
  await failToWake(() => Promise.reject(new Error('spawn failed')))
  h.find.mockImplementation((_token, id) => (id === 'conv-1' ? makeSession('s-new', socket) : undefined))
  await passGrace()
  expect(dispatch).not.toHaveBeenCalled()
})

it('leaves them to a new CLI that started and could not be bound to the chat', async () => {
  const fresh = makeSession('s-new', socket)
  Object.defineProperty(fresh, 'mcpEndpoint', {
    get: () => {
      throw new Error('gone')
    },
  })
  await failToWake(() => Promise.resolve(fresh))
  await passGrace()
  expect(dispatch).not.toHaveBeenCalled()
})
