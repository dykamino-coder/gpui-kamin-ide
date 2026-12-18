// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { CliPanelNotice } from './CliPanelNotice'
import { tabActivity, tabWaiting } from '../../signals/ui'
import { tabs } from '../../signals/tabs'
import { activeWidgets } from '../../signals/widgets'

const root = document.createElement('div')
const interruptSession = vi.fn()
const bridge = { interruptSession } as unknown as KaminBridgeApi
const show = () => act(() => render(<CliPanelNotice bridge={bridge} tabId="tab" />, root))
const notice = () => root.querySelector('[data-cli-panel-notice]')

beforeEach(() => {
  interruptSession.mockClear()
  tabs.value = [{ id: 'tab', status: 'connected' }] as typeof tabs.value
  tabActivity.value = new Map([['tab', { rawTitle: '', isWorking: false }]])
  tabWaiting.value = new Map([['tab', true]])
  activeWidgets.value = []
})

it('names an idle CLI held by its own panel and closes it through Stop', () => {
  show()
  expect(notice()?.textContent).toContain('The CLI is waiting in a panel it opened')
  act(() => (root.querySelector('button') as HTMLButtonElement).click())
  expect(interruptSession).toHaveBeenCalledExactlyOnceWith('tab')
})

it.each([
  ['the CLI is not waiting', () => (tabWaiting.value = new Map([['tab', false]]))],
  ['a turn runs (its own question)', () => (tabActivity.value = new Map([['tab', { rawTitle: '', isWorking: true }]]))],
  ['the chat shows the question itself', () => (activeWidgets.value = [{ data: { tabId: 'tab' } }] as typeof activeWidgets.value)],
  ['the chat is not connected', () => (tabs.value = [{ id: 'tab', status: 'connecting' }] as typeof tabs.value)],
])('stays away when %s', (_case, set) => {
  set()
  show()
  expect(notice()).toBeNull()
})
