import styles from './AskUserWidget.module.css'
import { AskUserOption } from './AskUserOption'

interface AskUserOptionsProps {
  options: string[]
  requestId: string
  selectedIndex: number | null
  /** multiSelect: checkboxes, and onChange toggles the index. */
  multiSelect?: boolean
  pickedIndexes?: number[]
  onChange: (index: number) => void
}

export function AskUserOptions({ options, requestId, selectedIndex, multiSelect, pickedIndexes, onChange }: AskUserOptionsProps) {
  return (
    <div class={styles.choices}>
      {options.map((opt, idx) => (
        <AskUserOption
          key={idx}
          label={opt}
          // The browser clears the other radio buttons of a group, so with
          // multiSelect each option has a name of its own.
          name={multiSelect ? `ask-${requestId}-${idx}` : `ask-${requestId}`}
          value={idx}
          kind={multiSelect ? 'checkbox' : 'radio'}
          checked={multiSelect ? (pickedIndexes ?? []).includes(idx) : selectedIndex === idx}
          onChange={() => onChange(idx)}
        />
      ))}
    </div>
  )
}
