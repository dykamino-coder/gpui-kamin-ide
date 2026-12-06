import type { JSX } from 'preact'

interface DropdownTriggerProps {
  icon: string | JSX.Element
  label: string
  secondaryLabel?: string | null
  onClick?: () => void
  open?: boolean
}

export function DropdownTrigger({
  icon,
  label,
  secondaryLabel,
  onClick,
  open = false,
}: DropdownTriggerProps): JSX.Element {
  return (
    <button class="perm-trigger" type="button" onClick={onClick} style="max-width:100%;min-width:0">
      {typeof icon === 'string' ? <i class={`fas ${icon}`} style="flex-shrink:0" /> : icon}
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0">{label}</span>
      {secondaryLabel && (
        <span
          class="perm-trigger-secondary"
          style="color:var(--text-disabled);flex-shrink:0;white-space:nowrap;font-weight:400"
        >
          {secondaryLabel}
        </span>
      )}
      <i class={`fas ${open ? 'fa-chevron-up' : 'fa-chevron-down'} perm-chevron`} style="flex-shrink:0" />
    </button>
  )
}
