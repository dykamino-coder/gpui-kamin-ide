// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it } from 'vitest'
import { renderWindowRows, type PreparedWindowRow } from './window-rows'
import { WindowRunKeys } from './window-run-keys'

it('keeps overlapping assistant DOM and local state when either window edge moves', () => {
  const root = document.createElement('div')
  const identity = new WindowRunKeys()
  const row = (uuid: string): PreparedWindowRow => ({
    entry: { type: 'assistant', uuid }, isAssistant: true,
    rendered: <input defaultValue={uuid} />,
  })
  const show = (ids: string[]) => act(() => render(<div>{renderWindowRows(ids.map(row), identity)}</div>, root))
  show(['b', 'c', 'd'])
  const retained = root.querySelector('[data-row-key="c"]')!
  const input = retained.querySelector('input')!
  input.value = 'local state'
  show(['a', 'b', 'c'])
  expect(root.querySelector('[data-row-key="c"]')).toBe(retained)
  expect(input.value).toBe('local state')
  show(['c', 'd', 'e'])
  expect(root.querySelector('[data-row-key="c"]')).toBe(retained)
  act(() => render(null, root))
})

it('keeps distinct parents through splits and merges, and forgets evicted keys', () => {
  const identity = new WindowRunKeys()
  const [first, second] = identity.assign([['a', 'b'], ['c', 'd']])
  expect(identity.assign([['b'], ['c']])).toEqual([first, second])
  expect(identity.assign([['b', 'c']])).toEqual([first])
  const split = identity.assign([['b'], ['c']])
  expect(new Set(split).size).toBe(2)
  expect(split[0]).toBe(first)
  identity.assign([['new']])
  expect(identity.assign([['b']])[0]).not.toBe(first)
})
