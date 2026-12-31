import type { JSX } from 'preact'
import styles from './ToolCard.module.css'
import { changedLines, type ChangedLine } from './changed-lines'

interface EditInput {
  file_path?: string
  old_string?: string
  new_string?: string
  replace_all?: boolean
}

const SIGN = { kept: ' ', removed: '\u2212', added: '+' } as const

/** What an Edit / MultiEdit changed. The row above names the file. */
export function EditToolRender({ input }: { input: EditInput & { edits?: EditInput[] } }): JSX.Element {
  const edits: EditInput[] = Array.isArray(input.edits) ? input.edits : [input]
  return (
    <div>
      <div class={styles.card}>
        {edits.map((edit, index) => (
          <div key={index} class={styles.edit}>
            {changedLines(edit.old_string ?? '', edit.new_string ?? '').map((line, at) => <Line key={at} line={line} />)}
            {edit.replace_all && <div class={styles.foot}>Every occurrence was replaced</div>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** The CLI records no place in the file, so the numbers count within the edit. */
function Line({ line }: { line: ChangedLine }): JSX.Element {
  return (
    <div class={`${styles.line} ${line.kind === 'kept' ? '' : styles[line.kind]}`}>
      <span class={styles.number}>{line.number}</span>
      <span class={styles.sign}>{SIGN[line.kind]}</span>
      <span class={styles.code}>{line.text || ' '}</span>
    </div>
  )
}
