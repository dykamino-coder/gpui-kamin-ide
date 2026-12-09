// Execution support, not just names supported by a CLI. See HOOK-CAPABILITIES.md
// for the installed-client evidence and deliberately unconnected transports.
import type { AgentEngineId } from '../../shared/agent-events'
import { BRIDGE_HOOK_EVENTS, CLI_HOOK_EVENTS } from './types'
import type { HookEvent, HookHandler, HookMatcher, HookSettings, HookSource } from './types'
import { parseRule } from './hook-condition'

export const TOOL_HOOK_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure'] as const
// Only events with an actual producer, not every name exposed by the UI.
const observedBridgeEvents: readonly string[] = [
  'BridgeReconnect',
  'ConnectorStatusChanged',
  'PluginInstalled',
  'PluginUninstalled',
  'MarketplaceUpdated',
]
const blockedHandlers = new WeakMap<HookHandler, string>()
export function hookBlockedReason(handler: HookHandler): string | undefined {
  return blockedHandlers.get(handler)
}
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
    nativeAsync: true,
    input: 'native JSON stdin/HTTP body (unchanged)',
    output: 'native stdout/stderr/exit code or HTTP body',
  },
  codex: {
    source: 'Codex 0.174.0 HookEventName; Bridge MCP tool boundary',
    native: [] as readonly string[],
    // Bridge starts the thread (SessionStart), hands it the prompt
    // (UserPromptSubmit), sees turn/completed (Stop, or StopFailure for a failed
    // turn: turn-end.ts), runs /compact and sees codex's own compaction start
    // and end (PreCompact/PostCompact), hears its subagents' turns
    // (SubagentStart/SubagentStop: codex-subagent-hooks.ts), asks the user
    // (Notification) and ends the instance (SessionEnd): bridge-lifecycle.ts
    // runs these.
    bridge: [
      ...TOOL_HOOK_EVENTS,
      'SessionStart',
      'SubagentStart',
      'SubagentStop',
      'UserPromptSubmit',
      'Stop',
      'StopFailure',
      'PreCompact',
      'PostCompact',
      'Notification',
      'SessionEnd',
    ] as readonly string[],
    relay: true,
    nativeAsync: false,
    input: 'MCP name/arguments/result→tool_name/tool_input/tool_response; Bridge session identity',
    output: 'allow/block/error; unsupported transformations reported as tool error',
  },
  antigravity: {
    source: 'agy 1.5.24 embedded hooks schema; antigravity-user-config relay',
    native: ['SessionStart', 'UserPromptSubmit', ...TOOL_HOOK_EVENTS, 'Stop', 'StopFailure'] as readonly string[],
    // Bridge delivers the chat's /compact and projects agy's compaction step
    // (PreCompact/PostCompact), sees invoke_subagent in agy's own tool hooks
    // (SubagentStart/SubagentStop), asks the user (Notification) and ends the
    // instance (SessionEnd).
    bridge: [
      'PreCompact',
      'PostCompact',
      'SubagentStart',
      'SubagentStop',
      'Notification',
      'SessionEnd',
    ] as readonly string[],
    relay: true,
    nativeAsync: false,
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
  antigravity: {
    UserPromptSubmit: 'PreInvocation',
    PostToolUseFailure: 'PostToolUse',
    StopFailure: 'Stop (terminationReason ERROR)',
  },
}

export function hookCapability(engine: AgentEngineId, event: HookEvent): HookCapability {
  const profile = profiles[engine]
  const mode: Mode = profile.native.includes(event)
    ? 'native'
    : observedBridgeEvents.includes(event) || profile.bridge.includes(event)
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
  if (capability.mode === 'unavailable') return 'this engine has no equivalent event'
  const clientSource =
    source.kind === 'plugin' || ((source.kind === 'user' || source.kind === 'project') && source.client === true)
  const clientRelay = clientSource || profiles[engine].relay
  if (capability.mode === 'bridge' && !clientRelay && !['command', 'http'].includes(handler.type))
    return `${handler.type} handlers have no Bridge executor`
  if (clientRelay) {
    if (handler.type !== 'command')
      return `${handler.type} handlers require an unavailable native executor; use a synchronous client command`
    if ((handler.async || handler.asyncRewake) && !(capability.mode === 'native' && profiles[engine].nativeAsync))
      return 'this relay supports synchronous commands only'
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
  for (const [name, groups] of Object.entries(
    settings && typeof settings === 'object' ? settings : { PreToolUse: [{ hooks: [null] }] },
  )) {
    const event = name as HookEvent
    const known = ([...CLI_HOOK_EVENTS, ...BRIDGE_HOOK_EVENTS] as readonly string[]).includes(name)
    for (const value of Array.isArray(groups) ? groups : [{ hooks: [groups] }]) {
      const group = value && typeof value === 'object' ? value : { hooks: [value] }
      const source = (typeof sourceFn === 'function' ? sourceFn(value) : sourceFn) ?? { kind: 'user' }
      const accepted: HookHandler[] = []
      let matcher = group.matcher
      let matcherReason: string | undefined
      if (matcher !== undefined && typeof matcher !== 'string') {
        matcherReason = 'the matcher must be a string'
        matcher = '*'
      } else if (matcher && matcher !== '*') {
        try {
          new RegExp(matcher)
        } catch {
          matcherReason = 'the matcher is not a valid regular expression'
          matcher = '*'
        }
      }
      for (const candidate of Array.isArray(group.hooks) ? group.hooks : [group.hooks]) {
        const handler =
          candidate && typeof candidate === 'object'
            ? (candidate as HookHandler)
            : ({ type: 'command', command: '' } as HookHandler)
        const reason =
          matcherReason ??
          (!known
            ? 'unknown hook event'
            : (malformedHandler(candidate) ?? incompatibility(engine, event, handler, source)))
        if (reason) {
          notices.push({
            event,
            source,
            matcher: group.matcher,
            handler,
            reason:
              event === 'PreToolUse'
                ? `${reason}; matching tools remain blocked until this policy is repaired`
                : reason,
          })
          if (event === 'PreToolUse') {
            // A broken protective declaration cannot authorize the tool. This
            // metadata is server-owned and cannot be supplied in synced JSON.
            const guard: HookHandler = { type: 'command', command: '', host: 'server' }
            blockedHandlers.set(guard, reason)
            accepted.push(guard)
          }
        } else accepted.push(handler)
      }
      if (accepted.length) {
        const selected = { ...group, matcher, hooks: accepted }
        ;(hooks[event] ??= []).push(selected)
        sourceByMatcher.set(selected, source)
      }
    }
  }
  return { hooks, sourceByMatcher, notices }
}

function malformedHandler(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return 'the hook handler must be an object'
  const h = value as HookHandler
  if (!['command', 'prompt', 'agent', 'http', 'mcp_tool'].includes(h.type)) return 'unknown handler type'
  if (h.type === 'command' && (typeof h.command !== 'string' || !h.command.trim()))
    return `the hook command is empty or invalid${'description' in h ? ` (${h.description})` : ''}`
  if (h.if !== undefined && typeof h.if !== 'string') return 'the condition must be a string'
  if (h.timeout !== undefined && (typeof h.timeout !== 'number' || !Number.isFinite(h.timeout) || h.timeout <= 0))
    return 'the timeout must be positive'
}
