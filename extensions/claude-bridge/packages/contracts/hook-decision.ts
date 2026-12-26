// One reading of a hook's answer for every engine (Claude Code's hook output:
// exit code, `continue`, `decision`, `hookSpecificOutput`). Each engine's
// adapter turns the decision into what that engine can do; none parses hook
// output on its own.

/** What a finished hook process reported. */
export interface HookOutcome {
  stdout: string
  stderr: string
  exitCode: number
  outcome: 'success' | 'error' | 'timeout' | 'cancelled'
  jsonOutput?: Record<string, unknown>
}

export interface HookDecision {
  verdict: 'pass' | 'deny' | 'ask'
  reason?: string
  /** PreToolUse: the arguments the tool runs with instead. */
  updatedInput?: Record<string, unknown>
  /** PostToolUse: the result the model receives instead (`updatedToolOutput`, or `updatedMCPToolOutput`). */
  updatedOutput?: unknown
  additionalContext?: string
  /** The hook gave no decision (failed, timed out, invalid output): never a pass for a required hook. */
  failed?: string
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)

export function parseHookDecision(event: string, result: HookOutcome): HookDecision {
  if (result.exitCode === 2) return { verdict: 'deny', reason: text(result.stderr.trim()) ?? 'blocked by the hook' }
  if (result.outcome !== 'success' || result.exitCode !== 0)
    return { verdict: 'pass', failed: `the hook failed (${result.outcome})` }
  let output: unknown = result.jsonOutput
  const stdout = typeof result.stdout === 'string' ? result.stdout.trim() : ''
  if (!output && stdout.startsWith('{')) {
    try {
      output = JSON.parse(stdout)
    } catch {
      return { verdict: 'pass', failed: 'invalid hook output' }
    }
  }
  if (!output) return { verdict: 'pass' }
  const fields = record(output)
  const detail = record(fields?.hookSpecificOutput)
  if (!fields || (fields.hookSpecificOutput !== undefined && !detail))
    return { verdict: 'pass', failed: 'invalid hook output' }
  if (fields.continue !== undefined && typeof fields.continue !== 'boolean')
    return { verdict: 'pass', failed: 'invalid continuation decision' }
  if (detail?.hookEventName !== undefined && detail.hookEventName !== event)
    return { verdict: 'pass', failed: 'unexpected hook event' }
  const decision: HookDecision = { verdict: 'pass' }
  const permission = detail?.permissionDecision
  if (fields.continue === false || fields.decision === 'block' || permission === 'deny') decision.verdict = 'deny'
  else if (permission === 'ask') decision.verdict = 'ask'
  else if (
    (permission !== undefined && permission !== 'allow') ||
    (fields.decision !== undefined && fields.decision !== 'approve')
  )
    return { verdict: 'pass', failed: 'unknown hook decision' }
  const reason = text(detail?.permissionDecisionReason) ?? text(fields.reason) ?? text(fields.stopReason)
  if (reason) decision.reason = reason
  if (detail?.updatedInput !== undefined) {
    const input = record(detail.updatedInput)
    if (!input) return { verdict: 'pass', failed: 'invalid updatedInput' }
    decision.updatedInput = input
  }
  const updated = detail?.updatedToolOutput !== undefined ? detail.updatedToolOutput : detail?.updatedMCPToolOutput
  if (updated !== undefined) decision.updatedOutput = updated
  const context = text(detail?.additionalContext) ?? text(fields.systemMessage)
  if (context) decision.additionalContext = context
  return decision
}

const RANK = { pass: 0, ask: 1, deny: 2 } as const

/** Hooks of one event, in order: deny over ask over pass; each later change
 *  applies to the earlier one's result; a required hook's failure denies. */
export function foldDecisions(decisions: readonly { decision: HookDecision; required: boolean }[]): HookDecision {
  const out: HookDecision = { verdict: 'pass' }
  const contexts: string[] = []
  for (const { decision, required } of decisions) {
    if (decision.failed && required) return { verdict: 'deny', reason: decision.failed, failed: decision.failed }
    if (RANK[decision.verdict] > RANK[out.verdict]) {
      out.verdict = decision.verdict
      if (decision.reason) out.reason = decision.reason
    }
    if (decision.updatedInput) out.updatedInput = decision.updatedInput
    if (decision.updatedOutput !== undefined) out.updatedOutput = decision.updatedOutput
    if (decision.additionalContext) contexts.push(decision.additionalContext)
  }
  if (contexts.length) out.additionalContext = contexts.join('\n\n')
  return out
}

/** A PostToolUse or PostToolUseFailure hook the server hands to the client
 *  with `mcp:call`: the client runs it on the result before the result leaves
 *  the machine (`hook:execute` fields; the payload lacks the result). */
export interface PostHookCall {
  hookId: string
  /** The engine the plugin declares this hook for, when it is for that one only. */
  engine?: string
  event: 'PostToolUse' | 'PostToolUseFailure'
  command: string
  args?: string[]
  shell?: string
  pluginId?: string
  codexToolHook?: Record<string, unknown>
  timeoutMs: number
  /** A failure (crash, timeout, invalid output) withholds the result. */
  required: boolean
  payload: Record<string, unknown>
}

// The client's report of each post hook it ran is a client frame: the packed client library carries no contracts.
export type { PostHookRun } from '@kamin/bridge-client/protocol'

/** A tool result as the model sees it: an MCP result as it is, anything else as text. */
export function asToolResult(output: unknown): Record<string, unknown> {
  const value = record(output)
  if (value && Array.isArray(value.content)) return value
  return { content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }] }
}

/** The result after a folded post-hook decision: withheld on a denial, replaced
 *  by the hook's output, with any hook context as a last text block. */
export function applyPostDecision(
  result: unknown,
  decision: HookDecision,
  refusal: (reason: string | undefined) => string,
  context: readonly (string | undefined)[] = [],
): unknown {
  if (decision.verdict === 'deny') return { isError: true, content: [{ type: 'text', text: refusal(decision.reason) }] }
  const notes = [...context, decision.additionalContext].filter(Boolean)
  if (decision.updatedOutput === undefined && !notes.length) return result
  const output = decision.updatedOutput !== undefined ? asToolResult(decision.updatedOutput) : record(result)
  if (!notes.length || !Array.isArray(output?.content)) return output
  return { ...output, content: [...output.content, { type: 'text', text: `Hook context: ${notes.join('\n\n')}` }] }
}
