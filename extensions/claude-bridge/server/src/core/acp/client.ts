// ============================================================================
// A client for any Agent Client Protocol (ACP v1) agent run as a child process
// and spoken to over its stdin/stdout. Nothing here knows which agent it runs:
// the command and arguments are parameters, what the agent can do is what it
// declared at `initialize`.
//
// Lifecycle: spawn (no PTY) → `initialize` → [`session/new` | `session/load`]
// → `session/prompt` turns streaming `session/update` → close. Every wait has
// a deadline. The process is owned for its whole life: a failed start, a
// cancel the agent does not answer, a turn past its deadline, a broken
// connection and close end in a tree kill, and every exit of the agent —
// including one it chose — is followed by ending its process group (POSIX).
// Windows limit: only a living agent's tree can be found (taskkill /T), so a
// child of an agent that quits on its own survives until a Job Object owns
// the tree; close() kills the tree before the agent can quit (see there).
//
// Signing in is not done here: `auth_required` becomes AcpAuthRequiredError
// with the methods the agent offered, for the caller's own login flow.
// ============================================================================

import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { killProcessTree, type SpawnFn } from '../codex/app-server'
import { JsonRpcClosedError, JsonRpcConnection, JsonRpcError } from '../codex/jsonrpc'
import { reapProcessGroup } from './process-group'
import { clientCapabilities, createClientRequestHandler, refusePermission } from './client-requests'
import type { AcpClientHost, AcpPermissionPolicy } from './client-requests'
import { AcpAuthRequiredError, AcpStartError, AcpTurnTimeoutError, AcpUnsupportedError } from './errors'
import { sessionEvent, type AcpEvent } from './events'
import {
  ACP_AGENT_METHODS,
  ACP_AUTH_REQUIRED,
  ACP_CLIENT_METHODS,
  ACP_PROTOCOL_VERSION,
  type AuthMethod,
  type ContentBlock,
  type Implementation,
  type InitializeParams,
  type InitializeResponse,
  type McpServer,
  type NewSessionResponse,
  type PromptResponse,
  type StopReason,
} from './protocol'

export interface AcpAgentExit {
  code: number | null
  signal: NodeJS.Signals | null
}

/** What the agent declared at initialize; anything it omitted is false. */
export interface AcpAgentCapabilities {
  loadSession: boolean
  image: boolean
  audio: boolean
  embeddedContext: boolean
  mcpHttp: boolean
  mcpSse: boolean
}

export interface AcpAgentOptions {
  command: string
  args?: string[]
  cwd: string
  env?: NodeJS.ProcessEnv
  clientInfo?: Implementation
  /** Client-side operations the agent may call; absent ones are declared unsupported. */
  host?: AcpClientHost
  /** Default: refuse every permission request. */
  permissionPolicy?: AcpPermissionPolicy
  /** Spawn to finished handshake. */
  startTimeoutMs?: number
  /** Session setup requests (`session/new`, `session/load`). */
  requestTimeoutMs?: number
  /** One prompt turn; 0 means none (the caller cancels). */
  turnTimeoutMs?: number
  /** How long a cancelled turn may take to end before the agent is stopped. */
  cancelGraceMs?: number
  /** EOF on stdin to forced kill on close (POSIX; see close()). */
  closeGraceMs?: number
  /** SIGTERM to SIGKILL for what the agent left in its process group (POSIX). */
  groupGraceMs?: number
  /** Longest frame accepted from the agent; a longer line closes the
   *  connection and stops the agent. The agent is not trusted with the
   *  codex connection's 64 MB: default 8 MiB, above legal session/load
   *  replays and tool outputs, which arrive as many updates, not one line. */
  maxLineBytes?: number
  stderrLimitBytes?: number
  spawn?: SpawnFn
  killTree?: (child: ChildProcessWithoutNullStreams) => void
  onProtocolError?: (error: Error) => void
  onTrace?: (direction: 'in' | 'out', message: Record<string, unknown>) => void
}

export const ACP_BRIDGE_CLIENT_INFO: Implementation = { name: 'kamin_bridge', title: 'KaminIDE Bridge', version: '1' }

/** setTimeout's ceiling: the connection's own deadline is lifted for turns. */
const NO_DEADLINE_MS = 2_147_483_647

interface Turn {
  readonly abort: AbortController
  /** Settles (never rejects) when the prompt request does. */
  readonly done: Promise<void>
  failure?: Error
}

