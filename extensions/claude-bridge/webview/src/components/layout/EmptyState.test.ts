import { expect, it } from 'vitest'
import { waitingTextLeft } from './EmptyState'

it('lets the waiting text stand for a moment once it has begun to appear, and never waits for one that did not', () => {
  expect(waitingTextLeft(120)).toBe(0)
  expect(waitingTextLeft(450)).toBe(350)
  expect(waitingTextLeft(5000)).toBe(0)
})
