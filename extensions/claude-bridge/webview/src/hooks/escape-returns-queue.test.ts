// Escape in the chat asks the session to stop its turn AND give back what it
// still holds; local fallback items come back through the draft owner, once.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const f = vi.hoisted(() => ({
  cleanups: [] as (() => void)[],
  active: { value: 'a' },
  tabs: { value: [{ id: 'a', status: 'connected' }] as { id: string; status: string }[] },
  ready: { value: new Map<string, boolean>() },
  activity: { value: new Map<string, { rawTitle: string; isWorking: boolean }>() },
  queue: { value: new Map() },
  submissions: { value: new Map(), peek() { return this.value } },
  clear: vi.fn(),
  abort: vi.fn(),
  returned: vi.fn(),
}))
vi.mock('preact/hooks', () => ({ useEffect: (fn: () => () => void) => f.cleanups.push(fn()) }))
vi.mock('../signals/tabs', () => ({ activeTabId: f.active, tabs: f.tabs }))
vi.mock('../signals/connection', () => ({ tabPromptReady: f.ready }))
vi.mock('../signals/ui', () => ({
  tabWaiting: { value: new Map() },
  unconfirmedWork: { value: new Map() },
  tabActivity: f.activity,
  tabWorking: { get value() { return new Map([...f.activity.value].map(([id, a]) => [id, a.isWorking])) } },
}))
vi.mock('../signals/queue', () => ({ localQueue: f.queue, clearLocalQueue: f.clear }))
vi.mock('../signals/submissions', () => ({ submissions: f.submissions }))
vi.mock('../signals/jsonl', () => ({ abortStreamingForTab: f.abort }))
vi.mock('../signals/unheard-stop', () => ({ stopAsked: vi.fn() }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
vi.mock('../lib/draft-owner', () => ({ returnToDraft: f.returned }))
import { useGlobalEscapeCancel } from './useGlobalEscapeCancel'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

let doc: EventTarget
const bridge = { interruptSession: vi.fn(), escapeSession: vi.fn(), sendInput: vi.fn() }
const escape = () =>
  doc.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', code: 'Escape' }))
beforeEach(() => {
  vi.useFakeTimers()
  doc = Object.assign(new EventTarget(), { activeElement: null, getElementById: () => null })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', new EventTarget())
  f.ready.value = new Map([['a', true]])
  f.activity.value = new Map()
  f.tabs.value = [{ id: 'a', status: 'connected' }]
  f.queue.value = new Map()
  f.submissions.value = new Map()
  vi.clearAllMocks()
  useGlobalEscapeCancel(bridge as unknown as KaminBridgeApi)
})
afterEach(() => {
  f.cleanups.splice(0).forEach((fn) => fn())
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('takes back messages the session holds even when no turn shows as running', () => {
  f.submissions.value = new Map([['a', [{ id: 's1', text: 'held by Bridge', state: 'queued' }]]])
  escape()
  expect(bridge.escapeSession).toHaveBeenCalledWith('a', [])
  expect(bridge.interruptSession).not.toHaveBeenCalled()
})

it('a running turn is stopped by the same request that returns the queue', () => {
  f.ready.value = new Map([['a', false]])
  escape()
  expect(bridge.escapeSession).toHaveBeenCalledOnce()
})

const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

it('returns local fallback items through the draft owner under their submission operation', async () => {
  const draft = { text: 'typed', attachments: [{ path: 'C:/x.png', name: 'x.png', ext: 'png' }] }
  f.submissions.value = new Map([['a', [{ id: 'q1', text: 'typed\nC:/x.png', state: 'fallback', draft }]]])
  f.queue.value = new Map([['a', [{ id: 'q1', content: 'typed\nC:/x.png', hostOwned: true }, { id: 'q2', content: 'plain' }]]])
  escape()
  await settle()
  expect(bridge.escapeSession).toHaveBeenCalledWith('a', ['q1'])
  expect(f.returned.mock.calls).toEqual([
    ['a', 'submission:q1:restore', draft],
    ['a', 'submission:q2:restore', { text: 'plain', attachments: [] }],
  ])
  expect(f.clear).toHaveBeenCalledWith('a')
})

// A reloaded page holds only the 4096-character preview of a long queued
// message. Taking it back must give the user the whole text, from the host.
it('a long queued message seen only as a preview comes back whole from the host', async () => {
  const whole = 'long queued line\n'.repeat(2000)
  const preview = whole.slice(0, 4096)
  f.submissions.value = new Map([['a', [{ id: 'q1', text: preview, truncated: true, state: 'fallback' }]]])
  f.queue.value = new Map([['a', [{ id: 'q1', content: preview, hostOwned: true }]]])
  const submissionDraft = vi.fn(async () => ({ text: whole, attachments: [] }))
  Object.assign(bridge, { submissionDraft })
  try {
    escape()
    await settle()
    expect(submissionDraft).toHaveBeenCalledWith('a', 'q1')
    expect(f.returned.mock.calls).toEqual([['a', 'submission:q1:restore', { text: whole, attachments: [] }]])
    // The host cannot give it: no part of it is put back in its place.
    f.returned.mockClear()
    submissionDraft.mockResolvedValueOnce(null as never)
    f.queue.value = new Map([['a', [{ id: 'q1', content: preview, hostOwned: true }]]])
    escape()
    await settle()
    expect(f.returned).not.toHaveBeenCalled()
  } finally {
    delete (bridge as { submissionDraft?: unknown }).submissionDraft
  }
})

it('does nothing when there is no turn and nothing to take back', () => {
  escape()
  expect(bridge.escapeSession).not.toHaveBeenCalled()
  expect(bridge.interruptSession).not.toHaveBeenCalled()
})

it('a turn the engine reports as working is stopped even when the prompt reads ready', () => {
  // A connection snapshot marks the prompt ready; the engine's activity still
  // says the turn runs. Busy is the same pair the input bar reads.
  f.activity.value = new Map([['a', { rawTitle: '', isWorking: true }]])
  escape()
  expect(bridge.escapeSession).toHaveBeenCalledOnce()
})
// Live 1.0.167 (W25): the chat page reloaded during a running turn. The tab had
// no prompt readiness yet, so the input bar showed Stop while Escape read the
// tab as idle and did nothing. Both answer one question the same way.
it('after a reload mid-turn the tab has no readiness yet: Escape stops it like the Stop button', () => {
  f.ready.value = new Map()
  escape()
  expect(bridge.escapeSession).toHaveBeenCalledOnce()
})

it('a tab still connecting shows no Stop button, and Escape leaves it alone', () => {
  f.ready.value = new Map([['a', false]])
  f.tabs.value = [{ id: 'a', status: 'connecting' }]
  escape()
  expect(bridge.escapeSession).not.toHaveBeenCalled()
})
