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

it('stands at one place of the column, whatever the input leaves of it', async () => {
  let laidOut: (() => void) | undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(run: () => void) { laidOut = run }
    observe() {}
    disconnect() { laidOut = undefined }
  })
  const column = document.createElement('div')
  column.setAttribute('data-chat-column', '')
  column.style.setProperty('--wait-foot', '100px')
  document.body.append(column)
  await act(() => render(<Then />, column))
  const box = column.firstElementChild as HTMLElement, sign = box.firstElementChild as HTMLElement
  box.style.setProperty('--wait-foot', '100px')
  sign.getBoundingClientRect = () => ({ width: 100, height: 100 }) as DOMRect
  let feed = 0
  column.getBoundingClientRect = () => ({ left: 0, width: 800, top: 0, height: 1000 }) as DOMRect
  box.getBoundingClientRect = () => ({ left: 0, width: 800, top: 60, height: feed }) as DOMRect
  const centre = (height: number) => {
    feed = height
    laidOut!()
    return 60 + height / 2 + parseFloat(sign.style.top)
  }
  expect([centre(800), centre(780), centre(600)]).toEqual([450, 450, 450])
  // With less room than that it keeps clear of the input.
  expect(centre(300)).toBe(310)
  await act(() => render(null, column))
  expect(laidOut).toBeUndefined()
  column.remove()
  vi.unstubAllGlobals()
})
