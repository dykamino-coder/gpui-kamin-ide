// @vitest-environment jsdom
// A refused pick of another engine: the reason is said once.
import type { KaminBridgeApi, SessionRestarted, TabInfo } from '@kamin/bridge-contracts/types'
import { beforeEach, expect, it } from 'vitest'
import { activeTabId, tabs } from '../../signals/tabs'
import { toasts } from '../../signals/toasts'
import { chatEngine, engineSwitchByTab } from '../../signals/engine-switch'
import { listenToSession } from './session'

const refusal: SessionRestarted = { inPlace: true, engineNotice: 'Could not switch the agent: ChatGPT is disabled.' }
let fire!: (tabId: string, data: SessionRestarted) => void

beforeEach(() => {
  toasts.value = []
  tabs.value = [{ id: 'open', engine: 'claude' }, { id: 'other', engine: 'claude' }] as TabInfo[]
  activeTabId.value = 'open'
  const bridge = new Proxy({}, { get: (_, name) => (heard: typeof fire) => {
    if (name === 'onSessionRestarted') fire = heard
    return () => {}
  } }) as KaminBridgeApi
  listenToSession({ bridge, role: 'chat' } as never, { forgetActivitySource() {} } as never)
})

it.each([
  ['open', undefined, 1],
  ['open', true, 0], // it stands beside the input, with the message that came back
  ['other', true, 1],
])('in the %s chat, with a message that comes back: %s', (tab, returns, times) => {
  fire(tab, { ...refusal, ...(returns && { returns }) })
  expect(toasts.peek()).toHaveLength(times)
})

it.each(['refused', 'committed'])('settles a switch made in another view before the next list (%s)', outcome => {
  const goesTo = { engine: 'codex', model: 'gpt-5.5' } as const
  tabs.value = tabs.peek().map(tab => ({ ...tab, goesTo }))
  fire('open', { engine: 'claude', leaving: true })
  expect(chatEngine('open')).toBe('codex')
  fire('open', outcome === 'refused' ? refusal : { ...goesTo, sessionId: 'new' })
  expect(chatEngine('open')).toBe(outcome === 'refused' ? 'claude' : 'codex')
  expect(engineSwitchByTab.peek().has('open')).toBe(false)
  expect(engineSwitchByTab.peek().get('other')).toMatchObject(goesTo)
})
