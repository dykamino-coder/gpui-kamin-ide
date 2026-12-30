// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WaitingCue } from './WaitingCue'

const root = document.createElement('div')
const now = vi.spyOn(performance, 'now')
const quiet = () => root.querySelector<HTMLElement>('[style*="--quiet"]')!.style.getPropertyValue('--quiet')
const First = () => <WaitingCue title="A" since={0} />
const Then = () => <WaitingCue title="A" />

beforeEach(() => { document.body.append(root) })
afterEach(async () => { await act(() => render(null, root)); root.remove() })

it('is silent for a moment, counted once for all who take part in one wait', async () => {
  now.mockReturnValue(150)
  await act(() => render(<First />, root))
  expect(quiet()).toBe('250ms')
  now.mockReturnValue(900)
  await act(() => render(<Then />, root))
  expect(quiet(), 'shown as it was, without a new pause').toBe('-500ms')
})

it('goes on with the wait of its panel in the shell', async () => {
  vi.stubGlobal('__kaminWaited', 1000)
  now.mockReturnValue(150)
  await act(() => render(<First />, root))
  expect(quiet()).toBe('-750ms')
  vi.unstubAllGlobals()
})

it('counts anew when nothing waited in between', async () => {
  now.mockReturnValue(5000)
  await act(() => render(<Then />, root))
  await act(() => render(null, root))
  now.mockReturnValue(9000)
  await act(() => render(<Then />, root))
  expect(quiet()).toBe('400ms')
})
