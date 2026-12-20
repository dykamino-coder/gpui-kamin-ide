// Console output is handed to xterm only as fast as xterm parses it (W11), and
// the view tells the server what it has drawn, so the CLI waits for a console
// that falls behind instead of the console dropping output.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import {
  cancelTerminalOutput,
  createTerminalEntry,
  OUTPUT_HIGH_WATER,
  queueTerminalOutput,
  releaseTerminalEntry,
  setTerminalDocumentHidden,
  setTerminalDrawnReporter,
  terminalRegistry,
  type TerminalEntry,
} from './terminal-registry'

let frames: FrameRequestCallback[]
let writes: Array<{ data: string; done?: () => void }>
let entry: TerminalEntry
let reports: Array<[string, number | null]>
beforeEach(() => {
  frames = []
  writes = []
  reports = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const terminal = { write: (data: string, done?: () => void) => { writes.push({ data, done }) } }
  entry = createTerminalEntry(terminal as unknown as Terminal, {} as FitAddon)
  terminalRegistry.set('t', entry)
  setTerminalDrawnReporter((tabId, mark) => reports.push([tabId, mark]))
})
afterEach(() => {
  terminalRegistry.clear(); setTerminalDrawnReporter(null); setTerminalDocumentHidden(false); vi.unstubAllGlobals()
})
const frame = () => { for (const f of frames.splice(0)) f(0) }
/** Let xterm finish every write handed to it, including ones that follow. */
const drain = () => { for (let i = 0; i < 10_000; i++) { frame(); const w = writes.find((x) => x.done); if (!w) return; const done = w.done!; w.done = undefined; done() } }

it('keeps one write in flight and coalesces what arrives meanwhile', () => {
  queueTerminalOutput('t', entry, 'a')
  frame()
  expect(writes.map((w) => w.data)).toEqual(['a'])
  queueTerminalOutput('t', entry, 'b')
  queueTerminalOutput('t', entry, 'c')
  frame()
  expect(writes, 'nothing more until xterm has parsed the first write').toHaveLength(1)
  writes[0]!.done!()
  frame()
  expect(writes.map((w) => w.data)).toEqual(['a', 'bc'])
})

it('reports a frame as drawn only once xterm has parsed all of it', () => {
  queueTerminalOutput('t', entry, 'ab', 1)
  queueTerminalOutput('t', entry, 'cd', 2)
  frame()
  expect(reports).toEqual([])
  writes[0]!.done!()
  expect(reports).toEqual([['t', 2]])
})

it('reports a frame split across writes after its last part is parsed', () => {
  const big = 'y'.repeat(300 * 1024)
  queueTerminalOutput('t', entry, big, 7)
  frame()
  writes[0]!.done!()
  expect(reports, 'the first part alone is not the frame').toEqual([])
  writes[1]!.done!()
  expect(reports).toEqual([['t', 7]])
})

it('never drops output of a flow-controlled console, however far behind it is', () => {
  queueTerminalOutput('t', entry, 'first', 1)
  frame()
  const chunk = 'x'.repeat(1024 * 1024)
  for (let i = 0; i < 40; i++) queueTerminalOutput('t', entry, chunk, 2 + i)
  drain()
  const all = writes.map((w) => w.data).join('')
  expect(all).not.toContain('skipped')
  expect(all.length).toBe(5 + 40 * chunk.length)
  expect(reports.at(-1)).toEqual(['t', 41])
})

it('still bounds unstamped output from a server without flow control, and says what was skipped', () => {
  queueTerminalOutput('t', entry, 'first')
  frame()
  const chunk = 'x'.repeat(1024 * 1024)
  for (let i = 0; i < 40; i++) queueTerminalOutput('t', entry, chunk)
  expect(entry.pendingBytes).toBeLessThanOrEqual(OUTPUT_HIGH_WATER)
  writes[0]!.done!()
  frame()
  expect(writes[1]!.data).toContain('skipped')
  expect(writes[1]!.data.endsWith('x')).toBe(true)
})

it('counts discarded output as drawn, so the CLI does not wait for it', () => {
  queueTerminalOutput('t', entry, 'old', 3)
  queueTerminalOutput('t', entry, 'older', 4)
  cancelTerminalOutput(entry)
  expect(reports).toEqual([['t', 4]])
  frame()
  expect(writes).toEqual([])
})

it('withdraws the view from the count when its console goes away', () => {
  queueTerminalOutput('t', entry, 'a', 1)
  releaseTerminalEntry('t', entry)
  expect(terminalRegistry.has('t')).toBe(false)
  expect(reports).toEqual([['t', null]])
  releaseTerminalEntry('t', entry)
  expect(reports, 'a replaced entry is not released twice').toHaveLength(1)
})

it('a hidden document stops counting: no CLI waits for it, and what piles up is bounded', () => {
  queueTerminalOutput('t', entry, 'first', 1)
  frame()
  setTerminalDocumentHidden(true)
  expect(reports).toEqual([['t', null]])
  const chunk = 'x'.repeat(1024 * 1024)
  for (let i = 0; i < 40; i++) queueTerminalOutput('t', entry, chunk, 2 + i)
  expect(entry.pendingBytes).toBeLessThanOrEqual(OUTPUT_HIGH_WATER)
  writes[0]!.done!()
  expect(reports, 'nothing is reported while hidden').toEqual([['t', null]])
  setTerminalDocumentHidden(false)
  drain()
  expect(writes[1]!.data).toContain('skipped')
  expect(reports.at(-1), 'shown again, it reports what it drew').toEqual(['t', 41])
})
it('drains many small frames and reports only complete ones at a chunk boundary', () => {
  for (let i = 1; i <= 50000; i++) queueTerminalOutput('t', entry, 'abcdef', i)
  frame()
  writes[0]!.done!()
  expect(reports).toEqual([['t', 43690]])
  writes[1]!.done!()
  expect(reports).toEqual([['t', 43690], ['t', 50000]])
  expect(writes.map(w => w.data).join('')).toBe('abcdef'.repeat(50000))
  expect(entry.pendingBytes).toBe(0)
})
