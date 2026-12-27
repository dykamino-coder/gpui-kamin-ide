import type { ComponentChildren, JSX } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import styles from './ActionMenu.module.css'

const ITEM = '[role^="menuitem"]:not(:disabled)'

/** A flat list of actions inside a `Dropdown`, which owns Escape and clicks
 *  outside. Focus starts on the first item; ↑/↓, Tab, Home and End move it. A
 *  menu that closes under the focus gives it back to where it was. */
export function ActionMenu({ label, children }: { label: string; children: ComponentChildren }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const items = () => [...ref.current!.querySelectorAll<HTMLElement>(ITEM)]

  useLayoutEffect(() => {
    const before = document.activeElement
    items()[0]?.focus({ preventScroll: true })
    return () => {
      const active = document.activeElement
      const lost = !active || active === document.body || !active.isConnected || !!ref.current?.contains(active)
      if (lost && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true })
    }
  }, [])

  function onKeyDown(event: KeyboardEvent): void {
    const list = items()
    const at = list.indexOf(document.activeElement as HTMLElement)
    const back = event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey)
    const next = event.key === 'ArrowDown' || event.key === 'Tab'
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
      : back ? (at <= 0 ? list.length : at) - 1 : next ? (at + 1) % list.length : undefined
    if (target === undefined) return
    event.preventDefault()
    list[target]?.focus()
  }

  return <div class={styles.menu} role="menu" aria-label={label} ref={ref} onKeyDown={onKeyDown}>{children}</div>
}

interface ItemProps {
  icon: string
  onPick: () => void
  danger?: boolean
  /** A setting switched in place; the menu stays open. */
  checked?: boolean
  children: ComponentChildren
}

export function ActionItem({ icon, onPick, danger, checked, children }: ItemProps): JSX.Element {
  const toggle = checked !== undefined
  return (
    <button type="button" role={toggle ? 'menuitemcheckbox' : 'menuitem'} aria-checked={toggle ? checked : undefined}
      class={`${styles.item}${danger ? ` ${styles.danger}` : ''}`} onClick={onPick}>
      <i class={icon} aria-hidden="true" />{children}
      {checked && <i class={`fas fa-check ${styles.check}`} aria-hidden="true" />}
    </button>
  )
}