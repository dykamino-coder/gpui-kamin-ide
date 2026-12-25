import type { ComponentChildren, JSX } from 'preact'
import { SubmenuPanel } from './SubmenuPanel'
import styles from './ModelDropdown.module.css'

interface EngineRowProps {
  id: string
  icon: JSX.Element
  name: string
  /** Why the engine cannot run, under its name. */
  detail: string | null
  /** The chat's model, right-aligned, on the row of the chat's engine. */
  current: string | null
  expanded: boolean
  inline: boolean
  onExpand: () => void
  onToggle: () => void
  children: ComponentChildren
}

/** A first-level row and its submenu. Hover opens the submenu beside the menu,
 *  a click or Enter / → opens it (in place on a narrow screen). */
export function EngineRow({ id, icon, name, detail, current, expanded, inline, onExpand, onToggle, children }: EngineRowProps): JSX.Element {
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
        onMouseEnter={inline ? undefined : (event: MouseEvent) => { onExpand(); (event.currentTarget as HTMLElement).focus() }}
        onClick={onToggle}
      >
        <span class="perm-option-icon">{icon}</span>
        <div class="perm-option-info">
          <div class="perm-option-name">{name}</div>
          {detail && <div class="perm-option-desc">{detail}</div>}
        </div>
        {current && <span class={styles.current}>{current}</span>}
        <i class={`fas ${inline ? (expanded ? 'fa-chevron-down' : 'fa-chevron-right') : 'fa-chevron-right'} ${styles.chevron}`} />
      </div>
      <SubmenuPanel open={expanded} inline={inline} label={name}>
        {children}
      </SubmenuPanel>
    </>
  )
}
