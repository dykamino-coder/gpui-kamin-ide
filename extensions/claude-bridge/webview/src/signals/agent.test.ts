import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KNOWN_ENGINES, type AgentEngineInfo } from '@kamin/bridge-contracts/types'
import {
  catalogsLoading,
  dashboardUrl,
  defaultEngine,
  engineAuth,
  engineBlock,
  engineCatalogs,
  engineInfo,
  engines,
  noEngineNotice,
  offeredEngines,
  receiveAgentPreferences,
  receiveEngineAccount,
  receiveEngineModels,
  requestingCatalog,
} from './agent'

const gpt = {
  id: 'gpt-5.5',
  model: 'gpt-5.5',
  displayName: 'GPT-5.5',
  description: '',
  isDefault: true,
  defaultReasoningEffort: null,
  reasoningEfforts: [],
}

describe('agent engine signals', () => {
  beforeEach(() => {
    engineAuth.value = null
    engineCatalogs.value = {}
    catalogsLoading.value = new Set()
    engines.value = KNOWN_ENGINES
    defaultEngine.value = 'claude'
  })

  it('honours a live sign-out and recovery over earlier preferences and catalog replies', () => {
    const on = { loggedIn: true, reason: null }
    receiveAgentPreferences({ defaultEngine: 'codex', auth: { claude: on, codex: on } })
    const block = () => engineBlock('codex', engineAuth.value, engineCatalogs.value.codex)
    receiveEngineAccount('codex', { loggedIn: false })
    receiveEngineModels({ engine: 'codex', models: [gpt], signedOut: null })
    expect(block()).toContain('not signed in')
    receiveEngineAccount('codex', { loggedIn: true })
    receiveEngineModels({ engine: 'codex', models: [gpt], signedOut: 'expired' })
    expect(block()).toBeNull()
    expect(engineAuth.value?.claude).toEqual(on)
    expect(engineCatalogs.value.codex?.models).toEqual([gpt])
  })

  it('stores an engine list and ends its loading state', () => {
    requestingCatalog('codex')
    receiveEngineModels({ engine: 'codex', models: [gpt] })
    expect(engineCatalogs.value.codex?.models).toEqual([gpt])
    expect(catalogsLoading.value.has('codex')).toBe(false)
    expect(engineBlock('codex', null, engineCatalogs.value.codex)).toBeNull()
  })

  it('an engine list that never comes back ends its loading with a visible outcome', () => {
    vi.useFakeTimers()
    try {
      requestingCatalog('antigravity', 100)
      vi.advanceTimersByTime(100)
      expect(catalogsLoading.value.has('antigravity')).toBe(false)
      expect(engineCatalogs.value.antigravity?.error).toMatch(/did not send/)
      // A late reply still lands and clears the outcome.
      receiveEngineModels({ engine: 'antigravity', models: [gpt] })
      expect(engineCatalogs.value.antigravity?.error).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a refresh that never comes back keeps the list it had', () => {
    vi.useFakeTimers()
    try {
      receiveEngineModels({ engine: 'codex', models: [gpt] })
      requestingCatalog('codex', 100)
      vi.advanceTimersByTime(100)
      expect(catalogsLoading.value.has('codex')).toBe(false)
      expect(engineCatalogs.value.codex).toEqual({ engine: 'codex', models: [gpt] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a list that cannot be read again stays, with the reason', () => {
    receiveEngineModels({ engine: 'codex', models: [gpt], signedOut: 'expired' })
    receiveEngineModels({ engine: 'codex', models: [], error: 'This chat is disconnected.' })
    expect(engineCatalogs.value.codex).toEqual({ engine: 'codex', models: [gpt], signedOut: 'expired', error: 'This chat is disconnected.' })
    receiveEngineModels({ engine: 'codex', models: [gpt] })
    expect(engineCatalogs.value.codex).toEqual({ engine: 'codex', models: [gpt] })
  })

  it('a server that registers no engine offers none', () => {
    receiveAgentPreferences({ defaultEngine: 'claude', engines: [] })
    expect(engines.value).toEqual([])
    expect(offeredEngines.value).toEqual([])
  })

  it('keeps the list when a chat reports the sign-in gate', () => {
    receiveEngineModels({ engine: 'codex', models: [gpt] })
    receiveEngineAccount('codex', { loggedIn: false })
    expect(engineCatalogs.value.codex?.models).toEqual([gpt])
    expect(engineBlock('codex', null, engineCatalogs.value.codex)).toMatch(/not signed in.*dashboard/)
  })

  it('takes the main agent the server names, and nothing that is not an engine id (W36)', () => {
    receiveAgentPreferences({ defaultEngine: 'codex' })
    expect(defaultEngine.value).toBe('codex')
    receiveAgentPreferences({ defaultEngine: 'Not an engine' as never })
    receiveAgentPreferences({})
    expect(defaultEngine.value).toBe('codex')
    receiveAgentPreferences({ defaultEngine: 'gemini' })
    expect(defaultEngine.value).toBe('gemini')
  })

  it('takes the engine registry the server sends, including engines this client never knew (W36)', () => {
    const renamed: AgentEngineInfo = { ...KNOWN_ENGINES[1]!, name: 'GPT' }
    receiveAgentPreferences({
      engines: [renamed, { ...renamed, id: 'gemini' }, { ...renamed, id: '' }],
    })
    expect(engines.value.map((info) => info.id)).toEqual(['codex', 'gemini'])
    expect(engineInfo('codex').name).toBe('GPT')
    // Not in the server's list: the stand-in description, never a crash.
    expect(engineInfo('claude').name).toBe('Claude')
    expect(engineInfo(undefined).id).toBe('claude')
  })

  it.each(
    KNOWN_ENGINES.flatMap((engine) => [
      { engine, catalog: undefined },
      { engine, catalog: [] },
      { engine, catalog: [{ name: '/native', description: 'Native command' }] },
    ]),
  )('resolves $engine.id commands from its registry, preserving $catalog', ({ engine, catalog }) => {
    engines.value = [{ ...engine, slashCommands: catalog }]
    expect(engineInfo(engine.id).slashCommands).toEqual(catalog ?? engine.slashCommands)
  })

  it('marks an engine the server cannot run as unavailable with its reason', () => {
    receiveEngineModels({
      engine: 'codex',
      models: [],
      unavailable: 'codex is not installed on this Bridge server',
    })
    expect(engineBlock('codex', null, engineCatalogs.value.codex)).toBe(
      'ChatGPT is unavailable: codex is not installed on this Bridge server',
    )
    receiveEngineModels({ engine: 'codex', models: [gpt] })
    expect(engineBlock('codex', null, engineCatalogs.value.codex)).toBeNull()
  })

  it('offers every registered engine once the server reports their sign-in', () => {
    engineAuth.value = null
    expect(offeredEngines.value.map((info) => info.id)).toEqual(KNOWN_ENGINES.map((info) => info.id))
    const on = { loggedIn: true, reason: null }
    receiveAgentPreferences({ auth: { claude: on, codex: on } })
    // An older server without the third engine: no empty group for it.
    expect(offeredEngines.value.map((info) => info.id)).toEqual(['claude', 'codex'])
  })
})

describe('engine sign-in state', () => {
  const out = { loggedIn: false, reason: 'X is signed out.' }
  const on = { loggedIn: true, reason: null }
  const unknown = { loggedIn: null, reason: null }

  it('keeps the pushed state and blocks only a signed-out engine', () => {
    engineAuth.value = null
    receiveAgentPreferences({ auth: { claude: out, codex: on } })
    expect(engineAuth.value).toEqual({ claude: out, codex: on })
    expect(engineBlock('claude', engineAuth.value, undefined)).toBe('X is signed out.')
    expect(engineBlock('codex', engineAuth.value, undefined)).toBeNull()
  })

  it('never blocks on an unknown state, and the live push beats an older list reply', () => {
    const stale = {
      engine: 'codex' as const,
      models: [gpt],
      signedOut: 'ChatGPT is not signed in.',
    }
    expect(engineBlock('claude', { claude: unknown, codex: unknown }, undefined)).toBeNull()
    expect(engineBlock('codex', { claude: unknown, codex: unknown }, stale)).toMatch(/not signed in/)
    expect(engineBlock('codex', { claude: on, codex: on }, stale)).toBeNull()
  })

  it('names every engine when none can run', () => {
    expect(noEngineNotice(['Claude', 'ChatGPT'])).toBe(
      'Neither Claude nor ChatGPT is signed in on this Bridge server. Sign in from the Bridge dashboard.',
    )
    expect(noEngineNotice(['Claude', 'ChatGPT', 'Antigravity'])).toBe(
      'None of Claude, ChatGPT or Antigravity is signed in on this Bridge server. Sign in from the Bridge dashboard.',
    )
  })

  it('points at the dashboard of the connected server', () => {
    expect(dashboardUrl('ws://localhost:3456/ws/session')).toBe('http://localhost:3456/ui')
    expect(dashboardUrl('wss://bridge.example.test')).toBe('https://bridge.example.test/ui')
  })
})
