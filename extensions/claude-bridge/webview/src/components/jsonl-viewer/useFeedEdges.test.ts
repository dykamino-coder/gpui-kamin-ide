// @vitest-environment jsdom
//! Границы ленты и защита текста, который читают или выделяют.
import { afterEach, expect, it, vi } from 'vitest'
import { watchFeedEdges, type EdgeScroll } from './useFeedEdges'

function fixture() {
  const panel = document.createElement('div')
  const content = document.createElement('div')
  content.innerHTML = '<button>Expand</button>'
  panel.append(content)
  document.body.append(panel)
  let height = 600
  panel.getBoundingClientRect = () => new DOMRect(0, 50, 700, height)
  Object.defineProperties(panel, { scrollHeight: { value: 1600 }, clientHeight: { get: () => height } })
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => media)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('devicePixelRatio', 1.5)
  const send = vi.fn()
  const listener: { current: EdgeScroll | null } = { current: null }
  const stop = watchFeedEdges(panel, content, listener, send)
  return {
    panel, media, send, stop, listener,
    last: () => send.mock.calls.at(-1)?.[0],
    resize(h: number) { height = h; window.dispatchEvent(new Event('resize')) },
  }
}

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('sends device pixels at each end and nothing between crossings', () => {
  const { last, listener, stop, send } = fixture()
  expect(last()).toEqual({ height: 1200, top: 75, bottom: 975, above: false, below: true })
  for (let n = 2; n < 998; ++n) listener.current!(n, 1000 - n)
  expect(send).toHaveBeenCalledTimes(2)
  expect(last()).toMatchObject({ above: true, below: true })
  listener.current!(999.5, .5)
  expect(last()).toMatchObject({ above: true, below: false })
  stop()
  expect(last().height).toBe(0)
  expect(listener.current).toBeNull()
})

it('keeps keyboard focus, search, selection and overlays clear', async () => {
  const { panel, last, stop } = fixture()
  const button = panel.querySelector('button')!
  button.focus()
  expect(last().height).toBe(0)
  button.blur()
  expect(last().below).toBe(true)
  document.getSelection()!.selectAllChildren(button)
  document.dispatchEvent(new Event('selectionchange'))
  expect(last().height).toBe(0)
  document.getSelection()!.removeAllRanges()
  document.dispatchEvent(new Event('selectionchange'))
  expect(last().below).toBe(true)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }))
  expect(last().height).toBe(0)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(last().below).toBe(true)
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  document.body.append(menu)
  await Promise.resolve()
  expect(last().height).toBe(0)
  menu.remove()
  await Promise.resolve()
  expect(last().below).toBe(true)
  stop()
})

it('leaves short panels and high contrast alone', () => {
  const { last, resize, media, stop } = fixture()
  resize(380)
  expect(last().height).toBe(0)
  resize(560)
  expect(last().bottom).toBe(915)
  media.matches = true
  media.dispatchEvent(new Event('change'))
  expect(last().height).toBe(0)
  stop()
})
