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
  background?: boolean
  command?: string
  description?: string
  hiddenFromCommands?: boolean
  cancelRequested?: boolean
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
      : {}),
  }
}

export function taskPending(task: Pick<TaskRecord, 'status'>): boolean {
  return task.status === 'working' || task.status === 'indeterminate'
}
