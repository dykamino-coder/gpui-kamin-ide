import { compactNumber } from '@kamin/bridge-contracts/number-format'
import { stoppedCallNotice, type ToolResultMap, assistantHasVisibleContent, contentWithThinkingDuration } from '@kamin/bridge-client/chat-view'
import { hasCliXmlTags } from './cli-xml'
import type { JSX } from 'preact'
import type { JsonlEntryData, ContentBlock } from '../../types/jsonl'
import { getAgentColor } from '../../utils/agent-color'
import { activeSessionTitle } from '../../signals/tabs'
import { useChatTab } from './chat-tab'
import { displayedMessage } from '../../signals/message-display'
import { serverPathVisible } from '../../signals/ui'
import { OpenTerminalButton } from '../ui/OpenTerminalButton'
import { JsonlTimestamp } from './JsonlTimestamp'
import { CliXmlContent } from './CliXmlContent'
import { ToolResultBlock } from './ToolResultBlock'
import { JsonlTextBlock } from './JsonlTextBlock'
import { renderContentBlocks } from './ContentBlocks'
import { MessageActions } from './MessageActions'
import { streamingView } from '../../utils/bridge-context'
import { EngineIcon } from '../common/EngineIcon'
import { engineInfo } from '../../signals/agent'
import { NavigationPanel } from './NavigationPanel'
import { TurnErrorNotice } from './TurnErrorNotice'

interface AssistantEntryProps {
  entry: JsonlEntryData
  toolResults?: ToolResultMap
}

function assistantText(content: ContentBlock[] | string | undefined): string {
  if (typeof content === 'string') return content
  let text = ''
  for (const block of content ?? []) {
    if (block.type === 'text' && block.text) text += block.text + '\n'
  }
  return text
}

