// Webview and browser strips also support fixed grounds such as tool icons.
import { useLayoutEffect, useRef } from 'preact/hooks'
import { bindStrip } from '@kamin/bridge-ui/strip'
import styles from '@kamin/bridge-ui/Strip.module.css'

type StripProps = { items: string; fixed?: boolean; selection?: { readonly current: HTMLElement | null } }

export function Strip({ items, fixed = false, selection }: StripProps) {
  const anchor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => bindStrip(anchor.current!, items, fixed, selection), [items, fixed, selection])
  return <div ref={anchor} aria-hidden="true" class={styles.layer}><i /><i /></div>
}
