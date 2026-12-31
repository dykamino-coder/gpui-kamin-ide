import { ChoiceInput, Field, Select, TextInput } from '../ui/Field'
import { multiValues, type SchemaField } from './schema-answer'

interface WidgetSchemaFieldProps extends SchemaField {
  value: string
  onChange: (val: string) => void
}

export function WidgetSchemaField({ label, type, options, value, onChange }: WidgetSchemaFieldProps) {
  const menu = type === 'boolean'
    ? [{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]
    : type === 'enum' ? options : undefined
  return (
    <div class="widget-schema-field">
      <Field label={label}>
        {menu ? (
          <Select value={value} onChange={e => onChange(e.currentTarget.value)}
            options={[{ value: '', label: 'Select…', disabled: true }, ...menu]} />
        ) : type === 'multi' && options ? (
          <div role="group" aria-label={label}>
            {options.map(opt => {
              const chosen = multiValues(value)
              return (
                <label key={opt.value}>
                  <ChoiceInput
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
