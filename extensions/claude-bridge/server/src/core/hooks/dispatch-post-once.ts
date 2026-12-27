import { dispatchHook } from './dispatcher'
import { getHook } from './registry'
import { sessionOnce } from './session-once'
import { postTaken, startPost } from './post-once'
import type { HookExecutionResult } from './types'

export async function dispatchWithPostOnce(...call: Parameters<typeof dispatchHook>): Promise<HookExecutionResult> {
  const hook = getHook(call[0], call[1])
  if (!hook || !sessionOnce(hook) || (hook.event !== 'PostToolUse' && hook.event !== 'PostToolUseFailure'))
    return dispatchHook(...call)
  if (postTaken(hook)) return { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 }
  const finish = startPost(hook)
  let started = false
  try {
    const result = await dispatchHook(...call)
    started = result.outcome === 'success' || result.receipt === 'acknowledged'
    return result
  } finally {
    finish(started)
  }
}
