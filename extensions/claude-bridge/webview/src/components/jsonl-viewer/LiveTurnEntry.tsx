import type { JSX } from 'preact'
import type { LiveTurn } from './live-turn'
import type { ToolResultMap } from '../../lib/tool-result-cache'
import { JsonlEntry } from './JsonlEntry'
import { componentRendered } from '../../lib/chat-perf'
import { isTurnStepsOpen, toggleTurnSteps } from '../../signals/turn-steps'
import { separateThinkingRows } from './thinking-rows'
import { isStep } from './turn-step-rows'
import { StepExpansion } from './step-expansion'

/** Обе строки зарезервированы с первого кадра; меняется текст, а не геометрия. */
export function LiveTurnEntry({ entry, toolResults }: { entry: LiveTurn; toolResults?: ToolResultMap }): JSX.Element {
  componentRendered('live-turn')
  const { completed, count, label } = entry.live
  const key = String(entry.uuid)
  const open = isTurnStepsOpen(key)
  // Prose is already visible in the tape. Split mixed records before opening
  // their activity so the same text never appears twice.
  const details = open ? separateThinkingRows(completed).filter(isStep) : []
  return <div data-live-turn={entry.uuid}>
    <div style="height:56px;min-height:56px;max-height:56px;overflow:hidden;display:flex;flex-direction:column;justify-content:center">
      <button type="button" aria-expanded={open} aria-controls={`${entry.uuid}-steps`}
        style="height:24px;line-height:24px;text-align:left;font-size:var(--fs-sm);color:var(--text-muted)"
        onClick={() => toggleTurnSteps(key)}>
        {count} step{count === 1 ? '' : 's'}
      </button>
      <div role="status" aria-live="polite" style="height:28px;line-height:28px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:var(--fs-sm);color:var(--text-subtext)">
        <i class="fas fa-circle-notch fa-spin" aria-hidden="true" />{' '}{label}
      </div>
    </div>
    {open && <div id={`${entry.uuid}-steps`}>
      {details.map((row, index) => <StepExpansion.Provider key={row.uuid ?? index} value={String(row.uuid ?? row.message?.id ?? index)}>
        <JsonlEntry entry={row} toolResults={toolResults} />
      </StepExpansion.Provider>)}
    </div>}
  </div>
}
