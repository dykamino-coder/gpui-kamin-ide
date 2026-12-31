import path from 'node:path'
import { expect, it } from 'vitest'
import { isInside, relativeWithin } from './within-root'

it('distinguishes the plugin itself, a descendant, and another folder', () => {
  const root = path.resolve('plugin')
  expect(relativeWithin(root, path.join(root, '.'))).toBe('')
  expect(isInside(root, root)).toBe(true)
  expect(relativeWithin(root, path.join(root, '..cache', 'item'))).toBe(path.join('..cache', 'item'))
  expect(relativeWithin(root, path.dirname(root))).toBeNull()
  expect(isInside(root, root + '-other')).toBe(false)
  if (process.platform === 'win32') expect(relativeWithin('A:/one', 'B:/one')).toBeNull()
})
