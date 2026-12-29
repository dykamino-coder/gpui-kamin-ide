import { useState } from 'preact/hooks'
import type { JSX } from 'preact'
import styles from './PanelTabs.module.css'

export interface PanelTab<T extends string> {
  key: T
  label: string
  count?: number
}

/** A compact 2–3 tab strip for a side panel (Plan, Agents): Active / Completed.
 *  Purely presentational — the parent owns the selected key and filters its own
 *  content. */
export function PanelTabs<T extends string>({ tabs, active, onChange, disabled, label }: {
  disabled?: boolean
  label?: string
  tabs: PanelTab<T>[]
  active: T
  onChange: (key: T) => void
}): JSX.Element {
  const [over, setOver] = useState<number | null>(null)
  const chosen = tabs.findIndex(t => t.key === active)
  const pointer = disabled ? null : over
  return (
    <div role="tablist" aria-label={label} onPointerLeave={() => setOver(null)}
      onPointerCancel={() => setOver(null)} class={styles.strip} style={{ '--count': Math.max(1, tabs.length),
      '--pointer': pointer ?? Math.max(0, chosen), '--index': Math.max(0, chosen) }}>
      <span aria-hidden="true" class={styles.pointer} data-lit={pointer !== null && pointer !== chosen} />
      {tabs.some(t => t.key === active) && <span aria-hidden="true" class={styles.ground} />}
      {tabs.map((t, index) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          disabled={disabled}
          onPointerEnter={() => setOver(index)}
          class={styles.tab}
          aria-selected={active === t.key}
          onClick={() => { onChange(t.key) }}
        >
          <span>{t.label}</span>
          {t.count !== undefined && <span class={styles.count}>{t.count}</span>}
        </button>
      ))}
    </div>
  )
}
