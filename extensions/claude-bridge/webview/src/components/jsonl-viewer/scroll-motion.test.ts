import { afterEach, expect, it, vi } from 'vitest'
import { createScrollMotion } from './scroll-motion'

afterEach(() => vi.unstubAllGlobals())

function fixture(reduced = false) {
  let now = 0, next = 0
  const frames = new Map<number, FrameRequestCallback>()
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++next, fn); return next })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const el = { scrollTop: 500, scrollHeight: 1000, clientHeight: 300 }
  const motion = createScrollMotion(() => {})
  return { el, motion, frames, tick(ms: number) {
    now = ms; const work = [...frames.values()]; frames.clear(); for (const fn of work) fn(now)
  } }
}

it('follows new bottom over 180ms with easing, animating only scrollTop', () => {
  const f = fixture(); f.motion.follow(f.el, false)
  expect(f.el.scrollTop).toBe(500); expect(f.frames.size).toBe(1)
  f.tick(90); expect(f.el.scrollTop).toBeGreaterThan(600); expect(f.el.scrollTop).toBeLessThan(700)
  f.tick(180); expect(f.el.scrollTop).toBe(700); expect(f.frames.size).toBe(0)
  expect(f.el.scrollHeight).toBe(1000)
})

it('retargets a stream from its current position with one pending frame', () => {
  const f = fixture(); f.motion.follow(f.el, false); f.tick(60)
  const before = f.el.scrollTop; f.el.scrollHeight = 1200
  f.motion.follow(f.el, false); f.motion.follow(f.el, false)
  expect(f.el.scrollTop).toBe(before); expect(f.frames.size).toBe(1)
  f.tick(150); expect(f.el.scrollTop).toBeGreaterThan(before); expect(f.el.scrollTop).toBeLessThan(900)
  f.tick(240); expect(f.el.scrollTop).toBe(900)
})

it('cancels immediately for reader input and supports instant initial/history/reduced motion', () => {
  const f = fixture(); f.motion.follow(f.el, false); f.motion.cancel(); f.tick(180)
  expect(f.el.scrollTop).toBe(500); expect(f.frames.size).toBe(0)
  f.motion.follow(f.el, true); expect(f.el.scrollTop).toBe(700)
  const reduced = fixture(true); reduced.motion.follow(reduced.el, false)
  expect(reduced.el.scrollTop).toBe(700); expect(reduced.frames.size).toBe(0)
})
