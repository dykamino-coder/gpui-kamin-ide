// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { createActivity, listenToActivity } from '../../hooks/bridge-listeners/activity'
import { workspaceOnline } from '../../signals/connection'
import { applyStreamingEntry, getJsonlEntries } from '../../signals/jsonl'
import { workspaceLink } from '../../signals/lost-link'
import { activeTabId, tabs } from '../../signals/tabs'
import { canShowTurnActivity } from '../../signals/turn-activity'
import { turnBusy } from '../../lib/turn-busy'
import { forgetTabSignals } from '../../signals/tab-lifetime'
import { useTabSend } from '../input-bar/useTabSend'
import { UnheardStopNotice } from './UnheardStopNotice'

const root = document.createElement('div')
const interruptSession = vi.fn()
const dismissStop = vi.fn()
let hear: (tab: string, update: object) => void = () => {}
let tell: (tab: string, stop: string | null) => void = () => {}
const bridge = {
  interruptSession, dismissStop,
  onSessionActivity: (fn: typeof hear) => { hear = fn; return () => {} },
  onSessionStop: (fn: typeof tell) => { tell = fn; return () => {} },
} as unknown as KaminBridgeApi
const page = { bridge, promptDebounceTimers: { current: new Map() } } as never
listenToActivity(page, createActivity(page), () => true)

const works = (isWorking: boolean) => act(() => hear('t', { hookDriven: true, rawTitle: '', isWorking, promptReady: !isWorking }))
/** What the host says of the Stop, to every view (turn-stop.test.ts). */
const stop = (state: string | null) => act(() => tell('t', state))
const link = (status: string, more = {}) => act(() => { tabs.value = [{ id: 't', status, ...more }] as never })
const said = () => root.querySelector('[data-unheard-stop]')?.textContent ?? ''
let press = () => {}
function Page() {
  const send = useTabSend(bridge)
  press = () => send.stop('t')
  return <UnheardStopNotice bridge={bridge} tabId="t" />
}
const words = (text: string) => act(() => applyStreamingEntry('t', { type: 'assistant', uuid: 'a', __streaming: true, message: { id: 'm', role: 'assistant', content: [{ type: 'text', text }] } } as never))
const shown = () => JSON.stringify(getJsonlEntries('t'))

beforeEach(() => {
  interruptSession.mockClear()
  dismissStop.mockClear()
  activeTabId.value = 't'
  link('connected')
  works(true)
  act(() => render(<Page />, root))
})
afterEach(() => {
  act(() => render(null, root))
  workspaceOnline.value = true
  workspaceLink('open')
  forgetTabSignals('t')
})

it('a stop that was lost with its connection is told of once the host says so, and the answer goes on', () => {
  words('one')
  act(press)
  stop('asked')
  words('one two') // on its way while the stop goes
  expect(shown()).not.toContain('one two')
  stop('lost')
  link('connecting', { retryAttempt: 1 })
  link('connected')
  works(true)
  expect(said()).toBe('')
  stop('missed')
  expect(said()).toContain('The connection was lost when you stopped the agent, and it is still working.')
  // In a narrow chat they go below the words together.
  expect([...root.querySelectorAll('[data-unheard-stop] > div > button')].map((b) => b.textContent)).toEqual(['Stop', 'Dismiss'])
  words('one two three')
  expect(shown()).toContain('one two three')
  act(() => (root.querySelector('button') as HTMLButtonElement).click())
  expect(interruptSession).toHaveBeenCalledTimes(2)
  stop('asked')
  expect(said()).toBe('')
})

it('a view that opens later says it too, and a word of the person ends it for all', () => {
  stop('missed') // pressed elsewhere: the snapshot of the chat tells it here
  expect(said()).not.toBe('')
  act(() => (root.querySelectorAll('button')[1] as HTMLButtonElement).click())
  expect(dismissStop).toHaveBeenCalledWith('t')
  expect(said()).toBe('')
})

it('nothing of a turn is claimed while its server has not said whether it runs', () => {
  act(press)
  stop('asked')
  link('connecting')
  stop('lost')
  act(() => hear('t', { hookDriven: true, isWorking: true, promptReady: false, unconfirmed: true }))
  link('connected')
  expect([turnBusy('t'), canShowTurnActivity.value, said()]).toEqual([false, false, ''])
  works(false) // it arrived
  stop(null)
  expect([turnBusy('t'), canShowTurnActivity.value, said()]).toEqual([false, true, ''])
  works(true)
  expect([turnBusy('t'), canShowTurnActivity.value, said()]).toEqual([true, true, ''])
})

it('a view that was hidden hears of the connection first: until it hears of the turn, none runs', () => {
  expect(turnBusy('t')).toBe(true)
  link('connecting')
  link('connected')
  expect([turnBusy('t'), canShowTurnActivity.value]).toEqual([false, false])
  works(true)
  expect([turnBusy('t'), canShowTurnActivity.value]).toEqual([true, true])
})

it.each([true, false])('a page that lost its workspace: the host heard the stop %s', heard => {
  const workspace = (open: boolean) => act(() => { workspaceOnline.value = open; workspaceLink(open ? 'open' : 'closed') })
  if (heard) act(press)
  workspace(false)
  if (!heard) act(press)
  workspace(true)
  expect(said()).toBe('')
  // The snapshot: what the host knows comes first, and it may speak of an earlier stop.
  stop(heard ? 'asked' : null)
  works(true)
  expect(said() !== '').toBe(!heard)
  works(false)
  expect(said()).toBe('')
})
