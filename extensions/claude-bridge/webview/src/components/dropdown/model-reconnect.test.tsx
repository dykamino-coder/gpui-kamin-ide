import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { reconnectNonce } from '../../signals/connection'
import { activeTabId, tabs } from '../../signals/tabs'
import {
  catalogsLoading, engineCatalogs, serverListsEngines, receiveAgentPreferences, receiveEngineModels,
} from '../../signals/agent'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/types'
import { ModelDropdown } from './ModelDropdown'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => ({ requestEngineModels: request }) }))
vi.mock('preact/hooks', () => ({
  useState: (value: unknown) => [value, vi.fn()],
  useEffect: (effect: () => void) => effect(),
  useRef: () => ({ current: null }),
  useLayoutEffect: () => {},
}))

function render(id: string, status: TabInfo['status'], previous?: TabInfo['status']) {
  activeTabId.value = id
  tabs.value = [
    { id, engine: 'codex', status },
    ...(previous ? [{ id: 'one', engine: 'codex', status: previous }] : []),
  ] as TabInfo[]
  return ModelDropdown()
}

beforeEach(() => {
  vi.useFakeTimers()
  request.mockReset()
  engineCatalogs.value = {}
  receiveAgentPreferences({ defaultEngine: 'codex', engines: [...KNOWN_ENGINES] })
})
afterEach(() => {
  for (const { id } of KNOWN_ENGINES) receiveEngineModels({ engine: id, models: [] })
  vi.useRealTimers()
})

it.each(['disconnected', 'error'] as const)('retries unanswered lists immediately after %s', status => {
  render('one', 'connected')
  receiveEngineModels({ engine: 'claude', models: [] })
  request.mockClear()
  render('one', status)
  expect(catalogsLoading.value.size).toBe(0)
  render('one', 'connected')
  expect(request.mock.calls.map(c => c[1])).toEqual(KNOWN_ENGINES.map(e => e.id).filter(id => id !== 'claude'))
})

it('shares a live request across tabs but replaces it when its socket closes', () => {
  render('one', 'connected')
  request.mockClear()
  render('two', 'connected', 'connected')
  expect(request).not.toHaveBeenCalled()
  vi.advanceTimersByTime(14000)
  render('two', 'connected')
  expect(request.mock.calls).toEqual(KNOWN_ENGINES.map(e => ['two', e.id, false]))
  vi.advanceTimersByTime(1001)
  expect(engineCatalogs.value).toEqual({})
  expect(catalogsLoading.value.size).toBe(KNOWN_ENGINES.length)
})

it('replaces requests lost on a web reconnect even if the CLI stayed attached', () => {
  render('one', 'connected')
  receiveEngineModels({ engine: 'codex', models: [] })
  request.mockClear()
  reconnectNonce.value++
  render('one', 'connected')
  expect(request.mock.calls.map(c => c[1])).toEqual(KNOWN_ENGINES.map(e => e.id).filter(id => id !== 'codex'))
})

it('retries a lost manual refresh before the registry arrives', () => {
  serverListsEngines.value = null
  const menu = render('one', 'connected')
  expect(request).not.toHaveBeenCalled()
  menu.props.onToggle()
  request.mockClear()
  reconnectNonce.value++
  render('one', 'connected')
  expect(request.mock.calls).toEqual(KNOWN_ENGINES.map((e, i) => ['one', e.id, i === 0]))
})

it('refreshes failed catalogs at reconnect even after the original timeout', () => {
  render('one', 'connected')
  vi.advanceTimersByTime(16000)
  request.mockClear()
  render('one', 'disconnected')
  render('one', 'connected')
  expect(request).toHaveBeenCalledTimes(KNOWN_ENGINES.length)
})
