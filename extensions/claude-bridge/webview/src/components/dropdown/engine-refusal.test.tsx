// @vitest-environment jsdom
//! Отказ запуска, сон после запрета и восстановление без повторной отправки.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { KNOWN_ENGINES, type KaminBridgeApi, type TabInfo } from '@kamin/bridge-contracts/types'
import { engineAuth, engineCatalogs, receiveAgentPreferences, receiveEngineModels, releaseCatalogs, catalogsLoading } from '../../signals/agent'
import { activeEngineRefusal, engineRefusal, startRefusal } from '../../signals/engine-refusal'
import { activeTabId, tabs } from '../../signals/tabs'
import { setTabHibernation } from '../../signals/ui'
import { useEngineCatalogs } from './useEngineCatalogs'

const root = document.createElement('div')
const requestEngineModels = vi.fn()
const retryStoredConversation = vi.fn()
const api = { requestEngineModels, retryStoredConversation } as unknown as KaminBridgeApi
const stopped = { id: 'a', engine: 'codex', status: 'error', error: 'ChatGPT is not signed in on this Bridge server.' } as TabInfo

function Probe() {
  useEngineCatalogs(api, activeTabId.value, tabs.value[0]?.status === 'connected', KNOWN_ENGINES)
  return <span>{activeEngineRefusal.value?.message}</span>
}

function show(tab: TabInfo) {
  tabs.value = [tab]
  activeTabId.value = tab.id
  act(() => render(<Probe />, root))
}

function preferences(loggedIn: boolean) {
  act(() => receiveAgentPreferences({ auth: {
    claude: { loggedIn: true, reason: null },
    codex: { loggedIn, reason: loggedIn ? null : 'ChatGPT is disabled by the administrator.' },
  } }))
}

afterEach(() => {
  act(() => render(null, root))
  setTabHibernation('a', null)
  releaseCatalogs([...catalogsLoading.peek()])
  engineAuth.value = null
  engineCatalogs.value = {}
  vi.clearAllMocks()
  vi.useRealTimers()
})

it.each(KNOWN_ENGINES)('classifies terminal refusals for $name without waiting for a catalog', ({ id, name }) => {
  const refusal = (error: string) => engineRefusal({ ...stopped, engine: id, error: name + ' ' + error })
  expect(refusal('is not signed in.')).toMatchObject({ engine: id, kind: 'sign-in', message: name + ' is signed out.' })
  expect(refusal('is disabled by the administrator.')).toMatchObject({ kind: 'disabled' })
  expect(refusal('is unavailable: not installed')).toMatchObject({ kind: 'unavailable' })
  expect(refusal('usage limit reached')).toMatchObject({ kind: 'limit' })
  expect(refusal('disconnected')).toBeNull()
})

it.each(['disabled', 'sign-in', 'limit', 'unavailable'] as const)('prefers a typed %s to legacy wording', kind => {
  expect(engineRefusal({ ...stopped, engineRefusal: kind })?.kind).toBe(kind)
  expect(engineRefusal({ ...stopped, engineRefusal: kind, error: 'Reworded' })?.reason).toBe('Reworded')
  expect(engineRefusal({ ...stopped, engineRefusal: kind, status: 'connected' })).toBeNull()
})

it('shows the sign-in notice with the literal 6.3.289 refusal and no reason code', () => {
  const error = 'Antigravity is not signed in on this Bridge server. Ask an administrator to sign in from the dashboard.'
  expect(engineRefusal({ ...stopped, engine: 'antigravity', error })).toMatchObject({
    reason: error, kind: 'sign-in', message: 'Antigravity is signed out.',
  })
})

it('keeps a missing conversation, token admission and live turn limits separate', () => {
  expect(engineRefusal({ ...stopped, resumeNotFound: true })).toBeNull()
  expect(engineRefusal({ ...stopped, refusal: 'session-limit', status: 'connecting' })).toBeNull()
  expect(engineRefusal({ ...stopped, status: 'connected', error: 'Usage limit reached' })).toBeNull()
  show({ ...stopped, error: 'Usage limit reached' })
  preferences(true)
  expect(requestEngineModels).not.toHaveBeenCalled()
  expect(retryStoredConversation).not.toHaveBeenCalled()
})

