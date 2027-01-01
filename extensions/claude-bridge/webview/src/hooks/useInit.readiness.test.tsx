// @vitest-environment jsdom
// The first frame of a page says whether a turn is under way; the events of a chat come later.
import { afterEach, expect, it } from 'vitest'
import { bridge, startPage, tab } from './init.test-support'
import { turnBusy } from '../lib/turn-busy'
import { tabPromptReady } from '../signals/connection'

afterEach(() => { tabPromptReady.value = new Map() })

const start = (working?: string[]) => bridge({
  getStartState: async () => ({
    config: { serverUrl: 'http://x', token: 't' }, tabs: [tab('a'), tab('b')], persisted: [], activeTabId: 'a', ...(working && { working }),
  }),
})

it('an idle chat is ready at once, one with a turn under way is not', async () => {
  await startPage(start(['b']))
  expect([turnBusy('a'), turnBusy('b')]).toEqual([false, true])
})

it('a host that does not say it leaves a connected chat ready', async () => {
  await startPage(start())
  expect([turnBusy('a'), turnBusy('b')]).toEqual([false, false])
})

it('what the chat has said itself since counts more', async () => {
  tabPromptReady.value = new Map([['a', true]])
  await startPage(start(['a']))
  expect(turnBusy('a')).toBe(false)
})
