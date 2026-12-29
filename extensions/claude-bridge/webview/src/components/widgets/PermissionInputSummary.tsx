import { Button } from '../ui/Button'
import { useId, useMemo, useState } from 'preact/hooks'
import styles from './PermissionWidget.module.css'

const previewLength = 200

export function PermissionInputSummary({ input }: { input: unknown }) {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  const text = useMemo(() => JSON.stringify(input, null, 2), [input])
  if (!text || text === '{}' || text === '[]') return null

  const long = text.length > previewLength
  const preview = long && !expanded
    ? text.slice(0, previewLength).replace(/[\uD800-\uDBFF]$/, '') + '…'
    : text

  return (
    <div class={styles.input}>
      {long && (
        <Button size="compact" variant="ghost" aria-expanded={expanded} aria-controls={id}
          onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show less' : 'Show full input'}
          <i class={expanded ? 'fas fa-chevron-up' : 'fas fa-chevron-down'} aria-hidden="true" />
        </Button>
      )}
      <pre id={id} tabIndex={0}>{preview}</pre>
    </div>
  )
}
