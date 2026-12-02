import { dispatchHook } from './dispatcher'
import { mergeClientHooks } from './source-merger'
import { listSession, registerSessionHooks, removeSessionHooks } from './registry'
import { matcherAccepts, BRIDGE_TOOL_PREFIX } from './tool-names'
import { conditionHolds, parseRule } from './hook-condition'
import { userConfigSnapshot } from '../pty/user-config-snapshot'
import type { PtySession } from '../pty/types'
import type { HookEvent, HookInputPayload, HookExecutionResult } from './types'
import { BRIDGE_HOOK_EVENTS } from './types'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
// agy 1.5.21 docs/hooks has six events, synchronous command handlers only.
// HTTP is executed by Bridge, using the same dispatcher as Claude's relays.
const events = new Set<HookEvent>([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
  ...BRIDGE_HOOK_EVENTS,
])
const configurationErrors = new WeakMap<PtySession, string>()
const executedOnce = new WeakSet<object>()

export function registerAntigravityHooks(session: PtySession): void {
  if (!session.bearerHash) return
  try {
    const snapshot = userConfigSnapshot(session.bearerHash, session.cwd)
    const merged = mergeClientHooks(session.cwd, snapshot.settings, snapshot.plugins)
    for (const [event, groups] of Object.entries(merged.hooks)) {
      if (!groups?.length) continue
      if (!events.has(event as HookEvent))
        throw new Error(
          `Antigravity has no native ${event} hook event. Use a command hook on SessionStart, UserPromptSubmit, PreToolUse, PostToolUse or Stop instead.`,
        )
      for (const group of groups)
        for (const handler of group.hooks) {
          if (handler.type !== 'command' && handler.type !== 'http')
            throw new Error(
              `Antigravity cannot run ${handler.type} hooks. Replace it with an equivalent command or HTTP hook.`,
            )
          if (handler.type === 'command' && (handler.async || handler.asyncRewake))
            throw new Error(
              'Antigravity hooks are synchronous. Remove async/asyncRewake or move background work into the command.',
            )
        }
    }
    const declarations = Object.entries(merged.hooks).flatMap(([event, groups]) =>
      (groups ?? []).flatMap((group) =>
        group.hooks.map((handler) => [event, group.matcher, handler, merged.sourceByMatcher.get(group)]),
      ),
    )
    const existing = listSession(session.id).filter((hook) => hook.antigravityHook)
    const identity = (hook: (typeof existing)[number]) =>
      JSON.stringify([hook.event, hook.matcher, hook.handler, hook.source])
    const current = existing.map((hook) => [hook.event, hook.matcher, hook.handler, hook.source])
    configurationErrors.delete(session)
    if (JSON.stringify(declarations) === JSON.stringify(current)) return
    const consumed = new Set(existing.filter((hook) => executedOnce.has(hook)).map(identity))
    removeSessionHooks(session.id, (hook) => hook.antigravityHook === true)
    const registered = registerSessionHooks(
      session.id,
      merged.hooks,
      (matcher) => merged.sourceByMatcher.get(matcher) ?? { kind: 'user', client: true },
    )
    for (const hook of registered.values()) {
      hook.antigravityHook = true
      if (consumed.has(identity(hook))) executedOnce.add(hook)
    }
  } catch (error) {
    configurationErrors.set(session, error instanceof Error ? error.message : String(error))
    throw error
  }
}

const promptKeys = new WeakMap<PtySession, string>()
// PostToolUse has no injectSteps field in agy. Keep the original tool result
// intact and deliver additional context at the next native invocation.
const pendingContexts = new WeakMap<PtySession, string[]>()

