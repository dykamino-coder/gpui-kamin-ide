import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createScrollMotion, ownScroll, scrollCounters } from './scroll-motion'

const FRAME = 1000 / 60
let now: number
let frames: Array<(at: number) => void>
let still: boolean
const el = { scrollTop: 0, scrollHeight: 0, clientHeight: 500, style: {} } as unknown as HTMLElement & { scrollHeight: number }
let pinned: boolean
let tops: number[]
let motion: ReturnType<typeof createScrollMotion>

beforeEach(() => {
  now = 10_000; frames = []; still = false; pinned = true; tops = []
  vi.stubGlobal('performance', { now: () => now })
  vi.stubGlobal('window', { matchMedia: () => ({ matches: still }) })
  vi.stubGlobal('requestAnimationFrame', (cb: (at: number) => void) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => { frames = [] })
  Object.assign(scrollCounters, { steps: 0, easedSteps: 0, writes: 0, upJumps: 0, maxLagMs: 0 })
  el.scrollHeight = 2000; el.scrollTop = 1500
  motion = createScrollMotion(() => pinned ? el : null, top => tops.push(top))
})
afterEach(() => vi.unstubAllGlobals())

function runFrame(): void {
  now += FRAME
  for (const cb of frames.splice(0)) cb(now)
}
function run(ms: number): void { for (let t = 0; t < ms; t += FRAME) runFrame() }
function grow(px: number): void { el.scrollHeight += px; motion.follow(false) }
const end = () => el.scrollHeight - 500

it('eases a line that appears after a pause, only forwards, within 80 ms', () => {
  grow(25)
  run(80)
  expect(el.scrollTop).toBe(end())
  expect(tops.length).toBeGreaterThan(2)
  expect(tops).toEqual([...tops].sort((a, b) => a - b))
  expect(scrollCounters).toMatchObject({ steps: 1, easedSteps: 1 })
  expect(frames).toHaveLength(0)
})

it('scrolls once per line while text comes quickly', () => {
  grow(25); run(80)
  Object.assign(scrollCounters, { steps: 0, easedSteps: 0, writes: 0 })
  // Ten lines a second for three seconds, and a text update on every frame.
  for (let i = 0; i < 180; i++) {
    if (i % 6 === 0) el.scrollHeight += 25
    motion.follow(false)
    runFrame()
    expect(end() - el.scrollTop).toBe(0)
  }
  expect(scrollCounters).toMatchObject({ steps: 30, easedSteps: 0, writes: 30 })
})

it('stops easing as soon as the end moves on', () => {
  grow(40)
  runFrame()
  expect(el.scrollTop).toBeLessThan(end())
  grow(25)
  runFrame()
  expect(el.scrollTop).toBe(end())
})

it('never leaves the end more than 80 px away for longer than a frame, whatever comes', () => {
  let far = 0, longest = 0
  for (let i = 0; i < 1200; i++) {
    if (i % 7 === 0) grow([25, 47, 130, 420, 900, -60][(i / 7) % 6]!)
    runFrame()
    far = end() - el.scrollTop > 80 ? far + FRAME : 0
    longest = Math.max(longest, far)
  }
  expect(longest).toBe(0)
  expect(scrollCounters.maxLagMs).toBeLessThanOrEqual(Math.ceil(FRAME))
})

describe('without animation', () => {
  it('lands at once when the system asks for reduced motion', () => {
    still = true
    grow(25); runFrame()
    expect(tops).toEqual([end()])
    expect(scrollCounters.easedSteps).toBe(0)
  })
  it('lands at once on a jump', () => {
    grow(25); motion.follow(true); runFrame()
    expect(tops).toEqual([end()])
  })
})

it('leaves the panel to the reader while their input becomes a scroll', () => {
  motion.yieldToReader()
  grow(25) // text arrives between the wheel and its scroll event
  runFrame(); runFrame()
  expect(tops).toEqual([])
  el.scrollTop = 1200; pinned = false // the scroll event released the pin
  run(300)
  expect(el.scrollTop).toBe(1200)
})

it('goes on following when the input scrolled something else', () => {
  motion.yieldToReader()
  grow(25)
  run(200)
  expect(el.scrollTop).toBe(end())
})

it('reaches the end in the frame that moved it, asked before the paint', () => {
  el.scrollHeight += 600
  motion.follow(false) // the observer of the DOM asked for the next frame first
  motion.land(false)
  expect(el.scrollTop).toBe(end())
  expect(frames).toHaveLength(0)
  // Text that goes on: no easing, and no frame behind.
  el.scrollHeight += 25
  motion.land(false)
  expect(el.scrollTop).toBe(end())
})

it('still eases one line of a chat at rest, and leaves the panel to the reader, asked before the paint', () => {
  el.scrollHeight += 25
  motion.land(false)
  expect(el.scrollTop).toBe(1500)
  runFrame()
  motion.land(false)
  expect(el.scrollTop).toBeLessThan(end())
  run(80)
  expect(el.scrollTop).toBe(end())
  tops.length = 0
  motion.yieldToReader()
  el.scrollHeight += 600
  motion.land(false)
  expect(tops).toEqual([])
})

it('switches the browser anchoring off only while pinned', () => {
  ownScroll(el, true)
  expect(el.style.overflowAnchor).toBe('none')
  ownScroll(el, false)
  expect(el.style.overflowAnchor).toBe('')
})