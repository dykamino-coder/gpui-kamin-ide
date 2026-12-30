// Server-side dispatcher: receives a webhook from CLI on
// /api/hooks/<sessionId>/<event>/<hookId>, looks up the original handler
// and routes execution per its effectiveHost.
//
//   local  → forward via WS to the VSIX bridge host, await response
//   server → spawn child_process inside the bridge container
//   http   → forward as-is to user's URL (rare; usually pre-resolved)

import { spawn } from 'node:child_process'
import { collectHookResult } from '@kamin/bridge-host/hook-process'
import { dispatchHttp } from './dispatch-http'
import { getHook } from './registry'
import type { HookExecutionResult, HookInputPayload, RegisteredHook } from './types'
import { debugLog } from '../logging'
import { appendExecution } from './audit-log'
import { payloadForHook } from './tool-names'
import { conditionHolds } from './hook-condition'
import type { PathRuleContext } from './path-rule'
import {
  absentClientReported,
  reattachGivenUp,
  openClientWs,
  waitForReattach,
  type ClientWsSource,
} from './reattach-wait'
export { LOCAL_HOOK_CLIENT_WAIT_MS, type ClientWsSource } from './reattach-wait'

// Match Claude Code's DEFAULT_HTTP_HOOK_TIMEOUT_MS = 10 * 60 * 1000.
// Long-running hooks (formatters, test runners) need this room.
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
export { HOOK_OUTPUT_DRAIN_MS } from '@kamin/bridge-host/hook-process'
import { dispatchLocal, errorResult, timeoutResult } from './local-execution'
export { cancelSessionLocalExecs, handleLocalHookResponse, runClientCommand } from './local-execution'

/** Dispatch a webhook payload to its handler's runtime location. */
export async function dispatchHook(
  sessionId: string,
  hookId: string,
  payload: HookInputPayload,
  wsSource: ClientWsSource,
  auditTokenId?: string,
  conditionContext: PathRuleContext = {},
  /** `detached`: nothing waits for the hook, and it outlives its chat (background-hooks.ts). */
  budget: { timeoutMs?: number; detached?: boolean } = {},
): Promise<HookExecutionResult> {
  const reg = getHook(sessionId, hookId)
  if (!reg) {
    return errorResult(`Unknown hook ${hookId} for session ${sessionId}`)
  }
  const declaredTimeoutMs = (reg.handler.timeout ?? DEFAULT_TIMEOUT_MS / 1000) * 1000
  const timeoutMs = budget.timeoutMs !== undefined ? Math.min(declaredTimeoutMs, budget.timeoutMs) : declaredTimeoutMs
  const start = Date.now()
  const condition = reg.blockedReason ? undefined : reg.serverCondition
  if (reg.retired || (condition && !conditionHolds(condition, payload, conditionContext)))
    return { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 }
  payload = payloadForHook(reg.matcher, payload)
  let result: HookExecutionResult
  let auditNote: string | undefined
  try {
    if (reg.blockedReason) {
      result = { stdout: '', stderr: reg.blockedReason, exitCode: 2, outcome: 'error', durationMs: 0 }
    } else if (reg.effectiveHost === 'local') {
      // An open socket is used at once, in the same tick as before.
      const open = openClientWs(wsSource)
      const ws = open ?? (await waitForReattach(sessionId, wsSource, timeoutMs))
      // The caller may stop waiting at its deadline. Never start a command
      // after that point or give it a fresh budget on reconnection.
      const remaining = open ? timeoutMs : timeoutMs - (Date.now() - start)
      if (ws === undefined || getHook(sessionId, hookId) !== reg || reg.retired) {
        result = { stdout: '', stderr: '', exitCode: 130, outcome: 'cancelled', durationMs: Date.now() - start }
      } else if (remaining <= 0 && (ws || budget.timeoutMs !== undefined)) {
        result = timeoutResult(start, timeoutMs)
      } else if (ws) {
        absentClientReported.delete(sessionId)
        reattachGivenUp.delete(sessionId)
        result = await dispatchLocal(reg, payload, ws, remaining, budget, timeoutMs)
      } else if (absentClientReported.has(sessionId)) {
        auditNote = 'Skipped: client host is still disconnected'
        result = { stdout: '', stderr: '', exitCode: 0, outcome: 'cancelled', durationMs: Date.now() - start }
      } else {
        absentClientReported.add(sessionId)
        result = {
          ...errorResult(
            'Client-host WS is not open — local hooks are skipped until the client reconnects',
            start,
            reg,
          ),
          receipt: 'unacknowledged',
        }
      }
    } else if (reg.effectiveHost === 'server') {
      result = await dispatchServer(reg, payload, start, timeoutMs)
    } else if (reg.handler.type === 'http') {
      // Original HTTP hooks with native argument conditions are relayed here.
      result = await dispatchHttp(reg.handler, payload, start, timeoutMs)
    } else {
      result = errorResult(`Cannot dispatch host ${reg.effectiveHost}`, start)
    }
  } catch (err) {
    result = errorResult(err instanceof Error ? err.message : String(err), start)
  }
  // Where a hook's time goes: `hostMs` is what the executing host measured
  // (the client host for local hooks), the rest of `totalMs` is the server and
  // the WebSocket. The CLI's relay start-up lies outside both.
  debugLog('Hook dispatched', {
    sessionId,
    event: reg.event,
    host: reg.effectiveHost,
    outcome: result.outcome,
    totalMs: Date.now() - start,
    hostMs: reg.effectiveHost === 'local' && result.receipt !== 'acknowledged' ? undefined : result.durationMs,
    receipt: result.receipt,
  })
  const { outcome, exitCode, receipt } = result
  if (outcome !== 'success') reg.failure = { outcome, exitCode, receipt, stderr: result.stderr.slice(0, 400) }
  // Audit-log every dispatched hook (success/error/timeout/cancel) so the
  // UI Log tab and downstream compliance tooling can see what happened.
  appendExecution({
    ts: Date.now(),
    tokenId: auditTokenId,
    sessionId,
    hookId: reg.id,
    event: reg.event,
    matcher: reg.matcher,
    source: reg.source,
    effectiveHost: reg.effectiveHost,
    outcome: result.outcome,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    stdoutPreview: !reg.codexToolHook && result.stdout ? result.stdout.slice(0, 256) : undefined,
    stderrPreview: reg.codexToolHook ? undefined : (auditNote ?? result.stderr)?.slice(0, 256) || undefined,
  })
  return result
}

async function dispatchServer(
  reg: RegisteredHook,
  payload: HookInputPayload,
  start: number,
  timeoutMs: number,
): Promise<HookExecutionResult> {
  if (reg.handler.type !== 'command') {
    return errorResult(`Only command hooks dispatch to server; got type ${reg.handler.type}`, start)
  }
  const command = (reg.handler as { command: string }).command
  const shell = (reg.handler as { shell?: string }).shell ?? 'bash'
  const hook = reg.handler

  const executable = hook.args ? command : shell === 'powershell' ? 'pwsh' : shell
  const args = hook.args ?? ['-c', command]
  try {
    const proc = spawn(executable, args, {
      env: { ...process.env, CLAUDE_BRIDGE_HOOK: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    })
    return collectHookResult(proc, payload, start, timeoutMs)
  } catch (err) {
    return errorResult(`spawn failed: ${err instanceof Error ? err.message : String(err)}`, start)
  }
}
