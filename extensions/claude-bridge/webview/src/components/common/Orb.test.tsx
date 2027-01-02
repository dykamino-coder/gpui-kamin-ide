// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Orb } from './Orb'

const root = document.createElement('div')
const sheet = { putImageData: vi.fn(), fillRect: vi.fn() }
const turning = { startTime: 0, cancel: vi.fn() }
const animate = vi.fn((_places: Keyframe[], _how: KeyframeAnimationOptions) => turning)
let reduced = false

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.stubGlobal('ImageData', class { data: Uint8ClampedArray; constructor(w: number, h: number) { this.data = new Uint8ClampedArray(w * h * 4) } })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  HTMLCanvasElement.prototype.getContext = (() => sheet) as never
  HTMLCanvasElement.prototype.animate = animate as never
})
afterEach(async () => { await act(() => render(null, root)); reduced = false; vi.useRealTimers(); vi.unstubAllGlobals() })

it('draws nothing in a wait that is over soon', async () => {
  await act(() => render(<Orb />, root))
  vi.advanceTimersByTime(399)
  await act(() => render(null, root))
  vi.advanceTimersByTime(5000)
  expect(sheet.putImageData).not.toHaveBeenCalled()
  expect(animate).not.toHaveBeenCalled()
})

it('is at the picture of the clock, whenever it began', async () => {
  vi.setSystemTime(4200 * 400 + 1234)
  await act(() => render(<Orb age={900} />, root))
  const [places, how] = animate.mock.calls[0]!
  expect([places.length, how.duration]).toEqual([61, 4200])
  expect(performance.now() - turning.startTime).toBe(1234)
  await act(() => render(null, root))
  expect(turning.cancel).toHaveBeenCalled()
})

it.each(['Windows', 'a remote desktop'])('stands still when %s moves nothing', async (who) => {
  reduced = who === 'Windows'
  vi.stubGlobal('__kaminStill', !reduced)
  await act(() => render(<Orb age={900} />, root))
  vi.advanceTimersByTime(5000)
  expect(sheet.putImageData).toHaveBeenCalledOnce()
  expect(animate).not.toHaveBeenCalled()
})