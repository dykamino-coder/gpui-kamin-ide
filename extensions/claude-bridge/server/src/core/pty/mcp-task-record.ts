import { randomUUID } from 'node:crypto'
import { SHELL_MAX_MS } from '@kamin/bridge-contracts/shell-limits'

/** Who stopped a task. It is reported to the CLI so a cancelled notice names its cause. */
export type TaskCancelReason = 'interrupt' | 'agent' | 'cli' | 'session-ended' | 'deadline'
export const TASK_CANCEL_REASON: Record<TaskCancelReason, string> = {
  interrupt: 'Stopped by the user: the turn was interrupted while the command ran.',
  agent: 'Stopped by the agent (KillShell).',
  cli: 'Cancelled at the CLI request (tasks/cancel).',
  'session-ended':
    'Stopped because its chat session ended (the tab was closed, or the CLI was replaced by a restart or an engine switch).',
  deadline: 'Not started before its execution deadline.',
}

export interface TaskRecord {
  taskId: string
  owner: string
  toolName: string
  input: Record<string, unknown>
  status: 'working' | 'indeterminate' | 'completed' | 'failed' | 'cancelled'
  createdAt: string
  lastUpdatedAt: string
  ttlMs: number
  pollIntervalMs: number
  executionDeadlineMs?: number
  /** The wait for the person's permission (mcp-task-person.ts). */
  person?: {
    /** The client's last word: the permission card was open, so the command had not started. */
    asked: boolean
    /** Since when the card has been open on a connected client. */
    since?: number
    /** How long it was open before that. */
    ms: number
  }
  background?: boolean
  command?: string
  description?: string
  hiddenFromCommands?: boolean
  cancelRequested?: boolean
  /** The first cancellation request's cause; later requests keep it. */
  cancelReason?: TaskCancelReason
  delivered?: boolean
  /** A legacy host's command is being sent: set before the send, cleared after it. */
  legacySending?: boolean
  delivery?: { executorId: string; accepted?: boolean; uncertain?: boolean; outcomeAcknowledged?: boolean }
  resultIssuedAt?: string
  resultFetchedAt?: string
  result?: Record<string, unknown>
  error?: { code: number; message: string }
}
/** Display metadata only. Keep the full command without cloning unrelated tool input. */
export function commandRow(task: TaskRecord) {
  const {
    taskId,
    owner,
    toolName,
    description,
    status,
    background,
    cancelRequested,
    createdAt,
    lastUpdatedAt,
    result,
  } = task
  return {
    taskId,
    owner,
    toolName,
    description,
    status,
    background,
    cancelRequested,
    createdAt,
    lastUpdatedAt,
    command: String(task.input.command ?? task.command ?? toolName),
    result: result && {
      exitCode: typeof result.exitCode === 'number' ? result.exitCode : undefined,
      isError: typeof result.isError === 'boolean' ? result.isError : undefined,
      ...(result.cancelled === true ? { cancelled: true } : {}),
    },
  }
}

export function taskView(task: TaskRecord): Record<string, unknown> {
  const {
    owner: _owner,
    input: _input,
    toolName: _tool,
    delivered: _delivered,
    legacySending: _sending,
    delivery: _delivery,
    resultIssuedAt: _issued,
    resultFetchedAt: _fetched,
    executionDeadlineMs: _deadline,
    person,
    background: _background,
    command: _command,
    description: _description,
    hiddenFromCommands: _hidden,
    ...view
  } = task
  return {
    ...view,
    ...(task.status === 'indeterminate'
      ? { statusMessage: 'Executor restarted before recording an outcome; execution remains unresolved.' }
      : task.status === 'cancelled' && task.cancelReason
        ? { statusMessage: TASK_CANCEL_REASON[task.cancelReason] }
        : task.status === 'working' && person?.asked
          ? { statusMessage: TASK_ASKED }
          : {}),
  }
}

export const TASK_ASKED = 'Not started yet: it waits for the user to allow it in KaminIDE.'

export function taskPending(task: Pick<TaskRecord, 'status'>): boolean {
  return task.status === 'working' || task.status === 'indeterminate'
}

export interface McpTaskOutcome {
  requestId: string
  taskOwner?: string
  executorId?: string
  type: string
  result?: unknown
  reason?: string
}

// Sized for one server's ceiling of about 50 Bridge sessions. Commands run on the
// users' machines, so a working task costs the server only its record.
const SESSION_CEILING = 50
export const TASK_LIMITS = {
  activePerOwner: 8,
  active: SESSION_CEILING * 8,
  retained: 2048,
  perOwner: 256,
  // Includes worst-case reservations for 400 working results plus the old
  // 128 MiB store on upgrade. Terminal payloads are not held in the RAM index.
  bytes: 512 * 1024 * 1024,
  resultBytes: 512 * 1024,
  inputBytes: 64 * 1024,
  ttlMs: 86_400_000,
  executionMs: SHELL_MAX_MS,
  backgroundExecutionMs: 86_340_000, // Leave cancellation grace before the 24-hour retention expires.
  // A foreground command that settles within this window answers inline, like
  // native Bash's default 2-minute timeout; only longer runs stay a task.
  foregroundGraceMs: 120_000,
  queued: 1024,
}
/** Time the task waited for the person's permission. It is not the command's: no deadline counts it. */
export function personWaitMs({ person }: Pick<TaskRecord, 'person'>, now = Date.now()): number {
  if (!person) return 0
  return person.ms + (person.since === undefined ? 0 : Math.max(0, now - person.since))
}
export function taskDeadline(task: TaskRecord, now = Date.now()): number {
  return (task.executionDeadlineMs ?? Date.parse(task.createdAt) + TASK_LIMITS.executionMs) + personWaitMs(task, now)
}
/** What a task keeps in memory once its result is stored: everything but the result's body. */
export function taskMetadata(task: TaskRecord): TaskRecord {
  const { result, ...metadata } = task
  if (!result) return metadata
  const summary = { isError: result.isError, exitCode: result.exitCode }
  return { ...metadata, result: result.cancelled === true ? { ...summary, cancelled: true } : summary }
}
/** The largest a stored record can get. */
export function recordLimit(): number {
  return TASK_LIMITS.resultBytes + TASK_LIMITS.inputBytes + 8192
}
export function newTask(owner: string, toolName: string, input: Record<string, unknown>, now: number): TaskRecord {
  const timestamp = new Date(now).toISOString()
  return {
    taskId: randomUUID(),
    owner,
    toolName,
    input,
    status: 'working',
    createdAt: timestamp,
    lastUpdatedAt: timestamp,
    ttlMs: TASK_LIMITS.ttlMs,
    pollIntervalMs: 2000,
    background: input.run_in_background === true,
    command: typeof input.command === 'string' ? input.command.slice(0, 512) : toolName,
    description: typeof input.description === 'string' ? input.description.slice(0, 1024) : undefined,
    executionDeadlineMs:
      now + (input.run_in_background === true ? TASK_LIMITS.backgroundExecutionMs : TASK_LIMITS.executionMs),
  }
}
