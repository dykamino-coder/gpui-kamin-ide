import type { ComponentChildren, JSX } from 'preact'
import { ScrollDownPill } from '../input-bar/ScrollDownPill'
import { useRef } from 'preact/hooks'
import { useFoot } from '../../lib/chat-foot'
import styles from './ContentArea.module.css'

export function ContentArea({ children, navigation }: { children: ComponentChildren; navigation?: ComponentChildren }): JSX.Element {
  const area = useRef<HTMLDivElement>(null)
  useFoot(area)
  return (
    <div ref={area} class={styles.contentArea} id="content-area">
      {navigation}
      <div class="chat-panel" style="position:relative">{children}</div>
      <ScrollDownPill />
    </div>
  )
}
