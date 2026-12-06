import type { JSX } from 'preact'

interface DropdownOptionProps {
  icon: string | JSX.Element
  iconColor?: string
  name: string
  badge?: string
  description: string
  selected: boolean
  /** Shown but not selectable (the description says why). */
  disabled?: boolean
  onClick: () => void
}

export function DropdownOption({
  icon,
  iconColor,
  name,
  badge,
  description,
  selected,
  disabled,
  onClick,
}: DropdownOptionProps): JSX.Element {
  return (
    <div
      class={disabled ? 'perm-option perm-option-disabled' : 'perm-option'}
      role="menuitemradio"
      aria-checked={selected ? 'true' : 'false'}
      aria-disabled={disabled ? 'true' : undefined}
      tabIndex={-1}
      data-menu-item=""
      onClick={disabled ? undefined : onClick}
    >
      <span class="perm-option-icon" style={iconColor ? { color: iconColor } : undefined}>
        {typeof icon === 'string' ? <i class={`fas ${icon}`} /> : icon}
      </span>
      <div class="perm-option-info">
        <div class="perm-option-name">
          {name}
          {badge && (
            <span
              class="perm-option-badge"
              style="margin-left:6px;padding:1px 5px;border-radius:var(--radius-xs);font-size:var(--fs-xxs);font-weight:500;color:var(--accent-primary);background:color-mix(in srgb, var(--accent-primary) 12%, transparent)"
            >
              {badge}
            </span>
          )}
        </div>
        <div class="perm-option-desc">{description}</div>
      </div>
      <span class="perm-option-check">{selected && <i class="fas fa-check" />}</span>
    </div>
  )
}
