// What a codex host asks of its process and of the owner of a thread.
import type { CodexExit } from './app-server'
import type { JsonRpcConnection } from './jsonrpc'
import type { RequestId } from './protocol'

/** What the host needs from a process; CodexAppServer in production, a fake in tests. */
export interface CodexProcess {
  readonly rpc: JsonRpcConnection
  readonly exited: CodexExit | undefined
  onExit(listener: (exit: CodexExit) => void): () => void
  close(graceMs?: number): Promise<CodexExit>
}
export interface ThreadSink {
  onNotification(method: string, params: unknown, emittedAtMs: unknown): void
  onGap(dropped: number): void
  onExit(exit: CodexExit): void
  /** A thread this one spawned (a subagent) started; the owner may attach it. */
  onChildThread?(threadId: string): void
  /** An MCP server's question to the person (codex-elicitation.ts): codex's
   *  answer, or undefined when this thread cannot ask it (it is declined). */
  onElicitation?(params: unknown, requestId: RequestId): Promise<unknown> | undefined
}

/** Why new threads moved to another host: authentication changed, or bounded
 * history can no longer establish an unknown thread's lifecycle. */
export type RetireReason = 'account-changed' | 'signed-out' | 'buffer-overflow'

/** What a notification says of its thread. */
export interface ThreadParams {
  threadId?: unknown
  thread?: { id?: unknown; parentThreadId?: unknown } | null
}