it('refreshes sign-in without an open menu and retries a refused chat just once', () => {
  vi.useFakeTimers()
  show(stopped)
  expect(root.textContent).toContain('signed out')
  expect(requestEngineModels).toHaveBeenCalledWith('a', 'codex', true)
  preferences(false)
  act(() => receiveEngineModels({ engine: 'codex', models: [] }))
  act(() => { vi.advanceTimersByTime(30_000) })
  expect(requestEngineModels).toHaveBeenCalledTimes(2)
  preferences(true)
  preferences(true)
  expect(retryStoredConversation.mock.calls).toEqual([['a']])
  act(() => { tabs.value = [{ ...stopped, status: 'connected' }] })
  expect(root.textContent).toBe('')
})

it('checks an asleep history without starting it, then clears the notice on enable', () => {
  setTabHibernation('a', 'asleep')
  show({ ...stopped, status: 'connected' })
  expect(requestEngineModels).toHaveBeenCalledWith('a', 'codex', true)
  preferences(false)
  expect(root.textContent).toContain('disabled')
  preferences(true)
  expect(root.textContent).toBe('')
  expect(retryStoredConversation).not.toHaveBeenCalled()
})

const signedOut = (engine: string) => ({ loggedIn: false, engineRefusal: 'sign-in' as const, reason: engine + ' is not signed in on this Bridge server.' })
const auth = (codex: object) => act(() => receiveAgentPreferences({ auth: { claude: { loggedIn: true, reason: null }, codex } } as never))

it('says the same in every chat of a signed-out engine, whatever state the chat is in', () => {
  const states: Partial<TabInfo>[] = [
    { status: 'connected' }, { status: 'connecting' }, { status: 'error' }, { status: 'disconnected', dormant: true },
    { status: 'disconnected', manuallyDisconnected: true },
  ]
  const said = () => states.map(state => engineRefusal({ id: 'a', engine: 'codex', error: stopped.error, ...state } as TabInfo)?.message)
  auth(signedOut('ChatGPT'))
  expect(said()).toEqual(states.map(() => 'ChatGPT is signed out.'))
  expect(engineRefusal({ id: 'b', engine: 'claude', status: 'connected' } as TabInfo)).toBeNull()
  // A running chat is refused its messages, not its console.
  expect(startRefusal({ id: 'a', engine: 'codex', status: 'connected' } as TabInfo)).toBeNull()
  auth({ loggedIn: true, reason: null })
  expect(engineRefusal({ id: 'a', engine: 'codex', status: 'connected' } as TabInfo)).toBeNull()
})

it('a running chat goes on while its engine is disabled for new ones or the server is away', () => {
  const running = { id: 'a', engine: 'codex', status: 'connected' } as TabInfo
  auth({ loggedIn: false, engineRefusal: 'disabled', reason: 'ChatGPT is disabled by the administrator.' })
  expect(engineRefusal(running)).toBeNull()
  auth(signedOut('ChatGPT'))
  expect(engineRefusal({ ...running, transportFailure: 'refused' } as TabInfo)).toBeNull()
  engineAuth.value = null
  expect(engineRefusal(running)).toBeNull()
})

it.each([
  ['a restored chat', { status: 'disconnected', dormant: true }],
  ['a disconnected chat', { status: 'disconnected', manuallyDisconnected: true }],
  ['a running chat', { status: 'connected' }],
] as const)('%s drops the notice by itself once the engine is signed in, without a new start', (_name, state) => {
  vi.useFakeTimers()
  show({ id: 'a', engine: 'codex', ...state } as TabInfo)
  auth(signedOut('ChatGPT'))
  expect(root.textContent).toContain('signed out')
  act(() => receiveEngineModels({ engine: 'codex', models: [] }))
  requestEngineModels.mockClear()
  act(() => { vi.advanceTimersByTime(30_000) })
  expect(requestEngineModels).toHaveBeenCalledWith('a', 'codex', true)
  auth({ loggedIn: true, reason: null })
  expect(root.textContent).toBe('')
  expect(retryStoredConversation).not.toHaveBeenCalled()
  act(() => receiveEngineModels({ engine: 'codex', models: [] }))
  requestEngineModels.mockClear()
  act(() => { vi.advanceTimersByTime(90_000) })
  expect(requestEngineModels).not.toHaveBeenCalled()
})

it('a restored chat learns the sign-in state before anything is typed in it', () => {
  show({ id: 'a', engine: 'codex', status: 'disconnected', dormant: true } as TabInfo)
  expect(requestEngineModels).toHaveBeenCalledWith('a', 'codex', true)
})
