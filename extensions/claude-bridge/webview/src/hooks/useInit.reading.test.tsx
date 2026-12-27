// @vitest-environment jsdom
// The place and the folds of a chat live in the page as long as the tab they were
// made in. A late reply, another connection or a newer choice of another window
// must not leave the reader with somebody else's.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi, LayoutState, StartState } from '@kamin/bridge-contracts/types'

vi.mock('../lib/bridge-transport', () => ({ snd() {}, sub: () => () => {} }))
vi.mock('../lib/webview-api', () => ({ vscodeApi: { getState: () => ({}), setState: vi.fn() } }))
import { useInit } from './useInit'
import { activeTabId, tabs } from '../signals/tabs'
import { isTurnStepsOpen, toggleTurnSteps, turnStepsMode, turnStepsOpen } from '../signals/turn-steps'
import { rememberScroll, tabScrollMemory } from '../signals/scroll-memory'
import { initFailure } from '../signals/ui'

const root = document.createElement('div')
const flush = async () => { for (let i = 0; i < 12; i++) await act(() => Promise.resolve()) }
function pending<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const chat = (id: string, conversationId: string | undefined = 'A') =>
  ({ id, conversationId, label: id, status: 'connected', createdAt: '2026-12-01' }) as StartState['tabs'][number]
const start = (id: string, layout?: LayoutState) => ({
  config: { serverUrl: 'http://example.invalid', token: id }, tabs: [chat(id)], activeTabId: id, persisted: [], layout,
})
const saved = (id: string, open = true): LayoutState => ({ reading: {
  owners: [chat(id)],
  steps: [[JSON.stringify([id, 'same', null]), open]],
  places: [[id, { atBottom: false, scrollTop: 81, changedAt: 1 }]],
} })
const cleared = (id: string): LayoutState => ({ turnSteps: 'folded', reading: { owners: [chat(id)], steps: [] } })
const place = { scrollTop: 81, atBottom: false }
const shown = (id: string) => [tabScrollMemory.get(id)?.scrollTop, isTurnStepsOpen('same')]

const unnamed = (id: string) => ({ ...chat(id), conversationId: undefined }) as StartState['tabs'][number]

function mount(over: Record<string, unknown>) {
  let folder: (() => void) | undefined
  const api = {
    requestJsonlReplay: vi.fn(), setLayout: vi.fn(), getLayout: vi.fn(async () => ({})),
    onWorkspaceFolderChanged: (listener: () => void) => { folder = listener; return () => {} },
    ...over,
  }
  function Probe() {
    useInit(api as unknown as KaminBridgeApi, 'chat')
    return null
  }
  act(() => render(<Probe />, root))
  return { switchFolder: () => folder!() }
}
function show(...list: StartState['tabs']) {
  act(() => {
    tabs.value = list
    activeTabId.value = list[0]?.id ?? null
  })
}
afterEach(() => {
  act(() => render(null, root))
  tabs.value = []
  activeTabId.value = null
  tabScrollMemory.clear()
  turnStepsOpen.value = new Map()
  turnStepsMode.value = 'folded'
})

it.each(['getStartState', 'getLayout'])('a reply of %s that comes after the page went gives nothing to the next one', async source => {
  const gate = pending<unknown>()
  mount({
    getStartState: () => source === 'getStartState' ? gate.promise : Promise.resolve(start('old')),
    getLayout: () => gate.promise,
  })
  await flush()
  act(() => render(null, root))
  gate.resolve(source === 'getStartState' ? start('old', saved('old')) : saved('old'))
  await flush()
  expect(initFailure.value).toBeNull()
  expect([tabScrollMemory.size, turnStepsOpen.peek().size]).toEqual([0, 0])
})

it('a folder with another connection does not inherit what was read in the same chat', async () => {
  const getStartState = vi.fn().mockResolvedValueOnce(start('old', {})).mockResolvedValueOnce(start('new', {}))
  const page = mount({ getStartState })
  await flush()
  activeTabId.value = 'old'
  toggleTurnSteps('same')
  rememberScroll('old', place)
  expect(shown('old')).toEqual([81, true])
  act(() => {
    tabs.value = []
    page.switchFolder()
  })
  await flush()
  activeTabId.value = 'new'
  expect(shown('new')).toEqual([undefined, false])
})

