import type { ComponentChildren, JSX } from 'preact'
import { useContext } from 'preact/hooks'
import { SubmenuLeft, SubmenuPanel } from './SubmenuPanel'
import styles from './ModelDropdown.module.css'

interface SubmenuRowProps {
  id: string
  icon: JSX.Element
  name: string
  disabledReason?: string
  detail?: string | null
  current: string | null
  expanded: boolean
  onExpand: () => void
  onToggle: () => void
  children: ComponentChildren
}

/** A first-level row and its submenu. Hover opens the submenu beside the menu,
 *  a click or Enter / → opens it (in place on a narrow screen). */
export function SubmenuRow({ id, icon, name, detail, disabledReason, current, expanded, onExpand, onToggle, children }: SubmenuRowProps): JSX.Element {
  const left = useContext(SubmenuLeft)
  const inline = left === null
  const disabled = !!disabledReason
  return (
    <>
      <div
        class={`perm-option ${styles.engineRow}${disabled ? ' perm-option-disabled' : ''}`}
        role="menuitem"
        aria-haspopup={disabled ? undefined : 'menu'}
        aria-disabled={disabled || undefined}
        data-tooltip={disabledReason}
        aria-expanded={disabled ? undefined : expanded ? 'true' : 'false'}
        tabIndex={-1}
        data-menu-row={id}
        // Hover opens the submenu and takes the focus, so one row is current.
        onMouseEnter={disabled || inline ? undefined : (event: MouseEvent) => { onExpand(); (event.currentTarget as HTMLElement).focus({ preventScroll: true }) }}
        onClick={disabled ? undefined : inline ? onToggle : onExpand}
      >
        <span class="perm-option-icon">{icon}</span>
        <div class="perm-option-info">
          <div class="perm-option-name">{name}</div>
          {detail && <div class="perm-option-desc">{detail}</div>}
        </div>
        {current && <span class={styles.current}>{current}</span>}
        {!disabled && <i class={`fas ${inline ? (expanded ? 'fa-chevron-down' : 'fa-chevron-right') : 'fa-chevron-right'} ${styles.chevron}`} />}
      </div>
      {!disabled && <SubmenuPanel open={expanded} left={left} label={name}>
        {children}
      </SubmenuPanel>}
    </>
  )
}
