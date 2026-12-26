import type { JSX } from 'preact'
import styles from './DetailEmpty.module.css'

/** What stands beside a list while nothing in it is chosen. */
export function DetailEmpty({ text }: { text: string }): JSX.Element {
  return <div class={styles.empty}>{text}</div>
}
