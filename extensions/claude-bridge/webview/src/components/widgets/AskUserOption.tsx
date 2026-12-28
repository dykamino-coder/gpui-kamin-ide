import styles from './AskUserOption.module.css'

interface AskUserOptionProps {
  label: string
  name: string
  value: number
  checked: boolean
  /** checkbox: for multiSelect (a second click does not clear a radio button). */
  kind?: 'radio' | 'checkbox'
  onChange: () => void
}

/** One offered answer: its number, its words, and the pill colours once it is
 *  chosen, so the picked answer reads at a glance. */
export function AskUserOption({ label, name, value, checked, kind, onChange }: AskUserOptionProps) {
  return (
    <label class={styles.option}>
      <input
        {...(kind === 'checkbox' ? { type: 'checkbox' as const } : { type: 'radio' as const })}
        name={name}
        value={String(value)}
        checked={checked}
        onChange={onChange}
      />
      <span class={styles.mark} aria-hidden="true">{checked ? <i class="fas fa-check" /> : value + 1}</span>
      <span>{label}</span>
    </label>
  )
}
