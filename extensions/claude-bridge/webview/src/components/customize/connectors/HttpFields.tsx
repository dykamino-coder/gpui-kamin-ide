import type { JSX } from 'preact'
import { Field, TextInput } from '../../ui/Field'

interface Props {
  url: string
  headers: string
  onUrlChange: (v: string) => void
  onHeadersChange: (v: string) => void
}

export function HttpFields({ url, headers, onUrlChange, onHeadersChange }: Props): JSX.Element {
  return (
    <>
      <Field label="URL" required>
        <TextInput
          type="text"
          placeholder="https://api.example.com/mcp"
          value={url}
          onInput={(e) => onUrlChange((e.target as HTMLInputElement).value)}
        />
      </Field>
      <Field label="Headers (JSON, optional)">
        <TextInput
          type="text"
          placeholder='{"Authorization": "Bearer ..."}'
          value={headers}
          onInput={(e) => onHeadersChange((e.target as HTMLInputElement).value)}
        />
      </Field>
    </>
  )
}