it('nor does a tab that takes the place of the old one in a single list', async () => {
  mount({ getStartState: async () => start('old', {}) })
  await flush()
  activeTabId.value = 'old'
  toggleTurnSteps('same')
  rememberScroll('old', place)
  show(chat('new'))
  await flush()
  expect(shown('new')).toEqual([undefined, false])
})

it('a chat open in two tabs keeps its place when one of them closes', async () => {
  mount({ getStartState: async () => ({ ...start('one', {}), tabs: [chat('one'), chat('two')] }) })
  await flush()
  activeTabId.value = 'one'
  toggleTurnSteps('same')
  rememberScroll('one', place)
  show(chat('two'))
  await flush()
  expect(shown('two')).toEqual([81, true])
})

it('the place read just before the tab closed reaches the host', async () => {
  const setLayout = vi.fn()
  mount({ getStartState: async () => start('old', {}), setLayout })
  await flush()
  rememberScroll('old', place)
  show()
  expect(setLayout).toHaveBeenCalledWith({ reading: { places: [['chat:A', expect.objectContaining(place)]] } })
})

it.each([
  ['changed', saved('new', false)],
  ['cleared', cleared('new')],
])('a choice another window has %s is not kept from an earlier reply', async (_name, later) => {
  mount({ getStartState: async () => start('old', saved('old')), getLayout: async () => later })
  await flush()
  activeTabId.value = 'old'
  expect(isTurnStepsOpen('same')).toBe(true)
  show()
  await flush()
  show(chat('new'))
  await flush()
  expect(isTurnStepsOpen('same')).toBe(false)
})

it('the same for a chat that stays open; only a choice made since the read began stays', async () => {
  const reply = pending<LayoutState>()
  const reading = saved('old').reading!
  const both = [...reading.steps!, [JSON.stringify(['old', 'mine', null]), true] as [string, boolean]]
  mount({ getStartState: async () => start('old', { reading: { ...reading, steps: both } }), getLayout: () => reply.promise })
  await flush()
  show(chat('old'), chat('second', 'B'))
  toggleTurnSteps('mine')
  toggleTurnSteps('new')
  reply.resolve({ reading: { owners: [chat('old'), chat('second', 'B')], steps: [[JSON.stringify(['old', 'mine', null]), true]] } })
  await flush()
  expect(['same', 'mine', 'new'].map(isTurnStepsOpen)).toEqual([false, false, true])
})

it.each([
  ['knows nothing of the chat', undefined],
  ['had other choices of it', { owners: [chat('new')], steps: [[JSON.stringify(['new', 'other', null]), true]] }],
])('a new chat keeps its place and steps when it gets its id, and the host that %s takes them', async (_name, reading) => {
  const setLayout = vi.fn()
  mount({
    getStartState: async () => ({ ...start('new', {}), tabs: [unnamed('new')] }),
    getLayout: async () => ({ reading }), setLayout,
  })
  await flush()
  activeTabId.value = 'new'
  toggleTurnSteps('same')
  rememberScroll('new', place)
  setLayout.mockClear()
  show(chat('new'))
  await flush()
  expect(shown('new')).toEqual([81, true])
  expect(isTurnStepsOpen('other')).toBe(!!reading)
  expect(setLayout).toHaveBeenCalledWith({ reading: { steps: [[JSON.stringify(['chat:A', 'same', null]), true]] } })
  window.dispatchEvent(new Event('pagehide'))
  expect(setLayout).toHaveBeenLastCalledWith({ reading: { places: [['chat:A', expect.objectContaining(place)]] } })
})

it.each([
  ['another chat', chat('tab', 'B')],
  ['a chat without an id', unnamed('tab')],
])('a named tab that now shows %s starts without them', async (_name, next) => {
  mount({ getStartState: async () => start('tab', {}) })
  await flush()
  activeTabId.value = 'tab'
  toggleTurnSteps('same')
  rememberScroll('tab', place)
  show(next)
  await flush()
  expect(shown('tab')).toEqual([undefined, false])
})
