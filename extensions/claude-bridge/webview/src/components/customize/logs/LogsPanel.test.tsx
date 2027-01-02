// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { LogEntry } from '@kamin/bridge-contracts/bridge-log'
import * as clock from '../../../lib/log-clock'
import { LogsPanel } from './LogsPanel'

const root = document.createElement('div')
// Effects run when act ends, and what they asked for answers after that.
async function step(action: () => void): Promise<void> {
  act(action)
  await act(async () => { await new Promise(done => setTimeout(done)) })
}
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function row(seq: number): LogEntry {
  return { seq, ts: 100, level: 'warn', source: 'fixture', message: 'record-' + seq }
}
function panel() {
  document.body.append(root)
  const write = vi.fn()
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const flush = () => act(() => { for (const fn of frames.splice(0)) fn(0) })
  let resolve!: (entries: LogEntry[]) => void
  const snapshot = new Promise<LogEntry[]>(done => { resolve = done })
  let append!: (entry: LogEntry) => void
  let clear!: (through: number) => void
  const off = vi.fn()
  vi.stubGlobal('kaminBridge', {
    writeClipboard: write,
    listLogs: () => snapshot,
    onLogEntry(fn: typeof append) { append = fn; return off },
    onLogsCleared(fn: typeof clear) { clear = fn; return off },
  })
  act(() => render(<LogsPanel />, root))
  return { append, clear, resolve, off, frames, flush, write }
}

it('merges overlapping live and snapshot entries once even within one millisecond', async () => {
  const { append, resolve, off } = panel()
  act(() => { append(row(2)); append(row(3)) })
  await act(async () => { resolve([row(1), row(2)]) })
  expect(root.textContent!.match(/record-\d/g)).toEqual(['record-1', 'record-2', 'record-3'])
  act(() => render(null, root))
  expect(off).toHaveBeenCalledTimes(2)
})

it('a late snapshot cannot undo a clear or lose a newer log', async () => {
  const { append, clear, resolve, flush } = panel()
  act(() => { append(row(1)); clear(1); append(row(2)) })
  flush()
  await act(async () => { resolve([row(1)]) })
  expect(root.textContent!.match(/record-\d/g)).toEqual(['record-2'])
})

