import { onlyEngine } from './registry'
import { absentClientReported, cancelReattachWaits } from './reattach-wait'
import type { HookExecutionResult, HookInputPayload, RegisteredHook } from './types'
import { debugLog, warnLog } from '../logging'
import { sendFrameNow } from '../pty/session-wire'
import { randomUUID } from 'node:crypto'
import type { WebSocket as WS } from 'ws'
import { onClientLoss } from './client-loss'
import { startupReceiptMs } from './startup-receipt'
import { registeredTimers } from '../utils/registered-timers'
import { runtimeCounter } from '../utils/runtime-counters'

const { clearTimeout, setTimeout } = registeredTimers('core.hooks.dispatcher')
interface PendingHookExec {
  ws: WS
  sessionId: string
  resolve: (r: HookExecutionResult) => void
  startedAt: number
  detached?: boolean
}
const pendingLocalExecs: Map<string, PendingHookExec> = new Map()
runtimeCounter('hookPendingLocalExecs', () => pendingLocalExecs.size)

export async function dispatchLocal(
  reg: RegisteredHook,
  payload: HookInputPayload,
  ws: WS,
  timeoutMs: number,
  { detached, timeoutMs: callerLimit }: { detached?: boolean; timeoutMs?: number } = {},
  totalMs = timeoutMs,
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
    // A closed WS does not close the HTTP relay: the result is returned exactly
    // once. A repeat on a new WS is unsafe: the command may have had its effect already.
    const finish = (result: HookExecutionResult) => {
      if (!pendingLocalExecs.delete(requestId)) return
      clearTimeout(timer)
      stopWatching()
      resolve(result)
    }
    const disconnected = () => {
      if (!pendingLocalExecs.has(requestId)) return
      if (detached) return finish(cancelledResult('The chat closed before the hook answered', start))
      // This line is the report of the disconnect; later hooks stay quiet.
      absentClientReported.add(reg.sessionId)
      finish({ ...errorResult('Client-host WS disconnected during local hook', start, reg), receipt: 'unacknowledged' })
    }
    // An explicit caller deadline includes delivery. Never extend it, or
    // the command timeout sent to the executor, to wait for the receipt.
    const receiptMs = callerLimit === undefined ? startupReceiptMs(reg) : 0
    const timer = setTimeout(() => {
      const result = timeoutResult(start, totalMs + receiptMs)
      if (receiptMs) {
        result.receipt = 'unacknowledged'
        result.stderr = `No local hook response after ${totalMs + receiptMs}ms`
      }
      finish(result)
    }, timeoutMs + receiptMs)
    const stopWatching = onClientLoss(ws, disconnected)
    pendingLocalExecs.set(requestId, { ws, sessionId: reg.sessionId, resolve: finish, startedAt: start, detached })
    sendFrameNow(
      ws,
      {
        type: 'hook:execute',
        ...(reg.codexToolHook
          ? { codexToolHook: { source: reg.source.kind, matcher: reg.matcher, handler: reg.handler } }
          : {}),
        requestId,
        sessionId: reg.sessionId,
        hookId: reg.id,
        engine: onlyEngine(reg),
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
      },
      (err) => {
        if (err) disconnected()
      },
    )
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
  cancelReattachWaits(sessionId)
  for (const p of pendingLocalExecs.values()) {
    if (p.sessionId === sessionId && !p.detached)
      p.resolve(cancelledResult(`Session ${sessionId} cancelled`, p.startedAt))
  }
}

function cancelledResult(stderr: string, start: number): HookExecutionResult {
  return { stdout: '', stderr, exitCode: 130, outcome: 'cancelled', durationMs: Date.now() - start }
}

export function errorResult(msg: string, start: number = Date.now(), reg?: RegisteredHook): HookExecutionResult {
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

export function timeoutResult(start: number, timeoutMs: number): HookExecutionResult {
  return {
    stdout: '',
    stderr: `Hook timeout after ${timeoutMs}ms`,
    exitCode: 124,
    outcome: 'timeout',
    durationMs: Date.now() - start,
  }
}
