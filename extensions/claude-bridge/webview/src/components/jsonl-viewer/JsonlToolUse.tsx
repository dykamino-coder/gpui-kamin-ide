import { useId } from 'preact/hooks'
import { resultChars, type ToolResult } from '@kamin/bridge-client/chat-view'
import type { JSX } from 'preact'
import { useStepExpansion, type Expansion } from './step-expansion'
import { ResultHeader, ToolHeader } from './ToolHeader'
import { JsonlToolIcon } from './JsonlToolIcon'
import { EditToolRender } from './tool-renderers/EditToolRender'
import { WriteToolRender } from './tool-renderers/WriteToolRender'
import { TodoWriteRender } from './tool-renderers/TodoWriteRender'
import { BashToolRender, BashResultRender } from './tool-renderers/BashToolRender'
import { TaskCreateRender, TaskUpdateRender } from './tool-renderers/TaskRender'
import { AskUserQuestionRender } from './tool-renderers/AskUserQuestionRender'
import { AgentToolRender } from './tool-renderers/AgentToolRender'
import { GenericToolInput } from './tool-renderers/GenericToolInput'
import { ToolResultBlock } from './ToolResultBlock'

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '...' : s
}

/** Split canonical MCP-prefixed tool names (`mcp__<server>__<tool>`).
 *  Engine-specific names (Antigravity `mcp_bridge_*` / `call_mcp_tool`, Codex
 *  `commandExecution`) are normalized on the server before reaching webview. */
function parseToolName(raw: string): { short: string; server?: string } {
  const m = raw.match(/^mcp__([^_]+(?:_[^_]+)*)__(.+)$/)
  if (m) return { short: m[2] ?? raw, server: m[1] }
  return { short: raw }
}

function summarizeToolInput(toolName: string, input: any): string {
  if (!input) return ''
  switch (toolName) {
    case 'Bash': return input.command ? truncate(input.command, 60) : ''
    case 'Read': return input.file_path || ''
    case 'Write': return input.file_path || ''
    case 'Edit': return input.file_path || ''
    case 'Glob': return input.pattern || ''
    case 'Grep': return input.pattern || ''
    case 'WebFetch': return input.url || ''
    case 'WebSearch': return input.query || ''
    case 'TeamCreate': return input.team_name || ''
    case 'TeamDelete': return input.team_name || ''
    case 'SendMessage': return `→ ${input.recipient || '?'}` + (input.type ? ` (${input.type})` : '')
    case 'Agent': return input.name || input.description || ''
    case 'TaskCreate': return input.subject ? truncate(input.subject, 60) : ''
    case 'TaskUpdate': return input.taskId ? `#${input.taskId} → ${input.status || '?'}` : ''
    default: {
      for (const key in input) {
        if (!Object.hasOwn(input, key)) continue
        const first = input[key]
        return typeof first === 'string' ? truncate(first, 50) : ''
      }
      return ''
    }
  }
}

interface JsonlToolUseProps {
  toolName: string
  toolUseId: string
  input: any
  result?: ToolResult
}

/** Pick a tool-specific input renderer. Fallback = pretty JSON. Tools
 *  that get their own body (Edit/MultiEdit with diff, Write with
 *  content, TodoWrite with checklist, Bash with $-prompt) still share
 *  the collapse header + result chrome of JsonlToolUse. */
function renderToolBody(toolName: string, input: any, detail: Expansion): JSX.Element {
  switch (toolName) {
    case 'Edit':
    case 'MultiEdit':
      return <EditToolRender input={input} />
    case 'Write':
      return <WriteToolRender input={input} detail={detail} />
    case 'TodoWrite':
      return <TodoWriteRender input={input} />
    case 'Bash':
    case 'PowerShell':
      return <BashToolRender input={input} />
    case 'TaskCreate':
      return <TaskCreateRender input={input} />
    case 'TaskUpdate':
      return <TaskUpdateRender input={input} />
    case 'SendMessage': {
      // The message IS the point of a SendMessage (a teammate reporting its work,
      // the lead assigning a task) — show it as prose, not a JSON blob. This is
      // what makes a teammate's reasoning readable in the Agents panel: it sends
      // its answer via SendMessage, so without this the reader showed only a
      // collapsed tool chip.
      const content = typeof input?.content === 'string' ? input.content : ''
      return content
        ? <div class="result-body" style="white-space:pre-wrap">{content}</div>
        : <GenericToolInput input={input} />
    }
    // A question from the history (ElicitationWidget draws a live one).
    case 'AskUserQuestion':
      return <AskUserQuestionRender input={input} />
    case 'Agent':
      return <AgentToolRender input={input} detail={detail} />
    default:
      // Keys and values instead of raw JSON: the chat should show no
      // "unknown" blocks.
      return <GenericToolInput input={input} />
  }
}

