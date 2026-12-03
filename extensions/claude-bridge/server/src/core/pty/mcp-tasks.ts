// Tasks remain owned by the token's settings directory across PTY replacement.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import type { PtySession } from './types'
import { notifyTaskChanged } from './mcp-tool-notify'
import { sendToClient } from './session-io'
import { traceSent } from './mcp-trace'
import { McpTaskStore, taskDeadline, taskView, type TaskRecord } from './mcp-task-store'
import { errorLog } from '../logging'

const root = path.join(os.homedir(), '.claude', 'bridge-mcp')
export const mcpTasks = new McpTaskStore(path.join(root, 'tasks'))
let keyPromise: Promise<Buffer> | undefined
async function identityKey(): Promise<Buffer> {
  keyPromise ??= (async () => {
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    const file = path.join(root, 'identity-key')
    try {
      await fs.writeFile(file, randomBytes(32), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    const key = await fs.readFile(file)
    if (key.length !== 32) throw new Error('Invalid MCP identity key')
    return key
  })().catch((error) => {
    keyPromise = undefined
    throw error
  })
  return keyPromise
}
export async function mcpIdentity(tokenId: string, settingsDir: string): Promise<{ id: string; token: string }> {
  const id = createHash('sha256')
    .update(JSON.stringify([tokenId, path.resolve(settingsDir)]))
    .digest('hex')
  return {
    id,
    token: createHmac('sha256', await identityKey())
      .update(id)
      .digest('hex'),
  }
}

let liveSessions: () => PtySession[] = () => []
let timer: ReturnType<typeof setInterval> | undefined
let draining = false
export function startMcpTaskDelivery(sessions: () => PtySession[]): void {
  liveSessions = sessions
  timer ??= setInterval(() => {
    void drainTasks()
  }, 1000)
  timer.unref?.()
}
// Sessions whose agent is still starting. codex connects to the Bridge MCP
// server while it creates the thread, before the session is registered.
const startingEndpoints = new Map<string, PtySession>()
/** Answers the session's MCP endpoint until it is registered; returns the release. */
export function holdMcpEndpoint(session: PtySession): () => void {
  const id = session.mcpEndpoint?.id
  if (!id) return () => undefined
  startingEndpoints.set(id, session)
  return () => {
    if (startingEndpoints.get(id) === session) startingEndpoints.delete(id)
  }
}
export function resolveMcpEndpoint(id: string): PtySession | undefined {
  const live = liveSessions().find((session) => session.mcpEndpoint?.id === id && !session.teardown)
  if (live) return live
  const starting = startingEndpoints.get(id)
  return starting && !starting.teardown ? starting : undefined
}
async function dispatch(task: TaskRecord, session: PtySession): Promise<void> {
  if (task.cancelRequested) {
    sendToClient(session.ws, { type: 'mcp:cancel', requestId: task.taskId, taskOwner: task.owner })
  } else if (!task.delivered && session.ws.readyState === 1) {
    // Persist the dispatch boundary before sending. A crash never re-executes an
    // admitted side effect; a surviving client can still settle by task ID.
    const admitted = await mcpTasks.update(task.owner, task.taskId, (record) => {
      record.delivered = true
    })
    if (!admitted || admitted.status !== 'working' || admitted.cancelRequested) return
    if (
      !sendToClient(session.ws, {
        type: 'mcp:call',
        requestId: task.taskId,
        toolName: task.toolName,
        input: task.input,
        taskOwner: task.owner,
        ...(task.input.run_in_background === true ? { taskDeadlineMs: taskDeadline(task) } : {}),
      })
    ) {
      await mcpTasks.update(task.owner, task.taskId, (record) => {
        record.delivered = false
      })
    } else traceSent(task.taskId)
  }
}
let drainRequested = false
/** Runs the drain now; a request that arrives during a drain runs it once more
 *  right after, so a new task is dispatched at once rather than on the next
 *  1 s tick. */
async function drainTasks(): Promise<void> {
  if (draining) {
    drainRequested = true
    return
  }
  draining = true
  try {
    do {
      drainRequested = false
      await drainOnce()
    } while (drainRequested)
  } finally {
    draining = false
  }
}
async function drainOnce(): Promise<void> {
  try {
    for (let task of await mcpTasks.working()) {
      try {
        if (Date.now() >= taskDeadline(task) + 60_000) {
          const session = resolveMcpEndpoint(task.owner)
          if (session) sendToClient(session.ws, { type: 'mcp:cancel', requestId: task.taskId, taskOwner: task.owner })
          const ended = await mcpTasks.update(task.owner, task.taskId, (record) => {
            record.status = record.cancelRequested ? 'cancelled' : 'failed'
            if (record.status === 'failed')
              record.error = {
                code: -32000,
                message: 'Execution deadline exceeded; command is never re-executed automatically.',
              }
            record.input = {}
          })
          if (session && ended) notifyTaskChanged(session.id, taskView(ended))
          continue
        }
        if (Date.now() >= taskDeadline(task) && !task.cancelRequested) {
          task = (await mcpTasks.update(task.owner, task.taskId, (record) => {
            record.cancelRequested = true
          }))!
        }
        const session = resolveMcpEndpoint(task.owner)
        if (session) await dispatch(task, session)
      } catch (error) {
        errorLog('Task delivery failed; will retry', { taskId: task.taskId, error: String(error) })
      }
    }
  } catch (error) {
    errorLog('Task delivery scan failed; will retry', { error: String(error) })
  }
}
export async function createMcpTask(
  session: PtySession,
  toolName: string,
  input: Record<string, unknown>,
  options: { durable?: boolean } = {},
): Promise<Record<string, unknown>> {
  if (!session.mcpEndpoint) throw new Error('Task identity unavailable')
  const task = await mcpTasks.create(session.mcpEndpoint.id, toolName, input, options)
  void drainTasks()
  return { ...taskView(task), resultType: 'task' }
}

/** Stops a task the user interrupted: an undelivered one never starts, a
 *  delivered one is cancelled on the client host (the drain loop repeats the
 *  cancel until the client settles it). */
export async function cancelMcpTask(session: PtySession, taskId: string): Promise<TaskRecord | undefined> {
  const owner = session.mcpEndpoint?.id
  if (!owner) return
  const task = await mcpTasks.update(owner, taskId, (record) => {
    record.cancelRequested = true
    if (!record.delivered) {
      record.status = 'cancelled'
      record.input = {}
    }
  })
  if (task?.status === 'working') sendToClient(session.ws, { type: 'mcp:cancel', requestId: taskId, taskOwner: owner })
  return task
}

/** Settles every working task of a session the client ended explicitly
 *  (Disconnect, tab close, handoff). That client aborts each call it still
 *  runs and drops its unsent results, so no outcome can arrive any more. The
 *  owner outlives the PTY, and a task left `working` until its deadline kept
 *  the resumed session awake for that whole time. */
export async function cancelEndedSessionTasks(session: PtySession): Promise<void> {
  const owner = session.mcpEndpoint?.id
  if (!owner) return
  for (const task of await mcpTasks.working()) {
    if (task.owner !== owner) continue
    const ended = await mcpTasks.update(owner, task.taskId, (record) => {
      record.cancelRequested = true
      record.status = 'cancelled'
      record.input = {}
    })
    if (ended) notifyTaskChanged(session.id, taskView(ended))
  }
}

/** Safety re-read of a waiting task in case a wake-up was missed. */
const AWAIT_RECHECK_MS = 5_000

/** Waits up to `graceMs` for a task to leave `working`; returns the latest record.
 *  Woken by the store the moment the settled record is saved — a 200 ms poll
 *  used to add 0–200 ms (and a disk read per tick) to every short command. */
export async function awaitMcpTask(
  owner: string,
  taskId: string,
  graceMs: number,
  signal?: AbortSignal,
): Promise<TaskRecord | undefined> {
  const deadline = Date.now() + graceMs
  for (;;) {
    let wake!: () => void
    const woken = new Promise<void>((resolve) => (wake = resolve))
    // Subscribe before reading so a settlement between the read and the wait
    // still wakes us.
    const unsubscribe = mcpTasks.onSettled(taskId, wake)
    try {
      const task = await mcpTasks.get(owner, taskId)
      if (!task || task.status !== 'working' || Date.now() >= deadline || signal?.aborted) return task
      let timer: ReturnType<typeof setTimeout> | undefined
      signal?.addEventListener('abort', wake, { once: true })
      try {
        await Promise.race([
          woken,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.min(AWAIT_RECHECK_MS, Math.max(0, deadline - Date.now())))
          }),
        ])
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', wake)
      }
    } finally {
      unsubscribe()
    }
  }
}

export async function settleMcpTask(
  session: PtySession,
  outcome: { requestId: string; taskOwner?: string; type: string; result?: unknown; reason?: string },
): Promise<boolean> {
  if (!outcome.taskOwner || outcome.taskOwner !== session.mcpEndpoint?.id) return false
  const task = await mcpTasks.settle(
    outcome.taskOwner,
    outcome.requestId,
    outcome.result,
    outcome.type === 'mcp:denied' ? outcome.reason || 'Tool denied' : undefined,
  )
  if (task) notifyTaskChanged(session.id, taskView(task))
  return !!task
}
