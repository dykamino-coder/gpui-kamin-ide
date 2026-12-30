import { EngineIcon } from '../common/EngineIcon'
import { switchName } from './SystemEntry'
import { NoticeLine } from './NoticeLine'
import { delivery, feedKind, serviceLabel, singleLineNotice, serviceFailure, taskState, type ToolResultMap, workedMs, workedText, type TurnStepsEntry as Fold } from '@kamin/bridge-client/chat-view'
import type { JSX } from 'preact'
import { computed } from '@preact/signals'
import { useContext, useEffect, useMemo, useState } from 'preact/hooks'
import { isTurnStepsOpen, toggleTurnSteps } from '../../signals/turn-steps'
import { ArchiveEdge } from './archive-rows'
import { JsonlEntry } from './JsonlEntry'
import { StepExpansion } from './step-expansion'

/** How long the turn has worked: from its records, live while it runs. */
function useWorkedMs(info: Fold['_turnSteps'], waiting: boolean): number | undefined {
  const [, tick] = useState(0)
  const ticking = !waiting && info.running && info.startMs !== undefined && info.waitingSince === undefined
  useEffect(() => {
    if (!ticking) return
    const timer = window.setInterval(() => tick(n => n + 1), 1000)
    return () => window.clearInterval(timer)
  }, [ticking])
  // The time of this render: a tick kept from before a wait would be too old.
  return waiting ? undefined : workedMs(info, Date.now())
}

/** The steps of one turn as a quiet foldable row: "12 steps · worked 3 min 12 s".
 *  A running turn names its current step and counts its time. Unfolding draws
 *  the very rows the chat drew before, through the same renderer. */
export function TurnStepsEntry({
  entry,
  activity,
  waiting = false,
  toolResults,
}: {
  activity?: JSX.Element
  waiting?: boolean
  entry: Fold
  toolResults?: ToolResultMap
}): JSX.Element {
  const edge = useContext(ArchiveEdge)?.value
  if (edge?.anchor === entry) {
    entry = edge.combined
    if (edge.tools.size) toolResults = new Map([...edge.tools, ...(toolResults ?? [])])
  }
  const info = entry._turnSteps
  const key = String(entry.uuid)
  const choice = useMemo(() => computed(() => isTurnStepsOpen(key)), [key])
  const chosen = choice.value
  const worked = useWorkedMs(info, waiting)
  const time = worked === undefined || worked < 500 ? '' : info.running ? workedText(worked) : `worked ${workedText(worked)}`
  const count = `${info.steps} step${info.steps === 1 ? '' : 's'}`
  const tally = activity && info.tools ? `${info.tools} tool call${info.tools === 1 ? '' : 's'}` : count
  const bodyId = `steps-body-${key}`
  const details = entry._stepEntries
  const notices = info.noticesOnly && details.length > 0
  const single = notices && details.length === 1 ? details[0] : undefined
  if (single && !activity && (singleLineNotice(single) || delivery(single)?.label || (single.attachment && feedKind(single) === 'system'))) {
    return <div class="turn-steps"><NoticeLine key={single.uuid} entry={single} /></div>
  }
  const switched = single?.subtype === 'engine_switch'
  const failure = notices && details.find(row => serviceFailure(row) || taskState(row) === 'failed')
  const files = notices && details.every(row => row.attachment?.type === 'edited_text_file')
  const repeats = single?.type === 'system' && single.content === serviceLabel(single) && !failure
  const expandable = details.length > 0 && !switched && !repeats
  const open = expandable && chosen
  const Summary = expandable || activity && !switched ? 'button' : 'div'
  return (
    <div class={`turn-steps${open ? ' turn-steps-open' : ''}${info.running && !notices ? ' turn-steps-running' : ''}`} data-turn-steps={expandable ? key : undefined}>
      <Summary
        type={Summary === 'button' ? 'button' : undefined}
        disabled={!expandable || undefined}
        class="turn-steps-summary"
        aria-expanded={expandable ? open : undefined}
        aria-controls={expandable ? bodyId : undefined}
        onClick={expandable ? () => toggleTurnSteps(key) : undefined}
      >
        {activity}
        {notices ? <>
          {switched ? <EngineIcon engine={single.engine} size={15} />
            : !activity && <i class="fas fa-circle-info turn-steps-mark" aria-hidden="true" />}
          <span class="notice-caption">
            {single ? <span class={failure ? 'turn-steps-failed' : undefined}>
              {switched ? 'Switched to ' + switchName(single) : serviceLabel(single)}
            </span> : <>
              {details.length}{files ? ' files changed outside the chat' : ' notices'}
              {failure && <span class="turn-steps-failed"> · {serviceLabel(failure)}</span>}
            </>}
          </span>
        </> : expandable && <>
          {!activity && <i class="fas fa-list-check turn-steps-mark" aria-hidden="true" />}
          <span class="turn-steps-note">
            {activity ? tally : info.running ? <span class="turn-steps-current">{info.current}</span> : count}
            {time && <span class="turn-steps-time"> · {time}</span>}
            {info.failed > 0 && <span class="turn-steps-failed"> · {info.failed} failed</span>}
            {!!info.taskFailed && <span class="turn-steps-failed"> · {info.taskFailed} task failed</span>}
            {!!info.taskCompleted && <span> · {info.taskCompleted} task completed</span>}
            {!!info.taskStopped && <span> · {info.taskStopped} task stopped</span>}
            {!!info.taskRunning && <span> · {info.taskRunning} task running</span>}
            {!!info.teammateReports && <span> · {info.teammateReports} teammate report{info.teammateReports === 1 ? '' : 's'}</span>}
            {!!info.serviceEvents && <span> · {info.serviceEvents} system event{info.serviceEvents === 1 ? '' : 's'}</span>}
            {!!info.serviceFailed && <span class="turn-steps-failed"> · {info.serviceFailed} system error{info.serviceFailed === 1 ? '' : 's'}</span>}
            {info.running && !activity && <span class="turn-steps-count"> · {count}</span>}
          </span>
        </>}
        {expandable && <i class="fas fa-chevron-right turn-steps-chevron" aria-hidden="true" />}
      </Summary>
      {open && expandable && (
        <div id={bodyId} class="turn-steps-body asst-merge-container">
          {details.map((row, index) => (
            <div key={row.uuid ?? row.message?.id ?? index} class={index > 0 ? 'turn-steps-row asst-merge-top' : 'turn-steps-row'}>
              <StepExpansion.Provider value={String(row.uuid ?? row.message?.id ?? `${key}:${index}`)}>
                <JsonlEntry entry={row} toolResults={toolResults} />
              </StepExpansion.Provider>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
