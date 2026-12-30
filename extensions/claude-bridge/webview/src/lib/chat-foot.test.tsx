// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act } from 'preact/test-utils'
import { render } from 'preact'
import { ContentArea } from '../components/layout/ContentArea'

const page = window as { __kaminFoot?: (height: number) => void }
let resized = () => {}

afterEach(() => { delete page.__kaminFoot; vi.unstubAllGlobals() })

it('tells the program how high the part for writing is, once for each height', async () => {
  const foot = vi.fn()
  page.__kaminFoot = foot
  vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { resized = run } observe() { resized() } disconnect() {} })
  let bottom = window.innerHeight - 180
  const place = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ bottom }) as DOMRect)
  const root = document.createElement('div')
  await act(() => render(<ContentArea>feed</ContentArea>, root))
  resized()
  bottom -= 200 // a question came
  resized()
  expect(foot.mock.calls).toEqual([[180], [380]])
  await act(() => render(null, root))
  place.mockRestore()
})