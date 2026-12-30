import type { ComponentChildren, JSX } from 'preact'
import { QUIET_MS } from '../../lib/wait-clock'
import styles from './WaitingCue.module.css'

/** What a small place waits for. Its space is there at once, the words only when it takes time. */
export function QuietNote({ children, style = '' }: { children: ComponentChildren; style?: string }): JSX.Element {
  return <div role="status" class={styles.quiet} style={`--quiet:${QUIET_MS}ms;${style}`}>{children}</div>
}
