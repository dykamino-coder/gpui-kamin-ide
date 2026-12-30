import type { ComponentChildren, JSX } from 'preact'
import { Button } from '../ui/Button'
import { MenuKeys } from './MenuKeys'
import styles from './ActionMenu.module.css'

/** Mounted only while its Dropdown is open, including single-level choices. */
export function ActionMenu({ label, children }: { label: string; children: ComponentChildren }): JSX.Element {
  return <MenuKeys open label={label}>{children}</MenuKeys>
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
    <Button size="bare" data-menu-item="" role={toggle ? 'menuitemcheckbox' : 'menuitem'} aria-checked={toggle ? checked : undefined}
      class={`perm-option ${styles.item}${danger ? ` ${styles.danger}` : ''}`} onClick={onPick}>
      <i class={`perm-option-icon ${icon}`} aria-hidden="true" />{children}
      {checked && <i class={`fas fa-check ${styles.check}`} aria-hidden="true" />}
    </Button>
  )
}
