import type { JSX } from 'preact'
import { Button } from '../../ui/Button'
import { Field, TextInput } from '../../ui/Field'
import { useRef } from 'preact/hooks'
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
  const input = useRef<HTMLInputElement>(null)
  const clearable = !!value && !readOnly
  const title = <>{label}{labelHint && <span class={styles.badge}>{labelHint}</span>}</>
  return (
    <div class={styles.setting}>
      <Field label={title}>
        {binding => <div class={styles.control}>
          <TextInput
            {...binding}
            inputRef={input}
            class={clearable ? styles.clearable : undefined}
            {...(type === 'password' ? { type: 'password' as const } : { type: 'text' as const })}
            readOnly={readOnly}
            placeholder={placeholder}
            value={value}
            onInput={e => onChange(e.currentTarget.value)}
            onKeyDown={e => e.stopPropagation()}
          />
          {clearable && (
            <Button
              size="icon"
              variant="ghost"
              class={styles.clear}
              icon="fa-xmark"
              aria-label={`Clear ${label}`}
              data-tooltip="Clear"
              onClick={() => { onChange(''); input.current?.focus() }}
            />
          )}
        </div>}
      </Field>
    </div>
  )
}
