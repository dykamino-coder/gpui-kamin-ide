import type { JSX, ComponentChildren } from 'preact'
import styles from './ThreeColumnPanel.module.css'

interface Props {
  stackOnNarrow?: boolean
  children: ComponentChildren
}

export function ThreeColumnPanel({ children, stackOnNarrow }: Props): JSX.Element {
  return <div class={stackOnNarrow ? styles.panel + ' ' + styles.responsive : styles.panel}>{children}</div>
}
