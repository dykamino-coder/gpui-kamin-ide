import { afterEach, beforeEach, expect, it } from 'vitest'

import { bridge, pressEscape } from './escape.test-support'
import { tabPromptReady } from '../signals/connection'
import { activeTabId, tabs } from '../signals/tabs'
import { tabActivity, tabWaiting } from '../signals/ui'

beforeEach(() => {
  tabs.value = [{ id: 'a', status: 'connected' }] as typeof tabs.value
  activeTabId.value = 'a'
  tabPromptReady.value = new Map([['a', false]])
})
afterEach(() => {
  tabs.value = []; activeTabId.value = null
  tabPromptReady.value = new Map(); tabWaiting.value = new Map(); tabActivity.value = new Map()
})

function press(state: { waiting: boolean; working: boolean }): void {
  tabWaiting.value = new Map([['a', state.waiting]])
  tabActivity.value = new Map([['a', { isWorking: state.working }]]) as unknown as typeof tabActivity.value
  pressEscape()
}

it('closes a CLI panel with Escape alone', () => {
  press({ waiting: true, working: false })
  expect(bridge.escapeSession).toHaveBeenCalledTimes(1)
  expect(bridge.sendInput).not.toHaveBeenCalled()
})

it.each([{ waiting: false, working: true }, { waiting: true, working: true }])(
  'clears the CLI input line after stopping a turn: %j', (state) => {
    press(state)
    expect(bridge.escapeSession).toHaveBeenCalledTimes(1)
    expect(bridge.sendInput).toHaveBeenCalledWith('a', '\x15')
  })
