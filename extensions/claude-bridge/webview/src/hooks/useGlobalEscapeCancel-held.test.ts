import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A message the server still holds has no local queue entry and starts no
// turn, so nothing but its own state says that Escape can take it back.
const f = vi.hoisted(() => ({ cleanups: [] as (() => void)[], sent: [] as { state: string }[] }))
vi.mock('preact/hooks', () => ({ useEffect: (fn: () => (() => void)) => f.cleanups.push(fn()) }))
vi.mock('../signals/tabs', () => ({ activeTabId: { value: 'a' }, tabs: { value: [{ id: 'a', status: 'connected' }] } }))
vi.mock('../signals/connection', () => ({ tabPromptReady: { value: new Map([['a', true]]) } }))
vi.mock('../signals/queue', () => ({ localQueue: { value: new Map() }, clearLocalQueue: vi.fn() }))
vi.mock('../signals/jsonl', () => ({ abortStreamingForTab: vi.fn() }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
vi.mock('../signals/submissions', () => ({ submissions: { peek: () => new Map([['a', f.sent]]), value: new Map() } }))
vi.mock('../lib/draft-owner', () => ({ returnToDraft: vi.fn() }))
vi.mock('../lib/turn-busy', () => ({ turnBusy: () => false }))
import { useGlobalEscapeCancel } from './useGlobalEscapeCancel'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const bridge = { escapeSession: vi.fn(), sendInput: vi.fn() }
let doc: EventTarget
beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  doc = Object.assign(new EventTarget(), { activeElement: null, getElementById: () => null })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', new EventTarget())
  useGlobalEscapeCancel(bridge as unknown as KaminBridgeApi)
})
afterEach(() => { f.cleanups.splice(0).forEach(fn => fn()); vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })

it.each([[['queued'], 1], [['accepted'], 0], [['accepted', 'queued'], 1], [[], 0]])(
  'in an idle chat with sent messages %j Escape reaches the session %i times', (states, times) => {
    f.sent = states.map(state => ({ state }))
    doc.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', code: 'Escape', repeat: false }))
    expect(bridge.escapeSession).toHaveBeenCalledTimes(times)
  })
