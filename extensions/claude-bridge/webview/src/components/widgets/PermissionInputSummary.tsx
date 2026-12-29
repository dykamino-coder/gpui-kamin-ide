import { Button } from '../ui/Button'
import { useId, useMemo, useState } from 'preact/hooks'
import styles from './PermissionWidget.module.css'

const previewLength = 200

export function PermissionInputSummary({ input }: { input: unknown }) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  // The first field stands beside the bracket: in a low chat there is room for
  // one line, and it has to be what is asked for.
  const text = useMemo(() => JSON.stringify(input, null, 2)?.replace(/^([{[])\n {2}/, '$1 ').replace(/\n([}\]])$/, ' $1'), [input])
  if (!text || text === '{}' || text === '[]') return null

  const long = text.length > previewLength
  const preview = long && !expanded
    ? text.slice(0, previewLength).replace(/[\uD800-\uDBFF]$/, '') + '…'
    : text

  return (
    <div class={styles.input}>
      <pre id={id} class={expanded ? styles.full : undefined} tabIndex={0}>{preview}</pre>
      {long && (
        <Button size="compact" variant="ghost" aria-expanded={expanded} aria-controls={id}
          onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Show full input'}
          <i class={expanded ? 'fas fa-chevron-up' : 'fas fa-chevron-down'} aria-hidden="true" />
        </Button>
      )}
    </div>
  )
}
