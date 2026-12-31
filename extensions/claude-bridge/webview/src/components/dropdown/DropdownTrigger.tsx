import { Button } from '../ui/Button'
import type { JSX } from 'preact'

interface DropdownTriggerProps {
  icon: string | JSX.Element
  label: string
  secondaryLabel?: string | null
  /** What runs it, before the label (the model selector names the engine). */
  owner?: string | null
  onClick?: () => void
  open?: boolean
}

export function DropdownTrigger({
  icon,
  label,
  secondaryLabel,
  owner,
  onClick,
  open = false,
}: DropdownTriggerProps): JSX.Element {
  return (
    <Button size="bare" class="perm-trigger" aria-haspopup="menu" onClick={onClick}
      aria-expanded={open}
      title={[owner, label, secondaryLabel].filter(Boolean).join(' · ')}>
      {typeof icon === 'string' ? <i class={`fas ${icon}`} /> : icon}
      {owner && <small class="perm-trigger-owner">{owner}</small>}
      <span>{label}</span>
      {secondaryLabel && <span class="perm-trigger-secondary">{secondaryLabel}</span>}
      <i class={`fas ${open ? 'fa-chevron-up' : 'fa-chevron-down'} perm-chevron`} />
    </Button>
  )
}
