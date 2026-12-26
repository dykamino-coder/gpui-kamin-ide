import { expect, it } from 'vitest'
import { SendSlices, SLICE_MS } from './send-slices'

it('pages that connect together share one slice of the thread and take turns', () => {
  let clock = 0
  const turns: Array<() => void> = []
  const slices = new SendSlices(() => clock, run => turns.push(run))
  const sent: string[] = []
  const page = (name: string, left: number) => {
    const run = () => {
      while (left > 0) {
        if (!slices.take(run)) return
        sent.push(name)
        left--
        clock += 1
      }
    }
    run()
  }
  page('a', SLICE_MS * 2)
  page('b', SLICE_MS * 2)
  page('c', 1)
  expect(sent).toEqual(Array(SLICE_MS).fill('a'))
  const perTurn: string[] = []
  while (turns.length) {
    const from = sent.length
    turns.shift()!()
    perTurn.push(sent.slice(from).join(''))
  }
  expect(Math.max(...perTurn.map(text => text.length))).toBeLessThanOrEqual(SLICE_MS)
  expect(perTurn.filter(Boolean)).toEqual(['a'.repeat(SLICE_MS), 'b'.repeat(SLICE_MS), 'c' + 'b'.repeat(SLICE_MS - 1), 'b'])
})