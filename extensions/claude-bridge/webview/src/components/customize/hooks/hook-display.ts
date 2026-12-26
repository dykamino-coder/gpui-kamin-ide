import type { FlatHookHandler } from './HookDetail'

const toolEvents: Record<string, string> = {
  PreToolUse: 'Before a tool runs',
  PostToolUse: 'After a tool succeeds',
  PostToolUseFailure: 'After a tool fails',
  PermissionRequest: 'When a tool requests permission',
  PermissionDenied: 'When permission is denied',
}
const chatEvents: Record<string, string> = {
  UserPromptSubmit: 'When a message is sent',
  Stop: 'When an answer ends',
  StopFailure: 'When an answer ends with an error',
  SubagentStart: 'When a subagent starts',
  SubagentStop: 'When a subagent ends',
  SessionStart: 'When a session starts',
  SessionEnd: 'When a session ends',
  Notification: 'When the agent sends a notice',
  PreCompact: 'Before the chat is compacted',
  PostCompact: 'After the chat is compacted',
}

export function eventDescription(event: string): string {
  if (Object.hasOwn(toolEvents, event)) return toolEvents[event]!
  return Object.hasOwn(chatEvents, event) ? chatEvents[event]! : event
}

// Describe only patterns with known semantics. Preserve the original expression in details.
export function matchDescription(event: string, matcher?: string): string {
  const tools = Object.hasOwn(toolEvents, event)
  if (!matcher || ['*', '.*', '^.*$'].includes(matcher)) return tools ? 'All tools' : 'All events of this type'
  if (!tools) return `Match: ${matcher}`
  const prefixes = /^mcp__\.\*__\(([a-zA-Z0-9_-]+(?:\|[a-zA-Z0-9_-]+)+)\)\.\*$/.exec(matcher)
  if (prefixes) return `MCP tools starting with ${prefixes[1]!.split('|').join(' or ')}`
  return /^[\w ,|-]+$/.test(matcher)
    ? `Tools: ${matcher.split(/[|,]/).map(x => x.trim()).join(', ')}`
    : `Tool pattern: ${matcher}`
}

/** The hooks of Bridge itself run nothing: the event alone tells it the state of the chat. */
const NO_COMMAND = ':'

export function commandSummary(handler: FlatHookHandler): string {
  if (handler.command === NO_COMMAND) return 'Runs nothing: tells Bridge the state of the chat'
  if (!handler.command) return handler.prompt || handler.url || '(no body)'
  const script = handler.args?.find(arg => /\.(?:[cm]?js|ts|py|ps1|sh)$/i.test(arg))
  return script ? `${handler.command} ${script.split(/[\\/]/).pop()}` : handler.command
}

export function sampleTool(matcher?: string): string {
  if (!matcher || !/^[\w ,|-]+$/.test(matcher)) return 'Read'
  return matcher.split(/[|,]/)[0]?.trim() || 'Read'
}
