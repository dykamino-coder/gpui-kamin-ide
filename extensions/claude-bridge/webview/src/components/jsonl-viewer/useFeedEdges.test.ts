// @vitest-environment jsdom
//! Границы ленты и защита текста, который читают или выделяют.
import { afterEach, expect, it, vi } from 'vitest'
import { watchFeedEdges, type EdgeScroll } from './useFeedEdges'
import { edgeRow } from './feed-strip'

function fixture() {
  const panel = document.createElement('div')
  const content = document.createElement('div')
  content.innerHTML = '<button>Expand</button>'
  panel.append(content)
  const area = document.createElement('div')
  area.append(panel)
  document.body.append(area)
  let height = 600
  panel.getBoundingClientRect = () => new DOMRect(0, 50, 700, height)
  Object.defineProperties(panel, { scrollHeight: { value: 1600 }, clientHeight: { get: () => height } })
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => media)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('devicePixelRatio', 1.5)
  const buffers = new Map<HTMLCanvasElement, Uint8ClampedArray>()
  const send = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return {
      createImageData: () => ({ data: new Uint8ClampedArray(256) }),
      putImageData: ({ data }: ImageData) => { buffers.set(this, data.slice()); send() },
    } as unknown as CanvasRenderingContext2D
  })
  function pixels(side: string) {
    const canvas = area.querySelector<HTMLCanvasElement>('canvas[data-edge=' + side + ']')
    return canvas ? buffers.get(canvas)! : new Uint8ClampedArray()
  }
  const depth = (side: string) => pixels(side).filter((value, i) => i % 8 === 3 && value === 255).length
  const listener: { current: EdgeScroll | null } = { current: null }
  const stop = watchFeedEdges(panel, content, listener)
  return {
    panel, media, send, stop, listener,
    pixels,
    last: () => ({ above: depth('top'), below: depth('bottom') }),
    resize(h: number) { height = h; window.dispatchEvent(new Event('resize')) },
  }
}

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('reveals one device pixel at a time at both ends and sends nothing in between', () => {
  const { last, listener, stop, send } = fixture()
  expect(last()).toEqual({ above: 0, below: 32 })
  for (let n = 0; n <= 32; ++n) {
    listener.current!(n / 1.5, 1000, false)
    expect(last().above).toBe(n)
  }
  for (let n = 22; n < 978; ++n) listener.current!(n, 1000 - n, false)
  expect(send).toHaveBeenCalledTimes(33)
  for (let n = 32; n >= 0; --n) {
    listener.current!(1000, n / 1.5, false)
    expect(last().below).toBe(n <= 1 ? 0 : n)
  }
  stop()
  expect(last()).toEqual({ above: 0, below: 0 })
  expect(listener.current).toBeNull()
})

it('does not pulse when the pinned answer grows before the scroll catches up', () => {
  const { listener, send, last, stop } = fixture()
  const scroll = (top: number, gap: number) => listener.current!(top, gap, true)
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
  // Opening a disclosure can release the pin after the last resize.
  scroll(1144, 800)
  expect(last().below).toBe(0)
  listener.current!(1144, 800, false)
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
  expect(last()).toEqual({ above: 0, below: 0 })
  resize(560)
  expect(last().below).toBe(32)
  media.matches = true
  media.dispatchEvent(new Event('change'))
  expect(last()).toEqual({ above: 0, below: 0 })
  stop()
})

it('protects the rail, recovery controls, tooltips and the modal backdrop in frame pixels', async () => {
  const { listener, pixels, stop } = fixture()
  listener.current!(100, 900, false)
  const rail = document.createElement('nav')
  rail.className = 'conv-seg-strip'
  rail.getBoundingClientRect = () => new DOMRect(0, 62, 25, 80)
  const ui = document.createElement('div')
  ui.setAttribute('role', 'alert')
  ui.getBoundingClientRect = () => new DOMRect(12, 50, 676, 32)
  document.body.append(rail, ui)
  await Promise.resolve()
  const first = () => [...pixels('top').slice(0, 8)]
  expect(first()).toEqual([17, 143, 219, 255, 4, 0, 65, 255])
  ui.remove()
  await Promise.resolve()
  expect(first().slice(5, 7)).toEqual([255, 0])
  expect([...pixels('top').slice(-3)]).toEqual([0, 3, 255])
  ui.setAttribute('role', 'tooltip')
  ui.getBoundingClientRect = () => new DOMRect(84, 47, 100, 24)
  document.body.append(ui)
  await Promise.resolve()
  expect(first().slice(5, 7)).toEqual([7, 18])
  const cover = document.createElement('div')
  cover.getBoundingClientRect = () => new DOMRect(0, 0, 700, 800)
  cover.innerHTML = '<div role="dialog" aria-modal="true"></div>'
  document.body.append(cover)
  await Promise.resolve()
  expect(first()).toEqual(Array(8).fill(0))
  stop()
})

it('rounds outwards for a partial row under an overlay at each scale', () => {
  const box = new DOMRect(45, 590, 90, 24)
  for (const scale of [1, 1.25, 1.5, 2]) {
    const row = edgeRow(.75, 600, scale, [box])
    expect(row[4]).toBe(191)
    expect(row[5]! * 16).toBeLessThanOrEqual(box.left * scale)
    expect(row[6]! * 16).toBeGreaterThanOrEqual(box.right * scale)
  }
})
