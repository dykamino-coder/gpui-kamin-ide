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
      >
        <option value="stdio">stdio (Local process)</option>
        <option value="http">HTTP (Streamable HTTP)</option>
        <option value="sse">SSE (Server-Sent Events)</option>
        <option value="ws">WebSocket</option>
      </Select>
    </Field>
  )
}
