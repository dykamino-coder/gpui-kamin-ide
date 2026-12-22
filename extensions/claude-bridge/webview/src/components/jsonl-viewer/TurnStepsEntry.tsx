import type { ToolResultMap } from '../../lib/tool-result-cache'
import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { isTurnStepsOpen, toggleTurnSteps } from '../../signals/turn-steps'
import { workedMs, workedText, type TurnStepsEntry as Fold } from './turn-steps'
import { JsonlEntry } from './JsonlEntry'
import { visibleStepEntries } from './thinking-rows'
import { StepExpansion } from './step-expansion'

/** How long the turn has worked: from its records, live while it runs. */
function useWorkedMs(info: Fold['_turnSteps']): number | undefined {
  const [now, setNow] = useState(() => Date.now())
  const ticking = info.running && info.waitingSince === undefined
  useEffect(() => {
    if (!ticking) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [ticking])
  return workedMs(info, now)
}

/** The steps of one turn as a quiet foldable row: "12 steps · worked 3 min 12 s".
 *  A running turn names its current step and counts its time. Unfolding draws
 *  the very rows the chat drew before, through the same renderer. */
export function TurnStepsEntry({
  entry,
  toolResults,
  live,
}: {
  entry: Fold
  toolResults?: ToolResultMap
  /** The feed's live line: what the turn does now, and the reader's choice for it. */
  live?: { label: string; preview?: string; waiting: boolean; open: boolean; onToggle: () => void }
}): JSX.Element {
  const info = entry._turnSteps
  const key = String(entry.uuid)
  const open = live ? live.open : isTurnStepsOpen(key)
  const current = live?.label ?? info.current
  const worked = useWorkedMs(info)
  const time = worked === undefined ? '' : info.running ? workedText(worked) : `worked ${workedText(worked)}`
  const count = `${info.steps} step${info.steps === 1 ? '' : 's'}`
  const bodyId = `steps-body-${key}`
  const details = visibleStepEntries(entry._stepEntries)
  const expandable = details.length > 0
  // The live line keeps its element while steps come and go.
  const Summary = expandable || live ? 'button' : 'div'
  return (
    <div class={`turn-steps${open ? ' turn-steps-open' : ''}${info.running ? ' turn-steps-running' : ''}`} data-turn-steps={key}>
      <Summary
        type={Summary === 'button' ? 'button' : undefined}
        disabled={live && !expandable}
        class="turn-steps-summary"
        aria-expanded={expandable ? open : undefined}
        aria-controls={expandable ? bodyId : undefined}
        onClick={expandable ? live?.onToggle ?? (() => toggleTurnSteps(key)) : undefined}
      >
        <i class={`fas ${live?.waiting ? 'fa-circle-question' : info.running ? 'fa-circle-notch fa-spin' : 'fa-list-check'} turn-steps-mark`} aria-hidden="true" />
        <span class="turn-steps-note">
          {info.running ? <span class="turn-steps-current">{current}</span> : count}
          {time && <span class="turn-steps-time"> · {time}</span>}
          {info.failed > 0 && <span class="turn-steps-failed"> · {info.failed} failed</span>}
          {!!info.taskFailed && <span class="turn-steps-failed"> · {info.taskFailed} task failed</span>}
          {!!info.taskCompleted && <span> · {info.taskCompleted} task completed</span>}
          {!!info.taskStopped && <span> · {info.taskStopped} task stopped</span>}
          {!!info.taskRunning && <span> · {info.taskRunning} task running</span>}
          {!!info.teammateReports && <span> · {info.teammateReports} teammate report{info.teammateReports === 1 ? '' : 's'}</span>}
          {!!info.serviceEvents && <span> · {info.serviceEvents} system event{info.serviceEvents === 1 ? '' : 's'}</span>}
          {!!info.serviceFailed && <span class="turn-steps-failed"> · {info.serviceFailed} system error{info.serviceFailed === 1 ? '' : 's'}</span>}
          {info.running && info.steps > 0 && <span class="turn-steps-count"> · {count}</span>}
          {live?.preview && <span class="turn-steps-preview"> · {live.preview}</span>}
        </span>
        {expandable && <i class="fas fa-chevron-right turn-steps-chevron" aria-hidden="true" />}
      </Summary>
      {info.running && (
        // Read on step changes only: the label changes per step, not per second.
        <span class="turn-steps-live" role="status" aria-live="polite">
          {current}
        </span>
      )}
      {open && expandable && (
        // The same assistant run the chat drew before: one container, the
        // "ASSISTANT" label on its first row only.
        <div id={bodyId} class="turn-steps-body asst-merge-container">
          {details.map((row, index) => (
            <div key={row.uuid ?? row.message?.id ?? index} class={index > 0 ? 'turn-steps-row asst-merge-top' : 'turn-steps-row'}>
              <StepExpansion.Provider value={String(row.uuid ?? row.message?.id ?? index)}>
                <JsonlEntry entry={row} toolResults={toolResults} />
              </StepExpansion.Provider>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
