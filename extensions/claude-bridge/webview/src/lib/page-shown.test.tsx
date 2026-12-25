// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'
import { useShownRead } from './page-shown'

function View({ read, of }: { read: () => void; of: string }) {
  useShownRead(read, [of])
  return null
}
const shown = () => document.dispatchEvent(new Event('visibilitychange'))

it('reads as the view appears, for another subject and each time the page is shown, until the view ends', async () => {
  const root = document.createElement('div')
  const read = vi.fn()
  await act(() => render(<View read={read} of="a" />, root))
  expect(read).toHaveBeenCalledTimes(1)
  await act(() => render(<View read={read} of="a" />, root))
  expect(read).toHaveBeenCalledTimes(1)
  await act(() => render(<View read={read} of="b" />, root))
  expect(read).toHaveBeenCalledTimes(2)
  shown()
  expect(read).toHaveBeenCalledTimes(3)
  // At once, not after the next frame: nothing of the view is left behind.
  render(null, root)
  shown()
  expect(read).toHaveBeenCalledTimes(3)
})