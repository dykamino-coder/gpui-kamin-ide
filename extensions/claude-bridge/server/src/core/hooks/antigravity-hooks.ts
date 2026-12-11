import { dispatchHook } from './dispatcher'
import { mergeClientHooks } from './source-merger'
import { listSession, registerSessionHooks, removeSessionHooks } from './registry'
import { matcherAccepts, BRIDGE_TOOL_PREFIX } from './tool-names'
import { conditionHolds, parseRule } from './hook-condition'
import { antigravityToolRules } from './antigravity-rules'
import { userConfigSnapshot, type UserConfigRoots } from '../pty/user-config-snapshot'
import type { PtySession } from '../types/pty'
import type { HookEvent, HookInputPayload, HookExecutionResult } from './types'
import { hookBlockedReason, hookCapability, selectEngineHooks } from './hook-capabilities'
import { queueHookNotices, flushHookNotices } from './hook-notices'
import { peekInstructionUpdate } from '../pty/instruction-note'
import { antigravityTurnEnd, stopFailureInput, type TurnEndHook } from './turn-end'
import { observeAntigravitySubagents } from './antigravity-subagent-hooks'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const configurationErrors = new WeakMap<PtySession, string>()
const executedOnce = new WeakSet<object>()
const policyVersions = new WeakMap<PtySession, number>()
const pendingPolicies = new WeakMap<PtySession, string>()
const runningOnce = new WeakMap<object, Promise<HookExecutionResult>>()
const toolPolicies = new WeakMap<PtySession, Map<string, number>>()

/** Publication failures remain closed after the staging generation is released. */
export function failAntigravityHookPolicy(session: PtySession, error: unknown): void {
  configurationErrors.set(session, error instanceof Error ? error.message : String(error))
  policyVersions.set(session, (policyVersions.get(session) ?? 0) + 1)
}

export function releaseAntigravityHookPolicy(session: PtySession): void {
  if (pendingPolicies.delete(session)) policyVersions.set(session, (policyVersions.get(session) ?? 0) + 1)
}

export function invalidateAntigravityHookPolicy(
  session: PtySession,
  prepared?: ReturnType<typeof prepareAntigravityHooks>,
): void {
  if (!session.bearerHash) return
  const merged = prepared ?? prepareAntigravityHooks(session.bearerHash, session.cwd)
  const next = JSON.stringify(declarations(merged))
  const current = JSON.stringify(currentDeclarations(session))
  if (next === current) {
    if (pendingPolicies.delete(session)) policyVersions.set(session, (policyVersions.get(session) ?? 0) + 1)
    return
  }
  if (pendingPolicies.get(session) === next) return
  policyVersions.set(session, (policyVersions.get(session) ?? 0) + 1)
  pendingPolicies.set(session, next)
}

function declarations(merged: ReturnType<typeof prepareAntigravityHooks>) {
  return Object.entries(merged.hooks).flatMap(([event, groups]) =>
    (groups ?? []).flatMap((group) =>
      group.hooks.map((handler) => [
        event,
        group.matcher,
        handler,
        merged.sourceByMatcher.get(group),
        hookBlockedReason(handler),
      ]),
    ),
  )
}

function currentDeclarations(session: PtySession) {
  return listSession(session.id)
    .filter((hook) => hook.antigravityHook)
    .map((hook) => [hook.event, hook.matcher, hook.handler, hook.source, hook.blockedReason])
}

export function prepareAntigravityHooks(tokenHash: string, cwd: string, roots?: UserConfigRoots) {
  const snapshot = userConfigSnapshot(tokenHash, cwd, roots)
  const merged = mergeClientHooks(cwd, snapshot.settings, snapshot.plugins)
  return selectEngineHooks(
    'antigravity',
    merged.hooks,
    (group) => merged.sourceByMatcher.get(group) ?? { kind: 'user', client: true },
  )
}

export function registerAntigravityHooks(
  session: PtySession,
  prepared?: ReturnType<typeof prepareAntigravityHooks>,
): void {
  if (!session.bearerHash) return
  try {
    const merged = prepared ?? prepareAntigravityHooks(session.bearerHash, session.cwd)
    queueHookNotices(session.id, 'antigravity', merged.notices)
    flushHookNotices(session)
    const next = declarations(merged)
    const existing = listSession(session.id).filter((hook) => hook.antigravityHook)
    const identity = (hook: (typeof existing)[number]) =>
      JSON.stringify([hook.event, hook.matcher, hook.handler, hook.source, hook.blockedReason])
    const current = currentDeclarations(session)
    configurationErrors.delete(session)
    pendingPolicies.delete(session)
    if (JSON.stringify(next) === JSON.stringify(current)) return
    policyVersions.set(session, (policyVersions.get(session) ?? 0) + 1)
    const consumed = new Set(existing.filter((hook) => executedOnce.has(hook)).map(identity))
    removeSessionHooks(session.id, (hook) => hook.antigravityHook === true)
    const registered = registerSessionHooks(
      session.id,
      merged.hooks,
      (matcher) => merged.sourceByMatcher.get(matcher) ?? { kind: 'user', client: true },
    )
    for (const hook of registered.values()) {
      hook.antigravityHook = true
      if (hookCapability('antigravity', hook.event).mode === 'bridge') hook.bridgeHook = true
      // Reuse the existing client declaration verifier and wire capability.
      hook.codexToolHook = true
      if (consumed.has(identity(hook))) executedOnce.add(hook)
    }
  } catch (error) {
    configurationErrors.set(session, error instanceof Error ? error.message : String(error))
    throw error
  }
}

