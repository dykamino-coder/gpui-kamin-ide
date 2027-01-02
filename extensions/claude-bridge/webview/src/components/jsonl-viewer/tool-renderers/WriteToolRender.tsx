import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import type { Expansion } from '../step-expansion'
import styles from './ToolCard.module.css'

interface WriteInput {
  file_path?: string
  content?: string
}

const PREVIEW_LINES = 40

/** Write tool: the content as a card; the row above names the file. Large
 *  files truncate to PREVIEW_LINES and expose a "Show full" toggle so
 *  the transcript doesn't get swamped by a 5K-line write. */
export function WriteToolRender({ input, detail }: { input: WriteInput; detail: Expansion }): JSX.Element {
  const [expanded, setExpanded] = detail
  const content = input.content ?? ''
  const lines = content.split('\n')
  const truncated = !expanded && lines.length > PREVIEW_LINES
  const shown = truncated ? lines.slice(0, PREVIEW_LINES).join('\n') : content

  return (
    <div>
      <div class={styles.card}>
        <pre class={styles.text}>
          {shown}
          {truncated && '\n...'}
        </pre>
      </div>
      {lines.length > PREVIEW_LINES && (
        <div class={styles.actions}>
          <Button size="compact" variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)} type="button">
            {expanded ? `Collapse (${PREVIEW_LINES} lines)` : `Show full (${lines.length - PREVIEW_LINES} more lines)`}
          </Button>
        </div>
      )}
    </div>
  )
}
