// Lifecycle events Bridge observes itself for an engine without the native
// callback (hook-capabilities.ts: mode 'bridge'). The driver reports what it
// saw; the map, not the driver, decides which declarations run here. A native
// declaration never has `bridgeHook`, so reporting an event is always safe:
// on an engine with the callback the report runs nothing.
import type { PtySession } from '../types/pty'
import { nativeConversationIdentity } from '../pty/session-conversation-identity'
import { listSession, registeredBy } from './registry'
import { dispatchHook } from './dispatcher'
import { flushHookNotices, queueHookExecutionNotice } from './hook-notices'
import { matcherAccepts } from './tool-names'
import type { HookExecutionResult, HookInputPayload, RegisteredHook } from './types'
import { stopFailureInput, type TurnEndHook } from './turn-end'

export { turnEndHook } from './turn-end'

/** Claude Code's Notification types Bridge has a fact for. */
export type NotificationType = 'permission_prompt' | 'elicitation_dialog'

export type ObservedLifecycle =
  | { event: 'SessionStart'; source: 'startup' | 'resume' | 'clear' | 'compact' }
  | TurnEndHook
  // A compaction: before it (the chat's /compact, or the engine starting its
  // own) and after it (the engine's receipt). The matcher is the trigger.
  | { event: 'PreCompact' | 'PostCompact'; trigger: 'manual' | 'auto' }
  // A subagent the engine started, and its end. The matcher is its type.
  | { event: 'SubagentStart' | 'SubagentStop'; agentId: string; agentType: string; lastMessage?: string }
  | { event: 'TeammateIdle'; agentId: string; agentType: string; teammateName: string; teamName: string }
  // Bridge waits for the user. The matcher is the notification type.
  | { event: 'Notification'; notificationType: NotificationType; message: string }

/** The value a declaration's matcher is compared with (Claude Code's per-event matcher field). */
function matchValue(observed: ObservedLifecycle): string {
  switch (observed.event) {
    case 'SessionStart':
      return observed.source
    case 'StopFailure':
      return observed.error
    case 'PreCompact':
    case 'PostCompact':
      return observed.trigger
    case 'SubagentStart':
    case 'SubagentStop':
      return observed.agentType
    case 'Notification':
      return observed.notificationType
    default:
      return ''
  }
}

/** The event's own input fields, named as Claude Code names them. */
function eventInput(observed: ObservedLifecycle): Record<string, unknown> {
  switch (observed.event) {
    case 'SessionStart':
      return { source: observed.source }
    case 'StopFailure':
      return stopFailureInput(observed)
    case 'Stop':
      return { stop_hook_active: false }
    case 'PreCompact':
      return { trigger: observed.trigger, custom_instructions: '' }
    case 'PostCompact':
      return { trigger: observed.trigger }
    case 'SubagentStart':
      return { agent_id: observed.agentId, agent_type: observed.agentType }
    case 'SubagentStop':
      return {
        agent_id: observed.agentId,
        agent_type: observed.agentType,
        stop_hook_active: false,
        ...(observed.lastMessage ? { last_assistant_message: observed.lastMessage } : {}),
      }
    case 'TeammateIdle':
      return {
        agent_id: observed.agentId,
        agent_type: observed.agentType,
        teammate_name: observed.teammateName,
        team_name: observed.teamName,
      }
    case 'Notification':
      return { message: observed.message, notification_type: observed.notificationType }
  }
}

function bridgeHooks(session: PtySession, event: string, value: string): RegisteredHook[] {
  return listSession(session.id).filter(
    (hook) =>
      hook.bridgeHook && hook.event === event && registeredBy(session, hook) && matcherAccepts(hook.matcher, value),
  )
}

function basePayload(session: PtySession, event: string): HookInputPayload {
  return { hook_event_name: event, session_id: nativeConversationIdentity(session) ?? session.id, cwd: session.cwd }
}

async function run(session: PtySession, hook: RegisteredHook, payload: HookInputPayload): Promise<HookExecutionResult> {
  try {
    return await dispatchHook(session.id, hook.id, payload, () => session.ws, session.tokenId, { cwd: session.cwd })
  } catch (error) {
    return { stdout: '', stderr: String(error), exitCode: -1, outcome: 'error', durationMs: 0 }
  }
}

