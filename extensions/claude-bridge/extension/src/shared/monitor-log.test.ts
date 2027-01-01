import { expect, it } from 'vitest'
import { CircularBuffer } from '@kamin/bridge-contracts/circular-buffer'
import { MonitorLog } from '@kamin/bridge-contracts/monitor-log'

const line = (seq: number, text = 'same') => ({ seq, ts: 1, text, stream: 'stdout' as const })

it('retains distinct identical lines while merging overlapping snapshots', () => {
  const log = new MonitorLog()
  log.add(line(2))
  log.add(line(3))
  log.prependHistory([line(1), line(2)])
  expect(log.toArray()).toEqual([line(1), line(2), line(3)])
})

it('bounds both short bursts and large lines', () => {
  const log = new MonitorLog()
  for (let i = 1; i <= 100000; i++) log.add(line(i))
  expect(log.toArray()).toEqual(Array.from({ length: 200 }, (_, i) => line(99801 + i)))
  const text = 'x'.repeat(65536)
  for (let i = 1; i <= 17; i++) log.add(line(100000 + i, text))
  expect(log.toArray().map(row => row.seq)).toEqual(Array.from({ length: 16 }, (_, i) => 100002 + i))
})

it('shifts and reads a partially filled wrapped buffer', () => {
  const ring = new CircularBuffer<number>(3)
  for (const item of [1, 2, 3, 4]) ring.add(item)
  expect(ring.shift()).toBe(2)
  expect(ring.toArray()).toEqual([3, 4])
  expect(ring.recent(1)).toEqual([4])
  ring.add(5)
  expect(ring.recent(4)).toEqual([3, 4, 5])
})
