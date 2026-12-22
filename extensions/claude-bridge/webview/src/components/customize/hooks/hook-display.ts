import type { FlatHookHandler } from './HookDetail'

const events: Record<string, string> = {
  PreToolUse: 'Before a tool runs',
  PostToolUse: 'After a tool succeeds',
  PostToolUseFailure: 'After a tool fails',
  PermissionRequest: 'When a tool requests permission',
  PermissionDenied: 'When permission is denied',
}

export function eventDescription(event: string): string {
  return Object.hasOwn(events, event) ? events[event]! : event
}

// Describe only patterns with known semantics. Preserve the original expression in details.
export function matchDescription(event: string, matcher?: string): string {
  const tools = Object.hasOwn(events, event)
  if (!matcher || ['*', '.*', '^.*$'].includes(matcher)) return tools ? 'All tools' : 'All events of this type'
  if (!tools) return `Match: ${matcher}`
  const prefixes = /^mcp__\.\*__\(([a-zA-Z0-9_-]+(?:\|[a-zA-Z0-9_-]+)+)\)\.\*$/.exec(matcher)
  if (prefixes) return `MCP tools starting with ${prefixes[1]!.split('|').join(' or ')}`
  return /^[\w ,|-]+$/.test(matcher)
    ? `Tools: ${matcher.split(/[|,]/).map(x => x.trim()).join(', ')}`
    : `Tool pattern: ${matcher}`
}

export function commandSummary(handler: FlatHookHandler): string {
  if (!handler.command) return handler.prompt || handler.url || '(no body)'
  const script = handler.args?.find(arg => /\.(?:[cm]?js|ts|py|ps1|sh)$/i.test(arg))
  return script ? `${handler.command} ${script.split(/[\\/]/).pop()}` : handler.command
}

export function sampleTool(matcher?: string): string {
  if (!matcher || !/^[\w ,|-]+$/.test(matcher)) return 'Read'
  return matcher.split(/[|,]/)[0]?.trim() || 'Read'
}
