import { PROMPT_HOOK_EVENTS } from '@kamin/bridge-contracts/hook-events'

export type ApprovalHandler = unknown

const DANGEROUS_PATTERNS: RegExp[] = [
  /\brm\s+-[^\n]*r[^\n]*f\b/i,
  /\bsudo\b/i,
  /\bcurl\b[^\n|]*\|\s*(?:ba|z|k)?sh\b/i,
  /\bwget\b[^\n|]*\|\s*(?:ba|z|k)?sh\b/i,
  /\beval\b/i,
  /\bdd\s+[^\n]*\bif=.*\bof=\/dev\//i,
  />\s*\/dev\/sd[a-z]/i,
  /\bnc\s+-l\b/i,
  /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;:/,
  /\bRemove-Item\b[^\n]*(?:-Recurse[^\n]*-Force|-Force[^\n]*-Recurse)/i,
  /\b(?:Invoke-Expression|iex)\b/i,
  /\bStart-Process\b[^\n]*-Verb\s+RunAs\b/i,
]

const SENSITIVE_KEY = /(?:authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|(?:access|refresh|auth)?[-_]?token|api[-_]?key|(?:client[-_]?)?secret|password|passwd|credential|private[-_]?key)$/i
const ENV_CONTAINER_KEY = /^(?:env|environment|environmentVariables)$/i
const SENSITIVE_QUERY_KEY = /(?:(?:access|refresh|auth)?[-_]?token|api[-_]?key|(?:client[-_]?)?secret|password|credential)$/i

function redactUrl(value: string): string {
  try {
    const parsed = new URL(value)
    if (parsed.username) parsed.username = '***'
    if (parsed.password) parsed.password = '***'
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_KEY.test(key)) parsed.searchParams.set(key, '***')
    }
    return parsed.toString()
  } catch {
    return value
  }
}

function escapeVisualControls(value: string): string {
  return value.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, char =>
    `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`)
}

export function formatReviewText(value: string): string {
  return escapeVisualControls(value)
}

function redactValue(value: unknown, key = '', envValue = false): unknown {
  if (envValue || SENSITIVE_KEY.test(key)) return value == null ? value : '***'
  if (typeof value === 'string') return escapeVisualControls(key === 'url' ? redactUrl(value) : value)
  if (Array.isArray(value)) return value.map(item => redactValue(item, key, false))
  if (!value || typeof value !== 'object') return value

  const record = value as Record<string, unknown>
  const redactChildren = ENV_CONTAINER_KEY.test(key)
  return Object.fromEntries(Object.entries(record).map(([childKey, childValue]) => [
    escapeVisualControls(childKey),
    redactValue(childValue, childKey, redactChildren),
  ]))
}

function collectInspectionStrings(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectInspectionStrings(item, out)
    return
  }
  if (!value || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    out.push(key)
    collectInspectionStrings(child, out)
  }
}

/** Warning-only heuristic. Approval never depends on a negative result. */
export function looksDangerous(handler: ApprovalHandler): boolean {
  const strings: string[] = []
  collectInspectionStrings(handler, strings)
  let serialized = ''
  try { serialized = JSON.stringify(handler) } catch { /* malformed runtime value */ }
  const text = `${strings.join(' ')}\n${serialized}`
  return DANGEROUS_PATTERNS.some(pattern => pattern.test(text))
}

/** Raw plugin declaration before Bridge rewrites command hooks to a relay. */
export function formatHookDeclaration(handler: ApprovalHandler): string {
  try {
    return JSON.stringify(redactValue(handler), null, 2) ?? '(empty declaration)'
  } catch {
    return '(unreadable declaration)'
  }
}

export function initiallySelectedHookHashes(
  hooks: ReadonlyArray<{ hash: string; handler: ApprovalHandler }>,
  approvedHashes: readonly string[],
): Set<string> {
  const available = new Set(hooks.filter(hook => isReviewableHandler(hook.handler)).map(hook => hook.hash))
  return new Set(approvedHashes.filter(hash => available.has(hash)))
}

export function approvalSelectionKey(
  pluginId: string,
  hooks: ReadonlyArray<{ hash: string }>,
  approvedHashes: readonly string[],
): string {
  return JSON.stringify([
    pluginId,
    hooks.map(hook => hook.hash).sort(),
    [...approvedHashes].sort(),
  ])
}

const SUPPORTED_TYPES = new Set(['command', 'prompt', 'agent', 'http', 'mcp_tool'])

export function handlerTypeLabel(handler: ApprovalHandler): string {
  if (!handler || typeof handler !== 'object') return 'invalid'
  const type = (handler as Record<string, unknown>).type
  return typeof type === 'string' && type ? type : 'invalid'
}

/** Bridge runs only commands (server hook-capabilities.ts); a prompt hook is run by
 *  Claude itself. A check before a tool it cannot run keeps that tool from running. */
