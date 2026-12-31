import styles from './GoalResultBlock.module.css'
import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { renderMarkdown } from '../../utils/render-markdown'

/** The result of a goal check (`/goal`): the Stop hook returns `{ok, reason}` as
 *  ONE line of JSON, which filled half of the screen. This is a small card
 *  instead: a status line and the reason, collapsed. */
export interface GoalResult {
  ok: boolean
  reason: string
}

/** Recognizes the record of a goal check. The test is strict: an object with a
 *  boolean `ok` and a string `reason`, and no more than 3 fields, so other JSON
 *  from the person does not match. */
export function parseGoalResult(text: string): GoalResult | null {
  const t = text.trim()
  if (!t.startsWith('{') || !t.endsWith('}')) return null
  if (!t.includes('"ok"') || !t.includes('"reason"')) return null
  try {
    const v = JSON.parse(t) as Record<string, unknown>
    if (typeof v.ok !== 'boolean' || typeof v.reason !== 'string') return null
    if (Object.keys(v).length > 3) return null
    return { ok: v.ok, reason: v.reason }
  } catch {
    return null
  }
}

export function GoalResultBlock({ result }: { result: GoalResult }): JSX.Element {
  const [open, setOpen] = useState(false)
  const { ok, reason } = result
  // The first line with text is the title of the card; the rest is collapsed.
  const lines = reason.split('\n').filter(l => l.trim())
  const head = lines[0] ?? (ok ? 'Goal reached' : 'Goal not reached yet')
  const rest = lines.slice(1).join('\n')

  return (
    <div class={ok ? styles.card + ' ' + styles.reached : styles.card}>
      <div class={styles.label}>
        <i class={`fas ${ok ? 'fa-circle-check' : 'fa-circle-half-stroke'}`} aria-hidden="true" />
        {ok ? 'Goal reached' : 'Goal in progress'}
      </div>
      <div>{head}</div>
      {rest && (
        <>
          <Button size="compact" variant="ghost" aria-expanded={open}
            onClick={() => { setOpen(o => !o) }}
          >
            <i class={`fas fa-chevron-${open ? 'down' : 'right'}`} aria-hidden="true" />
            {open ? 'Hide details' : 'Details'}
          </Button>
          {open && (
            <div
              dangerouslySetInnerHTML={{ __html: renderMarkdown(rest, { workspaceLinks: true }) }}
            />
          )}
        </>
      )}
    </div>
  )
}
