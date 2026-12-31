import { SESSION_STARTUP_MS } from '../pty/session-startup'
import { sessionOnce } from './session-once'
// Lifecycle events Bridge observes itself for an engine without the native
// callback (hook-capabilities.ts: mode 'bridge'). The driver reports what it
// saw; the map, not the driver, decides which declarations run here. A native
// declaration never has `bridgeHook`, so reporting an event is always safe:
// on an engine with the callback the report runs nothing.
import { isRecord as record } from '../utils/is-record'
import type { PtySession } from '../types/pty'
import { typedPrompt } from './hook-context'
import { takeWake } from './hook-wake'
import {
  basePayload,
  bridgeHooks,
  hookJsonOutput as jsonOutput,
  noticeHookFailure as noticeFailure,
  runBridgeHook as run,
} from './bridge-hook-run'
import type { HookInputPayload, RegisteredHook } from './types'
import { stopFailureInput, type TurnEndHook } from './turn-end'

export { reportMissingStartupFile } from './bridge-hook-run'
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
  // A complete assistant message left for the page (message-display.ts). No matcher.
  | { event: 'MessageDisplay'; turnId?: string; messageId: string; text: string }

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
function eventInput(observed: ObservedLifecycle, woken: boolean): Record<string, unknown> {
  switch (observed.event) {
    case 'SessionStart':
      return { source: observed.source }
    case 'StopFailure':
      return stopFailureInput(observed)
    case 'Stop':
      return { stop_hook_active: woken }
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
    case 'MessageDisplay':
      return {
        ...(observed.turnId ? { turn_id: observed.turnId } : {}),
        message_id: observed.messageId,
        index: 0,
        final: true,
        delta: observed.text,
      }
  }
}

// Reserve once handlers before the first await, including simultaneous child notifications.
const observedOnce = new WeakSet<RegisteredHook>()

// A new start replaces even an unfinished one. Only a turn accepted by
// the engine consumes its context. Commands and blocked prompts do not.
const starts = new WeakMap<PtySession, Promise<string[]>>()

export async function pendingStart(session: PtySession): Promise<{ context: string[]; delivered(): void } | undefined> {
  const start = starts.get(session)
  if (!start) return
  const context = await start
  if (starts.get(session) !== start) return pendingStart(session)
  return {
    context,
    delivered: () => {
      if (starts.get(session) === start) starts.delete(session)
    },
  }
}

/** Observations never block the event. SessionStart can add context to the
 * next turn, MessageDisplay can replace the displayed text. */
export function runObservedLifecycle(
  session: PtySession,
  observed: ObservedLifecycle | null,
  display?: (text: string) => void,
): Promise<void> {
  if (!observed) return Promise.resolve()
  const woken = (observed.event === 'Stop' || observed.event === 'StopFailure') && takeWake(session)
  const hooks = bridgeHooks(session, observed.event, matchValue(observed))
  if (observed.event === 'SessionStart') starts.delete(session)
  if (!hooks.length) return Promise.resolve()
  const payload: HookInputPayload = { ...basePayload(session, observed.event), ...eventInput(observed, woken) }
  const answers = Promise.all(
    hooks.map(async (hook) => {
      if (sessionOnce(hook)) {
        if (observedOnce.has(hook)) return
        observedOnce.add(hook)
      }
      const budget = observed.event === 'SessionStart' ? SESSION_STARTUP_MS : undefined
      const result = await run(session, hook, payload, budget)
      if (result.outcome !== 'success' || result.exitCode !== 0) observedOnce.delete(hook)
      noticeFailure(session, hook, result)
      if (result.outcome !== 'success' || result.exitCode !== 0) return
      if (observed.event === 'SessionStart') return hookContext(result, hook)
      if (observed.event !== 'MessageDisplay' || !display) return
      const output = jsonOutput(result)?.hookSpecificOutput
      if (!record(output) || (output.hookEventName && output.hookEventName !== observed.event)) return
      const text = output.displayContent
      if (typeof text === 'string' && text.length <= 256 * 1024) return text
    }),
  )
  if (observed.event === 'SessionStart') {
    starts.set(
      session,
      answers.then((results) => results.filter((text): text is string => !!text)),
    )
  }
  return answers.then((results) => {
    // Declaration order, regardless of the order in which handlers finish.
    const text = results.find((result) => result !== undefined)
    if (observed.event === 'MessageDisplay' && text !== undefined) display?.(text)
  })
}

export interface PromptSubmitOutcome {
  /** Why a hook blocked the prompt; it is not sent. */
  blocked?: string
  /** What the hooks add to the model's context with this prompt. */
  context: string[]
}

/** UserPromptSubmit run by Bridge before it hands the prompt to the engine,
 *  with Claude Code's outcome: exit 2, `decision: "block"` or `continue: false`
 *  block the prompt (stderr or the reason says why); additionalContext, or the
 *  plain stdout of a successful command, goes to the model with the prompt. */
export async function runPromptSubmit(session: PtySession, prompt: string): Promise<PromptSubmitOutcome> {
  const hooks = bridgeHooks(session, 'UserPromptSubmit', '')
  if (!hooks.length) return { context: [] }
  return runPromptHooks(session, hooks, { ...basePayload(session, 'UserPromptSubmit'), prompt: typedPrompt(prompt) })
}

/** Only a matching hook delays delivery. The matcher sees only the command name. */
export function runPromptExpansion(
  session: PtySession,
  prompt: string,
  command: { commandName: string; commandArgs: string; commandSource: string },
): Promise<PromptSubmitOutcome> | undefined {
  const hooks = bridgeHooks(session, 'UserPromptExpansion', command.commandName)
  if (!hooks.length) return
  return runPromptHooks(session, hooks, {
    ...basePayload(session, 'UserPromptExpansion'),
    expansion_type: 'slash_command',
    command_name: command.commandName,
    command_args: command.commandArgs,
    command_source: command.commandSource,
    prompt,
  })
}

async function runPromptHooks(
  session: PtySession,
  hooks: RegisteredHook[],
  payload: HookInputPayload,
): Promise<PromptSubmitOutcome> {
  const outcome: PromptSubmitOutcome = { context: [] }
  for (const hook of hooks) {
    if (sessionOnce(hook)) {
      if (observedOnce.has(hook)) continue
      observedOnce.add(hook)
    }
    const result = await run(session, hook, payload)
    if (result.outcome !== 'success' || result.exitCode !== 0) observedOnce.delete(hook)
    const data = jsonOutput(result)
    if (result.exitCode === 2 || data?.decision === 'block' || data?.continue === false) {
      outcome.blocked = String(data?.reason || data?.stopReason || result.stderr.trim() || 'It gave no reason.')
      return outcome
    }
    noticeFailure(session, hook, result)
    if (result.outcome !== 'success' || result.exitCode !== 0) continue
    const context = hookContext(result, hook, data)
    if (context) outcome.context.push(context)
  }
  return outcome
}

function hookContext(result: Awaited<ReturnType<typeof run>>, hook: RegisteredHook, data = jsonOutput(result)) {
  const specific = record(data?.hookSpecificOutput) ? data.hookSpecificOutput : {}
  if (hook.event === 'SessionStart' && specific.hookEventName && specific.hookEventName !== hook.event) return
  const context = specific.additionalContext
  if (typeof context === 'string' && context.trim()) return context
  if (!data && (hook.event === 'SessionStart' || hook.event === 'UserPromptSubmit')) return result.stdout.trim()
}