/** Report missing startup files consistently without copying a process dump into chat. */
export function reportMissingStartupFile(
  session: PtySession,
  hook: RegisteredHook | undefined,
  result: HookExecutionResult,
): boolean {
  if (hook?.event !== 'SessionStart' || result.outcome !== 'error' || result.exitCode === 2) return false
  if (
    !/\b(?:MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ENOENT)\b|no such file or directory|cannot find module/i.test(
      result.stderr,
    )
  )
    return false
  queueHookExecutionNotice(
    session.id,
    hook,
    'failed (error)',
    'A startup file or dependency was not found. Check the hook log for details',
  )
  flushHookNotices(session)
  return true
}

/** One notice per hook and kind of failure, flushed to the chat. */
function noticeFailure(session: PtySession, hook: RegisteredHook, result: HookExecutionResult): void {
  if (result.outcome === 'success' && result.exitCode === 0) return
  if (reportMissingStartupFile(session, hook, result)) return
  const unknown = result.receipt === 'unacknowledged'
  queueHookExecutionNotice(
    session.id,
    hook,
    unknown ? 'gave no execution receipt' : `failed (${result.outcome})`,
    unknown ? '' : `exit ${result.exitCode} ${result.stderr || result.stdout}`,
  )
  flushHookNotices(session)
}

// Reserve once handlers before the first await, including simultaneous child notifications.
const observedOnce = new WeakSet<RegisteredHook>()

/** A user command must not hold the turn or the start: runs in background,
 * settles once, and reports only a failure (one notice per hook and kind).
 * `null` is an observation that runs no hook (an interrupted turn). Decisions
 * of these events are not applied: Bridge observes them after the engine. */
export function runObservedLifecycle(session: PtySession, observed: ObservedLifecycle | null): Promise<void> {
  if (!observed) return Promise.resolve()
  const hooks = bridgeHooks(session, observed.event, matchValue(observed))
  if (!hooks.length) return Promise.resolve()
  const payload: HookInputPayload = { ...basePayload(session, observed.event), ...eventInput(observed) }
  return Promise.all(
    hooks.map(async (hook) => {
      if (hook.handler.once) {
        if (observedOnce.has(hook)) return
        observedOnce.add(hook)
      }
      const result = await run(session, hook, payload)
      if (result.outcome !== 'success' || result.exitCode !== 0) observedOnce.delete(hook)
      noticeFailure(session, hook, result)
    }),
  ).then(() => {})
}

export interface PromptSubmitOutcome {
  /** Why a hook blocked the prompt; it is not sent. */
  blocked?: string
  /** What the hooks add to the model's context with this prompt. */
  context: string[]
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function jsonOutput(result: HookExecutionResult): Record<string, unknown> | null {
  if (result.jsonOutput) return result.jsonOutput
  try {
    const parsed: unknown = JSON.parse(result.stdout)
    return record(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** UserPromptSubmit run by Bridge before it hands the prompt to the engine,
 *  with Claude Code's outcome: exit 2, `decision: "block"` or `continue: false`
 *  block the prompt (stderr or the reason says why); additionalContext, or the
 *  plain stdout of a successful command, goes to the model with the prompt. */
export async function runPromptSubmit(session: PtySession, prompt: string): Promise<PromptSubmitOutcome> {
  const outcome: PromptSubmitOutcome = { context: [] }
  const hooks = bridgeHooks(session, 'UserPromptSubmit', '')
  if (!hooks.length) return outcome
  const payload: HookInputPayload = { ...basePayload(session, 'UserPromptSubmit'), prompt }
  for (const hook of hooks) {
    const result = await run(session, hook, payload)
    const data = jsonOutput(result)
    const specific = record(data?.hookSpecificOutput) ? data.hookSpecificOutput : {}
    if (result.exitCode === 2 || data?.decision === 'block' || data?.continue === false) {
      outcome.blocked = String(data?.reason ?? data?.stopReason ?? (result.stderr.trim() || 'blocked by a hook'))
      return outcome
    }
    noticeFailure(session, hook, result)
    if (result.outcome !== 'success' || result.exitCode !== 0) continue
    const context = specific.additionalContext
    if (typeof context === 'string' && context.trim()) outcome.context.push(context)
    else if (!data && result.stdout.trim()) outcome.context.push(result.stdout.trim())
  }
  return outcome
}
