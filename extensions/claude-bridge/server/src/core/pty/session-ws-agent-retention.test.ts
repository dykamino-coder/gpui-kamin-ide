import { expect, it, vi } from 'vitest'

vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../engine/engine-auth', () => ({ engineAuthState: async () => ({}), mainAgentRefusal: async () => null }))
import { agentPreferencesPayload, type AgentWsDeps, MAIN_AGENT_UNREADABLE } from './session-ws-agent'
import { runtimeCounterValues } from '../utils/runtime-counters'

it('bounds remembered preferences across token churn while preserving recent confirmed choices', async () => {
  const deps: AgentWsDeps = { runtime: () => ({}) as never, getDefaultEngine: async () => 'codex' }
  for (let i = 0; i < 1000; i++) await agentPreferencesPayload(`synthetic-${i}`, deps)
  expect(runtimeCounterValues().confirmedMainAgent).toBe(256)
  const failed: AgentWsDeps = {
    ...deps,
    getDefaultEngine: async () => {
      throw new Error('EIO')
    },
  }
  expect(await agentPreferencesPayload('synthetic-999', failed)).toMatchObject({
    defaultEngine: 'codex',
    error: MAIN_AGENT_UNREADABLE,
  })
  const evicted = await agentPreferencesPayload('synthetic-0', failed)
  expect(evicted.error).toBe(MAIN_AGENT_UNREADABLE)
  expect(evicted.defaultEngine).toBeUndefined()
  for (let i = 1000; i < 2000; i++) await agentPreferencesPayload(`synthetic-${i}`, deps)
  expect(runtimeCounterValues().confirmedMainAgent).toBe(256)
})
