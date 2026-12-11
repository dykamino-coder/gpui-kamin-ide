// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import { prepareJsonlRow, PreparedJsonlRow } from './JsonlEntry'

it('reuses an unchanged mounted row and draws a fresh tree after unmount', () => {
  const root = document.createElement('div')
  const prepare = (text: string) => prepareJsonlRow({
    entry: { type: 'user', uuid: 'row', message: { role: 'user', content: text } },
  })!
  const draw = vi.fn(prepare('first text'))
  const show = () => act(() => render(<div><PreparedJsonlRow draw={draw} /></div>, root))
  show()
  show()
  expect(draw).toHaveBeenCalledTimes(1)
  expect(root.textContent).toContain('first text')
  act(() => render(null, root))
  show()
  expect(draw).toHaveBeenCalledTimes(2)
  expect(draw.mock.results[1].value).not.toBe(draw.mock.results[0].value)
  act(() => render(<div><PreparedJsonlRow draw={prepare('updated text')} /></div>, root))
  expect(root.textContent).toContain('updated text')
  act(() => render(null, root))
})
