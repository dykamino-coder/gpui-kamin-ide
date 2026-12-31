// Spawn the MCP executable or escaped Windows batch launcher. Read newline-delimited
// JSON-RPC from stdout and mirror each stderr line to the console and connector log.

import { spawn } from 'child_process'
import { reachStage } from '../start-report'
import { type McpResult, errorResult, externalToolResult } from '../tool-result'
import { collectMcpList } from '../pagination'
import type { McpServerState, TransportContext } from './context'
import { awaitMcpReply, rejectPendingMcpRequests, withProgressToken } from './request-deadline'
import { McpRpcError } from './rpc-error'
import { stopPeer } from '../../lib/stop-peer'
import { stdioLaunch } from './stdio-launch'
import { stdioWorkingDirectory } from './stdio-cwd'
import { openStdio, statelessBody, statelessRounds } from './stateless'
export { stdioWorkingDirectory } from './stdio-cwd'

import { watchStderr } from './stdio-stderr'
import { afterBackgroundDrain } from '../tools/shell-stop'
import { errorText } from '@kamin/bridge-contracts/error-text'

export async function connectStdio(ctx: TransportContext, id: string): Promise<void> {
  const state = ctx.servers.get(id)!
  const command = state.config.command
  if (!command) throw new Error('stdio server command is required')

  const args = state.config.args ?? []
  const cwd = stdioWorkingDirectory(state.config)
  const env = { ...process.env, ...state.config.env }
  let launch: ReturnType<typeof stdioLaunch>
  try {
    launch = stdioLaunch(command, args, cwd, env)
  } catch (err) {
    ctx.appendLog(id, 'error', `[stdio] ${(err as Error).message}`)
    throw err
  }

  // Measured behind a proxy with security software: `npx -y <pkg>@latest`
  // answers initialize after about 29 SECONDS, because it asks the registry
  // before the server starts. A limit of 30 s killed the process just before it
  // was ready and began an endless loop of reconnect → npx → SIGTERM.
  const CONNECT_TIMEOUT_MS = 90_000

  return new Promise<void>((resolve, reject) => {
    ctx.appendLog(id, 'info', `[stdio] spawning: ${command} ${args.join(' ')}`)
    const proc = spawn(launch.command, launch.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
      shell: false,
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      // Hide the console when a Windows batch launcher needs cmd.exe.
      windowsHide: true,
      cwd,
    })

    let settled = false
    const timeout = setTimeout(() => {
      if (settled) return
      settled = true
      ctx.appendLog(id, 'error', `[stdio] connect timeout after ${CONNECT_TIMEOUT_MS / 1000}s — no initialize response; killing child`)
      stopPeer(proc)
      reject(new Error(`Connection timeout (${CONNECT_TIMEOUT_MS / 1000}s)`))
    }, CONNECT_TIMEOUT_MS)
    const finish = (ok: boolean, err?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (ok) resolve()
      else reject(err ?? new Error('Unknown error'))
    }

    state.process = proc
    state.inputBuffer = ''
    // ChildProcess 'error' covers spawn/kill; stdin emits its own error when
    // the peer closes its read end between the writable check and the write.
    proc.stdin.on('error', err => {
      // Once the peer exits, let the drain deliver its final reply or launch error.
      if (state.process !== proc || proc.exitCode != null || proc.signalCode != null) return
      const failure = new Error(`[stdio] stdin write failed: ${err.message}`)
      ctx.appendLog(id, 'error', failure.message)
      rejectPendingMcpRequests(state, failure)
      finish(false, failure)
      stopPeer(proc)
    })
    // Keep split UTF-8 characters intact across reads of JSON-RPC frames.
    proc.stdout?.setEncoding('utf8')
    proc.stderr?.setEncoding('utf8')
    ctx.appendLog(id, 'info', `[stdio] spawned pid=${proc.pid ?? 'n/a'}`); if (proc.pid !== undefined) reachStage(state, 'initialize')

    const circuitTripped = watchStderr(ctx, id, state, proc, finish)
    proc.stdout?.on('data', (data: string) => {
      if (circuitTripped() || state.process !== proc) return
      state.inputBuffer += data

      // Try to parse complete JSON-RPC messages (newline-delimited)
      let newlineIdx: number
      while ((newlineIdx = state.inputBuffer.indexOf('\n')) !== -1) {
        const line = state.inputBuffer.slice(0, newlineIdx).trim()
        state.inputBuffer = state.inputBuffer.slice(newlineIdx + 1)

        if (!line) continue
        try {
          const msg = JSON.parse(line)
          ctx.handleServerMessage(id, msg, (response) => stdioSend(state, response))
        } catch {
          // Non-JSON line on stdout — some servers log informational text
          // there instead of stderr. Surface it in the log so it's visible.
          ctx.appendLog(id, 'stdout', line)
        }
      }
    })

    proc.on('error', (err) => {
      if (state.process !== proc) return finish(false, err)
      ctx.appendLog(id, 'error', `[stdio] spawn error: ${err.message}`)
      state.status = 'error'
      state.error = err.message
      // A failed spawn emits error without exit, so no exit handler will settle initialize.
      if (proc.pid === undefined) rejectPendingMcpRequests(state, err)
      finish(false, err)
    })

    // exit can precede the last JSON-RPC frame. Use the same bounded
    // pipe drain as shell commands with descendants that inherit stdout.
    proc.once('exit', (code, signal) => afterBackgroundDrain(proc, () => {
      const failure = Object.assign(new Error(`Process exited early (code=${code ?? 'null'})`), { exitCode: code })
      finish(false, failure)
      if (state.process !== proc) return
      state.process = undefined
      rejectPendingMcpRequests(state, failure)
      ctx.appendLog(id, code === 0 ? 'info' : 'warn', `[stdio] process exited code=${code} signal=${signal ?? 'none'}`)
      state.status = circuitTripped() ? 'error' : 'disconnected'
      state.tools = []
      ctx.notifyChanged()
      ctx.onToolsChanged?.()
      // A failure for good (MODULE_NOT_FOUND and the like): a reconnect would
      // start node for nothing on every launch, so this is an error at once.
      if (state.permanentFailure) {
        state.status = 'error'
        state.error = `Server file is broken (fix or remove the entry): ${state.permanentFailure}`
        ctx.appendLog(id, 'error', `[stdio] permanent failure — auto-reconnect disabled: ${state.permanentFailure}`)
        ctx.notifyChanged()
        return
      }
      // Trigger manager-side auto-reconnect with backoff. Skipped when the
      // manager raised `expectedDisconnect` first (user disabled the
      // server, app shutting down) — see TransportContext docs.
      ctx.onUnexpectedDisconnect?.(id, `process exited code=${code ?? 'null'} signal=${signal ?? 'none'}`,
        circuitTripped() ? 'stderr-flood' : undefined)
    }))

    // server/discover first, else the initialize handshake (stateless.ts).
    openStdio(ctx, id, message => stdioSend(state, message)).then(async () => {
      // Get tools
      ctx.appendLog(id, 'info', '[stdio] → tools/list')
      const tools = await collectMcpList<any>(
        (method, params) => stdioJsonRpc(ctx, id, method, params),
        'tools/list',
        'tools',
      )
      if (state.process !== proc || proc.exitCode !== null || proc.signalCode !== null) return
      state.tools = tools.map((tool: { name: string }) => tool.name)
      state.toolSchemas.clear()
      for (const tool of tools) {
        state.toolSchemas.set(tool.name, tool)
      }
      ctx.appendLog(id, 'info', `[stdio] ← tools/list: ${state.tools.length} tools (${state.tools.slice(0, 5).join(', ')}${state.tools.length > 5 ? ', …' : ''})`)

      finish(true)
    }).catch((err) => {
      const m = errorText(err)
      ctx.appendLog(id, 'error', `[stdio] initialize/tools failed: ${m}`)
      finish(false, err)
    })
  })
}

