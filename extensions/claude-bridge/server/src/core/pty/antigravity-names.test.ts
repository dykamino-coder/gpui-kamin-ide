import { expect, it } from 'vitest'
import { antigravityName } from './antigravity-names'

it.each([
  ['review.md', 'review'],
  ['git/Open PR.md', 'git-open-pr'],
  ['a (b)_c.md', 'a-b-c'],
  ['review/SKILL.md', 'review'],
])('names %s %s', (file, name) => expect(antigravityName(file)).toBe(name))

it('gives names in another script a valid name each', () => {
  const files = ['обзор.md', 'тесты.md', 'обзор кода.md', 'отчёт-2026.md', 'отчет-2026.md', '---.md']
  const names = files.map(antigravityName)
  for (const name of names) expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
  expect(new Set(names).size).toBe(files.length)
  expect(antigravityName('отчёт-2026.md')).toMatch(/^2026-/)
  // The same name typed on macOS arrives with its letters taken apart.
  expect(antigravityName('отчёт-2026.md'.normalize('NFD'))).toBe(antigravityName('отчёт-2026.md'))
})
