import type { JSX } from 'preact'
import { useId } from 'preact/hooks'
import styles from './SettingsInput.module.css'

interface Props {
  label: string
  type: 'text' | 'password'
  placeholder: string
  value: string
  onChange: (value: string) => void
  /** Optional inline badge shown next to the label (e.g. resolved token name). */
  labelHint?: string
  readOnly?: boolean
}

export function SettingsInput({ label, type, placeholder, value, onChange, labelHint, readOnly }: Props): JSX.Element {
  const id = useId()
  function handleKeyDown(e: KeyboardEvent): void {
    // Allow all keyboard shortcuts in inputs (Ctrl+X, Ctrl+C, Ctrl+V, Ctrl+A)
    e.stopPropagation()
  }

  return (
    <>
      <label class={styles.label} htmlFor={id}>
        {label}
        {labelHint && (
          <span style="margin-left:8px;padding:1px 6px;border-radius:var(--radius-xs);background:var(--bg-surface);color:var(--accent-green);font-size:var(--fs-xs);font-weight:500;letter-spacing:0.2px">
            {labelHint}
          </span>
        )}
      </label>
      <div style="position:relative">
        <input
          id={id}
          readOnly={readOnly}
          class={styles.input}
          {...(type === 'password' ? { type: 'password' as const } : { type: 'text' as const })}
          placeholder={placeholder}
          value={value}
          onInput={(e) => onChange((e.target as HTMLInputElement).value)}
          onKeyDown={handleKeyDown}
          style={value ? 'padding-right:28px' : undefined}
        />
        {value && !readOnly && (
          <button
            onClick={() => onChange('')}
            style="position:absolute;right:6px;top:50%;transform:translateY(-50%);background:none;border:none;color:var(--text-disabled);cursor:pointer;font-size:var(--fs-xs);padding:2px 4px"
            data-tooltip="Clear"
            type="button"
          >
            <i class="fas fa-trash" />
          </button>
        )}
      </div>
    </>
  )
}
