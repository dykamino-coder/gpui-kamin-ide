// @vitest-environment jsdom
//! Границы ленты и защита текста, который читают или выделяют.
import { afterEach, expect, it, vi } from 'vitest'
import { watchFeedEdges, type EdgeScroll } from './useFeedEdges'
import { ownScroll } from './scroll-motion'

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

it('reveals one device pixel at a time at both ends and sends nothing in between', () => {
  const { last, listener, stop, send } = fixture()
  expect(last()).toEqual({ height: 1200, top: 75, bottom: 975, above: 0, below: 32 })
  for (let n = 0; n <= 32; ++n) {
    listener.current!(n / 1.5, 1000)
    expect(last().above).toBe(n)
  }
  for (let n = 22; n < 978; ++n) listener.current!(n, 1000 - n)
  expect(send).toHaveBeenCalledTimes(33)
  for (let n = 32; n >= 0; --n) {
    listener.current!(1000, n / 1.5)
    expect(last().below).toBe(n <= 1 ? 0 : n)
  }
  stop()
  expect(last().height).toBe(0)
  expect(listener.current).toBeNull()
})

it('does not pulse when the pinned answer grows before the scroll catches up', () => {
  const { panel, listener, send, last, stop } = fixture()
  ownScroll(panel, true)
  const scroll = listener.current!
  scroll(1000, 0)
  send.mockClear()
  scroll(1000, 120)
  scroll(1120, 0)
  scroll(1120, 24)
  scroll(1136, 8)
  scroll(1144, 0)
  expect(send).not.toHaveBeenCalled()
  // At 150%, a shorter tail can move scrollTop back while still at the end.
  scroll(1104, 1)
  expect(send).not.toHaveBeenCalled()
  scroll(1103, 1.5)
  expect(last().below).toBe(2)
  scroll(1070, 34)
  expect(last().below).toBe(32)
  scroll(1144, 0)
  ownScroll(panel, false)
  scroll(1144, 50)
  expect(last().below).toBe(32)
  stop()
})

it('reveals keyboard focus without toggling the strips during interaction', async () => {
  const { panel, send, stop } = fixture()
  const button = panel.querySelector('button')!
  button.scrollIntoView = vi.fn()
  button.focus()
  expect(button.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
  expect(panel.style.scrollPaddingBlock).toBe('25px')
  button.blur()
  document.getSelection()!.selectAllChildren(button)
  document.dispatchEvent(new Event('selectionchange'))
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }))
  button.dispatchEvent(new Event('pointerover', { bubbles: true }))
  const menu = document.createElement('div')
  menu.setAttribute('role', 'menu')
  document.body.append(menu)
  await Promise.resolve()
  expect(send).toHaveBeenCalledTimes(1)
  stop()
  expect(panel.style.scrollPaddingBlock).toBe('')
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