function renderResultBody(id: string, toolName: string, result: ToolResult, detail: Expansion): JSX.Element {
  if (typeof result.content === 'string' && (toolName === 'Bash' || toolName === 'PowerShell')) {
    return <BashResultRender id={id} text={result.content} isError={result.isError} detail={detail} />
  }
  return (
    <div id={id} class="result-body" style={result.isError ? 'color:var(--accent-red)' : undefined}>
      <ToolResultBlock block={{ type: 'tool_result', content: result.content, is_error: result.isError, _fullLen: result.fullLen }} opened />
    </div>
  )
}

// Tools that stay EXPANDED by default — their whole value is the rendered
// body (a diff, a checklist) and the header summary can't convey it. Command
// tools (Bash/PowerShell) and Task* are collapsed by default: their one-line
// summary already shows the command/subject, so a closed block keeps the
// transcript tidy (the user opens the ones they care about).
const AUTO_EXPAND_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'TodoWrite', 'SendMessage'])
const HAS_DETAIL = new Set(['Agent', 'Write', 'Bash', 'PowerShell'])
const RICH_BODY = new Set(['Edit', 'MultiEdit', 'Write', 'TodoWrite', 'Bash', 'PowerShell',
  'TaskCreate', 'TaskUpdate', 'AskUserQuestion', 'Agent'])

export function JsonlToolUse({ toolName, toolUseId, input, result }: JsonlToolUseProps): JSX.Element {
  // Dispatch key = MCP-stripped short name. Falls through to the raw
  // name if there's no MCP prefix, so built-in tools work unchanged.
  const { short: shortName, server } = parseToolName(toolName)
  const [expanded, setExpanded] = useStepExpansion(`tool-${toolUseId}`, AUTO_EXPAND_TOOLS.has(shortName))
  const [resultExpanded, setResultExpanded] = useStepExpansion(result ? `result-${toolUseId}` : null)
  // У этих инструментов есть ещё один уровень раскрытия внутри ввода или результата.
  // Выбор остаётся у шага даже после размонтирования содержимого.
  const detail = useStepExpansion(HAS_DETAIL.has(shortName) ? `detail-${toolUseId}` : null, false, false)
  const id = useId()
  const resultId = id + '-result'
  // ── Streaming-aware placeholders ─────────────────────────────────────
  // Live MITM-proxy stream: input arrives as `input_json_delta` chunks.
  // Until `content_block_stop` we cannot JSON.parse — so the synthesizer
  // marks the input with `{__streaming: true, __partial: '{"comm'}`.
  // Show a minimal placeholder; the moment the stop event fires, input
  // becomes the real parsed object and the normal renderer kicks in.
  if (input && typeof input === 'object' && input.__streaming === true) {
    return (
      <div class="block-tool-use streaming" data-tool-use-id={toolUseId}>
        <div class="tool-header">
          <span class="tool-icon">
            <JsonlToolIcon toolName={shortName} />
          </span>
          <span class="tool-name">{shortName}</span>
          <span class="tool-summary" style="font-style:italic;color:var(--text-muted)">
            <i class="fas fa-circle-notch fa-spin" style="margin-right:6px;font-size:13px" />
            preparing args…
          </span>
        </div>
      </div>
    )
  }
  if (input && typeof input === 'object' && input.__parseError === true) {
    return (
      <div class="block-tool-use" data-tool-use-id={toolUseId}>
        <div class="tool-header">
          <span class="tool-icon">
            <JsonlToolIcon toolName={shortName} />
          </span>
          <span class="tool-name">{shortName}</span>
          <span class="tool-summary" style="color:var(--accent-red)">
            tool args malformed
          </span>
        </div>
      </div>
    )
  }
  const summary = summarizeToolInput(shortName, input)

  return (
    <div
      class={`block-tool-use ${expanded ? 'expanded' : ''}`}
      data-tool-use-id={toolUseId}
    >
      <ToolHeader kind="tool" bodyId={id} expanded={expanded} onChange={setExpanded}>
        <span class="tool-icon">
          <JsonlToolIcon toolName={shortName} />
        </span>
        <span class="tool-name">{shortName}</span>
        {server && (
          <span
            title={`Provided by MCP server "${server}"`}
            style="padding:1px 7px;border-radius:6px;background:var(--bg-surface);color:var(--text-muted);font-size:11.5px;flex-shrink:0"
          >{server}</span>
        )}
        {summary && <span class="tool-summary">{summary}</span>}
        {result?.isError && !expanded && <span class="tool-failed">failed</span>}
      </ToolHeader>
      {expanded && (
        <div id={id} class={RICH_BODY.has(shortName) ? 'tool-body tool-body-rich' : 'tool-body'}>
          {renderToolBody(shortName, input, detail)}
        </div>
      )}
      {expanded && result && !result.answeredLater && (
        <div class={`tool-result-inline ${resultExpanded ? 'expanded' : ''}`}>
          <ResultHeader bodyId={resultId} expanded={resultExpanded} onChange={setResultExpanded}
            error={result.isError} length={result.fullLen ?? resultChars(result.content)} />
          {resultExpanded && renderResultBody(resultId, shortName, result, detail)}
        </div>
      )}
    </div>
  )
}
