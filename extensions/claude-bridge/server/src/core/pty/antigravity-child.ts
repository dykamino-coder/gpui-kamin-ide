import { withoutStepTimes } from './antigravity-step-times'

/** The same receipt appears in PostToolUse.result and in the GENERIC step. */
export function createdChild(result: unknown): string | undefined {
  if (typeof result !== 'string') return
  return /^Created the following subagent:\r?\n\{\s*"conversationId":\s*"([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})"/.exec(
    withoutStepTimes(result),
  )?.[1]
}