export function notRunByBridge(handler: ApprovalHandler, event: string): string {
  const type = handlerTypeLabel(handler)
  if (type === 'command' || !isReviewableHandler(handler)) return ''
  if (type === 'prompt' && PROMPT_HOOK_EVENTS.has(event))
    return `Only Claude runs prompt hooks.${event === 'PreToolUse' ? ' If you allow it, the tools it checks are blocked in ChatGPT and Antigravity chats.' : ''}`
  const name = type === 'mcp_tool' ? 'MCP tool' : type === 'http' ? 'HTTP' : type
  return `Bridge does not run ${name} hooks.${event === 'PreToolUse' ? ' If you allow it, the tools it checks are blocked.' : ''}`
}

const EVENT_HINTS: Record<string, string> = {
  SessionStart: 'when a session starts',
  SessionEnd: 'when a session ends',
  Stop: 'when the model finishes a reply',
  SubagentStop: 'when a subagent finishes',
  UserPromptSubmit: 'when you send a message',
  PreToolUse: 'before a tool runs',
  PostToolUse: 'after a tool runs',
  Notification: 'on a notification',
  PreCompact: 'before the conversation is compacted',
}

/** Plain-language moment a hook event fires at; empty for unknown events. */
export function eventHint(event: string): string {
  return Object.hasOwn(EVENT_HINTS, event) ? EVENT_HINTS[event]! : ''
}

export function hookCondition(event: string, matcher: string): string {
  if (event === 'Stop' && !matcher) return 'When a reply ends'
  if (event === 'PreToolUse' || event === 'PostToolUse') {
    const when = event === 'PreToolUse' ? 'Before' : 'After'
    if (matcher === 'Edit|Write' || matcher === 'Write|Edit') return `${when} editing or writing a file`
    if (matcher === 'Write') return `${when} writing a file`
    if (matcher === 'Edit') return `${when} editing a file`
    if (matcher === 'Read') return `${when} reading a file`
  }
  const hint = eventHint(event)
  const name = hint ? hint.charAt(0).toUpperCase() + hint.slice(1) : formatReviewText(event)
  return matcher ? `${name} · ${matcher}` : name
}

/** One-line, redacted summary of what the hook runs, for the review row.
 *  The full declaration stays one click away. */
export function handlerSummary(handler: ApprovalHandler): string {
  if (!isReviewableHandler(handler)) return 'Invalid declaration'
  const record = redactValue(handler) as Record<string, unknown>
  const text = (value: unknown) => formatReviewText(String(value)).replace(/\s+/g, ' ').trim()
  switch (record.type) {
    case 'command': {
      const args = Array.isArray(record.args) ? ` ${record.args.map(text).join(' ')}` : ''
      return `${text(record.command)}${args}`
    }
    case 'prompt':
    case 'agent':
      return `${record.type === 'agent' ? 'Agent' : 'Prompt'}: ${text(record.prompt)}`
    case 'http':
      return `HTTP ${text(record.url)}`
    default:
      return `MCP ${text(record.server)} → ${text(record.tool)}`
  }
}

const SCRIPT_FILE = /[^\s\\/"'=]+\.(?:[cm]?[jt]sx?|py|sh|bash|zsh|ps1|cmd|bat|rb|pl|php|lua|jar)(?=$|[\s"';&|])/i

/** The summary in two parts: what may be cut short, and what says WHAT runs, the
 *  script's name with its arguments, or the program's when it runs no script. */
export function splitSummary(summary: string): [head: string, tail: string] {
  const script = SCRIPT_FILE.exec(summary)
  if (script) return [summary.slice(0, script.index), summary.slice(script.index)]
  // The first word may be a quoted path with spaces.
  const program = /^(?:"[^"]*"|'[^']*'|\S+)/.exec(summary)?.[0] ?? ''
  const name = Math.max(program.lastIndexOf('/'), program.lastIndexOf('\\')) + 1
  return [summary.slice(0, name), summary.slice(name)]
}

/** Handler timeout in seconds, if the declaration sets one. */
export function handlerTimeout(handler: ApprovalHandler): number | null {
  if (!handler || typeof handler !== 'object') return null
  const timeout = (handler as Record<string, unknown>).timeout
  return typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0 ? timeout : null
}

export function isReviewableHandler(handler: ApprovalHandler): handler is Record<string, unknown> {
  if (!handler || typeof handler !== 'object' || Array.isArray(handler)) return false
  const record = handler as Record<string, unknown>
  if (typeof record.type !== 'string' || !SUPPORTED_TYPES.has(record.type)) return false
  if (record.type === 'command') {
    return typeof record.command === 'string'
      && (record.args === undefined || (Array.isArray(record.args) && record.args.every(arg => typeof arg === 'string')))
  }
  if (record.type === 'prompt' || record.type === 'agent') return typeof record.prompt === 'string'
  if (record.type === 'http') return typeof record.url === 'string'
  return typeof record.server === 'string' && typeof record.tool === 'string'
}
