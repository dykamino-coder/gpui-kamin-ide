import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TerminalInputScreen } from './terminal-input-screen'
import type { PtySession } from '../types/pty'
import { reconcileSessionInputSurface, setSessionPromptReady, submitCoordinatedText } from './session-input-coordinator'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

function terminal(text = 'hello', initial = '', readPasteRow?: () => string | undefined) {
  const write = vi.fn()
  const result = vi.fn()
  let output: (() => void) | undefined
  const session = {
    engine: 'antigravity',
    readPasteRow,
    state: 'running',
    pty: {
      write,
      onData: (listen: () => void) => {
        output = listen
        return {
          dispose: () => {
            output = undefined
          },
        }
      },
    },
  } as unknown as PtySession
  let revision = 0
  let panel = 0
  function paint(draft: string, kind: 'composer' | 'panel' | 'unknown' = 'composer') {
    if (kind === 'panel') panel++
    reconcileSessionInputSurface(session, {
      revision: ++revision,
      panel,
      returned: kind === 'composer' ? panel : 0,
      kind,
      draft,
      complete: kind !== 'unknown',
    })
    output?.()
  }
  paint(initial)
  setSessionPromptReady(session, true)
  submitCoordinatedText(session, text, result)
  return { paint, write, result, noise: () => output?.(), enter: () => write.mock.calls.filter(([s]) => s === '\r') }
}

it.each(['hello', '[Pasted text #1 +23 lines]'])('waits through unrelated output for the AGY draft %s', (draft) => {
  const t = terminal(draft === 'hello' ? draft : 'a\n'.repeat(24))
  vi.advanceTimersByTime(50)
  t.noise()
  vi.advanceTimersByTime(240)
  t.paint('')
  vi.advanceTimersByTime(350)
  t.paint('', 'unknown')
  vi.advanceTimersByTime(160)
  expect(t.enter()).toHaveLength(0)
  t.paint(draft)
  vi.advanceTimersByTime(81)
  expect(t.enter()).toHaveLength(1)
  vi.advanceTimersByTime(3000)
  expect(t.enter()).toHaveLength(1)
  expect(t.result).toHaveBeenCalledOnce()
  expect(t.result.mock.calls[0]?.[0]).toBe(true)
})

it.each([20, 60])('never writes into a new native picker after %i ms', (delay) => {
  const t = terminal('/project/src/main.ts')
  vi.advanceTimersByTime(delay)
  t.paint('', 'panel')
  vi.advanceTimersByTime(5000)
  expect(t.write).toHaveBeenCalledTimes(delay === 20 ? 1 : 2)
  expect(t.enter()).toHaveLength(0)
  expect(t.result).toHaveBeenCalledExactlyOnceWith(false)
})

it.each([
  ['an empty composer', 'composer'],
  ['an incomplete frame', 'unknown'],
] as const)('waits for the text behind %s, however late it is shown', (_, kind) => {
  const t = terminal()
  vi.advanceTimersByTime(60)
  t.paint('', kind)
  vi.advanceTimersByTime(60_000)
  // Neither Enter nor another Ctrl+U, and the sender hears no outcome.
  expect(t.write.mock.calls).toEqual([['\x15'], ['\x1b[200~hello\x1b[201~']])
  expect(t.result).not.toHaveBeenCalled()
  t.paint('hello')
  vi.advanceTimersByTime(81)
  expect(t.enter()).toHaveLength(1)
  expect(t.result).toHaveBeenCalledOnce()
  expect(t.result.mock.calls[0]?.[0]).toBe(true)
})

it('pastes over words of the CLI that no key takes away', () => {
  const t = terminal('hello', 'Try "fix the test"')
  vi.advanceTimersByTime(2200)
  expect(t.write.mock.calls.at(-1)).toEqual(['\x1b[200~hello\x1b[201~'])
  t.paint('hello')
  vi.advanceTimersByTime(81)
  expect(t.enter()).toHaveLength(1)
})

it('does not paste onto a text that only partly went away', () => {
  const t = terminal('hello', 'first row second row')
  t.paint('first row')
  vi.advanceTimersByTime(2200)
  expect(t.write.mock.calls.flat().filter((data) => data.includes('hello'))).toEqual([])
  expect(t.enter()).toHaveLength(0)
  expect(t.result).toHaveBeenCalledExactlyOnceWith(false)
})

it('takes the same text as the one the composer showed before', () => {
  const t = terminal('hello', 'hello')
  t.paint('') // Ctrl+U
  vi.advanceTimersByTime(60)
  t.paint('hello')
  vi.advanceTimersByTime(81)
  expect(t.enter()).toHaveLength(1)
})

it.each([
  ['hello', 'hello'],
  ['one\ntwo\nthree', '[Pasted text #1 +3 lines]'],
])('accepts AGY inline paste with erased footer once for %s', async (body, row) => {
  const screen = new TerminalInputScreen({
    prompt: /^>\s?/,
    footer: (lines) => (lines.includes('shortcuts') ? 'composer' : undefined),
  })
  const paint = async (raw: string) => {
    screen.output(raw)
    await vi.advanceTimersByTimeAsync(10)
  }
  try {
    await paint('history\r\n────────\r\n> \r\n────────\r\nshortcuts\x1b[3;3H')
    expect(screen.current.kind).toBe('composer')
    const t = terminal(body, '', () => screen.pasteRow)
    vi.advanceTimersByTime(50)
    await paint('\x1b[?25l\r\n\n\x1b[J\x1b[2A\x1b[2C' + row + '\x1b[?25h')
    expect(screen.current).toMatchObject({ kind: 'unknown', complete: false })
    expect(screen.pasteRow).toBe(row)
    t.paint('', 'unknown')
    vi.advanceTimersByTime(81)
    expect(t.enter()).toHaveLength(1)
    vi.advanceTimersByTime(2500)
    expect(t.enter()).toHaveLength(1)
  } finally {
    screen.dispose()
  }
})

it('ignores stale rows, unrelated text and differently sized placeholders', () => {
  let row = '[Pasted text #1 +2 lines]'
  const t = terminal('hello\nthere', '', () => row)
  vi.advanceTimersByTime(50)
  for (const next of [row, 'hello', '[Pasted text #3 +4 lines]']) {
    row = next
    t.paint('', 'unknown')
    vi.advanceTimersByTime(90)
    expect(t.enter()).toHaveLength(0)
  }
  row = '[Pasted text #2 +2 lines]'
  t.paint('', 'unknown')
  vi.advanceTimersByTime(90)
  expect(t.enter()).toHaveLength(1)
})

it('allows one native slash completion', () => {
  const t = terminal('/model')
  vi.advanceTimersByTime(50)
  t.paint('', 'panel')
  vi.advanceTimersByTime(80)
  expect(t.enter()).toHaveLength(1)
})
