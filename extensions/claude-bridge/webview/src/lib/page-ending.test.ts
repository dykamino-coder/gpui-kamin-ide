// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { LayoutState } from '@kamin/bridge-contracts/types'

const host = vi.hoisted(() => ({ postMessage: vi.fn() }))
vi.mock('./webview-api', () => ({ storage: { getItem: () => null, setItem() {} }, vscodeApi: {
  postMessage: host.postMessage, getState: () => null, setState: () => {}, onHostMessage: () => () => {},
} }))
const notice = vi.spyOn(console, 'error').mockImplementation(() => {})
beforeEach(() => { vi.resetModules(); host.postMessage.mockClear(); notice.mockClear() })

it('takes the last place of the reader before the page stops sending', async () => {
  const { snd } = await import('./bridge-transport')
  const { bindReading } = await import('../signals/reading')
  const { rememberScroll } = await import('../signals/scroll-memory')
  const stop = bindReading({ setLayout: (layout: LayoutState) => snd('layout:set', layout) } as never)
  rememberScroll('tab', { atBottom: false, scrollTop: 120 })
  window.dispatchEvent(new Event('pagehide'))
  const sent = host.postMessage.mock.calls.map(([frame]) => frame).filter(frame => frame.kind === 'send')
  expect(sent).toEqual([{ kind: 'send', channel: 'layout:set',
    args: [{ reading: { places: [[expect.any(String), expect.objectContaining({ scrollTop: 120 })]] } }] }])
  // What the ended page still remembers is no error either.
  rememberScroll('tab', { atBottom: false, scrollTop: 240 })
  expect(stop).not.toThrow()
})

it('says nothing about what an ended page did not send: a notice is a send too', async () => {
  const { inv, snd } = await import('./bridge-transport')
  const { NotSentError } = await import('@kamin/bridge-browser-client/not-sent')
  const shown = vi.fn(() => snd('show-notification'))
  ;(window as { kaminBridge?: unknown }).kaminBridge = { showNotification: shown }
  window.dispatchEvent(new Event('pagehide'))
  expect(() => snd('pty-resize')).toThrow(NotSentError)
  await expect(inv('tab:list')).rejects.toThrow(NotSentError)
  expect(shown).not.toHaveBeenCalled()
  expect(notice).not.toHaveBeenCalled()
})