// @vitest-environment jsdom
// BR-16: a row gets its real layout while it is still out of view. The browser
// side, that the text then stays in place, is workspace/test/reading-row.smoke.mjs.
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { useRef } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { NEAR_MARGIN, useNearRows } from './useNearRows'

const panel = document.createElement('div')
panel.className = 'chat-panel'
const root = document.createElement('div')
panel.append(root)

function Rows({ ids }: { ids: number[] }) {
  const container = useRef<HTMLDivElement>(null)
  useNearRows(container, 'row')
  return <div ref={container}>{ids.map((id) => <div key={id} class={`row n${id}`} />)}</div>
}
const draw = (...ids: number[]) => act(() => render(<Rows ids={ids} />, root))
const row = (id: number) => root.querySelector<HTMLElement>(`.n${id}`)!

afterEach(() => {
  act(() => render(null, root))
  vi.unstubAllGlobals()
})

it('marks a row that comes near and keeps the mark through later renders', () => {
  let meet!: (target: Element, isIntersecting: boolean) => void
  const made = vi.fn(), observe = vi.fn(), unobserve = vi.fn(), disconnect = vi.fn()
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (events: object[]) => void, options: IntersectionObserverInit) {
      made(options)
      meet = (target, isIntersecting) => callback([{ target, isIntersecting }])
    }
    observe = observe
    unobserve = unobserve
    disconnect = disconnect
  })
  draw(3, 4)
  expect(made).toHaveBeenCalledExactlyOnceWith({ root: panel, rootMargin: NEAR_MARGIN })
  expect(observe.mock.calls.map(([el]) => el)).toEqual([row(3), row(4)])

  meet(row(3), false)
  expect(row(3).dataset.near).toBeUndefined()
  meet(row(4), true)
  expect(unobserve).toHaveBeenCalledExactlyOnceWith(row(4))

  // An older page: only its rows are new to the observer.
  draw(1, 2, 3, 4)
  expect(observe.mock.calls.slice(2).map(([el]) => el)).toEqual([row(1), row(2)])
  expect(row(4).dataset.near).toBe('')

  act(() => render(null, root))
  expect(disconnect).toHaveBeenCalledOnce()
})

it('draws the rows in a page without an observer', () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  draw(1)
  expect(row(1).dataset.near).toBeUndefined()
})
