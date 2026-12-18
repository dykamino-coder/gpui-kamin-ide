import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import type { LiveTurn } from './live-turn'
import type { ToolResultMap } from '../../lib/tool-result-cache'
import { JsonlEntry } from './JsonlEntry'
import { componentRendered } from '../../lib/chat-perf'

/** Обе строки зарезервированы с первого кадра; меняется текст, а не геометрия. */
export function LiveTurnEntry({ entry, toolResults }: { entry: LiveTurn; toolResults?: ToolResultMap }): JSX.Element {
  componentRendered('live-turn')
  const { completed, count, label } = entry.live
  const [open, setOpen] = useState(false)
  return <div data-live-turn={entry.uuid}>
    <div style="height:56px;min-height:56px;max-height:56px;overflow:hidden;display:flex;flex-direction:column;justify-content:center">
      <button type="button" aria-expanded={open} aria-controls={`${entry.uuid}-steps`}
        style="height:24px;line-height:24px;text-align:left;font-size:var(--fs-sm);color:var(--text-muted)"
        onClick={() => setOpen(!open)}>
        {count} step{count === 1 ? '' : 's'}
      </button>
      <div role="status" aria-live="polite" style="height:28px;line-height:28px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:var(--fs-sm);color:var(--text-subtext)">
        <i class="fas fa-circle-notch fa-spin" aria-hidden="true" />{' '}{label}
      </div>
    </div>
    {open && <div id={`${entry.uuid}-steps`}>
      {completed.map(row => <JsonlEntry key={row.uuid} entry={row} toolResults={toolResults} />)}
    </div>}
  </div>
}
