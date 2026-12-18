// The shell tools of the Bridge MCP catalog (Bash, PowerShell, BashOutput, KillShell)
// and the shell guidance the session instructions repeat.
import { SHELL_DEFAULT_MS, SHELL_MAX_MS } from './shell-limits.js'
import { READ_ONLY } from './mcp-tool-annotations.js'

const limits = `default ${SHELL_DEFAULT_MS / 60_000} minutes, maximum ${SHELL_MAX_MS / 60_000} minutes`
export const COMMAND_LIMITS = `Foreground commands and MCP background tasks share the command timeout (${limits}). An earlier task deadline takes precedence.`

export function taskShellGuidance(names: string, tools?: readonly string[]): string {
  const output =
    !tools || tools.includes('BashOutput') ? ' For a status check use BashOutput with the task ID as bash_id.' : ''
  return `With MCP Tasks support, ${names} foreground calls finish inline within two minutes or return a durable MCP task. \`run_in_background: true\` returns a task immediately. The CLI receives completion notifications and uses tasks/get for output and tasks/cancel for cancellation.${output} ${COMMAND_LIMITS}`
}

export function legacyShellGuidance(names: string, tools?: readonly string[]): string {
  const output =
    !tools || tools.includes('BashOutput')
      ? 'Poll BashOutput for new output using bash_id.'
      : 'Prefer foreground execution.'
  const stop = !tools || tools.includes('KillShell') ? ' Use KillShell with bash_id to stop it.' : ''
  return `Without MCP Tasks support, ${names} run_in_background:true returns a client-side bash_id. ${output}${stop} There is no automatic completion notification.`
}

export function claudeOutputGuidance(tools?: readonly string[]): string {
  const shell =
    !tools || tools.includes('BashOutput')
      ? ' For Bridge shell output use mcp__user-tools__BashOutput with bash_id.'
      : ''
  return `Do not call TaskOutput even if older history mentions it. Claude Code removed it.${shell} For subagents use their completion messages or project_session_read with the current session and agent_id.`
}

export const SHELL_INPUT = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'The command to execute' },
    timeout: {
      type: 'number',
      description: `Optional command timeout in milliseconds (${limits}). Applies to foreground commands and MCP background tasks.`,
    },
    description: { type: 'string', description: 'Clear, concise description of what this command does' },
    run_in_background: {
      type: 'boolean',
      description:
        'Return a task immediately with MCP Tasks support. Use tasks/get for output and tasks/cancel to stop it. Without Tasks support, use BashOutput and KillShell with the returned bash_id.',
    },
  },
  required: ['command'],
}

const SHELL_GUIDANCE = `${COMMAND_LIMITS}
With MCP Tasks, foreground calls finish inline within two minutes or return a durable task. Background tasks notify on completion. Without Tasks, poll BashOutput for background results.`
export const POWERSHELL_GUIDANCE = `Each call starts fresh in the session working directory with -NonInteractive. Avoid prompts and interactive editors. Use & "path with spaces" for executables. Pipe objects with Where-Object or Select-Object. Use Glob/Grep for searches and Read/Edit/Write for files.
${SHELL_GUIDANCE}`
const BACKGROUND_ID = { type: 'string', description: 'Legacy run_in_background bash_id or background MCP task id.' }

export const SHELL_TOOLS = [
  {
    name: 'Bash',
    description: `Run Bash in a fresh shell at the session working directory. Double-quote paths containing spaces. Use Glob/Grep for searches and Read/Edit/Write for files.
${SHELL_GUIDANCE}
Output including task results is capped at 100 KB per stream. Filter more narrowly if truncated or redirect and Read in chunks.`,
    inputSchema: SHELL_INPUT,
  },
  {
    name: 'PowerShell',
    description: `Run PowerShell on the user's Windows host (pwsh or Windows PowerShell 5.1). Check $PSVersionTable.PSVersion before using 7+ syntax such as && or ||.
${POWERSHELL_GUIDANCE}`,
    inputSchema: SHELL_INPUT,
  },
  {
    name: 'BashOutput',
    annotations: READ_ONLY,
    description: `Poll a legacy Bash/PowerShell bash_id for new stdout/stderr since the previous poll and running status or exit code. Pass the MCP task ID as bash_id for status and final output when available.`,
    inputSchema: {
      type: 'object',
      properties: {
        bash_id: BACKGROUND_ID,
        filter: { type: 'string', description: 'Optional regex — only stdout lines matching it are returned.' },
      },
      required: ['bash_id'],
    },
  },
  {
    name: 'KillShell',
    description: `Stop a background MCP task or a legacy Bash/PowerShell shell by bash_id (SIGTERM to the POSIX process group, shell process termination on Windows).`,
    inputSchema: {
      type: 'object',
      properties: {
        bash_id: BACKGROUND_ID,
      },
      required: ['bash_id'],
    },
  },
]
