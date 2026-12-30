import { type ToolResultMap, isToolResultEntry, RENDERABLE_ENTRY_TYPES, isTurnSteps, assistantHasVisibleContent, systemEntryDraws, toolGroupDraws } from '@kamin/bridge-client/chat-view'
import { NON_RENDERING_ENTRY_TYPES } from '@kamin/bridge-client/transcript'
import { PureComponent } from 'preact/compat'
import type { JSX } from 'preact'
import type { JsonlEntryData } from '../../types/jsonl'
import { feedKind, hiddenContext } from '@kamin/bridge-client/chat-view'
import { UserEntry } from './UserEntry'
import { AssistantEntry, ToolResultUserEntry } from './AssistantEntry'
import { ToolGroupEntry } from './ToolGroupEntry'
import { TurnStepsEntry } from './TurnStepsEntry'
import { taskNotificationText } from '@kamin/bridge-contracts/task-notification'
import { TaskNotificationEntry } from './TaskNotificationEntry'
import { ServiceEntry } from './ServiceEntry'
import { TurnErrorNotice } from './TurnErrorNotice'
import { RowResults } from './row-results'
import { conversationText } from '@kamin/bridge-contracts/conversation-records'

/** Committed prose has no tool-result dependencies. Provisional snapshots,
 * even a final streaming stub, must pass through the canonical hand-off. */
export function isSettledProse(entry: JsonlEntryData): boolean {
  if (entry.__streaming !== undefined || entry.submissionId || (entry.type !== 'user' && entry.type !== 'assistant'))
    return false
  const content = entry.message?.content
  return typeof content === 'string' || (Array.isArray(content) && content.every(b => b.type === 'text'))
}

interface JsonlEntryProps {
  entry: JsonlEntryData
  toolResults?: ToolResultMap
  transcriptScope?: 'conversation' | 'agent'
}

/** Non-null rows have a renderer; service rows belong to the enclosing fold. */
export function prepareJsonlRow({ entry, toolResults, transcriptScope }: JsonlEntryProps): (() => JSX.Element) | null {
  if (NON_RENDERING_ENTRY_TYPES.has(entry.type)) return null
  const withResults = (draw: (own?: ToolResultMap) => JSX.Element) => () => <RowResults entry={entry} results={toolResults}>{draw}</RowResults>
  if (entry.type === 'tool_group') return toolGroupDraws(entry) ? withResults(own => <ToolGroupEntry entry={entry} toolResults={own} />) : null
  if (isTurnSteps(entry)) return withResults(own => <TurnStepsEntry entry={entry} toolResults={own} />)
  if (!RENDERABLE_ENTRY_TYPES.has(entry.type) || hiddenContext(entry)) return null
  if (entry.type === 'assistant' && !assistantHasVisibleContent(entry)) return null
  if (entry.type === 'system' && !systemEntryDraws(entry)) return null
  if (entry.isCompactSummary && !conversationText(entry)) return null
  if (entry.type === 'system' && entry.level === 'error' && entry.subtype !== 'api_error') return () => <TurnErrorNotice entry={entry} text={String(entry.content ?? '')} />
  const taskNotification = taskNotificationText(entry)
  if (taskNotification !== null) return () => <TaskNotificationEntry text={taskNotification} />
  // Generated media remains visible, just as in the turn-fold predicate.
  if (entry.type === 'assistant' && Array.isArray(entry.message?.content)
    && entry.message.content.some(b => b.type === 'image' || b.type === 'attachment')) {
    return withResults(own => <AssistantEntry entry={entry} toolResults={own} />)
  }
  // Sidechain provenance identifies service deliveries in the main chat; the
  // selected agent's own transcript is a conversation in its own right.
  const scoped = transcriptScope === 'agent'
    ? { ...entry, agentId: undefined, subagentId: undefined, isSidechain: false } : entry
  const kind = feedKind(scoped)
  if (kind === 'teammate' || kind === 'system') return () => <ServiceEntry entry={entry} />
  if (entry.type === 'attachment' && kind === 'human') {
    const wrapped = { ...entry, type: 'user', message: { role: 'user', content: entry.attachment!.prompt } } as JsonlEntryData
    return () => <UserEntry entry={wrapped} />
  }
  if (entry.type === 'user') {
    if (isToolResultEntry(entry)) {
      const content = entry.message?.content
      if (toolResults?.size && Array.isArray(content) && content.every((b) =>
        b.type !== 'tool_result' || (b.tool_use_id && toolResults.has(b.tool_use_id)))) return null
      return () => <ToolResultUserEntry entry={entry} />
    }
    return () => <UserEntry entry={entry} />
  }
  if (entry.type === 'assistant') return assistantHasVisibleContent(entry) ? withResults(own => <AssistantEntry entry={entry} toolResults={own} />) : null
  return null
}

export function JsonlEntry(props: JsonlEntryProps): JSX.Element | null {
  return prepareJsonlRow(props)?.() ?? null
}

/** Preact owns the mounted tree; the cache holds only the inputs needed to draw it. */
export class PreparedJsonlRow extends PureComponent<{ draw: () => JSX.Element }> {
  render(): JSX.Element {
    return this.props.draw()
  }
}
