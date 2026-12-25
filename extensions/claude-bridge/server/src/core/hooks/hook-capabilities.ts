// Execution support, not just names supported by a CLI. See HOOK-CAPABILITIES.md
// for the installed-client evidence and deliberately unconnected transports.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import {
  hookSupport,
  isHookEvent,
  PROMPT_HOOK_EVENTS,
  TOOL_HOOK_EVENTS,
  type HookCell,
  type HookMode,
} from '@kamin/bridge-contracts/hook-events'
import type { HookEvent, HookHandler, HookMatcher, HookSettings, HookSource } from './types'
import { parseRule, supportsArguments } from './hook-condition'

export { TOOL_HOOK_EVENTS }
const blockedHandlers = new WeakMap<HookHandler, string>()
export function hookBlockedReason(handler: HookHandler): string | undefined {
  return blockedHandlers.get(handler)
}
export interface HookCapability {
  mode: HookMode
  nativeEvent?: string
  source: string
  input: string
  output: string
  /** The table's cell: the event's source, fields, decision and check. */
  cell: HookCell
}
const profiles = {
  claude: {
    source: 'Claude Code 2.1.336 hook schema / hooks reference',
    relay: false,
    nativeAsync: true,
    nativePrompt: true,
    input: 'native JSON stdin/HTTP body (unchanged)',
    output: 'native stdout/stderr/exit code or HTTP body',
  },
  codex: {
    source: 'Codex 0.177.3 HookEventName; Bridge MCP tool boundary',
    relay: true,
    nativeAsync: false,
    nativePrompt: false,
    input: 'MCP name/arguments/result→tool_name/tool_input/tool_response; Bridge session identity',
    output: 'allow/block/error; updatedInput, output replacement and context applied; ask shown on the chat card',
  },
  antigravity: {
    source: 'agy 1.5.24 embedded hooks schema; antigravity-user-config relay',
    relay: true,
    nativeAsync: false,
    nativePrompt: false,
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
  const cell = hookSupport(engine, event)
  return {
    mode: cell.mode,
    nativeEvent: nativeNames[engine]?.[event] ?? (cell.mode === 'native' ? event : undefined),
    source: profile.source,
    input: profile.input,
    output: profile.output,
    cell,
  }
}

export interface HookNotice {
  event: HookEvent
  source: HookSource
  matcher?: string
  handler: HookHandler
  reason: string
}

const conditionPrefix: Record<AgentEngineId, RegExp> = {
  claude: /^mcp__user-tools__/,
  codex: /^(?:mcp__user-tools__|mcp__bridge(?:_interactive)?__)/,
  antigravity: /^(?:mcp_bridge_|mcp__user-tools__)/,
}

function incompatibility(
  engine: AgentEngineId,
  event: HookEvent,
  handler: HookHandler,
  source: HookSource,
): string | undefined {
  const mode = hookSupport(engine, event).mode
  if (mode === 'unavailable') return 'this engine has no equivalent event'
  const clientSource =
    source.kind === 'plugin' || ((source.kind === 'user' || source.kind === 'project') && source.client === true)
  const clientRelay = clientSource || profiles[engine].relay
  if (mode === 'bridge' && !clientRelay && !['command', 'http'].includes(handler.type))
    return `${handler.type} handlers have no Bridge executor`
  // The CLI asks its own model: nothing of a prompt hook runs on the client.
  const askedByCli = profiles[engine].nativePrompt && handler.type === 'prompt' && PROMPT_HOOK_EVENTS.has(event)
  if (clientRelay) {
    if (handler.type !== 'command' && !askedByCli)
      return `${handler.type} handlers require an unavailable native executor; use a synchronous client command`
    if (
      handler.type === 'command' &&
      (handler.async || handler.asyncRewake) &&
      !(mode === 'native' && profiles[engine].nativeAsync)
    )
      return 'this relay supports synchronous commands only'
    if (handler.type === 'command' && handler.host && handler.host !== 'auto' && handler.host !== 'local')
      return 'synced commands must execute on the authenticated client'
    // Only an older client sends project hooks nobody was asked about.
    if (source.kind === 'project' && !source.allowed)
      return 'project commands run once they are allowed; update KaminIDE to review them'
  }
  if (clientRelay && handler.if !== undefined) {
    const rule = parseRule(handler.if)
    if (!rule?.tool.trim()) return 'the condition cannot be evaluated safely'
    const tool = rule.tool.replace(conditionPrefix[engine], '')
    const toolEvent = (TOOL_HOOK_EVENTS as readonly string[]).includes(event) || event === 'PermissionRequest'
    if (!toolEvent || (rule.content !== undefined && !supportsArguments(tool)))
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
  /** What a plugin declares for other engines: nothing is missing here, so there is no notice. */
  const elsewhere = new Map<HookHandler, AgentEngineId[]>()
  for (const [name, groups] of Object.entries(
    settings && typeof settings === 'object' ? settings : { PreToolUse: [{ hooks: [null] }] },
  )) {
    const event = name as HookEvent
    const known = isHookEvent(name)
    for (const value of Array.isArray(groups) ? groups : [{ hooks: [groups] }]) {
      const group: HookMatcher = value && typeof value === 'object' ? value : { hooks: [value] }
      const source = (typeof sourceFn === 'function' ? sourceFn(value) : sourceFn) ?? { kind: 'user' }
      if (source.kind === 'plugin' && source.engines && !source.engines.includes(engine)) {
        for (const handler of [group.hooks].flat()) elsewhere.set(handler, source.engines)
        continue
      }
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
        const selected = { ...group, engines: undefined, matcher, hooks: accepted }
        ;(hooks[event] ??= []).push(selected)
        sourceByMatcher.set(selected, source)
      }
    }
  }
  return { hooks, sourceByMatcher, notices, elsewhere }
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
