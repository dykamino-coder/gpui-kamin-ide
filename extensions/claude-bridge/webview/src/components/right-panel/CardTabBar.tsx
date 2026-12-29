import { Strip } from '../ui/Strip'
import { Button } from '../ui/Button'
import type { JSX } from 'preact'

interface Props {
  groupClass: string
  buttonClass: string
  label: string
  tabs: { id: string; icon?: string; label: string }[]
  active: string
  onSelect: (id: string) => void
}

/** The caller sets the layout. The group exposes one selected view to assistive technology. */
export function CardTabBar({ groupClass, buttonClass, label, tabs, active, onSelect }: Props): JSX.Element {
  return (
    <div class={groupClass} role="group" aria-label={label}>
      <Strip items="[aria-pressed]" />
      {tabs.map(tab => (
        <Button size="bare"
          key={tab.id}
          aria-pressed={active === tab.id}
          class={active === tab.id ? buttonClass + ' selected' : buttonClass}
          onClick={() => onSelect(tab.id)}
        >
          {tab.icon && <i class={`fas ${tab.icon}`} aria-hidden="true" />}
          {tab.label}
        </Button>
      ))}
    </div>
  )
}
