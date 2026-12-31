import type { ComponentChildren, JSX } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import { ActionMenu } from '../../components/dropdown/ActionMenu'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'

interface Props {
  class: string
  label: string
  opener: HTMLElement | null
  close: () => void
  style?: JSX.IntrinsicElements['div']['style']
  children: ComponentChildren
}

/** These menus are placed by the shell. Arrows, Tab and focus follow the page menus. */
export function WorkspaceMenu({ class: cls, label, opener, close, style, children }: Props) {
  const box = useRef<HTMLDivElement>(null)
  useEscapeLayer(true, escapePriority.menu, () => {
    close()
    // Session tabs also open by right click. ActionMenu remembers the writer or keyboard opener.
    if (opener?.getAttribute('role') !== 'tab') opener?.focus({ preventScroll: true })
  }, () => box.current)
  useLayoutEffect(() => {
    function outside(e: PointerEvent) {
      if (e.target instanceof Node && !box.current?.contains(e.target) && !opener?.contains(e.target)) close()
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', close)
    }
  }, [opener, close])
  return <div class={cls} ref={box} style={style}><ActionMenu label={label}>{children}</ActionMenu></div>
}
