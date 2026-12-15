// Tasks remain owned by the token's settings directory across PTY replacement.
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import type { PtySession } from '../types/pty'
import { offerTaskPermission } from '../hooks/permission-request'
import { notifyTaskChanged } from './mcp-tool-notify'
import { sendToClient } from './session-io'
import { traceSent } from './mcp-trace'
import { McpTaskStore, taskDeadline, taskPending, taskView, type TaskRecord } from './mcp-task-store'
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
const executors = new WeakMap<PtySession['ws'], string>()
/** The identity belongs to the host's persistent journal, never to a socket. */
export function registerMcpExecutor(session: PtySession, executorId: string): void {
  if (!/^[a-f0-9-]{36}$/.test(executorId)) throw new Error('Invalid MCP executor identity')
  executors.set(session.ws, executorId)
  void drainTasks()
}
async function dispatch(task: TaskRecord, session: PtySession): Promise<void> {
  if (session.ws.readyState !== 1) return
  const executorId = executors.get(session.ws)
  if (!executorId) {
    if (task.cancelRequested)
      sendToClient(session.ws, { type: 'mcp:cancel', requestId: task.taskId, taskOwner: task.owner })
    else
      await mcpTasks.offerLegacy(task.owner, task.taskId, (offered) => {
        const sent = sendToClient(session.ws, {
          type: 'mcp:call',
          ...offerTaskPermission(session, offered.taskId, offered.toolName),
          requestId: offered.taskId,
          toolName: offered.toolName,
          input: offered.input,
          taskOwner: offered.owner,
          ...(offered.input.run_in_background === true ? { taskDeadlineMs: taskDeadline(offered) } : {}),
        })
        if (sent) traceSent(offered.taskId)
        return sent
      })
    return
  }
  // Old, already delivered calls cannot safely be replayed on upgrade. Keep
  // their outcome unresolved until that original executor answers.
  if ((task.delivered && !task.delivery) || (task.delivery && task.delivery.executorId !== executorId)) {
    if (task.cancelRequested)
      sendToClient(session.ws, { type: 'mcp:cancel', requestId: task.taskId, taskOwner: task.owner })
    return
  }
  await mcpTasks.offer(task.owner, task.taskId, executorId, (offered) => {
    // Only an unconfirmed offer carries the command. An accepted command is
    // reconciled by ID, including across a server restart.
    if (
      sendToClient(
        session.ws,
        offered.delivery?.accepted
          ? {
              type: 'mcp:task-status',
              requestId: offered.taskId,
              taskOwner: offered.owner,
              executorId,
              cancelRequested: offered.cancelRequested,
            }
          : {
              type: 'mcp:call',
              ...offerTaskPermission(session, offered.taskId, offered.toolName),
              requestId: offered.taskId,
              toolName: offered.toolName,
              input: offered.input,
              taskOwner: offered.owner,
              executorId,
              cancelRequested: offered.cancelRequested,
              taskDeadlineMs: taskDeadline(offered),
            },
      )
    )
      traceSent(task.taskId)
  })
}
export async function receiveMcpReceipt(
  session: PtySession,
  receipt: {
    requestId: string
    taskOwner: string
    executorId: string
    state: 'running' | 'indeterminate' | 'acknowledged'
  },
): Promise<void> {
  if (receipt.taskOwner !== session.mcpEndpoint?.id || executors.get(session.ws) !== receipt.executorId) return
  if (receipt.state === 'acknowledged') {
    if (await mcpTasks.acknowledgeOutcome(receipt.taskOwner, receipt.requestId, receipt.executorId))
      sendToClient(session.ws, {
        type: 'mcp:receipt-ack',
        sessionId: session.id,
        requestId: receipt.requestId,
        taskOwner: receipt.taskOwner,
        executorId: receipt.executorId,
      })
    return
  }
  let accepted = false
  const changed = await mcpTasks.update(receipt.taskOwner, receipt.requestId, (task) => {
    // Compare and mutate under the store's queue: another receipt may have
    // committed while this one was waiting. No-op receipts neither write nor
    // refresh retention, and terminal records are never published again.
    if (
      task.delivery?.executorId !== receipt.executorId ||
      (task.delivery.accepted && (task.delivery.uncertain || receipt.state === 'running'))
    )
      return false
    accepted = true
    task.delivery.accepted = true
    task.delivery.uncertain ||= receipt.state === 'indeterminate'
    if (task.delivery.uncertain) task.status = 'indeterminate'
  })
  if (accepted && changed) notifyMcpTask(session.id, changed)
}
let drainRequested = false
// A task whose delivery keeps failing is retried after 1 s, doubling up to a
// minute, instead of on every tick; success forgets the failure.
const RETRY_FIRST_MS = 1000
const RETRY_MAX_MS = 60_000
const failures = new Map<string, { count: number; retryAt: number }>()
let scanFailures = 0
/** Delivery state for the service health: tasks in back-off and consecutive
 *  failed scans of the task store. */
