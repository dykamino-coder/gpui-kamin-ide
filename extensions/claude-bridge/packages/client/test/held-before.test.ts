import { expect, it } from 'vitest'
import { heldBefore } from '../session/held-before.js'

const rows = (...uuids: string[]) => uuids.map((uuid) => ({ uuid }))
const ids = (found: Array<{ uuid?: string }>) => found.map((row) => row.uuid).join(' ')

it('keeps what the page holds from before the tail that was sent again', () => {
  expect(ids(heldBefore(rows('a', 'b', 'c', 'd'), rows('c', 'd', 'e')))).toBe('a b')
  expect(ids(heldBefore(rows('c', 'd'), rows('a', 'b', 'c', 'd')))).toBe('')
})

it('keeps nothing of rows that the tail does not meet', () => {
  expect(ids(heldBefore(rows('a', 'b'), rows('x', 'y')))).toBe('')
  expect(ids(heldBefore([], rows('x')))).toBe('')
  expect(ids(heldBefore([{}, { uuid: 'a' }], [{}]))).toBe('')
})

it('keeps an answer that began before the tail', () => {
  const answer = { uuid: 'b1', __uuids: ['b1', 'b2'] }
  expect(ids(heldBefore([...rows('a'), answer, ...rows('c')], rows('b2', 'c')))).toBe('a b1')
  expect(ids(heldBefore([...rows('a'), answer], rows('b1', 'b2')))).toBe('a')
})
