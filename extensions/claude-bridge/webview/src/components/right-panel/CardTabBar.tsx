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
      {tabs.map(tab => (
        <button
          type="button"
          key={tab.id}
          aria-pressed={active === tab.id}
          class={buttonClass}
          onClick={() => onSelect(tab.id)}
        >
          {tab.icon && <i class={`fas ${tab.icon}`} aria-hidden="true" />}
          {tab.label}
        </button>
      ))}
    </div>
  )
}
