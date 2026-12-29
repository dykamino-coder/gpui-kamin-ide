import field from '@kamin/bridge-ui/Field.module.css'
import { Field, Select, TextInput } from '../ui/Field'
import { multiValues, type SchemaField } from './schema-answer'

interface WidgetSchemaFieldProps extends SchemaField {
  value: string
  onChange: (val: string) => void
}

export function WidgetSchemaField({ label, type, options, value, onChange }: WidgetSchemaFieldProps) {
  return (
    <div class="widget-schema-field">
      <Field label={label}>
        {type === 'enum' && options ? (
          <Select value={value} onChange={e => onChange((e.target as HTMLSelectElement).value)}>
            <option value="" disabled>Select…</option>
            {options.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </Select>
        ) : type === 'multi' && options ? (
          <div role="group" aria-label={label}>
            {options.map(opt => {
              const chosen = multiValues(value)
              return (
                <label key={opt.value}>
                  <input
                    type="checkbox" class={field.checkbox}
                    checked={chosen.includes(opt.value)}
                    onChange={e => {
                      const on = (e.target as HTMLInputElement).checked
                      const next = on ? [...chosen.filter(v => v !== opt.value), opt.value] : chosen.filter(v => v !== opt.value)
                      onChange(JSON.stringify(options.map(o => o.value).filter(v => next.includes(v))))
                    }}
                  />
                  {' '}{opt.label}
                </label>
              )
            })}
          </div>
        ) : type === 'boolean' ? (
          <Select value={value} onChange={e => onChange((e.target as HTMLSelectElement).value)}>
            <option value="" disabled>Select…</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </Select>
        ) : (
          <TextInput
            type="text"
            placeholder={label}
            value={value}
            onInput={e => onChange((e.target as HTMLInputElement).value)}
          />
        )}
      </Field>
    </div>
  )
}
