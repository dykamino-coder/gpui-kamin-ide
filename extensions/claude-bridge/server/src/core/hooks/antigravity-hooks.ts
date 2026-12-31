import { SESSION_STARTUP_MS } from '../pty/session-startup'
import { sessionOnce } from './session-once'
import { callHook } from './background-hooks'
import { takeWake } from './hook-wake'
import { reportMissingStartupFile } from './bridge-lifecycle'
import { mergeClientHooks } from './source-merger'
import { listSession, registerSessionHooks, removeSessionHooks } from './registry'
import { callNames, matcherAccepts, BRIDGE_TOOL_PREFIX } from './tool-names'
import { relayCondition } from './hook-condition'
import { antigravityToolRules } from './antigravity-rules'
import { userConfigSnapshot, type UserConfigRoots } from '../pty/user-config-snapshot'
import type { PtySession } from '../types/pty'
import type { HookEvent, HookInputPayload, HookExecutionResult } from './types'
import { hookBlockedReason, hookCapability, runsInBackground, selectEngineHooks } from './hook-capabilities'
import { queueHookNotices, flushHookNotices } from './hook-notices'
import { stopped } from './antigravity-stopped-event'
import { peekInstructionUpdate } from '../pty/instruction-note'
import { antigravityTurnEnd, stopFailureInput, type TurnEndHook } from './turn-end'
import { basePayload } from './bridge-hook-run'
import { noticeEndedPrompt, noticeStoppedCall } from './stopped-call-notice'
import { typedPrompt } from './hook-context'
import { parseHookDecision } from '@kamin/bridge-contracts/hook-decision'
import { ranForCall, withClientGaps } from './client-post-hooks'

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const configurationErrors = new WeakMap<PtySession, string>()
const executedOnce = new WeakSet<object>()
const policyVersions = new WeakMap<PtySession, number>()
const pendingPolicies = new WeakMap<PtySession, string>()
const runningOnce = new WeakMap<object, Promise<HookExecutionResult>>()
const toolPolicies = new WeakMap<PtySession, Map<string, number>>()

/** Changes whenever the chat's hooks do: an answer the person gave is for the hooks it was asked under. */
export const antigravityHookPolicy = (session: PtySession) => policyVersions.get(session) ?? 0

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
    queueHookNotices(session.id, 'antigravity', withClientGaps('antigravity', merged, session, session.id))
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
      hook.codexToolHook = true
      if (consumed.has(identity(hook))) executedOnce.add(hook)
    }
  } catch (error) {
    configurationErrors.set(session, error instanceof Error ? error.message : String(error))
    throw error
  }
}

const promptKeys = new WeakMap<PtySession, Map<string, string>>()
// PostToolUse has no injectSteps field in agy: keep the tool result, deliver context at the next invocation.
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

// agy can keep the process alive across a change of conversation or a
// compaction. Use its SessionStart when present, otherwise the next model call.
type Restart = 'compact' | 'resume' | 'clear'
const restarts = new WeakMap<PtySession, { conversation: string; source: Restart }>()

export function restartAntigravityHooks(session: PtySession, conversation: string, source: Restart): void {
  restarts.set(session, { conversation, source })
}

/** Aggregate all declarations once behind the fixed, session-authenticated relay.
 * No user command or hook id is ever written to the account's shared hooks.json. */
export async function antigravityUserHooks(
  session: PtySession,
  nativeEvent: string,
  native: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const restart = restarts.get(session)
  if (
    restart &&
    (nativeEvent === 'PreInvocation' || nativeEvent === 'SessionStart') &&
    restart.conversation === (native.conversationId ?? native.conversation_id)
  ) {
    restarts.delete(session)
    if (nativeEvent === 'SessionStart') return runHooks(session, nativeEvent, native, restart.source)
    // Leave the context for the same conversation's PreInvocation, just
    // like PostToolUse. Use the native adapter for matchers, once and policy.
    await runHooks(session, 'SessionStart', native, restart.source, true)
  }
  return runHooks(session, nativeEvent, native)
}

