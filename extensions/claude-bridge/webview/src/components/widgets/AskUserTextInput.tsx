import { focusUnclaimed } from '../../lib/chat-focus'
import styles from './AskUserWidget.module.css'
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
    focusUnclaimed(ref.current)
  }, [])

  return (
    <TextArea
      ref={ref}
      placeholder={placeholder}
      value={value}
      onInput={e => onChange((e.target as HTMLTextAreaElement).value)}
      aria-label={placeholder}
      class={styles.answer}
    />
  )
}
