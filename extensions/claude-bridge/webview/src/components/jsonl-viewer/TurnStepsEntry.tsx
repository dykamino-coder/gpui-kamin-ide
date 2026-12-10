import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { isTurnStepsOpen, toggleTurnSteps } from '../../signals/turn-steps'
import { workedText, type TurnStepsEntry as Fold } from './turn-steps'
import { JsonlEntry } from './JsonlEntry'

/** How long the turn has worked: from its records, live while it runs. */
function useWorkedMs(startMs: number | undefined, endMs: number | undefined, running: boolean): number | undefined {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [running])
  if (startMs === undefined) return undefined
  const end = running ? Math.max(now, endMs ?? now) : endMs
  return end === undefined ? undefined : end - startMs
}

/** The steps of one turn as a quiet foldable row: "12 steps · worked 3 min 12 s".
 *  A running turn names its current step and counts its time. Unfolding draws
 *  the very rows the chat drew before, through the same renderer. */
export function TurnStepsEntry({
  entry,
  toolResults,
}: {
  entry: Fold
  toolResults?: Map<string, { content: string; isError: boolean }>
}): JSX.Element {
  const info = entry._turnSteps
  const key = String(entry.uuid)
  const open = isTurnStepsOpen(key)
  const worked = useWorkedMs(info.startMs, info.endMs, info.running)
  const time = worked === undefined ? '' : info.running ? workedText(worked) : `worked ${workedText(worked)}`
  const count = `${info.steps} step${info.steps === 1 ? '' : 's'}`
  const bodyId = `steps-body-${key}`
  return (
    <div class={`turn-steps${open ? ' turn-steps-open' : ''}${info.running ? ' turn-steps-running' : ''}`} data-turn-steps={key}>
      <button
        type="button"
        class="turn-steps-summary"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => toggleTurnSteps(key)}
      >
        <i class={`fas ${info.running ? 'fa-circle-notch fa-spin' : 'fa-list-check'} turn-steps-mark`} aria-hidden="true" />
        <span class="turn-steps-note">
          {info.running ? <span class="turn-steps-current">{info.current}</span> : count}
          {time && <span class="turn-steps-time"> · {time}</span>}
          {info.failed > 0 && <span class="turn-steps-failed"> · {info.failed} failed</span>}
          {info.running && <span class="turn-steps-count"> · {count}</span>}
        </span>
        <i class="fas fa-chevron-right turn-steps-chevron" aria-hidden="true" />
      </button>
      {info.running && (
        // Read on step changes only: the label changes per step, not per second.
        <span class="turn-steps-live" aria-live="polite">
          {info.current}
        </span>
      )}
      {open && (
        // The same assistant run the chat drew before: one container, the
        // "ASSISTANT" label on its first row only.
        <div id={bodyId} class="turn-steps-body asst-merge-container">
          {entry._stepEntries.map((row, index) => (
            <div key={row.uuid ?? row.message?.id ?? index} class={index > 0 ? 'turn-steps-row asst-merge-top' : 'turn-steps-row'}>
              <JsonlEntry entry={row} toolResults={toolResults} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
