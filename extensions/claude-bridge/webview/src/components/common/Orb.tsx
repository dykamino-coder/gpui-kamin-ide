import type { JSX } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { LARGE, SMALL } from '../../lib/orb'
import { turnOrb } from '../../lib/orb-turn'
import { QUIET_MS } from '../../lib/wait-clock'
import styles from './Orb.module.css'

/** The one sign of a wait: a small ball of dots that turns, the same as the
 *  program draws over a panel without a page. `title` is for who cannot see it.
 *  Nothing is drawn or seen while the wait is younger than `QUIET_MS`. */
export function Orb({ title, large, age = 0 }: {
  title?: string
  large?: boolean
  /** How long the wait lasts already, ms. */
  age?: number
}): JSX.Element {
  const at = useRef<HTMLCanvasElement>(null)
  const ball = large ? LARGE : SMALL
  const scale = window.devicePixelRatio || 1
  const side = Math.round(ball.size * scale)
  useLayoutEffect(() => {
    let stop: (() => void) | undefined
    const start = () => { stop = turnOrb(at.current!, ball, side, scale) }
    const timer = age < QUIET_MS ? setTimeout(start, QUIET_MS - age) : void start()
    return () => { clearTimeout(timer); stop?.() }
  }, [ball, side, scale])
  const size = `${String(side / scale)}px`
  return (
    <div data-orb class={styles.orb} style={`--quiet:${String(QUIET_MS - age)}ms;width:${size};height:${size}`}>
      <canvas ref={at} aria-hidden="true" />
      {title && <span class={styles.title}>{title}</span>}
    </div>
  )
}