// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { TabActivity } from '../../../../packages/client/host/tab-activity'
import { CliLinkNotice } from './CliLinkNotice'
import { cliLinks, noteCliLink } from '../../signals/cli-link'
import { tabs } from '../../signals/tabs'

const root = document.createElement('div')
const notices = () => [...root.querySelectorAll('[data-cli-link-notice]')]
let activity: TabActivity
/** A server frame on its way through the client into the page. */
const receive = (frame: object, sessionId = 'one') =>
  act(() => noteCliLink('tab', activity.read({ type: 'session:activity', sessionId, hookDriven: true, ...frame }).cliLink))

beforeEach(() => {
  vi.useFakeTimers()
  activity = new TabActivity()
  cliLinks.value = new Map()
  tabs.value = [{ id: 'tab', status: 'connected' }] as typeof tabs.value
  act(() => render(<CliLinkNotice tabId="tab" />, root))
})
afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
})

it('shows one state that counts the silence and goes when the CLI answers', () => {
  expect(notices()).toHaveLength(0)
  for (let n = 0; n < 3; n++) {
    receive({ cliLink: { state: 'lost', silentMs: 10_000 } })
    receive({ isWorking: true, promptReady: false })
    expect(notices()).toHaveLength(1)
    expect(notices()[0]!.textContent).toBe(
      'Claude CLI is not responding (10 s). New messages wait up to 30 s, then return to the input.',
    )
    act(() => void vi.advanceTimersByTime(5000))
    expect(notices()[0]!.textContent).toContain('(15 s)')
    receive({ cliLink: null })
    expect(notices()).toHaveLength(0)
  }
})

it('names a CLI that never connected as such', () => {
  receive({ cliLink: { state: 'never', silentMs: 15_000 } })
  expect(notices()[0]!.textContent).toContain('has not connected to Bridge since it started (15 s)')
})

it('keeps the state in the last update a reloaded page gets', () => {
  receive({ cliLink: { state: 'lost', silentMs: 10_000 } })
  const last = activity.read({ type: 'session:activity', sessionId: 'one', hookDriven: true, isWorking: false })
  expect(last.cliLink).toEqual({ state: 'lost', since: Date.now() - 10_000 })
})

it('does not carry the state to another process or show it without a connection', () => {
  receive({ cliLink: { state: 'lost', silentMs: 10_000 } })
  act(() => void (tabs.value = [{ id: 'tab', status: 'connecting' }] as typeof tabs.value))
  expect(notices()).toHaveLength(0)
  act(() => void (tabs.value = [{ id: 'tab', status: 'connected' }] as typeof tabs.value))
  expect(notices()).toHaveLength(1)
  receive({ isWorking: false }, 'two')
  expect(notices()).toHaveLength(0)
})
