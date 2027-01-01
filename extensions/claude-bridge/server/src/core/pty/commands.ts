// Session-scoped projection of the execution owners. Never consumes BashOutput.
import { sessionPolicyChanged } from './session-use'
import { pendingMcpCalls } from './session-mcp-call'
import { holdForPerson, reconcileReportedCalls } from './mcp-call-report'
import { mcpTasks } from './mcp-tasks'
import { taskPending } from './mcp-task-record'
import { sendToClient } from './session-io'
import type { PtySession } from '../types/pty'
import { shellCommand, type CommandReport, type CommandSnapshot } from '@kamin/bridge-contracts/commands'

const reports = new Map<string, { shells: CommandReport['shells']; ws: WeakRef<PtySession['ws']> }>()
const output = new Map<string, string>()
const OUTPUT_CAP = 16 * 1024
const MAX_RETAINED = 256
function owner(session: PtySession): string {
  return session.mcpEndpoint?.id ?? session.id
}
function outputKey(session: PtySession, id: string): string {
  return `${owner(session)}:${id}`
}
function retain(session: PtySession, id: string, text: string): void {
  const key = outputKey(session, id)
  output.delete(key)
  output.set(key, text.slice(-OUTPUT_CAP))
  while (output.size > MAX_RETAINED) output.delete(output.keys().next().value!)
}
export function rememberCommandResult(session: PtySession, id: string, result: unknown): void {
  const content = result && typeof result === 'object' ? (result as { content?: unknown }).content : undefined
  const text = Array.isArray(content)
    ? content
        .filter((part) => part?.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n')
    : typeof result === 'string'
      ? result
      : (JSON.stringify(result) ?? '')
  retain(session, id, text)
}
export async function acceptCommandReport(session: PtySession, report: CommandReport): Promise<void> {
  if (!report || !Array.isArray(report.calls) || !Array.isArray(report.shells)) return
  // The client caps its list at 128; only a complete list proves absence.
  const ids = report.calls.map((call) => call?.id).filter((id): id is string => typeof id === 'string')
  const instance = typeof report.instance === 'string' && report.instance.length <= 64 ? report.instance : undefined
  reconcileReportedCalls(session, report.calls.length < 128 ? new Set(ids) : undefined, instance)
  holdForPerson(
    session,
    new Set(report.calls.filter((call) => call?.waiting === true).map((call) => call.id)),
    new Set(ids),
  )
  const key = owner(session)
  const shells = report.shells
    .slice(0, 100)
    .filter(
      (s) =>
        s &&
        typeof s.id === 'string' &&
        /^shell:[0-9]{1,16}$/.test(s.id) &&
        typeof s.running === 'boolean' &&
        typeof s.command === 'string' &&
        typeof s.tool === 'string' &&
        Number.isFinite(s.startedAt) &&
        typeof s.output === 'string',
    )
    .map((s) => ({
      id: s.id,
      startedAt: s.startedAt,
      running: s.running,
      finishedAt: Number.isFinite(s.finishedAt) ? s.finishedAt : undefined,
      exitCode: Number.isInteger(s.exitCode) ? s.exitCode : null,
      exitSignal: typeof s.exitSignal === 'string' ? s.exitSignal.slice(0, 64) : undefined,
      stopped: s.stopped === true,
      hiddenFromCommands: s.hiddenFromCommands === true,
      pipesOpen: s.pipesOpen === true,
      command: s.command.slice(0, 65536),
      description: typeof s.description === 'string' ? s.description.slice(0, 1024) : undefined,
      tool: s.tool.slice(0, 64),
      output: s.output.slice(-OUTPUT_CAP),
    }))
  // Cached metadata outlives its executor, not the socket and its chat listeners.
  const latest = { shells, ws: new WeakRef(session.ws) }
  const wasRunning = reports.get(key)?.shells.some((shell) => shell.running) ?? false
  reports.delete(key)
  reports.set(key, latest)
  if (wasRunning !== shells.some((shell) => shell.running)) sessionPolicyChanged(session.id)
  // Bounded metadata, refreshed when the execution owner changes.
  while (reports.size > MAX_RETAINED) reports.delete(reports.keys().next().value!)
  for (const shell of shells) {
    retain(session, shell.id, shell.output)
    shell.output = '' // Only the bounded output cache serves preview reads.
  }
  const unresolved: CommandReport['calls'] = []
  for (const call of report.calls.slice(0, 128)) {
    if (typeof call?.id !== 'string' || typeof call.output !== 'string') continue
    if (pendingMcpCalls.get(call.id)?.sessionId === session.id) retain(session, call.id, call.output)
    else unresolved.push(call)
  }
  if (!unresolved.length) return
  const active = await mcpTasks.workingIds(
    key,
    unresolved.map((call) => call.id),
  )
  // A newer report or a new session may have arrived while the store was busy.
  if (reports.get(key) !== latest || owner(session) !== key) return
  for (const call of unresolved) if (active.has(call.id)) retain(session, call.id, call.output)
}
/** Background shells the client still runs for this session, per its last
 *  report. They belong to the session's MCP owner and die with it for the CLI. */
export function runningShellCount(session: PtySession): number {
  return reports.get(owner(session))?.shells.filter((shell) => shell.running).length ?? 0
}
export async function commandSnapshot(session: PtySession): Promise<CommandSnapshot> {
  const commands: CommandSnapshot['commands'] = []
  for (const [id, call] of pendingMcpCalls) {
    if (call.sessionId !== session.id) continue
    commands.push({
      id,
      tool: call.toolName,
      command: String(call.input.command ?? call.toolName).slice(0, 65536),
      description: typeof call.input.description === 'string' ? call.input.description.slice(0, 1024) : undefined,
      background: false,
      status: 'running',
      startedAt: call.createdAt,
    })
  }
  for (const task of await mcpTasks.commands(owner(session))) {
    if (task.owner !== owner(session)) continue
    commands.push({
      id: task.taskId,
      tool: task.toolName,
      command: task.command,
      description: task.description,
      finishedAt: taskPending(task) ? undefined : Date.parse(task.lastUpdatedAt),
      exitCode: typeof task.result?.exitCode === 'number' ? task.result.exitCode : undefined,
      background: !!task.background,
      status:
        task.status === 'working'
          ? task.cancelRequested
            ? 'stopping'
            : 'running'
          : task.status === 'indeterminate'
            ? 'indeterminate'
            : task.status === 'cancelled'
              ? 'stopped'
              : task.status === 'failed' ||
                  task.result?.isError ||
                  (typeof task.result?.exitCode === 'number' && task.result.exitCode !== 0)
                ? 'failed'
                : 'completed',
      startedAt: Date.parse(task.createdAt),
    })
  }
  const latest = reports.get(owner(session))
  for (const shell of latest?.shells ?? []) {
    if (shell.hiddenFromCommands) continue
    commands.push(shellCommand(shell, latest!.ws.deref() !== session.ws || session.ws.readyState !== 1))
  }
  commands.sort((a, b) => Number(b.background) - Number(a.background) || a.startedAt - b.startedAt)
  return { sessionId: session.id, commands }
}
export async function commandOutput(session: PtySession, id: string): Promise<string> {
  const task = await mcpTasks.get(owner(session), id)
  if (task?.result) {
    const content = task.result.content as Array<{ type?: string; text?: string }> | undefined
    return (content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('\n')
      .slice(-OUTPUT_CAP)
  }
  if (task?.error) return task.error.message
  return output.get(outputKey(session, id)) ?? ''
}
/** 'requested': a stop went to the command's owner; 'not_found': no running
 *  command has this id (unknown or already finished). */
export async function stopCommand(session: PtySession, id: string): Promise<'requested' | 'not_found'> {
  const task = await mcpTasks.get(owner(session), id)
  if (task?.status === 'working') {
    await mcpTasks.update(owner(session), id, (t) => {
      t.cancelRequested = true
    })
    sendToClient(session.ws, { type: 'mcp:cancel', requestId: id, taskOwner: owner(session) })
  } else if (pendingMcpCalls.get(id)?.sessionId === session.id) {
    sendToClient(session.ws, { type: 'mcp:cancel', requestId: id })
  } else if (reports.get(owner(session))?.shells.some((s) => s.id === id && s.running)) {
    sendToClient(session.ws, { type: 'commands:stop-shell', id, owner: owner(session) })
  } else return 'not_found'
  return 'requested'
}

export async function clearCompletedCommands(session: PtySession): Promise<void> {
  await mcpTasks.clearCommands(owner(session))
  for (const shell of reports.get(owner(session))?.shells ?? []) {
    if (!shell.running) shell.hiddenFromCommands = true
  }
}
