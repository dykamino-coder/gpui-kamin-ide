// useGlobalEscapeCancel on a bare document: what one Escape sends to the host.
// Import this before the hook's own modules.
import { afterEach, beforeEach, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const f = vi.hoisted(() => ({ cleanups: [] as (() => void)[] }))
vi.mock('preact/hooks', () => ({ useEffect: (fn: () => (() => void)) => f.cleanups.push(fn()) }))
import { useGlobalEscapeCancel } from './useGlobalEscapeCancel'

export const bridge = { escapeSession: vi.fn(), sendInput: vi.fn() }
let page: EventTarget

export function pressEscape(): void {
  page.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', code: 'Escape', repeat: false }))
  vi.advanceTimersByTime(1000)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  page = Object.assign(new EventTarget(), { activeElement: null, getElementById: () => null })
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', new EventTarget())
  useGlobalEscapeCancel(bridge as unknown as KaminBridgeApi)
})
afterEach(() => {
  f.cleanups.splice(0).forEach(fn => fn())
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
