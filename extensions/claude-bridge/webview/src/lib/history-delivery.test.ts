import { batch, effect, signal } from '@preact/signals'
import { afterEach, expect, it, vi } from 'vitest'
import { createBridgeTransport } from '@kamin/bridge-browser-client/transport'

afterEach(() => vi.useRealTimers())

function setup(enabled = true) {
  vi.useFakeTimers()
  const seen: string[] = []
  let receive!: (msg: unknown) => void
  let disconnect!: () => void
  let hide!: (event: { persisted: boolean }) => void
  const transport = createBridgeTransport({
    postMessage() {}, getState: () => undefined, setState() {},
    onHostMessage(fn) { receive = fn; return () => {} },
    onDisconnect(fn) { disconnect = fn; return () => {} },
  }, { addEventListener(name: string, fn: typeof hide) { if (name === 'pagehide') hide = fn } } as unknown as Window,
  undefined, enabled ? batch : undefined)
  transport.sub('jsonl-entries', (id, rows) => seen.push(id + ':' + (rows as string[])[0]))
  transport.sub('jsonl-status', () => seen.push('end'))
  const push = (value: number, id = 'a', length = 150) => receive({
    kind: 'event', channel: 'jsonl-entries', args: [id, Array(length).fill(value)],
  })
  return { seen, push, receive, disconnect, hide, transport }
}

it('keeps the first screen immediate, then flushes within 40ms or six batches', () => {
  const { seen, push } = setup()
  push(1)
  push(2)
  vi.advanceTimersByTime(39)
  push(3)
  expect(seen).toEqual(['a:1'])
  vi.advanceTimersByTime(1)
  expect(seen).toEqual(['a:1', 'a:2', 'a:3'])
  for (let i = 4; i <= 9; ++i) push(i)
  expect(seen).toHaveLength(9)
  vi.advanceTimersByTime(300)
  push(10)
  expect(seen.at(-1)).toBe('a:10')
})

it('does not overtake history on live rows, tab switches, status, disconnect or subscription changes', () => {
  const { seen, push, receive, disconnect, transport, hide } = setup()
  push(1)
  push(2)
  push(3, 'a', 1)
  expect(seen).toEqual(['a:1', 'a:2', 'a:3'])
  push(4)
  push(5, 'b')
  expect(seen.slice(-2)).toEqual(['a:4', 'b:5'])
  push(6, 'b')
  receive({ kind: 'event', channel: 'jsonl-status' })
  expect(seen.slice(-2)).toEqual(['b:6', 'end'])
  push(7, 'b')
  const late = vi.fn()
  const off = transport.sub('jsonl-entries', late)
  expect(seen.at(-1)).toBe('b:7')
  expect(late).not.toHaveBeenCalled()
  off()
  push(8, 'b')
  disconnect()
  expect(seen.at(-1)).toBe('b:8')
  push(9, 'b')
  expect(seen.at(-1)).toBe('b:9')
  push(10, 'b')
  hide({ persisted: true })
  expect(seen.at(-1)).toBe('b:10')
  push(11)
  push(12)
  hide({ persisted: false })
  vi.runAllTimers()
  expect(seen.at(-1)).toBe('a:11')
})

it('preserves synchronous delivery for standalone clients', () => {
  const { seen, push } = setup(false)
  push(1)
  push(2)
  expect(seen).toEqual(['a:1', 'a:2'])
})

it('delivers each frame in order but runs dependent work once per burst', () => {
  const { transport, push, seen } = setup()
  const last = signal(0)
  const observed: number[] = []
  const stop = effect(() => { observed.push(last.value) })
  transport.sub('jsonl-entries', (_, rows) => { last.value = (rows as number[])[0]! })
  for (let n = 1; n <= 7; n++) push(n)
  expect(seen).toEqual(['a:1', 'a:2', 'a:3', 'a:4', 'a:5', 'a:6', 'a:7'])
  expect(observed).toEqual([0, 1, 7])
  stop()
})