it('says why the log did not load, keeps the live rows and reads again on Retry', async () => {
  let append!: (entry: LogEntry) => void
  const listLogs = vi.fn().mockRejectedValueOnce(new Error('host is gone')).mockResolvedValue([row(1)])
  vi.stubGlobal('kaminBridge', { listLogs, onLogEntry(fn: typeof append) { append = fn; return () => {} } })
  await step(() => render(<LogsPanel />, root))
  expect(root.querySelector('[role=alert]')!.textContent).toContain('host is gone')
  expect(root.textContent).not.toContain('No events captured yet')
  act(() => append(row(2)))
  await step(() => root.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
  expect(root.querySelector('[role=alert]')).toBeNull()
  expect(root.textContent!.match(/record-\d/g)).toEqual(['record-1', 'record-2'])
})


it('publishes ten bursts once each and copies all matches in eviction order', () => {
  const { append, frames, flush, write } = panel()
  for (let batch = 0; batch < 10; batch++) {
    for (let i = 1; i <= 100; i++) {
      const seq = batch * 100 + i
      append({ ...row(seq), level: seq % 2 ? 'error' : 'info' })
    }
    expect(frames).toHaveLength(1)
    flush()
  }
  expect(root.textContent).toContain('All (500)Errors (250)Warnings (0)Info (250)')
  expect(root.querySelectorAll('[data-log-id]').length).toBeLessThanOrEqual(20)
  expect(root.textContent).toContain('record-1000')
  const copy = root.querySelector<HTMLButtonElement>('[title^="Copy filtered"]')!
  act(() => copy.click())
  expect(write.mock.calls[0][0].match(/record-\d+/g)).toEqual(Array.from({ length: 500 }, (_, i) => 'record-' + (501 + i)))
  act(() => root.querySelectorAll<HTMLButtonElement>('[data-choice]')[1].click())
  const input = root.querySelector('input')!
  input.value = 'RECORD-99'
  act(() => { input.dispatchEvent(new Event('input', { bubbles: true })) })
  act(() => copy.click())
  expect(write.mock.calls[1][0].match(/record-\d+/g)).toEqual(['record-991', 'record-993', 'record-995', 'record-997', 'record-999'])
})

it('anchors a partially visible row through eviction, keeps details and does no row work above the tail', () => {
  const { append, flush } = panel()
  const calls = vi.spyOn(clock, 'logClock')
  for (let i = 1; i <= 500; i++) append({ ...row(i), stack: 'details' })
  flush()
  const list = root.querySelector<HTMLElement>('[aria-label="Log entries"]')!
  const scroll = (y: number) => act(() => {
    list.scrollTop = y
    list.dispatchEvent(new Event('scroll'))
  })
  scroll(200 * 28 + 5)
  const button = () => list.querySelector<HTMLButtonElement>('[data-log-id="202"] button')!
  act(() => button().click())
  const detail = list.querySelector('pre')!
  expect(button().getAttribute('aria-controls')).toBe(detail.id)
  act(() => detail.click())
  expect(button().getAttribute('aria-expanded')).toBe('true')
  calls.mockClear()
  for (let i = 501; i <= 550; i++) { append(row(i)); flush() }
  expect(calls).not.toHaveBeenCalled()
  expect(list.scrollTop).toBe(150 * 28 + 5)
  expect(list.querySelector('pre')).toBe(detail)
  scroll(0)
  expect(button()).toBeNull()
  scroll(150 * 28 + 5)
  expect(button().getAttribute('aria-expanded')).toBe('true')
  scroll(488 * 28)
  append(row(551))
  flush()
  expect(list.textContent).toContain('record-551')
})

it('reaches distant details across plain rows and keeps legacy identities separate', () => {
  const { append, flush } = panel()
  for (let i = 0; i < 500; i++) append({ ...row(i), seq: undefined, stack: i === 0 || i === 499 ? 'detail' : undefined })
  flush()
  const list = root.querySelector<HTMLElement>('[aria-label="Log entries"]')!
  const key = (key: string) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
  list.focus()
  key('Home')
  expect(document.activeElement!.textContent).toContain('record-0')
  key('Tab')
  expect(document.activeElement!.textContent).toContain('record-499')
})


it('accounts for wrapped rows above the anchor and remeasures when leaving the window', () => {
  const { append, flush } = panel()
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return { height: this.dataset.logId === '200' ? 98 : 28 } as DOMRect
  })
  for (let i = 1; i <= 500; i++) append(row(i))
  flush()
  const list = root.querySelector<HTMLElement>('[aria-label="Log entries"]')!
  act(() => {
    list.scrollTop = 200 * 28 + 5
    list.dispatchEvent(new Event('scroll'))
  })
  expect(list.scrollTop).toBe(200 * 28 + 70 + 5)
  for (let i = 501; i <= 700; i++) append(row(i))
  flush()
  expect(list.scrollTop).toBe(5)
  append(row(701))
  flush()
  expect(list.scrollTop).toBe(0)
})

it('clears a legacy host even with a late snapshot and filters by source', async () => {
  const { append, flush, resolve } = panel()
  expect(root.textContent).toContain('No events captured yet.')
  append({ ...row(1), seq: undefined, source: 'single' })
  flush()
  const input = root.querySelector('input')!
  input.value = 'SINGLE'
  act(() => { input.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(root.textContent).toContain('record-1')
  await act(async () => { root.querySelector<HTMLButtonElement>('[title="Clear log buffer"]')!.click() })
  await act(async () => { resolve([row(2)]) })
  expect(root.textContent).toContain('No events captured yet.')
})
