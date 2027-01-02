// Moves the pinned chat to its end, and is the only one that does: the browser's
// own scroll anchoring is off while the view is pinned (ownScroll) and is the
// only mover once the reader has scrolled away.
import type { ScrollCounters } from '@kamin/bridge-contracts/renderer-sample'

/** A longer step lands at once, so the end is never further away than this for long. */
export const EASED_STEP_PX = 80
const EASE_MS = 64
/** A scrolled frame repaints the whole panel. Steps that follow each other
 *  faster than this (quick text) take one frame each. */
const QUIET_MS = 400
/** The time a wheel or a key takes to become a scroll of the panel. */
const INPUT_MS = 100

/** Totals of this page, for the incident log (renderer-incident-sample.ts). */
export const scrollCounters: ScrollCounters = { steps: 0, easedSteps: 0, writes: 0, upJumps: 0, maxLagMs: 0 }

/** Either the motion below moves the panel or the browser's anchoring, never both. */
export function ownScroll(el: HTMLElement, pinned: boolean): void {
  const anchoring = pinned ? 'none' : ''
  if (el.style && el.style.overflowAnchor !== anchoring) el.style.overflowAnchor = anchoring
}

const still = (): boolean => typeof window.matchMedia !== 'function' ||
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Layout is read only on a frame, even when the observers and the transcript
 *  notify us in the same task. `host` is null while the view is not pinned. */
export function createScrollMotion(host: () => HTMLElement | null, landed: (top: number) => void, settle?: () => void) {
  let frame: number | null = null
  let immediate = false
  let asked = 0, lastStep = -Infinity, heldUntil = -Infinity
  let easing: { from: number; end: number; started: number } | null = null

  function cancel(): void {
    if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
    frame = easing = null
    immediate = false
  }

  function write(el: HTMLElement, top: number): void {
    el.scrollTop = top
    scrollCounters.writes++
    landed(el.scrollTop)
  }

  /** A line that appears in a chat at rest is eased; any other step lands at once. */
  const eases = (left: number, now: number): boolean =>
    !immediate && left > 1 && left <= EASED_STEP_PX && now - lastStep >= QUIET_MS && !still()

  function tick(now: number): void {
    frame = null
    const el = host()
    if (!el) { easing = null; return }
    if (now < heldUntil) { frame = requestAnimationFrame(tick); return }
    settle?.()
    const end = Math.max(0, el.scrollHeight - el.clientHeight)
    const top = el.scrollTop
    const left = end - top
    if (left === 0) { easing = null; immediate = false; return }
    if (!easing) {
      scrollCounters.steps++
      if (left > EASED_STEP_PX) scrollCounters.maxLagMs = Math.max(scrollCounters.maxLagMs, Math.round(now - asked) || 0)
      if (eases(left, now)) {
        easing = { from: top, end, started: asked }
        scrollCounters.easedSteps++
      }
    }
    const progress = easing && easing.end === end && !immediate ? Math.min(1, (now - easing.started) / EASE_MS) : 1
    if (easing && progress < 1) {
      write(el, Math.max(top, easing.from + (end - easing.from) * (1 - (1 - progress) ** 3)))
      frame = requestAnimationFrame(tick)
      return
    }
    // Done, or the end moved on: more text is coming, so stop easing.
    easing = null
    immediate = false
    lastStep = now
    write(el, end)
  }

  function follow(jump: boolean): void {
    immediate ||= jump
    if (frame !== null) return
    asked = performance.now()
    frame = requestAnimationFrame(tick)
  }

  return {
    follow,
    /** Asked after the layout of a frame and before its paint: the end that moved
     *  in this frame is reached in it. A write on the next frame showed the chat
     *  away from its end for one. */
    land(jump: boolean): void {
      const el = host()
      if (!el) return
      const now = performance.now()
      const end = Math.max(0, el.scrollHeight - el.clientHeight)
      const left = end - el.scrollTop
      // A list that got shorter took the view with it: no one scrolled up.
      if (left === 0) return landed(el.scrollTop)
      immediate ||= jump
      if (now < heldUntil || (easing ? easing.end === end && !immediate : eases(left, now))) return follow(false)
      cancel()
      lastStep = now
      scrollCounters.steps++
      write(el, end)
    },
    /** The reader's input is on its way: leave the panel to it. */
    yieldToReader(): void {
      heldUntil = performance.now() + INPUT_MS
      easing = null
    },
    cancel,
    get pending() { return frame !== null },
  }
}