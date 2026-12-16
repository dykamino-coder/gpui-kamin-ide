// The server holds a chat's CLI while its console output is not drawn. Several
// views can draw one tab's console (the KaminIDE console panel, browser pages):
// the relay reports what the slowest view that draws it has drawn.
import { expect, it } from 'vitest'
import { DRAWN_REPORT_STEP, TerminalDrawnRelay } from '../host/terminal-drawn-relay.js'

const STEP = DRAWN_REPORT_STEP
function relay() {
  const reports: number[] = []
  return { reports, relay: new TerminalDrawnRelay<string>((total) => reports.push(total)) }
}

it('reports what the slowest drawing view has drawn', () => {
  const { relay: r, reports } = relay()
  r.drawn('panel', 0)
  r.drawn('page', 0)
  const a = r.sent(STEP)
  const b = r.sent(2 * STEP)
  r.drawn('panel', b)
  r.drawn('page', a)
  expect(reports).toEqual([STEP])
  r.drawn('page', b)
  expect(reports).toEqual([STEP, 2 * STEP])
})

it('reports at once when no view draws the console: nothing waits in a page', () => {
  const { relay: r, reports } = relay()
  r.sent(STEP)
  r.sent(STEP + 10)
  r.sent(3 * STEP)
  expect(reports).toEqual([STEP, 3 * STEP])
})

it('reports in steps, well under the level at which the server lets the CLI run again', () => {
  const { relay: r, reports } = relay()
  r.drawn('panel', 0)
  const marks = Array.from({ length: 10 }, (_, i) => r.sent((i + 1) * 1000))
  for (const mark of marks) r.drawn('panel', mark)
  expect(reports).toEqual([])
  r.drawn('panel', r.sent(STEP))
  expect(reports).toEqual([STEP])
})

it('stops waiting for a view that went away or stopped drawing', () => {
  const { relay: r, reports } = relay()
  r.drawn('panel', 0)
  r.drawn('page', 0)
  const a = r.sent(STEP)
  r.drawn('panel', a)
  expect(reports).toEqual([])
  r.forget('page')
  expect(reports).toEqual([STEP])
})

it('ignores a report of a frame never sent and one that goes backwards', () => {
  const { relay: r, reports } = relay()
  r.drawn('panel', 0)
  const a = r.sent(STEP)
  r.drawn('panel', a + 5)
  r.drawn('panel', Number.NaN)
  expect(reports).toEqual([])
  r.drawn('panel', a)
  r.drawn('panel', 0)
  expect(reports).toEqual([STEP])
})

it('starts a new count for a new connection; marks of the old one settle nothing there', () => {
  const { relay: r, reports } = relay()
  r.drawn('panel', 0)
  const old = r.sent(5 * STEP)
  r.reset()
  const fresh = r.sent(STEP)
  r.drawn('panel', old)
  expect(reports).toEqual([])
  r.drawn('panel', fresh)
  expect(reports).toEqual([STEP])
})

it('reports a count that started again (a restarted CLI) without waiting for a step', () => {
  const { relay: r, reports } = relay()
  r.sent(3 * STEP)
  r.sent(100)
  expect(reports).toEqual([3 * STEP, 100])
})

it('keeps partial acknowledgements aligned across compaction and a slow view closing', () => {
  const { relay: r, reports } = relay()
  r.drawn('fast', 0)
  r.drawn('slow', 0)
  for (let i = 1; i <= 50000; i++) r.sent(i * 3)
  r.drawn('fast', 50000)
  r.drawn('slow', 30000)
  const tail = r.sent(200000)
  r.drawn('slow', 45000)
  r.forget('slow')
  r.drawn('fast', tail)
  expect(reports).toEqual([90000, 135000, 200000])
})

it('does not register a departed view again on a late report from the old connection', () => {
  const { relay: r, reports } = relay()
  r.drawn('old', 0)
  const mark = r.sent(100)
  r.forget('old')
  r.reset()
  r.drawn('old', mark)
  r.sent(STEP)
  expect(reports).toEqual([STEP])
})
