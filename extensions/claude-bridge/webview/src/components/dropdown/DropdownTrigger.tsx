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
    <button class="perm-trigger" type="button" onClick={onClick}>
      {typeof icon === 'string' ? <i class={`fas ${icon}`} /> : icon}
      <span>{label}</span>
      {secondaryLabel && <span class="perm-trigger-secondary">{secondaryLabel}</span>}
      <i class={`fas ${open ? 'fa-chevron-up' : 'fa-chevron-down'} perm-chevron`} />
    </button>
  )
}