export function AssistantEntry({ entry: row, toolResults }: AssistantEntryProps): JSX.Element | null {
  const tabId = useChatTab()
  // A live stream can hold the start of Bridge's hidden history block (an
  // answer that quotes its prompt) long before the closing tag arrives.
  const entry = row.__streaming === undefined ? displayedMessage(tabId, row) : streamingView(row)
  const usage = entry.usage || entry.message?.usage
  const content = entry.message?.content

  // Skip if content has nothing visible to render (empty array, only empty
  // text/thinking blocks). Applies to streaming entries too — between
  // message_start and the first content_block_delta we'd otherwise show a
  // bare assistant header on empty space, which the user reads as a stuck
  // "block with no body". Better to delay the bubble appearance until the
  // first byte of real content arrives; the activity spinner under the
  // input bar already covers that gap.
  // Shared with JsonlEntry (entry-draws.ts) so the render window never counts
  // a row that mounts as nothing.
  if (!assistantHasVisibleContent(entry)) return null

  // The engine's own API-error message (a spent quota, a refused sign-in): the
  // same notice every engine's failed turn gets, not a reply bubble. Only this
  // mark says so: a reply may well talk about errors and context windows.
  if (entry.__streaming === undefined && entry.isApiErrorMessage) return <TurnErrorNotice entry={entry} text={assistantText(content).trim()} />

  const tokenParts: string[] = []
  if (usage?.input_tokens) tokenParts.push(`in ${compactNumber(usage.input_tokens)}`)
  // Cache-hit tokens are typically 10× cheaper than regular input
  // (modelCost.ts in CLI: $0.30 vs $3/Mtok on Sonnet tier). Surfacing
  // them separately lets users see why a long session is still cheap —
  // without it, the `in: 120K` number looked like $0.36 every turn when
  // in reality most of it was $0.036 cache re-reads.
  const cacheRead = usage?.cache_read_input_tokens
  const cacheWrite = usage?.cache_creation_input_tokens
  if (cacheRead) tokenParts.push(`cached ${compactNumber(cacheRead)}`)
  if (cacheWrite) tokenParts.push(`+cache ${compactNumber(cacheWrite)}`)
  if (usage?.output_tokens) tokenParts.push(`out ${compactNumber(usage.output_tokens)}`)

  // System-info visibility — same toggle that gates Server path / IDs row
  // up in ChatHeader. When off, hide the assistant's model name + token
  // breakdown so the bubble header stays clean.
  const systemInfoVisible = serverPathVisible.value
  const modelName = entry.model ?? entry.message?.model
  const stopReason = entry.message?.stop_reason
  const stopNotice = entry.isAbortedMidStream
    ? { label: 'Aborted mid-stream', color: 'var(--accent-orange)' }
    : stopReason === 'refusal'
      ? { label: 'Refused by model', color: 'var(--accent-red)' }
      : stopReason === 'max_tokens'
        ? { label: 'Truncated (max tokens)', color: 'var(--accent-orange)' }
        : stopReason === 'model_context_window_exceeded'
          ? { label: 'Context window exceeded', color: 'var(--accent-red)' }
          : null

  // Color based on session title hash
  // A narrow computed, not the wide `tabs`: every write to that one (a
  // connection that flickers) rendered all bubbles of the chat again.
  const agentColor = getAgentColor(activeSessionTitle.value)
  const roleColor = entry.localCommand ? 'var(--text-subtext)' : agentColor || 'var(--text-secondary)'
  // Propagate the agent accent through a CSS variable so nested `.tool-name`
  // chips match the same pink/red/green hue the session's header uses.
  const cardStyle = `--agent-color:${roleColor}`
  // Older history and streaming rows can carry just the provider's model id.
  const engine = entry.engine ?? (modelName?.startsWith('gpt-') || modelName?.startsWith('codex-') ? 'codex'
    : modelName?.startsWith('gemini-') ? 'antigravity' : undefined)

  return (
    <div class="jsonl-entry jsonl-entry-assistant assistant-message" style={cardStyle}>
      <div class="entry-header assistant-caption">
        <span class="entry-role" style={`color:${roleColor}`}>
          <span class="entry-role-label" data-tooltip={modelName}>
            <span class="assistant-author-icon"><EngineIcon engine={engine} size={15} /></span>
            {!entry.localCommand && engine && <span class="assistant-name">{engineInfo(engine).name}</span>}
            {entry.localCommand && <span class="assistant-local-title">{entry.localResponseTitle ?? 'CLI · Local command'}</span>}
          </span>
          {entry.timestamp && <JsonlTimestamp timestamp={entry.timestamp} />}
          {Array.isArray(content) && content[0]?.progressSummary && <span class="assistant-progress">· summary</span>}
        </span>
        <MessageActions
          text={() => assistantText(content).trim() || (typeof content === 'string' ? content : JSON.stringify(content, null, 2))}
          defaultName={`assistant-${entry.timestamp ?? Date.now()}.md`}
        />
        {entry.isSidechain && (
          <span class="entry-sidechain">Subagent</span>
        )}
        {systemInfoVisible && modelName && (
          <span class="entry-model">{modelName}</span>
        )}
        {systemInfoVisible && tokenParts.length > 0 && (
          <span class="entry-tokens">{tokenParts.join(' | ')}</span>
        )}
        {stopNotice && (
          <span
            class="entry-stop-notice"
            style={`margin-left:8px;padding:1px 8px;border-radius:var(--radius-xs);font-size:var(--fs-xs);letter-spacing:0.3px;border:1px solid ${stopNotice.color};color:${stopNotice.color};background:var(--bg-raised)`}
          >
            <i class="fas fa-triangle-exclamation" style="margin-right:4px" />
            {stopNotice.label}
          </span>
        )}
      </div>
      {entry.localCommand && entry.navigation
        ? <NavigationPanel panel={entry.navigation} />
        : entry.localCommand && !(entry.localResponseTitle && !entry.localResponseKind) && typeof content === 'string'
        ? <><div style="max-height:320px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin-bottom:8px">{content}</div><OpenTerminalButton class="assistant-terminal" /></>
        : typeof content === 'string'
        ? <JsonlTextBlock text={content} />
        : Array.isArray(content)
          ? renderContentBlocks(
              contentWithThinkingDuration(entry),
              toolResults,
              entry.__streaming === true ? entry.__streamingActiveBlock : undefined,
            )
          : null
      }
    </div>
  )
}

export function ToolResultUserEntry({ entry }: { entry: JsonlEntryData }): JSX.Element {
  const content = entry.message?.content
  if (!Array.isArray(content)) return <div class="jsonl-entry jsonl-entry-assistant" />

  return (
    <div class="jsonl-entry jsonl-entry-assistant">
      {content.map((block: ContentBlock, i: number) => {
        if (block.type === 'tool_result') {
          return <ToolResultBlock key={i} block={block} />
        }
        if (block.type === 'text' && block.text) {
          if (hasCliXmlTags(block.text)) {
            return <CliXmlContent key={i} text={block.text} />
          }
          if (block.text.trim()) {
            return (
              <div key={i} style="font-size:var(--fs-sm);color:var(--text-subtext);padding:2px 0;">
                {stoppedCallNotice(block.text) ?? block.text}
              </div>
            )
          }
        }
        return null
      })}
    </div>
  )
}
