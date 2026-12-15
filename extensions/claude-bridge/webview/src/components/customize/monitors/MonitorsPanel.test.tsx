// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { MonitorsPanel } from './MonitorsPanel'

const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const noop = () => () => {}
const line = (seq: number) => ({ ts: 1, seq, text: 'row-' + seq + '!', stream: 'stdout' })
const bridge = {
  listMonitors: vi.fn(async () => ['one', 'two'].map(id => ({ id, monitorName: id, startedAt: 1 }))),
  onMonitorStarted: noop, onMonitorStopped: noop, onMonitorStatus: vi.fn((_fn: () => void) => noop()),
  onMonitorError: vi.fn((_fn: (payload: unknown) => void) => () => {}),
  onMonitorOutput: vi.fn((_fn: (payload: unknown) => void) => vi.fn()),
  getMonitorLog: vi.fn(),
}
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../../lib/webview-api', () => ({ isBrowserHost: () => true }))
const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('bounds monitor list reads during bursts, ignores stale lists and cancels trailing reads on disposal', async () => {
  type Rows = Awaited<ReturnType<typeof bridge.listMonitors>>
  let first!: (rows: Rows) => void, last!: (rows: Rows) => void
  bridge.listMonitors.mockReturnValueOnce(new Promise<Rows>(resolve => { first = resolve }))
    .mockReturnValueOnce(new Promise<Rows>(resolve => { last = resolve }))
  act(() => render(<MonitorsPanel />, root))
  const [refresh] = bridge.onMonitorStatus.mock.calls[0]
  for (let i = 0; i < 100; i++) refresh()
  expect(bridge.listMonitors).toHaveBeenCalledOnce()
  await act(async () => first([{ id: 'old', monitorName: 'stale monitor', startedAt: 1 }]))
  expect(bridge.listMonitors).toHaveBeenCalledTimes(2)
  expect(root.textContent).not.toContain('stale monitor')
  expect(bridge.getMonitorLog).not.toHaveBeenCalled()
  refresh()
  act(() => render(null, root))
  await act(async () => last([]))
  refresh()
  expect(bridge.listMonitors).toHaveBeenCalledTimes(2)
})

it('merges live rows once, batches bursts and retries failed snapshots', async () => {
  const frames = new Map<number, () => void>()
  let count = 0
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
    frames.set(++count, callback)
    return count
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const flush = () => act(() => { frames.forEach(fn => fn()); frames.clear() })
  let resolve!: (rows: unknown[]) => void
  bridge.getMonitorLog.mockReturnValueOnce(new Promise(done => { resolve = done }))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([line(9999)])
  act(() => render(<MonitorsPanel />, root))
  await settle()
  const [output] = bridge.onMonitorOutput.mock.calls[0]
  const emit = (seq: number) => output({ id: 'one', entry: line(seq) })
  emit(2); emit(3)
  await act(async () => resolve([line(1), line(2)]))
  expect(frames.size).toBe(1)
  flush()
  expect(root.textContent?.match(/row-\d+!/g)).toEqual(['row-1!', 'row-2!', 'row-3!'])
  for (let i = 4; i <= 1003; i++) emit(i)
  expect(frames.size).toBe(1)
  flush()
  expect(root.textContent?.match(/row-\d+!/g)).toEqual(Array.from({ length: 200 }, (_, i) => line(i + 804).text))
  const [failure] = bridge.onMonitorError.mock.calls[0]
  act(() => failure({ pluginId: 'fixture', monitorName: 'invalid', error: 'rejected' }))
  expect(root.textContent).toContain('rejected')
  act(() => root.querySelector<HTMLButtonElement>('[aria-label="Dismiss monitor error"]')!.click())
  expect(root.textContent).not.toContain('rejected')
  emit(1004)
  act(() => root.querySelectorAll('button')[1].click())
  await settle()
  expect(frames.size).toBe(0)
  expect(bridge.onMonitorOutput.mock.results[0].value).toHaveBeenCalledOnce()
  expect(root.textContent).toContain('Could not load monitor history')
  bridge.onMonitorOutput.mock.calls[1][0]({ id: 'two', entry: line(10000) })
  act(() => root.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
  await settle()
  flush()
  expect(root.textContent?.match(/row-\d+!/g)).toEqual(['row-9999!', 'row-10000!'])
  expect(root.querySelector('[role=alert]')).toBeNull()
})
