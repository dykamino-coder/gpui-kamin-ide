// ============================================================================
// BashOutput / KillShell for background commands that run as MCP tasks.
//
// With MCP Tasks, `Bash`/`PowerShell` with run_in_background:true returns a
// task id instead of the client's numeric bash_id. Agents still follow up with
// BashOutput and KillShell (the tools say what they are for, and a native CLI
// has the same pair for its own background shells). Forwarded to the client,
// such an id named no shell there — or worse, `parseInt` read a leading digit
// of it as some other shell. The server owns the task, so it answers here:
// KillShell cancels the task, BashOutput reports its state and, once it has
// finished, its output.
// ============================================================================

import { cancelMcpTask, mcpTasks } from './mcp-tasks'
import { taskPending, type TaskRecord } from './mcp-task-store'
import { TASK_ASKED, TASK_CANCEL_REASON, type TaskCancelReason } from './mcp-task-record'
import type { PtySession } from '../types/pty'
import { errorText } from '@kamin/bridge-contracts/error-text'

export interface ShellToolResult {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

/** Server tasks use UUIDs; other shell identifiers belong to the client. */
export function taskIdArgument(input: Record<string, unknown>): string | null {
  const raw = input.bash_id ?? input.shell_id ?? input.id ?? input.task_id
  if (typeof raw !== 'string') return null
  const id = raw.trim()
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null
}

function text(value: string, isError = false): ShellToolResult {
  return { content: [{ type: 'text', text: value }], ...(isError ? { isError: true } : {}) }
}

function resultText(task: TaskRecord): string {
  const content = task.result?.content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) =>
      block && typeof block === 'object' && (block as { type?: unknown }).type === 'text'
        ? String((block as { text?: unknown }).text ?? '')
        : '',
    )
    .join('')
}

function describe(task: TaskRecord): ShellToolResult {
  const label = `${task.toolName} task ${task.taskId}`
  switch (task.status) {
    case 'indeterminate':
      return text(
        `${label} has an indeterminate outcome: the executor cannot confirm whether it is still running or finished${task.cancelRequested ? ' (stop requested)' : ''}. It will not be executed again; awaiting a factual executor result.`,
        true,
      )
    case 'working':
      if (task.person?.asked && !task.cancelRequested) return text(`Task: ${label}. ${TASK_ASKED}`)
      return text(
        `${label} is still running${task.cancelRequested ? ' (stop requested)' : ''}. Its output arrives with the task's completion notification; KillShell with this id stops it.`,
      )
    case 'completed': {
      const output = resultText(task)
      const failed = task.result?.isError === true
      const code = task.result?.exitCode
      return text(
        `${label} finished${typeof code === 'number' ? ` with code ${code}` : failed ? ' with an error' : ''}.${output ? `\n\n${output}` : ' (no output)'}`,
        failed,
      )
    }
    case 'cancelled':
      return text(
        (
          `${label} was stopped.${task.cancelReason ? ` ${TASK_CANCEL_REASON[task.cancelReason]}` : ''}\n\n` +
          resultText(task)
        ).trimEnd(),
      )
    default:
      return text(`${label} failed: ${task.error?.message ?? 'unknown error'}`, true)
  }
}

/** Report the durable outcome, including races with completion and write failures. */
export async function requestTaskCancellation(
  session: PtySession,
  id: string,
  cancel: typeof cancelMcpTask = cancelMcpTask,
  outcome?: (task: TaskRecord) => void,
  reason: TaskCancelReason = 'agent',
): Promise<ShellToolResult> {
  try {
    const task = await cancel(session, id, reason)
    if (task && !taskPending(task)) outcome?.(task)
    return task
      ? describe(task)
      : text(`Cancellation not accepted for server task ${id}: task or owner not found.`, true)
  } catch (error) {
    return text(`Cancellation not accepted for server task ${id}: ${errorText(error)}; retry this call.`, true)
  }
}

/** A server address never falls through to the client's shell namespace. */
export async function runTaskShellTool(
  session: PtySession,
  toolName: string,
  input: Record<string, unknown>,
  deps: {
    get: (owner: string, id: string) => Promise<TaskRecord | undefined>
    cancel: typeof cancelMcpTask
    outcome?: (task: TaskRecord) => void
  } = { get: (owner, id) => mcpTasks.get(owner, id), cancel: cancelMcpTask },
): Promise<ShellToolResult | null> {
  if (toolName !== 'BashOutput' && toolName !== 'KillShell') return null
  const owner = session.mcpEndpoint?.id
  const id = taskIdArgument(input)
  if (!id) return null
  if (!owner) return text(`Cannot access server task ${id}: this session has no task owner.`, true)
  try {
    const task = await deps.get(owner, id)
    if (!task) return text(`Server task ${id} was not found for this session.`, true)
    if (task.toolName !== 'Bash' && task.toolName !== 'PowerShell') {
      return text(`Server task ${id} is not a shell command.`, true)
    }
    if (toolName === 'BashOutput' || !taskPending(task)) {
      if (!taskPending(task)) deps.outcome?.(task)
      return describe(task)
    }
    return await requestTaskCancellation(session, id, deps.cancel, deps.outcome)
  } catch {
    return text(
      `Unable to ${toolName === 'KillShell' ? 'request cancellation of' : 'read'} server task ${id}: task storage failed; retry this call.`,
      true,
    )
  }
}
