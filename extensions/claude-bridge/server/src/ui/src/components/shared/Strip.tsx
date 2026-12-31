// A dashboard group retains native buttons, labels and keyboard behavior.
import { bindStrip } from '@kamin/bridge-ui/strip'
import styles from '@kamin/bridge-ui/Strip.module.css'
import { useLayoutEffect, useRef } from 'preact/hooks'

export function Strip({ items = 'button[aria-pressed]' }: { items?: string }) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => bindStrip(layer.current!, items), [items])
  return (
    <div aria-hidden="true" class={styles.layer} ref={layer}>
      <i />
      <i />
    </div>
  )
}
