import type { PtySession } from '../src/core/types/pty'

type Frame = {
  type: string
  requestId: string
  taskOwner?: string
  executorId?: string
  input?: { command?: string }
}
type RunForeground = (
  command: string,
  shell: string,
  timeout: number,
  shellFlags: string[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  onOutput: (chunk: string) => void,
) => Promise<unknown>

export function createInterruptHost(
  tasks: typeof import('../src/core/pty/mcp-tasks'),
  calls: typeof import('../src/core/pty/session-mcp-call'),
  session: PtySession,
  runForegroundCommand: RunForeground,
) {
  const changes = new Set<() => void>()
  const completions = new Map<string, Promise<void>>()
  function changed(): void {
    for (const notify of changes) notify()
  }
  function waitForOutput(predicate: (id: string, text: string) => boolean): Promise<[string, string]> {
    return new Promise((resolve) => {
      const check = () => {
        const entry = [...host.output].find(([id, text]) => predicate(id, text))
        if (entry) {
          changes.delete(check)
          resolve(entry)
        }
      }
      changes.add(check)
      check()
    })
  }
  /** The client host: runs every `mcp:call` through the extension's own Bash
   *  executor and obeys `mcp:cancel` exactly as the connection manager does. */
  const host = {
    running: new Map<string, AbortController>(),
    pending: new Set<Promise<void>>(),
    output: new Map<string, string>(),
    cancels: [] as Frame[],
    acks: [] as boolean[],
  }
  function onFrame(frame: Frame): boolean {
    if (frame.type === 'mcp:cancel') {
      host.cancels.push(frame)
      host.running.get(frame.requestId)?.abort()
      return true
    }
    if (frame.type !== 'mcp:call') return true
    if (host.running.has(frame.requestId)) return true
    const controller = new AbortController()
    host.running.set(frame.requestId, controller)
    // A receipt-capable host confirms ownership before execution. Without this
    // handshake a full offer remains retryable, including the exit/settlement gap.
    const accepted = frame.taskOwner
      ? tasks.receiveMcpReceipt(session, {
          requestId: frame.requestId,
          taskOwner: frame.taskOwner,
          executorId: frame.executorId!,
          state: 'running',
        })
      : Promise.resolve()
    const completion = accepted
      .then(() =>
        runForegroundCommand(
          String(frame.input?.command),
          process.execPath,
          60_000,
          ['-e'],
          process.env,
          controller.signal,
          (chunk) => {
            host.output.set(frame.requestId, (host.output.get(frame.requestId) ?? '') + chunk)
            changed()
          },
        ),
      )
      .then(async (result) => {
        host.running.delete(frame.requestId)
        const outcome = {
          type: 'mcp:response' as const,
          requestId: frame.requestId,
          taskOwner: frame.taskOwner,
          executorId: frame.executorId,
          result,
        }
        host.acks.push(
          frame.taskOwner ? await tasks.settleMcpTask(session, outcome) : calls.settleMcpResult(session.id, outcome),
        )
      })
      .finally(() => {
        host.running.delete(frame.requestId)
        host.pending.delete(completion)
      })
    host.pending.add(completion)
    completions.set(frame.requestId, completion)
    return true
  }

  return {
    ...host,
    onFrame,
    waitForOutput,
    waitForCompletion: (id: string) => {
      const completion = completions.get(id)
      if (!completion) throw new Error(`Unknown host call: ${id}`)
      return completion
    },
  }
}

export type { Frame, RunForeground }