export class AcpAgent {
  private readonly rpc: JsonRpcConnection
  private exit: AcpAgentExit | undefined
  private readonly exitWaiters = new Set<(exit: AcpAgentExit) => void>()
  private readonly listeners = new Set<(event: AcpEvent) => void>()
  private readonly turns = new Map<string, Turn>()
  private readonly loading = new Set<string>()
  /** Aborts every permission wait once the connection is gone. */
  private readonly closedController = new AbortController()
  private stderr = ''
  private readonly stderrLimit: number
  private closing: Promise<AcpAgentExit> | undefined
  private killing: Promise<AcpAgentExit> | undefined
  private reaping: Promise<void> | undefined
  private closeRequested = false
  private initialized: InitializeResponse | undefined
  private caps: AcpAgentCapabilities = {
    loadSession: false,
    image: false,
    audio: false,
    embeddedContext: false,
    mcpHttp: false,
    mcpSse: false,
  }

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options: AcpAgentOptions,
  ) {
    this.stderrLimit = options.stderrLimitBytes ?? 16 * 1024
    this.rpc = new JsonRpcConnection(child.stdout, child.stdin, {
      defaultTimeoutMs: options.requestTimeoutMs ?? 30_000,
      jsonrpc2: true,
      maxLineBytes: options.maxLineBytes ?? 8 * 1024 * 1024,
      onProtocolError: options.onProtocolError,
      onTrace: options.onTrace,
    })
    this.rpc.onClose(() => {
      this.abortAll()
      // The connection broke under a live agent (an oversized frame, stdout
      // closed): it can no longer be spoken to, so it is stopped, not left.
      if (!this.exit && !this.closeRequested) void this.close(0)
    })
    this.rpc.onNotification((method, params) => this.onNotification(method, params))
    this.rpc.setServerRequestHandler(
      createClientRequestHandler({
        host: options.host,
        policy: options.permissionPolicy ?? refusePermission,
        turnSignal: (sessionId) => this.turns.get(sessionId)?.abort.signal ?? this.closedController.signal,
        emit: (event) => this.emit(event),
      }),
    )
    // Drained always: a full stderr pipe would block the agent. Only the tail is kept.
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (text: string) => {
      this.stderr = (this.stderr + text).slice(-this.stderrLimit)
    })
    // EPIPE after the child died is reported through the exit path below.
    child.stdin.on('error', () => {})
    child.on('error', () => {
      // Spawn failed (no pid): no 'exit' will follow.
      if (child.pid === undefined) this.recordExit({ code: null, signal: null })
    })
    child.on('exit', (code, signal) => {
      this.recordExit({ code, signal })
      // Whatever ended the agent, what it started goes with it.
      void this.reapGroup()
      // A grandchild holding stdout open must not keep the connection alive.
      setTimeout(() => this.rpc.close(this.exitError()), 1_000).unref()
    })
    child.on('close', () => this.rpc.close(this.exitError()))
  }

  /** Spawns the agent and completes `initialize`, or fails with the process gone. */
  static async start(options: AcpAgentOptions): Promise<AcpAgent> {
    const spawn = options.spawn ?? (nodeSpawn as unknown as SpawnFn)
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(options.command, options.args ?? [], {
        cwd: options.cwd,
        env: options.env ?? process.env,
        // Own process group off Windows, so the tree kill reaches grandchildren.
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
    } catch (error) {
      throw new AcpStartError(`ACP agent failed to start: ${(error as Error).message}`, '', { cause: error })
    }
    const spawnError = new Promise<never>((_, reject) => child.once('error', reject))
    spawnError.catch(() => {})
    const agent = new AcpAgent(child, options)
    const startTimeoutMs = options.startTimeoutMs ?? 20_000
    try {
      await Promise.race([agent.initialize(startTimeoutMs), spawnError])
      return agent
    } catch (error) {
      await agent.close(500).catch(() => undefined)
      const tail = agent.stderrTail().trim().slice(-2_000)
      const message =
        `ACP agent failed to start: ${(error as Error).message}` + (tail ? `\nagent stderr:\n${tail}` : '')
      throw new AcpStartError(message, tail, { cause: error })
    }
  }

  private async initialize(timeoutMs: number): Promise<void> {
    const params: InitializeParams = {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: clientCapabilities(this.options.host),
      clientInfo: this.options.clientInfo ?? ACP_BRIDGE_CLIENT_INFO,
    }
    const result = await this.rpc.request<InitializeResponse>(ACP_AGENT_METHODS.initialize, params, { timeoutMs })
    if (result?.protocolVersion !== ACP_PROTOCOL_VERSION) {
      throw new Error(
        `the agent speaks ACP version ${String(result?.protocolVersion)}; this client implements ${ACP_PROTOCOL_VERSION}`,
      )
    }
    const declared = result.agentCapabilities ?? {}
    this.caps = {
      loadSession: declared.loadSession === true,
      image: declared.promptCapabilities?.image === true,
      audio: declared.promptCapabilities?.audio === true,
      embeddedContext: declared.promptCapabilities?.embeddedContext === true,
      mcpHttp: declared.mcpCapabilities?.http === true,
      mcpSse: declared.mcpCapabilities?.sse === true,
    }
    this.initialized = result
  }

  get capabilities(): AcpAgentCapabilities {
    return this.caps
  }

  /** The raw `initialize` answer, for fields this client does not model. */
  get initializeResult(): InitializeResponse | undefined {
    return this.initialized
  }

  get authMethods(): AuthMethod[] {
    return this.initialized?.authMethods ?? []
  }

  get agentInfo(): Implementation | undefined {
    return this.initialized?.agentInfo
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  get exited(): AcpAgentExit | undefined {
    return this.exit
  }

  stderrTail(): string {
    return this.stderr
  }

  onEvent(listener: (event: AcpEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onExit(listener: (exit: AcpAgentExit) => void): () => void {
    if (this.exit) {
      listener(this.exit)
      return () => {}
    }
    this.exitWaiters.add(listener)
    return () => this.exitWaiters.delete(listener)
  }

  async newSession(params: { cwd: string; mcpServers?: McpServer[] }): Promise<string> {
    const mcpServers = this.checkMcp(params.mcpServers ?? [])
    const result = await this.call<NewSessionResponse>(ACP_AGENT_METHODS.sessionNew, { cwd: params.cwd, mcpServers })
    if (typeof result?.sessionId !== 'string' || !result.sessionId) {
      throw new JsonRpcError(-32603, 'session/new answered without a sessionId')
    }
    return result.sessionId
  }

  /** Restores a session; its history streams as `replay` events before this resolves. */
  async loadSession(params: { sessionId: string; cwd: string; mcpServers?: McpServer[] }): Promise<void> {
    if (!this.caps.loadSession) throw new AcpUnsupportedError('session/load')
    const mcpServers = this.checkMcp(params.mcpServers ?? [])
    this.loading.add(params.sessionId)
    try {
      await this.call(ACP_AGENT_METHODS.sessionLoad, { sessionId: params.sessionId, cwd: params.cwd, mcpServers })
    } finally {
      this.loading.delete(params.sessionId)
    }
  }

  /** Runs one turn to its stop reason. Updates stream through `onEvent`. */
  async prompt(
    sessionId: string,
    prompt: ContentBlock[],
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<StopReason> {
    this.checkPrompt(prompt)
    if (this.turns.has(sessionId)) throw new AcpUnsupportedError('a second prompt while a turn runs')
    let settle!: () => void
    const turn: Turn = { abort: new AbortController(), done: new Promise<void>((resolve) => (settle = resolve)) }
    this.turns.set(sessionId, turn)
    const timeoutMs = options.timeoutMs ?? this.options.turnTimeoutMs ?? 0
    const deadline =
      timeoutMs > 0
        ? setTimeout(() => {
            turn.failure ??= new AcpTurnTimeoutError(sessionId, timeoutMs, 'deadline')
            void this.cancel(sessionId)
          }, timeoutMs)
        : undefined
    const onAbort = () => void this.cancel(sessionId)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) onAbort()
    try {
      const result = await this.call<PromptResponse>(
        ACP_AGENT_METHODS.sessionPrompt,
        { sessionId, prompt },
        { timeoutMs: NO_DEADLINE_MS },
      )
      if (turn.failure) throw turn.failure
      const stopReason = typeof result?.stopReason === 'string' ? result.stopReason : 'end_turn'
      this.emit({ kind: 'turn.ended', sessionId, stopReason })
      return stopReason
    } catch (error) {
      // A turn that failed by our own stop reports only once the agent is gone.
      if (turn.failure && this.killing) await this.killing
      throw turn.failure ?? error
    } finally {
      clearTimeout(deadline)
      options.signal?.removeEventListener('abort', onAbort)
      this.turns.delete(sessionId)
      // A permission still waiting belongs to a turn that is over.
      turn.abort.abort()
      settle()
    }
  }

  /** Cancels the session's turn. Waiting permissions answer `cancelled` at once;
   *  an agent that does not end the turn within the grace period is stopped. */
  async cancel(sessionId: string): Promise<void> {
    const turn = this.turns.get(sessionId)
    turn?.abort.abort()
    if (!this.rpc.closed) {
      try {
        this.rpc.notify(ACP_AGENT_METHODS.sessionCancel, { sessionId })
      } catch {
        /* closed meanwhile: the turn settles through the close */
      }
    }
    if (!turn) return
    const graceMs = this.options.cancelGraceMs ?? 5_000
    let timer: NodeJS.Timeout | undefined
    const ended = await Promise.race([
      turn.done.then(() => true),
      new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), graceMs))),
    ])
    clearTimeout(timer)
    if (ended) return
    turn.failure ??= new AcpTurnTimeoutError(sessionId, graceMs, 'cancel-unanswered')
    await this.kill()
  }

  /** Idempotent. Resolves once the agent and everything it started are gone.
   *  POSIX: EOF on stdin, `graceMs` for the agent to quit, a group kill if it
   *  does not, then the group is reaped either way. Windows: `taskkill /T`
   *  finds the tree only while its root lives, and an agent that quits on EOF
   *  would leave its children unreachable — so the tree is killed at once,
   *  without the graceful EOF (a Job Object would allow both; next step). */
  close(graceMs = this.options.closeGraceMs ?? 3_000): Promise<AcpAgentExit> {
    if (!this.closing) {
      this.closeRequested = true
      this.closing = (async () => {
        this.rpc.close(new JsonRpcClosedError('Bridge closed the ACP agent'))
        let exit = this.exit
        if (!exit && process.platform !== 'win32') {
          this.child.stdin.end()
          exit = await this.waitExit(graceMs)
        }
        exit ??= await this.kill()
        await this.reapGroup()
        return exit
      })()
    }
    return this.closing
  }

  /** See process-group.ts; memoized so close() and the exit handler share it. */
  private reapGroup(): Promise<void> {
    const pid = this.child.pid
    if (pid === undefined) return Promise.resolve()
    this.reaping ??= reapProcessGroup(pid, this.options.groupGraceMs ?? 1_000)
    return this.reaping
  }

  /** Idempotent: kills the process tree and waits for the exit. */
  private kill(): Promise<AcpAgentExit> {
    this.killing ??= (async () => {
      if (!this.exit) (this.options.killTree ?? killProcessTree)(this.child)
      return (await this.waitExit(5_000)) ?? { code: null, signal: 'SIGKILL' }
    })()
    return this.killing
  }

  private call<T>(method: string, params: unknown, options: { timeoutMs?: number } = {}): Promise<T> {
    return this.rpc.request<T>(method, params, options).catch((error: unknown) => {
      if (error instanceof JsonRpcError && error.code === ACP_AUTH_REQUIRED) {
        throw new AcpAuthRequiredError(this.authMethods, error.message)
      }
      throw error
    })
  }

  private checkMcp(servers: McpServer[]): McpServer[] {
    for (const server of servers) {
      if ('type' in server && server.type === 'http' && !this.caps.mcpHttp)
        throw new AcpUnsupportedError('HTTP MCP servers')
      if ('type' in server && server.type === 'sse' && !this.caps.mcpSse)
        throw new AcpUnsupportedError('SSE MCP servers')
    }
    return servers
  }

  private checkPrompt(prompt: ContentBlock[]): void {
    for (const block of prompt) {
      if (block.type === 'image' && !this.caps.image) throw new AcpUnsupportedError('image prompts')
      if (block.type === 'audio' && !this.caps.audio) throw new AcpUnsupportedError('audio prompts')
      if (block.type === 'resource' && !this.caps.embeddedContext) throw new AcpUnsupportedError('embedded context')
    }
  }

  private onNotification(method: string, raw: unknown): void {
    if (method !== ACP_CLIENT_METHODS.sessionUpdate) return
    const params = raw as { sessionId?: unknown; update?: unknown } | undefined
    if (typeof params?.sessionId !== 'string' || !params.update || typeof params.update !== 'object') {
      this.options.onProtocolError?.(new Error('session/update without sessionId or update'))
      return
    }
    const update = params.update as Record<string, unknown>
    this.emit(sessionEvent(params.sessionId, update, this.loading.has(params.sessionId)))
  }

  private emit(event: AcpEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        this.options.onProtocolError?.(new Error(`event listener failed: ${(error as Error).message}`))
      }
    }
  }

  private abortAll(): void {
    this.closedController.abort()
    for (const turn of this.turns.values()) turn.abort.abort()
  }

  private exitError(): JsonRpcClosedError {
    const exit = this.exit
    return new JsonRpcClosedError(
      exit ? `ACP agent exited (code ${exit.code}, signal ${exit.signal})` : 'ACP agent closed its output',
    )
  }

  private recordExit(exit: AcpAgentExit): void {
    if (this.exit) return
    this.exit = exit
    this.emit({ kind: 'agent.exited', ...exit })
    for (const waiter of this.exitWaiters) waiter(exit)
    this.exitWaiters.clear()
  }

  private waitExit(ms: number): Promise<AcpAgentExit | undefined> {
    if (this.exit) return Promise.resolve(this.exit)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        off()
        resolve(undefined)
      }, ms)
      const off = this.onExit((exit) => {
        clearTimeout(timer)
        resolve(exit)
      })
    })
  }
}
