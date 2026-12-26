import path from 'node:path'
import { expect, it } from 'vitest'
import { componentIndex } from './component-index'

it('keeps resource order, nested entrypoints, loose skills and adjacent directories distinct', () => {
  const root = path.resolve('skills')
  const at = (file: string) => path.join(root, file)
  const names = ['alpha/child/SKILL.md', 'alpha/guide.txt', 'alpha/skill.md', 'alphabet/SKILL.md', 'loose.md']
  const files = [...names, 'alpha/.env', 'alpha/sub/key.pem', 'alpha/.git/info', 'other/loose.md'].map(at)
  const index = componentIndex(root, files, 'skills')
  expect(index.candidates).toEqual(names.slice(2).map(at))
  expect(index.resourcesByFolder.get(at('alpha'))).toEqual(names.slice(0, 3).map(at))
  expect(index.resourcesByFolder.get(at('alphabet'))).toEqual([at('alphabet/SKILL.md')])
  expect(index.resourcesByFolder.size).toBe(2)
  expect(componentIndex(root, files, 'commands').candidates).toEqual(
    ['alpha/child/SKILL.md', 'alpha/skill.md', 'alphabet/SKILL.md', 'loose.md', 'other/loose.md'].map(at),
  )
})
