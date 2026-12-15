import { beforeEach, expect, it, vi } from 'vitest'
import { listAntigravityModels } from './antigravity-model-settings'
import { resetAntigravityDefaultModelForTests } from './antigravity-default-model'
import { handleAgentWsMessage } from './session-ws-agent'

const { command, load, send } = vi.hoisted(() => ({ command: vi.fn(), load: vi.fn(), send: vi.fn() }))
vi.mock('./antigravity-catalog', () => ({ loadAntigravityModels: load, runAntigravityCommand: command }))
vi.mock('./session-io', () => ({ sendToClient: send }))
vi.mock('./engine-drivers', () => ({ engineDriver: () => ({ listModels: listAntigravityModels }) }))

const request = () => handleAgentWsMessage({} as never, { type: 'engine:models', engine: 'antigravity' }, 'tok')
const reply = JSON.stringify({ status: 'SUCCESS', command: { name: 'model', data: { id: 'fake-high' } } })
beforeEach(() => {
  resetAntigravityDefaultModelForTests()
  vi.clearAllMocks()
  load.mockResolvedValue([
    { id: 'fake-medium', name: 'Fake (Medium)' },
    { id: 'fake-high', name: 'Fake (High)' },
  ])
})

it('publishes the list before /model finishes, then sends the confirmed default only once', async () => {
  const pending = Promise.withResolvers<string>()
  command.mockReturnValueOnce(pending.promise)
  const first = request()
  await vi.waitFor(() => expect(command).toHaveBeenCalledOnce())
  expect(send).toHaveBeenCalledExactlyOnceWith(
    {},
    expect.objectContaining({
      models: [expect.objectContaining({ displayName: 'Fake', isDefault: false })],
    }),
  )
  pending.resolve(reply)
  await first
  expect(send).toHaveBeenLastCalledWith(
    {},
    expect.objectContaining({
      models: [expect.objectContaining({ model: 'fake-high', isDefault: true })],
    }),
  )
  await request()
  expect(send).toHaveBeenCalledTimes(3)
  expect(command).toHaveBeenCalledOnce()
})

it('does not duplicate the list when the default is unavailable', async () => {
  command.mockRejectedValueOnce(new Error('unavailable'))
  await request()
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]?.[1].models).toHaveLength(1)
})

it('skips the second CLI process when the model list failed', async () => {
  load.mockRejectedValueOnce(new Error('offline'))
  await request()
  expect(command).not.toHaveBeenCalled()
  expect(send.mock.calls[0]?.[1].error).toBe('offline')
})