function output(result: HookExecutionResult): Record<string, unknown> {
  if (result.jsonOutput) return result.jsonOutput
  try {
    const parsed: unknown = JSON.parse(result.stdout)
    return record(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** Aggregate all declarations once behind the fixed, session-authenticated relay.
 * No user command or hook id is ever written to the account's shared hooks.json. */
export async function antigravityUserHooks(
  session: PtySession,
  nativeEvent: string,
  native: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const configError = configurationErrors.get(session)
  if (configError && nativeEvent === 'PreToolUse') return { decision: 'deny', reason: configError }
  if (configError && nativeEvent === 'PreInvocation') return { terminationBehavior: 'terminate' }
  const queued = nativeEvent === 'PreInvocation' ? (pendingContexts.get(session) ?? []) : []
  if (queued.length) pendingContexts.delete(session)
  let event: HookEvent
  if (nativeEvent === 'PreInvocation') {
    const key = JSON.stringify([native.conversationId, native.lastUserInput])
    if (promptKeys.get(session) === key)
      return queued.length ? { injectSteps: [{ systemMessage: { systemMessage: queued.join('\n\n') } }] } : {}
    promptKeys.set(session, key)
    event = 'UserPromptSubmit'
  } else if (nativeEvent === 'PostToolUse') event = native.error ? 'PostToolUseFailure' : 'PostToolUse'
  else if (nativeEvent === 'Stop') {
    if (
      native.fullyIdle !== true ||
      native.terminationReason === 'USER_CANCELED' ||
      native.terminationReason === 'ERROR'
    )
      return {}
    event = 'Stop'
  } else if (events.has(nativeEvent as HookEvent)) event = nativeEvent as HookEvent
  else return {}
  const call = record(native.toolCall) ? native.toolCall : {}
  const rawName = typeof call.name === 'string' ? call.name : ''
  const bareName = rawName.startsWith('mcp_bridge_') ? rawName.slice('mcp_bridge_'.length) : rawName
  const toolName = rawName.startsWith('mcp_bridge_') ? BRIDGE_TOOL_PREFIX + bareName : rawName
  const payload: HookInputPayload = {
    hook_event_name: event,
    session_id: typeof native.conversationId === 'string' ? native.conversationId : session.id,
    cwd: session.cwd,
    transcript_path:
      typeof (native.transcript_path ?? native.transcriptPath) === 'string'
        ? String(native.transcript_path ?? native.transcriptPath)
        : undefined,
    permission_mode: session.launchConfig?.permissionMode ?? 'default',
    ...(event === 'SessionStart' ? { source: session.launchConfig?.resumeConversationId ? 'resume' : 'startup' } : {}),
    ...(event === 'UserPromptSubmit' ? { prompt: native.lastUserInput } : {}),
    ...(event === 'Stop' ? { stop_hook_active: native.continuationActive === true } : {}),
    ...(rawName ? { tool_name: toolName, tool_input: call.args, tool_use_id: call.id } : {}),
    ...(native.error ? { error: native.error } : {}),
  }
  const answer: Record<string, unknown> = {}
  const contexts: string[] = [...queued]
  for (const hook of listSession(session.id)) {
    if (!hook.antigravityHook || hook.event !== event) continue
    const toolEvent = event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostToolUseFailure'
    if (toolEvent && ![rawName, bareName, toolName].some((name) => matcherAccepts(hook.matcher, name))) continue
    if (event === 'SessionStart' && hook.matcher && !matcherAccepts(hook.matcher, String(payload.source ?? '')))
      continue
    if (hook.handler.if !== undefined) {
      if (!toolEvent) continue
      const rule = parseRule(hook.handler.if)
      if (!rule || ![bareName, rawName, toolName].includes(rule.tool)) continue
      if (
        rule.content !== undefined &&
        !conditionHolds({ tool: bareName, content: rule.content }, payload, {
          cwd: session.cwd,
          home: session.host?.home,
          bashHome: session.host?.home,
        })
      )
        continue
    }
    if (hook.handler.once && executedOnce.has(hook)) continue
    if (hook.handler.once) executedOnce.add(hook)
    const result = await dispatchHook(session.id, hook.id, payload, () => session.ws, session.tokenId, {
      cwd: session.cwd,
    })
    const data = output(result)
    const specific = record(data.hookSpecificOutput) ? data.hookSpecificOutput : {}
    const blocked =
      result.exitCode === 2 ||
      data.decision === 'block' ||
      data.continue === false ||
      specific.permissionDecision === 'deny'
    const reason = String(
      specific.permissionDecisionReason ?? data.reason ?? data.stopReason ?? result.stderr ?? 'Hook blocked',
    )
    if (event === 'PreToolUse') {
      if (blocked || result.outcome !== 'success') {
        answer.decision = 'deny'
        answer.reason = blocked ? reason : `Hook failed: ${result.stderr || result.outcome}`
      } else if (answer.decision !== 'deny') {
        if (specific.permissionDecision === 'ask') {
          answer.decision = 'ask'
          answer.reason = reason
        }
        if (record(specific.updatedInput))
          answer.overwrite = { ...(record(answer.overwrite) ? answer.overwrite : {}), ...specific.updatedInput }
      }
    } else if (event === 'Stop' && blocked) {
      answer.decision = 'continue'
      answer.reason = reason
    } else if (event === 'UserPromptSubmit' && blocked) answer.terminationBehavior = 'terminate'
    const context = specific.additionalContext ?? data.systemMessage
    if (typeof context === 'string' && context) contexts.push(context)
    else if (
      (event === 'SessionStart' || event === 'UserPromptSubmit') &&
      result.exitCode === 0 &&
      result.stdout.trim() &&
      Object.keys(data).length === 0
    )
      contexts.push(result.stdout)
    if (specific.updatedMCPToolOutput !== undefined)
      answer.overwriteResult =
        typeof specific.updatedMCPToolOutput === 'string'
          ? specific.updatedMCPToolOutput
          : JSON.stringify(specific.updatedMCPToolOutput)
  }
  if (event === 'Stop' && answer.decision !== 'continue') promptKeys.delete(session)
  if (contexts.length) {
    const text = contexts.join('\n\n')
    if (event === 'SessionStart' || event === 'UserPromptSubmit')
      answer.injectSteps = [{ systemMessage: { systemMessage: text } }]
    else pendingContexts.set(session, [...(pendingContexts.get(session) ?? []), text])
  }
  return answer
}

/** The Bridge tool gate always wins over a user allow; a user deny/ask wins
 * over Bridge's automatic approval. A continuing Stop must not finish a turn. */
export async function withAntigravityUserHooks(
  session: PtySession,
  event: string,
  payload: Record<string, unknown>,
  native: () => object | undefined | Promise<object | undefined>,
): Promise<object | undefined> {
  if (event === 'PreToolUse') {
    const gate = await native()
    if (record(gate) && gate.decision === 'deny') return gate
    const user = await antigravityUserHooks(session, event, payload)
    return { ...gate, ...user }
  }
  if (event === 'Stop') {
    const user = await antigravityUserHooks(session, event, payload)
    if (user.decision === 'continue') return user
    return { ...(await native()), ...user }
  }
  const base = await native()
  return { ...base, ...(await antigravityUserHooks(session, event, payload)) }
}
