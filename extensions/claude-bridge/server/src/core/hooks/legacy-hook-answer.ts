import type { HookExecutionResult } from './types'

/** For sessions created before the command relay, whose CLI posts to Bridge
 *  itself. It takes a 2xx JSON body of the HookOutput shape and applies it, and
 *  prints plain text as a system message; any other status is a hook error. */
export function legacyHookAnswer(result: HookExecutionResult): object {
  // Exit 2 must win over stdout JSON, matching native command hooks.
  if (result.exitCode === 2)
    return {
      continue: false,
      stopReason: result.stderr || result.stdout || 'Hook blocked',
      decision: 'block',
    }
  if (result.jsonOutput) return result.jsonOutput
  if (result.outcome === 'success')
    return { continue: true, suppressOutput: !result.stdout, systemMessage: result.stdout || undefined }
  // Error / timeout / cancelled
  return { continue: true, systemMessage: `Hook error (${result.outcome}): ${result.stderr || result.stdout}` }
}
