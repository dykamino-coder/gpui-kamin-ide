import type { JSX } from 'preact'
import styles from './SectionTabs.module.css'

interface Props {
  label: string
  tabs: { id: string; icon: string; label: string }[]
  active: string
  onSelect: (id: string) => void
}

/** Controls for switching views inside Customize. Single-view lists keep their search header. */
export function SectionTabs({ label, tabs, active, onSelect }: Props): JSX.Element {
  return (
    <div class={styles.tabs} role="group" aria-label={label}>
      {tabs.map(tab => (
        <button
          type="button"
          key={tab.id}
          aria-pressed={active === tab.id}
          class={styles.tab}
          onClick={() => onSelect(tab.id)}
        >
          <i class={`fas ${tab.icon}`} aria-hidden="true" />
          {tab.label}
        </button>
      ))}
    </div>
  )
}
