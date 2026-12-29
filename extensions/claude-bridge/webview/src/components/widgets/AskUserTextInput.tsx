import { TextArea } from '../ui/Field'
import { useRef, useEffect } from 'preact/hooks'

interface AskUserTextInputProps {
  placeholder: string
  value: string
  onChange: (val: string) => void
}

export function AskUserTextInput({ placeholder, value, onChange }: AskUserTextInputProps) {
  const ref = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    // A plan above the field is read from its start.
    ref.current?.focus({ preventScroll: true })
  }, [])

  return (
    <TextArea
      ref={ref}
      placeholder={placeholder}
      value={value}
      onInput={e => onChange((e.target as HTMLTextAreaElement).value)}
      aria-label={placeholder}
      style="margin-top:var(--space-2);min-height:40px;max-height:120px"
    />
  )
}
