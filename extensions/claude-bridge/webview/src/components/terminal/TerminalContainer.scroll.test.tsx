// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TerminalContainer } from './TerminalContainer'

const term = vi.hoisted(() => ({
  rows: 24,
  buffer: { active: { viewportY: 0, baseY: 0 } },
  refresh: () => {},
  scrollToBottom: () => {},
  focus: () => {},
}))
vi.mock('../../lib/bridge-transport', () => ({ snd() {}, sub: () => () => {} }))
vi.mock('../../hooks/useTerminal', () => ({
  useTerminal: () => ({
    containerRef: { current: null }, terminalRef: { current: term },
    fitAddonRef: { current: { fit() {} } }, hasOutput: true,
  }),
}))
vi.mock('../../hooks/useTerminalResize', () => ({ useTerminalResize() {} }))

let root: HTMLDivElement
beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  term.scrollToBottom = vi.fn()
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const frame = () => act(() => new Promise(resolve => setTimeout(resolve, 5)))

it('returning to a terminal keeps the scrollback line the user was reading', async () => {
  await act(() => render(<TerminalContainer tabId="a" active />, root))
  await frame()
  // The user scrolls up into the scrollback, then switches away and back.
  term.buffer.active = { viewportY: 100, baseY: 500 }
  vi.mocked(term.scrollToBottom).mockClear()
  await act(() => render(<TerminalContainer tabId="a" active={false} />, root))
  await act(() => render(<TerminalContainer tabId="a" active />, root))
  await frame()
  expect(term.scrollToBottom).not.toHaveBeenCalled()
})

it('a terminal that followed its output still follows it on return', async () => {
  await act(() => render(<TerminalContainer tabId="a" active />, root))
  await frame()
  term.buffer.active = { viewportY: 500, baseY: 500 }
  await act(() => render(<TerminalContainer tabId="a" active={false} />, root))
  // Output arrived while hidden; the viewport was at the end, so it goes to the new end.
  term.buffer.active = { viewportY: 500, baseY: 700 }
  vi.mocked(term.scrollToBottom).mockClear()
  await act(() => render(<TerminalContainer tabId="a" active />, root))
  await frame()
  expect(term.scrollToBottom).toHaveBeenCalledOnce()
})
