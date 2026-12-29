// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { LogEntry } from '@kamin/bridge-contracts/bridge-log'
import { LogsPanel } from './LogsPanel'

const root = document.createElement('div')
// Effects run when act ends, and what they asked for answers after that.
async function step(action: () => void): Promise<void> {
  act(action)
  await act(async () => { await new Promise(done => setTimeout(done)) })
}
afterEach(() => {
  act(() => render(null, root))
  vi.unstubAllGlobals()
})

function row(seq: number): LogEntry {
  return { seq, ts: 100, level: 'warn', source: 'fixture', message: 'record-' + seq }
}
function panel() {
  let resolve!: (entries: LogEntry[]) => void
  const snapshot = new Promise<LogEntry[]>(done => { resolve = done })
  let append!: (entry: LogEntry) => void
  let clear!: (through: number) => void
  const off = vi.fn()
  vi.stubGlobal('kaminBridge', {
    listLogs: () => snapshot,
    onLogEntry(fn: typeof append) { append = fn; return off },
    onLogsCleared(fn: typeof clear) { clear = fn; return off },
  })
  act(() => render(<LogsPanel />, root))
  return { append, clear, resolve, off }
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
  const { append, clear, resolve } = panel()
  act(() => { append(row(1)); clear(1); append(row(2)) })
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
