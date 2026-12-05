// Execution support, not just names supported by a CLI. See HOOK-CAPABILITIES.md
// for the installed-client evidence and deliberately unconnected transports.
import type { AgentEngineId } from '../../shared/agent-events'
import { BRIDGE_HOOK_EVENTS, CLI_HOOK_EVENTS } from './types'
import type { HookEvent, HookHandler, HookMatcher, HookSettings, HookSource } from './types'
import { parseRule } from './hook-condition'

export const TOOL_HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'] as const
type Mode = 'native' | 'bridge' | 'unavailable'
export interface HookCapability {
  mode: Mode
  nativeEvent?: string
  source: string
  input: string
  output: string
}
const profiles = {
  claude: {
    source: 'Claude Code 2.1.336 hook schema / hooks reference',
    native: CLI_HOOK_EVENTS as readonly string[],
    bridge: [] as readonly string[],
    relay: false,
    input: 'native JSON stdin/HTTP body (unchanged)',
    output: 'native stdout/stderr/exit code or HTTP body',
  },
  codex: {
    source: 'Codex 0.174.0 HookEventName; Bridge MCP tool boundary',
    native: [] as readonly string[],
    bridge: [...TOOL_HOOK_EVENTS, 'SessionEnd'] as readonly string[],
    relay: true,
    input: 'MCP name/arguments/result→tool_name/tool_input/tool_response; Bridge session identity',
    output: 'allow/block/error; unsupported transformations reported as tool error',
  },
  antigravity: {
    source: 'agy 1.5.24 embedded hooks schema; antigravity-user-config relay',
    native: ['SessionStart', 'UserPromptSubmit', ...TOOL_HOOK_EVENTS, 'Stop'] as readonly string[],
    bridge: ['SessionEnd'] as readonly string[],
    relay: true,
    input: 'conversationId→session_id; toolCall.{id,name,args}→tool_use_id,tool_name,tool_input; lastUserInput→prompt',
    output: 'decision/reason; updatedInput; injectSteps; overwriteResult; terminationBehavior',
  },
} satisfies Record<AgentEngineId, unknown>
const nativeNames: Partial<Record<AgentEngineId, Partial<Record<HookEvent, string>>>> = {
  // Present in the installed CLI schema, but not connected to Bridge's
  // app-server transport. Keep this distinct from execution support.
  codex: Object.fromEntries(
    [
      'PreToolUse',
      'PermissionRequest',
      'PostToolUse',
      'PreCompact',
      'PostCompact',
      'SessionStart',
      'SessionEnd',
      'SubagentStart',
      'SubagentStop',
    ].map((event) => [event, event]),
  ),
  antigravity: { UserPromptSubmit: 'PreInvocation', PostToolUseFailure: 'PostToolUse' },
}

export function hookCapability(engine: AgentEngineId, event: HookEvent): HookCapability {
  const profile = profiles[engine]
  const mode: Mode = profile.native.includes(event)
    ? 'native'
    : (BRIDGE_HOOK_EVENTS as readonly string[]).includes(event) || profile.bridge.includes(event)
      ? 'bridge'
      : 'unavailable'
  return {
    mode,
    nativeEvent: nativeNames[engine]?.[event] ?? (mode === 'native' ? event : undefined),
    source: profile.source,
    input: profile.input,
    output: profile.output,
  }
}

export interface HookNotice {
  event: HookEvent
  source: HookSource
  matcher?: string
  handler: HookHandler
  reason: string
}

function incompatibility(
  engine: AgentEngineId,
  event: HookEvent,
  handler: HookHandler,
  source: HookSource,
): string | undefined {
  const capability = hookCapability(engine, event)
  if (capability.mode === 'unavailable')
    return 'this event has no connected native callback and Bridge cannot observe it'
  const clientRelay = capability.mode === 'bridge' || profiles[engine].relay
  if (clientRelay) {
    if (handler.type !== 'command')
      return `${handler.type} handlers require an unavailable native executor; use a synchronous client command`
    if (handler.async || handler.asyncRewake) return 'this relay supports synchronous commands only'
    if (handler.host && handler.host !== 'auto' && handler.host !== 'local')
      return 'synced commands must execute on the authenticated client'
    if (source.kind === 'project') return 'project commands require a reviewed user or plugin declaration'
  }
  if (clientRelay && handler.if !== undefined) {
    const rule = parseRule(handler.if)
    if (!rule) return 'the condition cannot be evaluated safely'
    const tool = rule.tool.replace(/^(?:mcp_bridge_|mcp__user-tools__)/, '')
    if (
      !(TOOL_HOOK_EVENTS as readonly string[]).includes(event) ||
      (rule.content !== undefined &&
        !['Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'NotebookEdit', 'Glob', 'Grep'].includes(tool))
    )
      return 'the condition requires unavailable event fields or tool semantics'
  }
}

/** One total classification per declaration. Compatibility never throws, and
 * cloning groups preserves their provenance without mutating synced input. */
export function selectEngineHooks(
  engine: AgentEngineId,
  settings: HookSettings,
  sourceFn: HookSource | ((group: HookMatcher) => HookSource),
) {
  const hooks: HookSettings = {}
  const sourceByMatcher = new Map<HookMatcher, HookSource>()
  const notices: HookNotice[] = []
  for (const [name, groups] of Object.entries(settings)) {
    const event = name as HookEvent
    for (const group of groups ?? []) {
      const source = typeof sourceFn === 'function' ? sourceFn(group) : sourceFn
      const accepted: HookHandler[] = []
      for (const handler of group.hooks) {
        let reason = incompatibility(engine, event, handler, source)
        if (group.matcher && group.matcher !== '*') {
          try {
            new RegExp(group.matcher)
          } catch {
            reason = 'the matcher is not a valid regular expression'
          }
        }
        if (reason) notices.push({ event, source, matcher: group.matcher, handler, reason })
        else accepted.push(handler)
      }
      if (accepted.length) {
        const selected = { ...group, hooks: accepted }
        ;(hooks[event] ??= []).push(selected)
        sourceByMatcher.set(selected, source)
      }
    }
  }
  return { hooks, sourceByMatcher, notices }
}
