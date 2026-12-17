// Server-side dispatcher: receives a webhook from CLI on
// /api/hooks/<sessionId>/<event>/<hookId>, looks up the original handler
// and routes execution per its effectiveHost.
//
//   local  → forward via WS to the VSIX bridge host, await response
//   server → spawn child_process inside the bridge container
//   http   → forward as-is to user's URL (rare; usually pre-resolved)

import { spawn } from 'node:child_process'
import { collectHookResult } from '@kamin/bridge-host/hook-process'
import { randomUUID } from 'node:crypto'
import type { WebSocket as WS } from 'ws'
import { getHook } from './registry'
import type { HookExecutionResult, HookInputPayload, RegisteredHook } from './types'
import { debugLog, warnLog } from '../logging'
import { appendExecution } from './audit-log'
import { payloadForHook } from './tool-names'
import { conditionHolds } from './hook-condition'
import type { PathRuleContext } from './path-rule'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.hooks.dispatcher')
// Match Claude Code's DEFAULT_HTTP_HOOK_TIMEOUT_MS = 10 * 60 * 1000.
// Long-running hooks (formatters, test runners) need this room.
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
export { HOOK_OUTPUT_DRAIN_MS } from '@kamin/bridge-host/hook-process'
interface PendingHookExec {
  ws: WS
  sessionId: string
  resolve: (r: HookExecutionResult) => void
  startedAt: number
}
const pendingLocalExecs: Map<string, PendingHookExec> = new Map()
/** How long a local hook waits for its session's client host before it is
 * given up (never longer than the hook's own timeout). A hook can come before
 * its client for an ordering reason only: a CLI that runs SessionStart while
 * its session is still being attached (a resume, a wake, every session after
 * a server replacement, whose clients reconnect with backoff), or a client
 * reconnecting after a dropped socket. The wait covers a full client
 * reconnect and resume, so such a hook runs, once, on the client's socket. */
export const LOCAL_HOOK_CLIENT_WAIT_MS = 60_000
const REATTACH_POLL_MS = 100

/** The client socket of a session: a fixed socket, or a reader of the current
 * one. Only a reader can observe a reattach, so only a reader waits. */
export type ClientWsSource = WS | null | (() => WS | null)

/** Sessions whose absent client was already reported. Further local hooks of
 * the same disconnect are skipped without a console line. */
const absentClientReported: Set<string> = new Set()

/** Sessions whose reattach wait already ran out. Reporting and waiting are
 * tracked apart: a hook lost in flight reports the disconnect, and the next
 * hook still gets its one bounded wait for the client to come back. */
const reattachGivenUp: Set<string> = new Set()

function openClientWs(source: ClientWsSource): WS | null {
  const ws = typeof source === 'function' ? source() : source
  return ws?.readyState === 1 ? ws : null
}

async function waitForReattach(sessionId: string, source: ClientWsSource, limitMs: number): Promise<WS | null> {
  if (typeof source !== 'function' || reattachGivenUp.has(sessionId)) return null
  // The wait ends before the hook is sent, never after: a command that was
  // sent may already have had its side effect and is not sent again.
  const deadline = Date.now() + Math.min(LOCAL_HOOK_CLIENT_WAIT_MS, limitMs)
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, REATTACH_POLL_MS))
    const ws = openClientWs(source)
    if (ws) return ws
  }
  reattachGivenUp.add(sessionId)
  return null
}

