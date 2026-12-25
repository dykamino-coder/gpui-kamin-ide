import { expect, it } from 'vitest'
import { ComponentResources } from './component-resources'
import { componentPage } from './user-components'
import type { PtySession } from '../types/pty'

const uri = 'bridge-component://id/SKILL.md'
function resource(text: string) {
  return { files: new Map([[uri, text]]), sourcePaths: new Map([[uri, '/original']]) }
}

it('charges empty files, shares one publication and never evicts issued URIs under pressure', () => {
  const resources = new ComponentResources(1000)
  const first = {} as PtySession
  const other = {} as PtySession
  const entry = resource('')
  resources.admit(entry, 0)
  expect(resources.size(entry)).toBeGreaterThan(0)
  for (let i = 0; i < 100; i++) resources.retain(first, entry)
  expect(resources.lookup(first, uri)).toEqual({ text: '', source: '/original' })
  expect(() => resources.lookup(other, uri)).toThrow(/expired/)
  resources.retain(other, entry)
  expect(resources.lookup(other, uri).text).toBe('')
  expect(() => resources.admit(resource('x'), 999)).toThrow(/budget/)
  expect(resources.lookup(first, uri).text).toBe('')
})

it('retains no empty publication and accounts for long original paths', () => {
  const resources = new ComponentResources(1000)
  const empty = { files: new Map<string, string>(), sourcePaths: new Map<string, string>() }
  resources.admit(empty, 0)
  expect(resources.size(empty)).toBe(0)
  const large = resource('x')
  large.sourcePaths.set(uri, 'я'.repeat(550))
  expect(() => resources.admit(large, 1)).toThrow(/budget/)
})

it('preserves split/slice semantics for UTF-8, CRLF, empty lines and missing final newline', () => {
  for (const text of ['', '🙂\r\n\nж\n', '\n', 'a\nb', '\na\n\nb']) {
    for (const offset of [1, 2, 3, 4, 5, 200]) {
      for (const limit of [undefined, 0, 1, 2, 5, 100]) {
        const end = limit === undefined ? undefined : offset - 1 + limit
        expect(componentPage(text, { offset, limit })).toBe(
          text
            .split('\n')
            .slice(offset - 1, end)
            .join('\n'),
        )
      }
    }
  }
})

it('resolves an old URI with its original policy path after a newer publication', () => {
  const resources = new ComponentResources()
  const session = {} as PtySession
  const original = resource('first')
  const next = uri.replace('/id/', '/next/')
  const changed = { files: new Map([[next, 'second']]), sourcePaths: new Map([[next, '/changed']]) }
  for (const version of [original, changed]) {
    resources.admit(version, 10)
    resources.retain(session, version)
  }
  expect(resources.lookup(session, next)).toEqual({ text: 'second', source: '/changed' })
  expect(resources.lookup(session, uri)).toEqual({ text: 'first', source: '/original' })
})
