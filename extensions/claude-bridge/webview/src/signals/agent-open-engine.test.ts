// An engine the server describes is a full engine in the chat, even one this
// client build has never heard of (W36).
import { afterEach, expect, it } from 'vitest'
import { KNOWN_ENGINES, type AgentEngineInfo } from '@kamin/bridge-contracts/types'
import {
  catalogRequest, serverListsEngines, defaultEngine, engineCatalogs, engineInfo, engines, receiveAgentPreferences, receiveEngineModels,
} from './agent'

const fourth: AgentEngineInfo = {
  id: 'nova', name: 'Nova', icon: 'fa-star', newChats: 'New chats run Nova', cliName: 'Nova CLI',
  modes: 'session', reportsEffort: true, hasConsole: true, consoleModeHint: null, consoleWaitsForOutput: true,
  saysNoPlanLimits: false, pricing: 'unpriced',
}
afterEach(() => {
  serverListsEngines.value = null
  engines.value = KNOWN_ENGINES
  engineCatalogs.value = {}
  defaultEngine.value = 'claude'
})

it('requests catalogs when the registry arrives without a readable main agent', () => {
  defaultEngine.value = 'codex'
  receiveAgentPreferences({ error: 'unavailable' })
  expect(serverListsEngines.value).toBeNull()
  receiveAgentPreferences({ engines: [fourth], error: 'unavailable' })
  expect(serverListsEngines.value).toBe(true)
  expect(defaultEngine.value).toBe('codex')
  expect(catalogRequest(fourth.id)).toBe('engine:models')
})

it('takes a fourth engine from the server registry, as main agent and with its models', () => {
  receiveAgentPreferences({ defaultEngine: 'nova', engines: [...KNOWN_ENGINES, fourth] } as never)
  expect(engines.value.map((info) => info.id)).toContain('nova')
  expect(defaultEngine.value).toBe('nova')
  receiveEngineModels({ engine: 'nova', models: [{ id: 'n1', model: 'n1', displayName: 'Nova 1', description: '', isDefault: true, defaultReasoningEffort: null, reasoningEfforts: [] }] } as never)
  expect(engineCatalogs.value.nova?.models).toHaveLength(1)
  expect(engineInfo('nova')).toMatchObject({ name: 'Nova', cliName: 'Nova CLI', consoleWaitsForOutput: true })
})

it('never describes an engine it has no description of with another engine\'s traits', () => {
  const info = engineInfo('nova')
  expect(info.id).toBe('nova')
  expect(info.name).not.toBe('Claude')
  expect(info.consoleModeHint).toBeNull()
  expect(info.slashCommands).toEqual([])
  // Data that names no engine is still the legacy engine's.
  expect(engineInfo(undefined).id).toBe('claude')
})

it('rejects what is not an engine id', () => {
  receiveAgentPreferences({ defaultEngine: 'Not An Id!', engines: [{ ...fourth, id: '' }, fourth] } as never)
  expect(defaultEngine.value).toBe('claude')
  expect(engines.value.map((info) => info.id)).toEqual(['nova'])
})
