import { expect, it } from 'vitest'
import { mergeReading } from './reading-layout'

const place = (span?: unknown) => ['chat:a', { scrollTop: 1, atBottom: false, anchor: { key: 'r', offset: 0, span } }] as never

it('keeps where a reading place is in the transcript, and refuses a broken one', () => {
  expect(mergeReading(undefined, { places: [place([10, 20])] }, false).places).toEqual([place([10, 20])])
  expect(mergeReading(undefined, { places: [place()] }, false).places).toHaveLength(1)
  for (const span of [[20, 10], [-1, 5], [1], [1, 2, 3], ['1', '2'], [1.5, 2], 'x', null])
    expect(mergeReading(undefined, { places: [place(span)] }, false).places).toEqual([])
})
