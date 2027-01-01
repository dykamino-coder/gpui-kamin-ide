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
let hear: (tab: string, update: object) => void = () => {}
const bridge = { interruptSession, onSessionActivity: (fn: typeof hear) => { hear = fn; return () => {} } } as unknown as KaminBridgeApi
const page = { bridge, promptDebounceTimers: { current: new Map() } } as never
listenToActivity(page, createActivity(page), () => true)

const works = (isWorking: boolean) => act(() => hear('t', { hookDriven: true, rawTitle: '', isWorking, promptReady: !isWorking }))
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

it('a stop that arrived is not spoken of, also when the connection breaks right after it', () => {
  act(press)
  works(false)
  link('connecting')
  link('connected')
  works(true) // the next turn
  expect(said()).toBe('')
  act(press)
  link('connecting')
  works(false)
  link('connected')
  works(true)
  expect(said()).toBe('')
})

it('a stop that was lost with its connection is told of once the agent is seen working, and the answer goes on', () => {
  words('one')
  act(press)
  words('one two') // on its way while the stop goes
  expect(shown()).not.toContain('one two')
  link('connected', { transportFailure: 'timeout' })
  link('connecting', { retryAttempt: 1 })
  expect(said()).toBe('')
  works(true)
  expect(said()).toBe('')
  link('connected')
  expect(said()).toContain('The connection was lost when you stopped the agent, and it is still working.')
  // In a narrow chat they go below the words together.
  expect([...root.querySelectorAll('[data-unheard-stop] > div > button')].map((b) => b.textContent)).toEqual(['Stop', 'Dismiss'])
  words('one two three')
  expect(shown()).toContain('one two three')
  act(() => (root.querySelector('button') as HTMLButtonElement).click())
  expect(interruptSession).toHaveBeenCalledTimes(2)
  expect(said()).toBe('')
  works(false)
  expect(said()).toBe('')
})

it('nothing of a turn is claimed while its server has not said whether it runs', () => {
  act(press)
  link('connecting')
  act(() => hear('t', { hookDriven: true, isWorking: true, promptReady: false, unconfirmed: true }))
  link('connected')
  expect([turnBusy('t'), canShowTurnActivity.value, said()]).toEqual([false, false, ''])
  works(false) // it arrived
  expect([turnBusy('t'), canShowTurnActivity.value, said()]).toEqual([false, true, ''])
  works(true)
  expect([turnBusy('t'), canShowTurnActivity.value, said()]).toEqual([true, true, ''])
})

it('the same when the page lost its workspace, and pressed while it was away', () => {
  act(() => { workspaceOnline.value = false; workspaceLink('closed') })
  act(press)
  act(() => { workspaceOnline.value = true; workspaceLink('open') })
  expect(said()).toBe('')
  works(true)
  expect(said()).not.toBe('')
  works(false)
  expect(said()).toBe('')
})
