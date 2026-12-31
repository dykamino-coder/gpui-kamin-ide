// The fields of a question, or one free answer for a question without fields.
import { focusUnclaimed } from '../../lib/chat-focus'
import { TextInput } from '../ui/Field'
import { useEffect, useRef } from 'preact/hooks'
import type { formDraft } from './question-draft'
import { schemaDefault, schemaField } from './schema-answer'
import { WidgetSchemaField } from './WidgetSchemaField'

export function WidgetSchemaForm({ properties, draft, freeText = true, onSubmit }: {
  properties: Record<string, any> | undefined
  draft: ReturnType<typeof formDraft>
  freeText?: boolean
  onSubmit(): void
}) {
  const input = useRef<HTMLInputElement>(null)
  const { fieldValues, simpleResponse } = draft
  const keys = Object.keys(properties ?? {})
  useEffect(() => { focusUnclaimed(input.current) }, [])

  if (keys.length) return (
    <>
      {keys.map((key) => (
        <WidgetSchemaField
          key={key}
          {...schemaField(key, properties![key])}
          value={fieldValues.value[key] ?? schemaDefault(properties![key])}
          onChange={(value) => { fieldValues.value = { ...fieldValues.value, [key]: value } }}
        />
      ))}
    </>
  )
  return freeText ? (
    <div class="widget-schema-field">
      <TextInput
        inputRef={input}
        aria-label="Response"
        type="text"
        placeholder="Type your response..."
        value={simpleResponse.value}
        onInput={e => { simpleResponse.value = e.currentTarget.value }}
        onKeyDown={e => { if (e.key === 'Enter') onSubmit() }}
      />
    </div>
  ) : null
}
