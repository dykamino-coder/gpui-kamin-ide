// Webview and browser strips also support fixed grounds such as tool icons.
import { useLayoutEffect, useRef } from 'preact/hooks'
import { bindStrip } from '@kamin/bridge-ui/strip'
import styles from '@kamin/bridge-ui/Strip.module.css'

export function Strip({ items, fixed = false }: { items: string; fixed?: boolean }) {
  const anchor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => bindStrip(anchor.current!, items, fixed), [items, fixed])
  return <div ref={anchor} aria-hidden="true" class={styles.layer}><i /><i /></div>
}
