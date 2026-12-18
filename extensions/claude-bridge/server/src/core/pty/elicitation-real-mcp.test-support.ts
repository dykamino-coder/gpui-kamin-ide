import { testDirectorySync } from '../../../test-support/test-directory.mts'
// The real parts around an MCP elicitation, for elicitation-real-mcp.test.ts:
// a real MCP server process (test-support/elicitation-mcp-server.mjs) behind a
// stdio client, and the chat client's socket, which runs a relayed hook as the
// client host does — a real process with the hook input on its stdin
// (test-support/elicitation-hook.mjs) — and records the cards it was sent.
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { handleLocalHookResponse } from '../hooks/dispatcher'
import { hookCapability, selectEngineHooks } from '../hooks/hook-capabilities'
import { registerSessionHooks } from '../hooks/registry'
import type { HookSettings } from '../hooks/types'
import type { PtySession } from '../types/pty'

const support = (name: string) => fileURLToPath(new URL(`../../../test-support/${name}`, import.meta.url))

type Frame = { id?: string | number; method?: string; params?: Record<string, unknown>; result?: unknown }

/** A stdio MCP client over the real server process. */
export class McpServerProcess {
  private readonly proc: ChildProcess
  private readonly closed: Promise<unknown>
  private readonly replies = new Map<string | number, (result: unknown) => void>()
  private next = 1
  /** How the client answers the server's `elicitation/create`: the adapter under test. */
  onElicitation: (params: Record<string, unknown>) => Promise<unknown> = async () => ({ action: 'cancel' })

  constructor() {
    this.proc = spawn(process.execPath, [support('elicitation-mcp-server.mjs')], {
      stdio: ['pipe', 'pipe', 'inherit'],
      windowsHide: true,
    })
    this.closed = once(this.proc, 'close')
    createInterface({ input: this.proc.stdout! }).on('line', (line) => this.receive(JSON.parse(line) as Frame))
  }

  private write(frame: Frame): void {
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
  }

  private receive(frame: Frame): void {
    if (frame.method === 'elicitation/create') {
      void this.onElicitation(frame.params ?? {}).then((result) => this.write({ id: frame.id, result }))
    } else if (frame.id !== undefined) {
      this.replies.get(frame.id)?.(frame.result)
      this.replies.delete(frame.id)
    }
  }

  private request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.next++
    return new Promise((resolve) => {
      this.replies.set(id, resolve)
      this.write({ id, method, params })
    })
  }

  async start(): Promise<this> {
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: { elicitation: { form: {}, url: {} } },
      clientInfo: { name: 'bridge-test', version: '0' },
    })
    this.write({ method: 'notifications/initialized' })
    return this
  }

  /** Calls the server's tool; resolves with the elicitation answer the server received. */
  async ask(args: Record<string, unknown>): Promise<unknown> {
    const result = (await this.request('tools/call', { name: 'ask', arguments: args })) as {
      content: [{ text: string }]
    }
    return JSON.parse(result.content[0].text)
  }

  async stop(): Promise<void> {
    if (this.proc.exitCode === null && this.proc.signalCode === null) this.proc.kill()
    await this.closed
  }
}

/** The chat client's socket. */
export class ClientSocket extends EventEmitter {
  readonly readyState = 1
  readonly bufferedAmount = 0
  readonly frames: Array<Record<string, unknown>> = []
  /** Every hook process started, settled when it exited and its result was returned. */
  readonly hookRuns: Promise<void>[] = []

  send(frame: string, ...rest: unknown[]): void {
    const message = JSON.parse(frame) as Record<string, unknown>
    this.frames.push(message)
    if (message.type === 'hook:execute') this.hookRuns.push(this.execute(message))
    const sent = rest.find((value) => typeof value === 'function') as (() => void) | undefined
    sent?.()
  }

  private execute(message: Record<string, unknown>): Promise<void> {
    return new Promise((resolve) => {
      const start = Date.now()
      const proc = spawn(message.command as string, (message.args as string[]) ?? [], {
        stdio: 'pipe',
        windowsHide: true,
      })
      let stdout = ''
      let stderr = ''
      proc.stdout.on('data', (chunk) => (stdout += chunk))
      proc.stderr.on('data', (chunk) => (stderr += chunk))
      proc.on('close', (code) => {
        handleLocalHookResponse(this, message.requestId as string, {
          stdout,
          stderr,
          exitCode: code ?? -1,
          outcome: code === 0 ? 'success' : 'error',
          durationMs: Date.now() - start,
        })
        resolve()
      })
      proc.stdin.end(JSON.stringify(message.payload))
    })
  }

  cards(): Array<Record<string, unknown>> {
    return this.frames.filter((frame) => frame.type === 'elicitation:request')
  }
}

export function chatSession(engine: AgentEngineId, id: string): { session: PtySession; socket: ClientSocket } {
  const socket = new ClientSocket()
  const session = {
    id,
    engine,
    cwd: '/work',
    tokenId: 'token',
    ws: socket,
    mcpToken: `token-${id}`,
    mcpInitialized: true,
    mcpCallCount: 0,
    mcpLastError: null,
    mcpLog: [],
    lastActivityAt: new Date(0),
    registeredTools: [],
    registeredResources: [],
    registeredResourceTemplates: [],
    registeredPrompts: [],
    pendingElicitations: new Map(),
  } as unknown as PtySession
  return { session, socket }
}

/** Registration as every driver does it: the map admits the declarations and
 *  marks the ones Bridge runs; the engine's mark says whose they are. */
export function registerHooks(session: PtySession, engine: AgentEngineId, settings: HookSettings) {
  const source = { kind: 'user' as const, client: true as const }
  const selected = selectEngineHooks(engine, settings, source)
  const mark = capabilitiesOf(engine)?.hookMark
  for (const hook of registerSessionHooks(session.id, selected.hooks, source).values()) {
    if (hookCapability(engine, hook.event).mode === 'bridge') hook.bridgeHook = true
    if (mark) hook[mark] = true
  }
  return selected.notices
}

/** A hook declaration whose executions are logged, one JSON line each. */
export function loggedHooks() {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'bridge-elicitation-'))
  const file = (name: string) => path.join(dir, `${name}.jsonl`)
  return {
    /** The command a user declares: `node elicitation-hook.mjs <log> <behaviour>`. */
    hook: (name: string, behaviour: string) => ({
      type: 'command' as const,
      command: process.execPath,
      args: [support('elicitation-hook.mjs'), file(name), behaviour],
    }),
    /** The inputs the hook received, in execution order. */
    runs: (name: string): Array<Record<string, unknown>> =>
      fs.existsSync(file(name))
        ? fs
            .readFileSync(file(name), 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Record<string, unknown>)
        : [],
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  }
}

export async function until<T>(read: () => T | undefined | false, what: string): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const value = read()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}
