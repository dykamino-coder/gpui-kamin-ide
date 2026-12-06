import type { ComponentChildren, JSX } from 'preact'
import styles from './ModelDropdown.module.css'
import { SubmenuPanel } from './SubmenuPanel'

export interface PermissionGroupRowProps {
  id: string
  icon: string
  name: string
  current: string
  expanded: boolean
  inline: boolean
  onExpand: () => void
  onToggle: () => void
  children: ComponentChildren
}

/** First-level permissions group row and its level-2 SubmenuPanel. */
export function PermissionGroupRow({
  id,
  icon,
  name,
  current,
  expanded,
  inline,
  onExpand,
  onToggle,
  children,
}: PermissionGroupRowProps): JSX.Element {
  return (
    <>
      <div
        class={`perm-option ${styles.engineRow}${expanded ? ` ${styles.engineRowOpen}` : ''}`}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={expanded ? 'true' : 'false'}
        tabIndex={-1}
        data-menu-row={id}
        onMouseEnter={
          inline
            ? undefined
            : (event: MouseEvent) => {
                onExpand()
                ;(event.currentTarget as HTMLElement).focus()
              }
        }
        onClick={onToggle}
      >
        <span class="perm-option-icon">
          <i class={`fas ${icon}`} />
        </span>
        <div class="perm-option-info">
          <div class="perm-option-name">{name}</div>
        </div>
        <span class={styles.current}>{current}</span>
        <i
          class={`fas ${inline ? (expanded ? 'fa-chevron-down' : 'fa-chevron-right') : 'fa-chevron-right'} ${styles.chevron}`}
        />
      </div>
      <SubmenuPanel open={expanded} inline={inline} label={name}>
        {children}
      </SubmenuPanel>
    </>
  )
}
