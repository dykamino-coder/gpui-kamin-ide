// The host side of a chat's history: what the page asks for, and the replies a
// test gives. Import this before the chat's own modules.
import { act } from 'preact/test-utils'
import { beforeEach, vi } from 'vitest'

const host = vi.hoisted(() => {
  type Listener = (tab: string, value: unknown) => void
  const channel = () => {
    const listeners = new Set<Listener>()
    return {
      on: (listener: Listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      say: (tab: string, value: unknown) => { for (const tell of [...listeners]) tell(tab, value) },
    }
  }
  const status = channel(), pages = channel()
  return {
    status, pages,
    bridge: {
      onJsonlStatus: status.on, onOlderPage: pages.on,
      loadOlderPage: vi.fn(), loadSegment: vi.fn(), requestJsonlReplay: vi.fn(),
      setLayout: vi.fn(), reportBoundTab: vi.fn(),
      closeTab: vi.fn(), warmSession: vi.fn(), reconnectTab: vi.fn(),
    },
  }
})
const { bridge } = host
export { bridge }
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

/** The state of a chat's history: a part of it is here, all of it, none. */
export function hostSays(tab: string, status: unknown): void {
  act(() => host.status.say(tab, status))
}
/** An older page, as the answer to `loadOlderPage`. */
export function hostSends(tab: string, page: object): void {
  act(() => host.pages.say(tab, { records: [], ...page }))
}

beforeEach(() => {
  for (const call of Object.values(bridge)) if (vi.isMockFunction(call)) call.mockClear()
})
