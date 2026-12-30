import type { ComponentChildren, JSX } from 'preact'
import { useContext } from 'preact/hooks'
import { SubmenuLeft, SubmenuPanel } from './SubmenuPanel'
import styles from './ModelDropdown.module.css'

interface SubmenuRowProps {
  id: string
  icon: JSX.Element
  name: string
  detail?: string | null
  current: string | null
  expanded: boolean
  onExpand: () => void
  onToggle: () => void
  children: ComponentChildren
}

/** A first-level row and its submenu. Hover opens the submenu beside the menu,
 *  a click or Enter / → opens it (in place on a narrow screen). */
export function SubmenuRow({ id, icon, name, detail, current, expanded, onExpand, onToggle, children }: SubmenuRowProps): JSX.Element {
  const left = useContext(SubmenuLeft)
  const inline = left === null
  return (
    <>
      <div
        class={`perm-option ${styles.engineRow}`}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={expanded ? 'true' : 'false'}
        tabIndex={-1}
        data-menu-row={id}
        // Hover opens the submenu and takes the focus, so one row is current.
        onMouseEnter={inline ? undefined : (event: MouseEvent) => { onExpand(); (event.currentTarget as HTMLElement).focus({ preventScroll: true }) }}
        onClick={inline ? onToggle : onExpand}
      >
        <span class="perm-option-icon">{icon}</span>
        <div class="perm-option-info">
          <div class="perm-option-name">{name}</div>
          {detail && <div class="perm-option-desc">{detail}</div>}
        </div>
        {current && <span class={styles.current}>{current}</span>}
        <i class={`fas ${inline ? (expanded ? 'fa-chevron-down' : 'fa-chevron-right') : 'fa-chevron-right'} ${styles.chevron}`} />
      </div>
      <SubmenuPanel open={expanded} left={left} label={name}>
        {children}
      </SubmenuPanel>
    </>
  )
}