async function runHooks(
  session: PtySession,
  nativeEvent: string,
  native: Record<string, unknown>,
  source?: Restart,
  defer = false,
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
  const woken = end !== null && takeWake(session)
  const transcript = native.transcript_path ?? native.transcriptPath
  let payload: HookInputPayload = {
    ...basePayload(session, event, native.conversationId),
    transcript_path: typeof transcript === 'string' ? transcript : undefined,
    permission_mode: session.launchConfig?.permissionMode ?? 'default',
    ...(event === 'SessionStart'
      ? { source: source ?? (session.launchConfig?.resumeConversationId ? 'resume' : 'startup') }
      : {}),
    ...(event === 'UserPromptSubmit' ? { prompt: typedPrompt(String(native.lastUserInput ?? '')) } : {}),
    ...(event === 'Stop' ? { stop_hook_active: woken || native.continuationActive === true } : {}),
    ...(event === 'PostToolUse' ? { tool_response: native.result } : {}),
    ...(rawName ? { tool_name: toolName, tool_input: call.args, tool_use_id: call.id } : {}),
    ...(end?.event === 'StopFailure' ? stopFailureInput(end) : native.error ? { error: native.error } : {}),
  }
  const answer: Record<string, unknown> = {}
  const contexts: string[] = [...queued]
  const update =
    event === 'UserPromptSubmit'
      ? peekInstructionUpdate(session, typeof native.lastUserInput === 'string' ? native.lastUserInput : '')
      : null
  if (update) contexts.push(update.text) // Deliver updated instructions with the hook context.
  if (nativeEvent === 'PostToolUse' && rawName.startsWith('mcp_bridge_'))
    contexts.push(...antigravityToolRules(session.settingsDir, session.cwd, bareName, call.args, native.result))
  const deadline = defer ? Date.now() + SESSION_STARTUP_MS : undefined
  for (const hook of listSession(session.id)) {
    if (!hook.antigravityHook || hook.event !== event) continue
    const toolEvent = event === 'PreToolUse' || event === 'PostToolUse' || event === 'PostToolUseFailure'
    if (toolEvent && !callNames(rawName, bareName).some((name) => matcherAccepts(hook.matcher, name))) continue
    const matchValue = event === 'SessionStart' ? payload.source : end?.event === 'StopFailure' ? end.error : undefined
    if (matchValue !== undefined && hook.matcher && !matcherAccepts(hook.matcher, String(matchValue))) continue
    if (!hook.blockedReason && hook.handler.if !== undefined) {
      if (!toolEvent) continue
      if (
        !relayCondition(hook.handler.if, bareName, callNames(rawName, bareName), call.args, {
          cwd: session.cwd,
          home: session.host?.home,
          bashHome: session.host?.home,
        })
      )
        continue
    }
    if ((sessionOnce(hook) && executedOnce.has(hook)) || ranForCall(session.id, hook, rawName, call.args)) continue
    if (session.launchConfig?.codexHookProtocol !== 1) {
      if (runsInBackground(hook.handler)) continue
      return stopped(event, 'Hooks require a trusted protocol-v1 client')
    }
    const previous = runningOnce.get(hook)
    if (sessionOnce(hook) && previous) {
      await previous
      if (version !== (policyVersions.get(session) ?? 0)) return stopped(event, 'Hook policy changed; retry the call')
      if (executedOnce.has(hook)) continue
    }
    const remaining = deadline === undefined ? undefined : deadline - Date.now()
    if (remaining !== undefined && remaining <= 0) break
    const execution = callHook(
      session.id,
      hook.id,
      payload,
      () => session.ws,
      session.tokenId,
      {
        cwd: session.cwd,
      },
      { timeoutMs: remaining },
    )
      .then((result) => {
        if (sessionOnce(hook) && result.outcome === 'success' && version === (policyVersions.get(session) ?? 0))
          executedOnce.add(hook)
        return result
      })
      .finally(() => runningOnce.delete(hook))
    if (sessionOnce(hook)) runningOnce.set(hook, execution)
    const result = await execution
    if (
      version !== (policyVersions.get(session) ?? 0) ||
      callIdentity !== JSON.stringify([conversation, call.id, call.name, call.args])
    )
      return stopped(event, 'Hook policy or tool call changed while awaiting the client; retry the tool call')
    if (event === 'StopFailure') continue // output and exit code are ignored, as in Claude Code
    if (event === 'SessionStart') reportMissingStartupFile(session, hook, result)
    const decision = parseHookDecision(event, result) // the shared reading; what follows is agy's adapter
    if (decision.failed && toolEvent) noticeStoppedCall(session, hook, result)
    const blocked = decision.verdict === 'deny'
    const reason = decision.reason ?? (result.stderr || 'Hook blocked')
    if (event === 'PreToolUse') {
      if (blocked || decision.failed) {
        answer.decision = 'deny'
        answer.reason = blocked ? reason : `Hook failed: ${result.stderr || decision.failed}`
      } else if (answer.decision !== 'deny') {
        if (decision.verdict === 'ask') Object.assign(answer, { decision: 'force_ask', reason })
        // Until agy is seen applying updatedInput to an MCP call (live), a changed call is a new call.
        if (decision.updatedInput)
          Object.assign(answer, {
            decision: 'deny',
            reason: 'Hook argument transformations are unavailable in Antigravity; retry as a new tool call',
          })
      }
    } else if ((event === 'PostToolUse' || event === 'PostToolUseFailure') && (blocked || decision.failed)) {
      answer.overwriteResult = `Tool already executed; result withheld by hook: ${reason}`
      break
    } else if (event === 'Stop' && blocked) {
      answer.decision = 'continue'
      answer.reason = reason
    } else if (event === 'UserPromptSubmit' && blocked) {
      if (answer.terminationBehavior !== 'terminate') noticeEndedPrompt(session, hook, reason)
      Object.assign(answer, stopped(event, reason))
      prompts.delete(conversation) // the same text sent again is a new message: its hooks run again
    }
    if (decision.additionalContext) contexts.push(decision.additionalContext)
    else if (
      (event === 'SessionStart' || event === 'UserPromptSubmit') &&
      result.exitCode === 0 &&
      result.stdout.trim() &&
      Object.keys(output(result)).length === 0
    )
      contexts.push(result.stdout)
    const updated = decision.updatedOutput
    if (updated !== undefined) {
      answer.overwriteResult = typeof updated === 'string' ? updated : JSON.stringify(updated)
      payload = { ...payload, [event === 'PostToolUse' ? 'tool_response' : 'error']: answer.overwriteResult }
    }
  }
  if (end && answer.decision !== 'continue') prompts.delete(conversation)
  if (contexts.length) {
    const text = contexts.join('\n\n')
    if (!defer && (event === 'SessionStart' || event === 'UserPromptSubmit'))
      answer.injectSteps = [{ systemMessage: { systemMessage: text } }]
    else pending.set(conversation, [...(pending.get(conversation) ?? []), text])
  }
  update?.accepted()
  return answer
}
