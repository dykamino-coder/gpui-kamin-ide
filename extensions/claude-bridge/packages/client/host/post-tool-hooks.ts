// PostToolUse on this machine, before a Bridge tool's result leaves it (PP-1).
// The server names the hooks that apply (`mcp:call` `postHooks`); they run here
// in order, each on the result the previous one left, and the result that is
// sent is the one they let through. The answer lists the hooks that ran, so no
// engine runs them again.
import {
  applyPostDecision, foldDecisions, parseHookDecision,
  type HookDecision, type HookOutcome, type PostHookCall, type PostHookRun,
} from '@kamin/bridge-contracts/hook-decision'
import type { CallOutput, McpCallCtx } from './mcp-pipeline-types.js'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Runs one `hook:execute` frame on this host. */
type PostHookRunner = NonNullable<McpCallCtx['runHook']>

/** A running call's output tail while a hook has still to check it: the
 *  command report sends tails to the server, so the raw output stays here. */
export const WITHHELD_OUTPUT: CallOutput = {
  push() {},
  last: () => 'Output withheld until the workspace hook has checked it.',
}

export async function runPostToolHooks(
  run: PostHookRunner,
  hooks: readonly PostHookCall[],
  call: { requestId: string; toolName: string; input: Record<string, unknown>; cwd: string | undefined },
  result: unknown,
): Promise<{ result: unknown; ran: PostHookRun[]; replaced?: boolean }> {
  const failed = (result as { isError?: unknown } | null)?.isError === true
  const event = failed ? 'PostToolUseFailure' : 'PostToolUse'
  const ran: PostHookRun[] = []
  const decisions: { decision: HookDecision; required: boolean }[] = []
  let current = result
  for (const hook of hooks) {
    if (hook.event !== event) continue
    const payload = {
      ...hook.payload,
      hook_event_name: event,
      tool_use_id: call.requestId,
      tool_input: call.input,
      ...(call.cwd && !hook.payload.cwd ? { cwd: call.cwd } : {}),
      ...(failed ? { error: current } : { tool_response: current }),
    }
    const started = Date.now()
    let outcome: HookOutcome & { durationMs?: number }
    try {
      outcome = await run({
        type: 'hook:execute', requestId: `${call.requestId}:${hook.hookId}`, hookId: hook.hookId, event, ...(hook.engine ? { engine: hook.engine } : {}),
        command: hook.command, args: hook.args, shell: hook.shell, pluginId: hook.pluginId,
        ...(hook.codexToolHook ? { codexToolHook: hook.codexToolHook } : {}),
        cwd: payload.cwd, env: { CLAUDE_BRIDGE_HOOK: '1' }, payload, timeoutMs: hook.timeoutMs,
      })
    } catch (error) {
      outcome = { stdout: '', stderr: errorText(error), exitCode: 1, outcome: 'error' }
    }
    const decision = parseHookDecision(event, outcome)
    ran.push({
      hookId: hook.hookId, outcome: outcome.outcome, exitCode: outcome.exitCode, durationMs: outcome.durationMs ?? Date.now() - started,
      ...(decision.failed && outcome.outcome === 'success' && outcome.exitCode === 0 ? { invalid: true as const } : {}),
    })
    decisions.push({ decision, required: hook.required })
    // A denial or a required hook that could not check the result ends the chain: nothing raw goes on.
    if (decision.verdict === 'deny' || (decision.failed && hook.required)) break
    if (decision.updatedOutput !== undefined) current = applyPostDecision(current, { verdict: 'pass', updatedOutput: decision.updatedOutput }, String)
  }
  if (!ran.length) return { result, ran }
  const folded = foldDecisions(decisions)
  const refusal = (reason: string | undefined) =>
    `${event} (${call.toolName}): ${reason ?? 'blocked by the hook'}. Tool already ran; its result was withheld.`
  // Replacements were applied in order above; what is left is the verdict and the context.
  return {
    result: applyPostDecision(current, { ...folded, updatedOutput: undefined }, refusal),
    ran,
    replaced: decisions.some(({ decision }) => decision.updatedOutput !== undefined),
  }
}