export function mcpTaskDeliveryHealth(): { failingTasks: number; scanFailures: number } {
  return { failingTasks: failures.size, scanFailures }
}
/** Runs the drain now; a request that arrives during a drain runs it once more
 *  right after, so a new task is dispatched at once rather than on the next
 *  1 s tick. */
/** @lintignore Used only through a dynamic import, which knip does not follow. */
export async function drainMcpTasks(): Promise<void> {
  return drainTasks()
}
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
  let working: TaskRecord[]
  try {
    working = await mcpTasks.working()
    scanFailures = 0
  } catch (error) {
    scanFailures++
    errorLog('Task delivery scan failed; will retry', { failures: scanFailures, error: String(error) })
    return
  }
  const present = new Set(working.map((task) => task.taskId))
  for (const id of failures.keys()) if (!present.has(id)) failures.delete(id)
  for (let task of working) {
    const failure = failures.get(task.taskId)
    if (failure && Date.now() < failure.retryAt) continue
    try {
      const legacyUnresolved = task.delivered && !task.delivery && task.status === 'working'
      if (Date.now() >= taskDeadline(task) && (!task.cancelRequested || legacyUnresolved)) {
        task = (await mcpTasks.update(task.owner, task.taskId, (record) => {
          record.cancelRequested = true
          if (!record.delivered) {
            record.status = 'cancelled'
            record.input = {}
          } else if (legacyUnresolved) record.status = 'indeterminate'
        }))!
        const session = resolveMcpEndpoint(task.owner)
        if (session) notifyMcpTask(session.id, task)
      }
      if (!taskPending(task)) continue
      const session = resolveMcpEndpoint(task.owner)
      if (session) await dispatch(task, session)
      failures.delete(task.taskId)
    } catch (error) {
      const count = (failure?.count ?? 0) + 1
      const delay = Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** (count - 1))
      failures.set(task.taskId, { count, retryAt: Date.now() + delay })
      errorLog('Task delivery failed; will retry', {
        taskId: task.taskId,
        failures: count,
        retryInMs: delay,
        error: String(error),
      })
    }
  }
}
export async function createMcpTask(
  session: PtySession,
  toolName: string,
  input: Record<string, unknown>,
  options: { durable?: boolean } = {},
): Promise<Record<string, unknown>> {
  if (!session.mcpEndpoint) throw new Error('Task identity unavailable')
  const task = await mcpTasks.create(session.mcpEndpoint.id, toolName, input, { ...options, durable: true })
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
  if (task && taskPending(task)) sendToClient(session.ws, { type: 'mcp:cancel', requestId: taskId, taskOwner: owner })
  return task
}

/** Ending a session requests cancellation; it is not an executor receipt. */
export async function cancelEndedSessionTasks(session: PtySession): Promise<void> {
  const owner = session.mcpEndpoint?.id
  if (!owner) return
  for (const task of await mcpTasks.working()) {
    if (task.owner !== owner) continue
    try {
      const ended = await cancelMcpTask(session, task.taskId)
      if (ended) notifyMcpTask(session.id, ended)
    } catch (error) {
      errorLog('Session task cancellation failed; task remains pending', { taskId: task.taskId, error: String(error) })
    }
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
  outcome: {
    requestId: string
    taskOwner?: string
    executorId?: string
    type: string
    result?: unknown
    reason?: string
  },
): Promise<boolean> {
  if (!outcome.taskOwner || outcome.taskOwner !== session.mcpEndpoint?.id) return false
  if (outcome.executorId && executors.get(session.ws) !== outcome.executorId) return false
  const task = await mcpTasks.settle(
    outcome.taskOwner,
    outcome.requestId,
    outcome.result,
    outcome.type === 'mcp:denied' ? outcome.reason || 'Tool denied' : undefined,
    outcome.executorId,
    (settled) => notifyMcpTask(session.id, settled),
  )
  return (
    !!task ||
    (!!outcome.executorId &&
      (await mcpTasks.acknowledgesRetired(outcome.taskOwner, outcome.requestId, outcome.executorId)))
  )
}

export function notifyMcpTask(sessionId: string, task: TaskRecord): void {
  notifyTaskChanged(
    sessionId,
    taskView(task),
    taskPending(task) ? undefined : () => mcpTasks.issue(task.owner, task.taskId),
  )
}
