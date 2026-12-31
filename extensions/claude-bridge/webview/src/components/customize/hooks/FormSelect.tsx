import { Button } from '../../ui/Button'
import { Field } from '../../ui/Field'
import { ActionMenu } from '../../dropdown/ActionMenu'
import field from '@kamin/bridge-ui/Field.module.css'
import styles from './FormSelect.module.css'
import type { ComponentChildren, JSX } from 'preact'
import { useState } from 'preact/hooks'
import { Dropdown } from '../../dropdown/Dropdown'
import { DropdownOption } from '../../dropdown/DropdownOption'

export interface FormSelectOption {
  value: string
  label: string
  icon?: string
  description?: string
}

interface Props {
  label: string
  hint?: ComponentChildren
  value: string
  options: FormSelectOption[]
  onChange: (value: string) => void
}

// The label and help describe the button. Escape belongs to Dropdown.
export function FormSelect({ value, options, onChange, label, hint }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const current = options.find(o => o.value === value) ?? options[0]
  const name = current?.label ?? value
  return (
    <Field label={label} hint={hint}>
      {binding => (
        <Dropdown
          open={open}
          onToggle={() => setOpen(v => !v)}
          align="left"
          placement="auto"
          trigger={
            <Button {...binding} size="bare" class={`${field.input} ${field.compact} ${styles.trigger}`}
              aria-haspopup="menu" aria-expanded={open} aria-label={`${label}, ${name}`}>
              {current?.icon && <i class={`fas ${current.icon}`} aria-hidden="true" />}
              <span>{name}</span>
              <i class={`fas ${open ? 'fa-chevron-up' : 'fa-chevron-down'}`} aria-hidden="true" />
            </Button>
          }
        >
          <ActionMenu label={label}>
            {options.map(opt => (
              <DropdownOption
                key={opt.value}
                icon={opt.icon ?? 'fa-circle'}
                name={opt.label}
                description={opt.description ?? ''}
                selected={opt.value === value}
                onClick={() => { onChange(opt.value); setOpen(false) }}
              />
            ))}
          </ActionMenu>
        </Dropdown>
      )}
    </Field>
  )
}
