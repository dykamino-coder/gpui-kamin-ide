import type { JSX } from 'preact'
import { Field, TextInput } from '../../ui/Field'

interface Props {
  command: string
  args: string
  env: string
  github?: boolean
  onCommandChange: (v: string) => void
  onArgsChange: (v: string) => void
  onEnvChange: (v: string) => void
}

export function StdioFields({ command, args, env, github, onCommandChange, onArgsChange, onEnvChange }: Props): JSX.Element {
  return (
    <>
      <Field label="Command" required>
        <TextInput
          type="text"
          aria-label="Command"
          placeholder={github ? 'Full path to github-mcp-server.exe' : 'npx'}
          value={command}
          onInput={(e) => onCommandChange((e.target as HTMLInputElement).value)}
        />
      </Field>
      <Field label={github ? 'Args (set by GitHub tool access)' : 'Args (comma-separated, optional)'}>
        <TextInput
          type="text"
          aria-label="Args"
          readOnly={github}
          placeholder="-y, package-name"
          value={args}
          onInput={(e) => onArgsChange((e.target as HTMLInputElement).value)}
        />
      </Field>
      <Field label="Env vars (JSON, optional)">
        <TextInput
          type="text"
          aria-label="Env vars"
          placeholder='{"KEY": "value"}'
          value={env}
          onInput={(e) => onEnvChange((e.target as HTMLInputElement).value)}
        />
      </Field>
    </>
  )
}
