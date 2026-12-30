import type { JSX } from 'preact'
import { Field, Select } from '../../ui/Field'

type ServerType = 'stdio' | 'http' | 'sse' | 'ws'

interface Props {
  value: ServerType
  onChange: (value: ServerType) => void
}

export function ServerTypeSelect({ value, onChange }: Props): JSX.Element {
  return (
    <Field label="Type">
      <Select
        value={value}
        onChange={(e) => onChange((e.target as HTMLSelectElement).value as ServerType)}
        options={[
          { value: 'stdio', label: 'stdio (Local process)' },
          { value: 'http', label: 'HTTP (Streamable HTTP)' },
          { value: 'sse', label: 'SSE (Server-Sent Events)' },
          { value: 'ws', label: 'WebSocket' },
        ]}
      />
    </Field>
  )
}
