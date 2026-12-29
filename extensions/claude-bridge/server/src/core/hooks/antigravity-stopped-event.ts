import type { HookEvent } from './types'

/** agy's answer for an event that does not go on without its hooks. */
export function stopped(event: HookEvent, reason: string): Record<string, unknown> {
  if (event === 'PreToolUse') return { decision: 'deny', reason }
  if (event === 'PostToolUse' || event === 'PostToolUseFailure') return { overwriteResult: reason }
  return { terminationBehavior: 'terminate' }
}
