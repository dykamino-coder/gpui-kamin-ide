import { Button } from './Button'
import { Strip } from './Strip'
import type { JSX } from 'preact'
import strip from '@kamin/bridge-ui/Strip.module.css'
import styles from './PanelTabs.module.css'

export interface PanelTab<T extends string> {
  key: T
  label: string
  count?: number
}

/** A compact 2–3 tab strip for a side panel (Plan, Agents): Active / Completed.
 *  Purely presentational — the parent owns the selected key and filters its own
 *  content. */
export function PanelTabs<T extends string>({ tabs, active, onChange, disabled, label, wrap }: {
  wrap?: boolean
  disabled?: boolean
  label: string
  tabs: PanelTab<T>[]
  active: T
  onChange: (key: T) => void
}): JSX.Element {
  return (
    <div role="tablist" aria-label={label} data-wrap={wrap || undefined} class={[strip.group, styles.strip].join(' ')}>
      <Strip items='[role="tab"]' />
      {tabs.map(t => (
        <Button
          key={t.key}
          size="bare"
          role="tab"
          disabled={disabled}
          class={[strip.item, styles.tab].join(' ')}
          aria-selected={active === t.key}
          onClick={() => { onChange(t.key) }}
        >
          <span>{t.label}</span>
          {t.count !== undefined && <span class={styles.count}>{t.count}</span>}
        </Button>
      ))}
    </div>
  )
}
