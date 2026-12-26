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

it('meets a tail of rows without an id by their place in the file', () => {
  const note = (_pos: number, type = 'permission-mode') => ({ type, _pos, _posEnd: _pos + 9 })
  const held = [...rows('a', 'b'), note(20), note(30)]
  expect(ids(heldBefore(held, [note(20), note(30), note(40)]))).toBe('a b')
  expect(heldBefore(held, [note(30), note(40)])).toEqual(held.slice(0, 3))
  // Rows between the two are missing, or the file is another one.
  expect(heldBefore(held, [note(40)])).toEqual([])
  expect(heldBefore(held, [note(20, 'mode')])).toEqual([])
})

it('keeps an answer that began before the tail', () => {
  const answer = { uuid: 'b1', __uuids: ['b1', 'b2'] }
  expect(ids(heldBefore([...rows('a'), answer, ...rows('c')], rows('b2', 'c')))).toBe('a b1')
  expect(ids(heldBefore([...rows('a'), answer], rows('b1', 'b2')))).toBe('a')
})
