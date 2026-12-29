// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { NotSentError } from '@kamin/bridge-browser-client/not-sent'

const bridge = vi.hoisted(() => ({ resize: vi.fn() }))
vi.mock('./useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../signals/terminal-cold', () => ({ consoleWhole: () => false }))
import { useTerminalResize } from './useTerminalResize'

let observed: () => void = () => {}
vi.stubGlobal('ResizeObserver', class { constructor(seen: () => void) { observed = seen } observe() {} disconnect() {} })
afterEach(() => vi.useRealTimers())

function View() {
  const container = { current: { clientWidth: 800, clientHeight: 400 } as HTMLDivElement }
  useTerminalResize({ containerRef: container, terminalRef: { current: { cols: 80, rows: 24 } as never },
    fitAddonRef: { current: { fit() {} } as never }, tabId: 'tab' })
  return null
}

it('keeps its timers quiet on a page that has ended, and passes on any other failure', async () => {
  vi.useFakeTimers()
  const root = document.createElement('div')
  await act(() => render(<View />, root))
  bridge.resize.mockImplementation(() => { throw new NotSentError('page-closed') })
  observed()
  expect(() => vi.advanceTimersByTime(10_000)).not.toThrow()
  expect(bridge.resize.mock.calls.length, 'the observer, the interval and the redraws').toBeGreaterThan(8)
  bridge.resize.mockImplementation(() => { throw new TypeError('not a frame') })
  expect(() => vi.advanceTimersByTime(5_000)).toThrow(TypeError)
  render(null, root)
})