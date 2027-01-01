import { canShowTurnActivity } from '../../signals/turn-activity'
import type { JSX } from 'preact'
import { activeTabId, activeSessionTitle, tabs } from '../../signals/tabs'
import { submissions } from '../../signals/submissions'
import { sideAnswerComing, submissionInFlight } from '../../lib/turn-busy'
import { hasPendingQuestion } from '../../signals/widgets'
import { tabWorking, tabWaiting, pinnedTitleColors } from '../../signals/ui'
import type { ToolResultMap, TurnStepsEntry as Fold } from '@kamin/bridge-client/chat-view'
import type { JsonlEntryData } from '../../types/jsonl'
import { TurnStepsEntry } from '../jsonl-viewer/TurnStepsEntry'
import { ErrorDetails } from '../jsonl-viewer/TurnErrorNotice'
import { currentActivity } from '../jsonl-viewer/live-turn'
import { RowResults } from '../jsonl-viewer/row-results'
import { compactingTabs } from '../../signals/compaction'
import { generatingImages } from '../../signals/image-generation'
import { streamRetry } from '../../signals/stream-retry'
import { ActivityIndicator } from './ActivityIndicator'
import { getAgentColor, resolvePinnedColor } from '../../utils/agent-color'

// Keep a single status node even before the first journal record arrives.
const pending: Fold = {
  type: 'turn_steps', _stepEntries: [],
  _turnSteps: { turn: '', current: '', running: true, failed: 0, steps: 0 },
}

export function ActivityStrip({ rows, results, fold, history }: {
  rows: JsonlEntryData[]
  results?: ToolResultMap
  fold?: Fold
  history?: { index: number; end: string; key?: string }
}): JSX.Element | null {
  const tabId = activeTabId.value
  if (!tabId || compactingTabs.value.has(tabId) || generatingImages.value.has(tabId)) return null
  const tab = tabs.value.find(t => t.id === tabId)
  if (!canShowTurnActivity.value) return null
  const waiting = !!(tab?.asks || tabWaiting.value.get(tabId) || hasPendingQuestion(tabId))
  const working = tabWorking.value.get(tabId)
  // A local submission can precede the first CLI activity frame. The previous
  // tool and title still belong to the old turn during that interval.
  const sent = tab?.status === 'connected' && !working ? submissions.value.get(tabId) : undefined
  const sending = submissionInFlight(sent)
  const aside = sideAnswerComing(sent)
  if (!waiting && !working && !sending && !aside) return null
  const title = activeSessionTitle.value
  const retry = streamRetry.value.get(tabId)
  const { label, preview } = sending || aside ? { label: sending ? 'Sending…' : 'Working', preview: undefined } : currentActivity(rows, results)
  // A terminal title may be the command currently executed. Only expose
  // the structured activity label and keep arguments in the opened fold.
  const last = fold?._turnSteps.lastTool
  const status = (
    <ActivityIndicator
      visible waiting={waiting}
      text={waiting ? 'Waiting for your response' : retry?.text ?? label ?? (last ? `Working · last ${last}` : 'Working')}
      thinking={waiting || retry ? undefined : preview}
      color={title ? (resolvePinnedColor(pinnedTitleColors.value[title]) ?? getAgentColor(title) ?? undefined) : undefined}
    />
  )
  return (
    <div data-live-turn={tabId} data-history-index={history?.index} data-history-end={history?.end} data-row-key={history?.key}>
      <RowResults entry={fold ?? pending} results={results}>
        {own => <TurnStepsEntry entry={fold ?? pending} toolResults={own} activity={status} waiting={waiting} />}
      </RowResults>
      {!waiting && retry?.cause && (
        <div class="jsonl-entry jsonl-entry-system">
          <span class="turn-error-body">
            {retry.cause.text}
            <ErrorDetails key={tabId} text={retry.cause.details} />
          </span>
        </div>
      )}
    </div>
  )
}