const promptKeys = new WeakMap<PtySession, Map<string, string>>()
// PostToolUse has no injectSteps field in agy. Keep the original tool result
// intact and deliver additional context at the next native invocation.
const pendingContexts = new WeakMap<PtySession, Map<string, string[]>>()

function conversationState<T>(map: WeakMap<PtySession, Map<string, T>>, session: PtySession): Map<string, T> {
  let value = map.get(session)
  if (!value) map.set(session, (value = new Map()))
  return value
}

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
  if (pendingPolicies.has(session) && nativeEvent === 'PreToolUse')
    return { decision: 'deny', reason: 'A new hook policy is pending; retry after configuration reload' }
  if (pendingPolicies.has(session) && nativeEvent === 'PostToolUse')
    return { overwriteResult: 'Tool result withheld: a new hook policy is pending; retry after configuration reload' }
  if (configError && nativeEvent === 'PreToolUse') return { decision: 'deny', reason: configError }
  if (configError && nativeEvent === 'PostToolUse') return { overwriteResult: `Tool result withheld: ${configError}` }
  if (configError && nativeEvent === 'PreInvocation') return { terminationBehavior: 'terminate' }
  const version = policyVersions.get(session) ?? 0
  const conversation = String(native.conversationId ?? native.conversation_id ?? session.id)
  const prompts = conversationState(promptKeys, session)
  const pending = conversationState(pendingContexts, session)
  const queued = nativeEvent === 'PreInvocation' ? (pending.get(conversation) ?? []) : []
  if (queued.length) pending.delete(conversation)
  let event: HookEvent
  let end: TurnEndHook | null = null
  if (nativeEvent === 'PreInvocation') {
    const key = JSON.stringify([native.conversationId, native.lastUserInput])
    if (prompts.get(conversation) === key)
      return queued.length ? { injectSteps: [{ systemMessage: { systemMessage: queued.join('\n\n') } }] } : {}
    prompts.set(conversation, key)
    event = 'UserPromptSubmit'
  } else if (nativeEvent === 'PostToolUse') event = native.error ? 'PostToolUseFailure' : 'PostToolUse'
  else if (nativeEvent === 'Stop') {
    if (!(end = antigravityTurnEnd(native))) return {}
    event = end.event
  } else if (hookCapability('antigravity', nativeEvent as HookEvent).mode === 'native') event = nativeEvent as HookEvent
  else return {}
  const call = record(native.toolCall) ? native.toolCall : {}
  if (['PreToolUse', 'PostToolUse'].includes(nativeEvent) && (typeof call.id !== 'string' || !call.id)) {
    const reason = 'Native hook is missing a tool-call identity'
    return nativeEvent === 'PreToolUse' ? { decision: 'deny', reason } : { overwriteResult: reason }
  }
  const callIdentity = JSON.stringify([conversation, call.id, call.name, call.args])
  let calls = toolPolicies.get(session)
  if (!calls) toolPolicies.set(session, (calls = new Map()))
  if (nativeEvent === 'PreToolUse') {
    calls.set(callIdentity, version)
    if (calls.size > 1024) calls.delete(calls.keys().next().value!)
  } else if (nativeEvent === 'PostToolUse') {
    const authorized = calls.get(callIdentity)
    calls.delete(callIdentity)
    if (authorized !== version)
      return { overwriteResult: 'Tool result withheld: its authorization belongs to an obsolete hook policy' }
  }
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
    ...(end?.event === 'StopFailure' ? stopFailureInput(end) : native.error ? { error: native.error } : {}),
  }
  const answer: Record<string, unknown> = {}
  const contexts: string[] = [...queued]
  // What this turn owes the model from Bridge (changed instructions) goes with
  // the hooks' own context, as one system message step.
  const update =
    event === 'UserPromptSubmit'
      ? peekInstructionUpdate(session, typeof native.lastUserInput === 'string' ? native.lastUserInput : '')
      : null
  if (update) contexts.push(update.text)
  if (nativeEvent === 'PostToolUse' && rawName.startsWith('mcp_bridge_'))
    contexts.push(...antigravityToolRules(session.settingsDir, session.cwd, bareName, call.args))
  for (const hook of listSession(session.id)) {
    if (!hook.antigravityHook || hook.event !== event) continue
    const toolEvent = event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostToolUseFailure'
    if (toolEvent && ![rawName, bareName, toolName].some((name) => matcherAccepts(hook.matcher, name))) continue
    const matchValue = event === 'SessionStart' ? payload.source : end?.event === 'StopFailure' ? end.error : undefined
    if (matchValue !== undefined && hook.matcher && !matcherAccepts(hook.matcher, String(matchValue))) continue
    if (!hook.blockedReason && hook.handler.if !== undefined) {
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
    if (session.launchConfig?.codexHookProtocol !== 1) {
      const reason = 'Hooks require a trusted protocol-v1 client'
      if (event === 'PostToolUse' || event === 'PostToolUseFailure') return { overwriteResult: reason }
      if (event === 'PreToolUse') return { decision: 'deny', reason }
      return { terminationBehavior: 'terminate' }
    }
    const previous = runningOnce.get(hook)
    if (hook.handler.once && previous) {
      await previous
      if (version !== (policyVersions.get(session) ?? 0)) {
        const reason = 'Hook policy changed; retry the call'
        if (event === 'PreToolUse') return { decision: 'deny', reason }
        if (event === 'PostToolUse' || event === 'PostToolUseFailure') return { overwriteResult: reason }
        return { terminationBehavior: 'terminate' }
      }
      if (executedOnce.has(hook)) continue
    }
    const execution = dispatchHook(session.id, hook.id, payload, () => session.ws, session.tokenId, {
      cwd: session.cwd,
    })
      .then((result) => {
        if (hook.handler.once && result.outcome === 'success' && version === (policyVersions.get(session) ?? 0))
          executedOnce.add(hook)
        return result
      })
      .finally(() => runningOnce.delete(hook))
    if (hook.handler.once) runningOnce.set(hook, execution)
    const result = await execution
    if (
      version !== (policyVersions.get(session) ?? 0) ||
      callIdentity !== JSON.stringify([conversation, call.id, call.name, call.args])
    ) {
      const reason = 'Hook policy or tool call changed while awaiting the client; retry the tool call'
      if (event === 'PreToolUse') return { decision: 'deny', reason }
      if (event === 'PostToolUse' || event === 'PostToolUseFailure') return { overwriteResult: reason }
      return { terminationBehavior: 'terminate' }
    }
    if (event === 'StopFailure') continue // output and exit code are ignored, as in Claude Code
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
          answer.decision = 'force_ask'
          answer.reason = reason
        }
        // As in Codex, transformations cannot bypass guards which have already
        // evaluated the original arguments. Ask the model to make a new call.
        if (specific.updatedInput !== undefined) {
          answer.decision = 'deny'
          answer.reason = 'Hook argument transformations are unavailable in Antigravity; retry as a new tool call'
        }
      }
    } else if (
      (event === 'PostToolUse' || event === 'PostToolUseFailure') &&
      (blocked || result.outcome !== 'success')
    ) {
      answer.overwriteResult = `Tool already executed; result withheld by hook: ${reason}`
      answer.resultWithheld = true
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
    if (specific.updatedMCPToolOutput !== undefined && !answer.resultWithheld)
      answer.overwriteResult =
        typeof specific.updatedMCPToolOutput === 'string'
          ? specific.updatedMCPToolOutput
          : JSON.stringify(specific.updatedMCPToolOutput)
  }
  delete answer.resultWithheld
  if (end && answer.decision !== 'continue') prompts.delete(conversation)
  if (contexts.length) {
    const text = contexts.join('\n\n')
    if (event === 'SessionStart' || event === 'UserPromptSubmit')
      answer.injectSteps = [{ systemMessage: { systemMessage: text } }]
    else pending.set(conversation, [...(pending.get(conversation) ?? []), text])
  }
  update?.accepted()
  return answer
}

/** The Bridge tool gate always wins over a user allow; a user deny/ask wins
 * over Bridge's automatic approval. A continuing Stop must not finish a turn. */
export async function withAntigravityUserHooks(
  session: PtySession,
  event: string,
  payload: Record<string, unknown>,
  native: (payload: Record<string, unknown>) => object | undefined | Promise<object | undefined>,
): Promise<object | undefined> {
  if (event === 'PreToolUse') {
    const gate = await native(payload)
    if (record(gate) && gate.decision === 'deny') return gate
    const user = await antigravityUserHooks(session, event, payload)
    const answer = { ...gate, ...user }
    observeAntigravitySubagents(session, event, payload, answer)
    return answer
  }
  if (event === 'Stop') {
    const user = await antigravityUserHooks(session, event, payload)
    if (user.decision === 'continue') return user
    return { ...(await native(payload)), ...user }
  }
  const base = await native(payload)
  const answer = { ...base, ...(await antigravityUserHooks(session, event, payload)) }
  observeAntigravitySubagents(session, event, payload, answer)
  // Status stdout is rendered below the native footer; an absent answer must
  // remain absent rather than printing an empty JSON object into that frame.
  return Object.keys(answer).length ? answer : undefined
}
