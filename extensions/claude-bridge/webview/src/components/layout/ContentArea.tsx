import type { ComponentChildren, JSX } from 'preact'
import { ScrollDownPill } from '../input-bar/ScrollDownPill'
import styles from './ContentArea.module.css'

export function ContentArea({ children, navigation }: { children: ComponentChildren; navigation?: ComponentChildren }): JSX.Element {
  return (
    <div class={styles.contentArea} id="content-area">
      {navigation}
      <div class="chat-panel" style="position:relative">{children}</div>
      <ScrollDownPill />
    </div>
  )
}