/** Dispatch a webhook payload to its handler's runtime location. */
export async function dispatchHook(
  sessionId: string,
  hookId: string,
  payload: HookInputPayload,
  wsSource: ClientWsSource,
  auditTokenId?: string,
  conditionContext: PathRuleContext = {},
  budget: { timeoutMs?: number } = {},
): Promise<HookExecutionResult> {
  const reg = getHook(sessionId, hookId)
  if (!reg) {
    return errorResult(`Unknown hook ${hookId} for session ${sessionId}`)
  }
  const declaredTimeoutMs = (reg.handler.timeout ?? DEFAULT_TIMEOUT_MS / 1000) * 1000
  const timeoutMs = budget.timeoutMs !== undefined ? Math.min(declaredTimeoutMs, budget.timeoutMs) : declaredTimeoutMs
  const start = Date.now()
  if (!reg.blockedReason && reg.serverCondition) {
    if (!conditionHolds(reg.serverCondition, payload, conditionContext)) {
      return { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 }
    }
  }
  payload = payloadForHook(reg.matcher, payload)
  let result: HookExecutionResult
  let auditNote: string | undefined
  try {
    if (reg.blockedReason) {
      result = { stdout: '', stderr: reg.blockedReason, exitCode: 2, outcome: 'error', durationMs: 0 }
    } else if (reg.effectiveHost === 'local') {
      // An open socket is used at once, in the same tick as before.
      const ws = openClientWs(wsSource) ?? (await waitForReattach(sessionId, wsSource, timeoutMs))
      if (ws) {
        absentClientReported.delete(sessionId)
        reattachGivenUp.delete(sessionId)
        result = await dispatchLocal(reg, payload, ws, timeoutMs)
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
      result = await dispatchHttp(reg, payload, start, timeoutMs)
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
    hostMs: result.durationMs,
  })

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

async function dispatchLocal(
  reg: RegisteredHook,
  payload: HookInputPayload,
  ws: WS,
  timeoutMs: number,
): Promise<HookExecutionResult> {
  if (reg.handler.type !== 'command') {
    return errorResult(`Only command hooks dispatch to local; got type ${reg.handler.type}`)
  }
  if (ws.readyState !== 1) {
    return {
      ...errorResult('Client-host WS is not open — local hook unavailable', Date.now(), reg),
      receipt: 'unacknowledged',
    }
  }
  const start = Date.now()
  const requestId = randomUUID()
  return new Promise<HookExecutionResult>((resolve) => {
    // Закрытие WS не закрывает HTTP relay: возвращаем результат ровно один
    // раз. Повтор на новом WS опасен: команда могла уже выполнить побочный эффект.
    const finish = (result: HookExecutionResult) => {
      if (!pendingLocalExecs.delete(requestId)) return
      clearTimeout(timer)
      ws.off('close', disconnected)
      ws.off('error', disconnected)
      resolve(result)
    }
    const disconnected = () => {
      // This line is the report of the disconnect; later hooks stay quiet.
      absentClientReported.add(reg.sessionId)
      finish({ ...errorResult('Client-host WS disconnected during local hook', start, reg), receipt: 'unacknowledged' })
    }
    const timer = setTimeout(() => {
      finish({
        stdout: '',
        stderr: `Hook timeout after ${timeoutMs}ms`,
        exitCode: 124,
        outcome: 'timeout',
        durationMs: Date.now() - start,
      })
    }, timeoutMs)
    pendingLocalExecs.set(requestId, { ws, sessionId: reg.sessionId, resolve: finish, startedAt: start })
    ws.once('close', disconnected)
    ws.once('error', disconnected)
    try {
      ws.send(
        JSON.stringify({
          type: 'hook:execute',
          ...(reg.codexToolHook
            ? { codexToolHook: { source: reg.source.kind, matcher: reg.matcher, handler: reg.handler } }
            : {}),
          requestId,
          sessionId: reg.sessionId,
          hookId: reg.id,
          event: reg.event,
          command: (reg.handler as { command: string }).command,
          args: (reg.handler as { args?: string[] }).args,
          pluginId: reg.source.kind === 'plugin' ? reg.source.pluginId : undefined,
          // Preserve "unspecified": the Windows client may fall back from Git
          // Bash to PowerShell. An explicit shell remains strict.
          shell: (reg.handler as { shell?: string }).shell,
          cwd: payload.cwd,
          env: { CLAUDE_BRIDGE_HOOK: '1' },
          payload,
          timeoutMs,
        }),
        (err) => {
          if (err) disconnected()
        },
      )
    } catch {
      disconnected()
    }
  })
}

/** Run one command on the session's client with `payload` on stdin: the
 *  execution a local command hook gets, for a declaration that is not a hook
 *  (the user's status line). The socket is the one given; no reattach wait. */
export function runClientCommand(
  sessionId: string,
  ws: WS,
  command: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
  event: string,
): Promise<HookExecutionResult> {
  const declaration = {
    id: event,
    sessionId,
    event,
    handler: { type: 'command', command },
    source: { kind: 'user' },
    effectiveHost: 'local',
  } as unknown as RegisteredHook
  return dispatchLocal(declaration, payload as HookInputPayload, ws, timeoutMs)
}

/** Resolve a pending local hook from the VSIX bridge host's WS response. */
export function handleLocalHookResponse(
  ws: { readonly readyState: number },
  requestId: string,
  result: HookExecutionResult,
): void {
  const pending = pendingLocalExecs.get(requestId)
  if (pending?.ws !== ws) {
    warnLog('Hook response for unknown requestId', { requestId })
    return
  }
  pending.resolve({ ...result, receipt: 'acknowledged' })
}

/** Cancel any pending local execs for a session (called on PTY teardown). */
export function cancelSessionLocalExecs(sessionId: string): void {
  absentClientReported.delete(sessionId)
  reattachGivenUp.delete(sessionId)
  for (const p of pendingLocalExecs.values()) {
    if (p.sessionId !== sessionId) continue
    p.resolve({
      stdout: '',
      stderr: `Session ${sessionId} cancelled`,
      exitCode: 130,
      outcome: 'cancelled',
      durationMs: Date.now() - p.startedAt,
    })
  }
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

async function dispatchHttp(
  reg: RegisteredHook,
  payload: HookInputPayload,
  start: number,
  timeoutMs: number,
): Promise<HookExecutionResult> {
  if (reg.handler.type !== 'http') return errorResult('not http', start)
  const h = reg.handler
  try {
    const response = await fetch(h.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...expandedHttpHeaders(h.headers, h.allowedEnvVars) },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const stdout = await response.text()
    return {
      stdout,
      stderr: '',
      exitCode: response.ok ? 0 : 1,
      outcome: response.ok ? 'success' : 'error',
      durationMs: Date.now() - start,
      httpStatus: response.status,
    }
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err), start)
  }
}

/** HTTP hooks expand only the variables explicitly allowed in their declaration. */
export function expandedHttpHeaders(
  headers: Record<string, string> = {},
  allowed: string[] = [],
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, braced: string, plain: string) =>
        allowed.includes(braced ?? plain) ? (process.env[braced ?? plain] ?? '') : '',
      ),
    ]),
  )
}

function errorResult(msg: string, start: number = Date.now(), reg?: RegisteredHook): HookExecutionResult {
  if (reg) {
    const context = { event: reg.event, type: reg.handler.type, host: reg.effectiveHost }
    msg = `Bridge hook dispatch ${JSON.stringify(context)}: ${msg}`
  }
  debugLog('Hook dispatch error', { msg })
  return {
    stdout: '',
    stderr: msg,
    exitCode: 1,
    outcome: 'error',
    durationMs: Date.now() - start,
  }
}
