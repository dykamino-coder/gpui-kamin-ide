import type { ComponentChildren, JSX } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { QUIET_MS, useWait } from '../../lib/wait-clock'
import { LoadingCue } from './LoadingCue'
import styles from './WaitingCue.module.css'

/** Over a column with the input below, the sign stands where the shell and the
 *  start of the page have it: not in the middle of what this input leaves. */
function useOnePlace() {
  const at = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = at.current!
    const column = box.closest('[data-chat-column]')
    if (!column || typeof ResizeObserver === 'undefined') return
    // Runs after the layout of a frame and before its paint.
    const observer = new ResizeObserver(() => {
      const sign = box.firstElementChild as HTMLElement
      const panel = column.getBoundingClientRect(), own = box.getBoundingClientRect()
      const foot = parseFloat(getComputedStyle(box).getPropertyValue('--wait-foot')) || 0
      const room = Math.max(0, (own.height - sign.offsetHeight) / 2)
      const shift = panel.top + (panel.height - foot) / 2 - (own.top + own.height / 2)
      sign.style.top = `${String(Math.max(-room, Math.min(room, shift)))}px`
    })
    observer.observe(box)
    observer.observe(column)
    return () => observer.disconnect()
  }, [])
  return at
}

/** The wait of a whole panel, in the middle of its place. Nothing for the first
 *  moment, then one sign that stays where it is until the end: a component that
 *  takes over shows it as it was, and what is said under it does not move it. */
export function WaitingCue({ title, pct, compact, since, children }: {
  title: string
  pct?: number
  compact?: boolean
  /** When a wait that begins here counts from (0: the start of the page). */
  since?: number
  children?: ComponentChildren
}): JSX.Element {
  const from = useWait(since)
  const at = useOnePlace()
  const [age] = useState(() => Math.round(performance.now() - from))
  return (
    <div ref={at} class={styles.waiting} style={`--quiet:${QUIET_MS - age}ms`}>
      <div class={`${styles.sign} ${compact ? styles.compact : ''}`}>
        <LoadingCue title={title} pct={pct} compact={compact} age={age} />
        {children && <div class={styles.more}>{children}</div>}
      </div>
    </div>
  )
}