export async function callStdioTool(
  ctx: TransportContext,
  id: string,
  toolName: string,
  input: Record<string, unknown>,
): Promise<McpResult> {
  const state = ctx.servers.get(id)!
  if (!state.process) {
    return errorResult('Server "' + state.config.name + '" process not running')
  }

  const result = await stdioRequest(ctx, state, 'tools/call', { name: toolName, arguments: input })

  return result.error ? errorResult(result.error.message) : externalToolResult(result.result, state.toolSchemas.get(toolName))
}

export function stdioSend(state: McpServerState, msg: Record<string, unknown>): void {
  if (state.process?.stdin?.writable) {
    state.process.stdin.write(JSON.stringify(msg) + '\n')
  }
}

/** Request/response over stdio. Returns the `result` payload or throws on error. */
export async function stdioJsonRpc(
  ctx: TransportContext,
  id: string,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const state = ctx.servers.get(id)
  if (!state?.process) throw new Error('stdio server not running')
  const msg = await stdioRequest(ctx, state, method, params)
  if (msg.error) throw new McpRpcError(msg.error)
  return msg.result
}

/** One request to its final reply frame (stateless input rounds: stateless.ts). */
function stdioRequest(ctx: TransportContext, state: McpServerState, method: string, params: Record<string, unknown>): Promise<any> {
  return statelessRounds(ctx, state, { id: 0, method, params }, body => stdioRequestOnce(ctx, state, method, body.params as Record<string, unknown>))
}

/** Sends one request and resolves with the raw reply frame. Interrupt or
 *  deadline settles it at once and tells the server via `notifications/cancelled`. */
function stdioRequestOnce(
  ctx: TransportContext,
  state: McpServerState,
  method: string,
  params: Record<string, unknown>,
): Promise<any> {
  if (ctx.shutdownSignal?.aborted) return Promise.reject(new Error('MCP request cancelled'))
  if (!state.process?.stdin?.writable) return Promise.reject(new Error('MCP server stdin is closed'))
  const reqId = state.nextRequestId++
  const reply = awaitMcpReply<any>(state, reqId, {
    method,
    signal: ctx.shutdownSignal,
    onProgress: ctx.onProgress,
    cancel: (requestId, reason) => stdioSend(state, statelessBody(state, {
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId, reason },
    })),
  })
  try {
    stdioSend(state, statelessBody(state, { jsonrpc: '2.0', id: reqId, method, params: withProgressToken(method, reqId, params) }))
  } catch (error) {
    state.pendingRequests.get(reqId)?.reject(error instanceof Error ? error : new Error(String(error)))
  }
  return reply
}
