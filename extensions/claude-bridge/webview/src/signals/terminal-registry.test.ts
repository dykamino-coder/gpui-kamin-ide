// Console output is handed to xterm only as fast as xterm parses it, and what
// waits is bounded (W11).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import { OUTPUT_HIGH_WATER, queueTerminalOutput, terminalRegistry, type TerminalEntry } from './terminal-registry'

let frames: FrameRequestCallback[]
let writes: Array<{ data: string; done?: () => void }>
let entry: TerminalEntry
beforeEach(() => {
  frames = []
  writes = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  const terminal = { write: (data: string, done?: () => void) => { writes.push({ data, done }) } }
  entry = { terminal: terminal as unknown as Terminal, fitAddon: {} as FitAddon, needsClear: false,
    pendingOutput: [], rafHandle: null, flushTimer: null, pendingBytes: 0, writing: false, writeId: 0, skipped: 0 }
  terminalRegistry.set('t', entry)
})
afterEach(() => { terminalRegistry.clear(); vi.unstubAllGlobals() })
const frame = () => { for (const f of frames.splice(0)) f(0) }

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

it('bounds what waits behind a console that is not keeping up, and says what was skipped', () => {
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
