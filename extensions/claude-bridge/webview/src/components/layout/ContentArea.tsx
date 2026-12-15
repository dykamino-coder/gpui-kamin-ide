import type { ComponentChildren, JSX } from 'preact'
import styles from './ContentArea.module.css'

export function ContentArea({ children }: { children: ComponentChildren }): JSX.Element {
  return (
    <div class={styles.contentArea} id="content-area">
      <div class="chat-panel" style="position:relative">
        {children}
      </div>
    </div>
  )
}
