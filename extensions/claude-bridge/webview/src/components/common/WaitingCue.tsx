import type { ComponentChildren, JSX } from 'preact'
import { useState } from 'preact/hooks'
import { QUIET_MS, useWait } from '../../lib/wait-clock'
import { LoadingCue } from './LoadingCue'
import styles from './WaitingCue.module.css'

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
  const [age] = useState(() => Math.round(performance.now() - from))
  return (
    <div class={styles.waiting} style={`--quiet:${QUIET_MS - age}ms`}>
      <div class={`${styles.sign} ${compact ? styles.compact : ''}`}>
        <LoadingCue title={title} pct={pct} compact={compact} age={age} />
        {children && <div class={styles.more}>{children}</div>}
      </div>
    </div>
  )
}
